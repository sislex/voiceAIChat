import { setCapabilityDraft } from './prompt/capabilitySource.js'
import { parseChatModelPolicy } from './chatModelPolicy.js'
import { randomUUID } from 'node:crypto'
import type { StageTool } from './roles/stageTool.js'
import { afterEach, beforeEach, describe, it, expect, onTestFinished, vi } from 'vitest'
import { TOOL_TRANSIT_UNAVAILABLE_MESSAGE } from './llm/remoteClient.js'
import { LabEffects } from './lab/effects.js'
import { ModelAvailability } from './llm/modelAvailability.js'
import { INTERRUPTED_BY_RESTART, createTurnManager, modelNameHint, ProjectMainSnapshotCoordinator, isLostCodexThread, TOOL_FREE_TURN_HINT, USER_MESSAGE_MARK, CURRENT_MESSAGE_TAIL, currentMessageTail } from './turns.js'
import { VoiceChatDb } from './db/database.js'
import { STOPPED_EMPTY_NOTE, STOPPED_PARTIAL_NOTE } from './db/repos/chat.js'
import { imageBlock, parseApplications } from '@voicechat/shared'
import { DEFAULT_AGENT_POLICY } from '@sislexa/agent-contracts'
import type { LlmClient, LlmRequest, LlmStreamHandlers } from './claude/types.js'
import * as autoPolicy from '../../../packages/knowledge/src/autoPolicy.js'
import { createKbUsageTracker } from './kb/usage.js'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from './config.js'
import { buildPublicMcpUrl } from './mcp/publicBase.js'
import { REMOTE_BASH_MCP_PATH } from './mcp/remoteBashMcp.js'
import { KB_MCP_PATH } from './kb/kbMcp.js'
import type { ChatAccounting } from './billing/chatAccounting.js'
import { ACCOUNTING_PENDING_MESSAGE } from './billing/chatAccounting.js'
import { THREAD_BUSY_MESSAGE } from './llm/sinks.js'
import * as dbSeed from './test/seed.js'
// Карантин Postgres (docs/plans/db-postgres.md, круг 2): тесты опираются на порядок событий синхронного
// драйвера; на Postgres между шагами есть сетевые await — аудит параллелизма менеджеров вынесен отдельно.

const fixtureCredential1 = randomUUID()

const U = 'admin'

it('remembers preferences across chats and sends only current revisions', async () => {
  vi.stubEnv('VC_USER_MEMORY', '1')
  const db = await freshDb()
  try {
    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client, chatModelApi: true })
    const chat = async (text: string) => {
      const { id } = await db.chat.createConversation(U)
      await turns.start({ userId: U, conversationId: id, segments: [{ speakerId: 1, text }] })
      await turns.idle()
      return id
    }
    const first = await chat('Мой любимый магазин — Лента, отвечай кратко, любимый цвет — синий.')
    const facts = await db.memory.list(U)
    expect(facts.map(f => f.category).sort()).toEqual(['color', 'format', 'store'])
    expect(facts.every(f => f.scope === 'user' && f.source.conversationId === first)).toBe(true)
    await chat('Какие у меня предпочтения?')
    for (const fact of facts) expect(rec.last()?.prompt).toContain(fact.text)
    const store = facts.find(f => f.category === 'store')!
    await db.memory.correct(U, store.id, { expectedRevision: store.revision, text: 'Любимый магазин — Азбука' })
    await db.memory.forget(U, facts.find(f => f.category === 'color')!.id)
    const last = await chat('Что ты помнишь?')
    expect(rec.last()?.prompt).toContain('Азбука')
    expect(rec.last()?.prompt).not.toMatch(/Лента|синий/)
    const turn = (await db.chat.turnStages(U, last))!.turnId!
    const used = await db.memory.forTurn(U, last, turn)
    expect(used.map(f => f.text)).toContain('Любимый магазин — Азбука')
    expect(used).toHaveLength(2)
    await db.settings.patchMemorySettings(U, { excludedCategories: ['format', 'color'] })
    await chat('Мой любимый цвет — красный.')
    expect(rec.last()?.prompt).not.toContain('кратко')
    await db.settings.patchMemorySettings(U, { excludedCategories: [], recordMemory: false })
    await chat('Мой любимый цвет — зелёный.')
    expect(await db.memory.list(U)).toHaveLength(2)
  } finally {
    vi.unstubAllEnvs()
    await db.close()
  }
})

it.each(['required', 'web', 'chat', 'workspace', 'disabled', 'unconfigured', 'public'])('Web tools in %s mode', async mode => {
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U, 'Weather')
    await db.chat.setConversationAssistantMode(U, conv.id, mode === 'workspace' ? 'workspace' : 'chat')
    if (mode === 'web') await db.chat.setConversationContextEnabled(U, conv.id, 'web-mode', false)
    if (['required', 'web', 'disabled'].includes(mode)) await db.chat.setConversationContextEnabled(U, conv.id, 'required-only', false)
    if (mode === 'disabled') await db.chat.setConversationContextEnabled(U, conv.id, 'mcp-web', false)
    const rec = recorder()
    const close = vi.fn()
    const turns = createTurnManager({ db, claude: rec.client,
      chatModelApi: mode === 'public', modelApiWeb: mode === 'public',
      webGrant: ['public', 'unconfigured'].includes(mode) ? undefined : scope => {
        expect(scope).toMatchObject({ userId: U, conversationId: conv.id })
        scope.onCost?.(0.012)
        return { webMcpUrl: 'http://core/mcp/web?turn=x', nativeWebSearch: true, close }
      }
    })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'Погода?' }] })
    await turns.idle()
    const request = rec.last()!
    expect(`${request.systemPrompt ?? ''}${request.prompt}`.includes('У тебя есть доступ в интернет')).toBe(['web', 'chat', 'public'].includes(mode))
    if (mode === 'public') {
      expect(request.webConversationId).toBe(conv.id)
      expect(request.webMcpUrl).toBeUndefined()
    } else if (['unconfigured', 'disabled'].includes(mode)) {
      expect(request.webMcpUrl).toBeUndefined()
      expect(request.textOnly).toBe(true)
    } else {
      expect(request.webMcpUrl).toContain('/mcp/web')
      expect(request.nativeWebSearch).toBe(true)
      expect(request.textOnly).not.toBe(true)
      expect(request.systemPrompt ?? request.prompt).toContain('недоверенные данные')
      expect(close).toHaveBeenCalledOnce()
      expect((await db.chat.listMessages(U, conv.id)).at(-1)?.meta?.costUsd).toBe(0.012)
    }
  } finally { await db.close() }
})

it('model API stands disable workspace MCP even when a conversation requests it', async () => {
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U, 'Workspace', 'make', null, 'make')
    await db.chat.setConversationAssistantMode(U, conv.id, 'workspace')
    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client, chatModelApi: true,
      mcpBaseUrl: 'http://stand/mcp?token=test', makeMcpBaseUrl: 'http://stand/make?token=test',
      kanbanMcpBaseUrl: 'http://stand/kanban?token=test', kbMcpBaseUrl: 'http://stand/kb?token=test' })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'Hello' }] })
    await turns.idle()
    expect(rec.last()).toMatchObject({ textOnly: true, executionDisabled: true })
    for (const key of ['makeMcpUrl', 'kbMcpUrl', 'kanbanMcpUrl', 'remote', 'toolOnly']) {
      expect(rec.last()).not.toHaveProperty(key, expect.anything())
    }
  } finally { await db.close() }
})

it.each(['stand', 'project', 'unknown', 'selected', 'legacy', 'disabled', 'error', 'text'] as const)(
  'Make snapshot for %s', async mode => {
    const db = await freshDb()
    try {
      if (mode === 'disabled') vi.stubEnv('VC_MAKE_SNAPSHOT_BY_FOCUS', 'false')
      const conv = await db.chat.createConversation(U, 'Workspace', 'make', null, 'make')
      await db.chat.setConversationAssistantMode(U, conv.id, 'workspace')
      const rec = recorder()
      const workspaceFocus = vi.fn(async () => {
        if (mode === 'error') throw Error('unsupported')
        const target = mode === 'project' || mode === 'unknown' ? mode : 'stand' as const
        return { target, standTitle: 'Demo', window: 'none' } as const
      })
      const makeToolFetch = vi.fn<typeof fetch>(async (_, init) => {
        const name = JSON.parse(String(init?.body)).params.name
        const text = name === 'make_list_files' ? 'index.html (10 байт)' : '<h1>Hi</h1>'
        return Response.json({ result: { content: [{ type: 'text', text }] } })
      })
      const turns = createTurnManager({ db, claude: rec.client, chatModelApi: true, modelApiTools: () => mode !== 'text',
        make: { browserTarget: async () => null, promptContext: async () => '', turnSnapshot: () => undefined,
          taskSources: () => [], ...(mode === 'legacy' ? {} : { workspaceFocus }) },
        makeMcpBaseUrl: 'http://stand/make?token=test', makeToolFetch })
      const text = mode === 'selected' ? 'Edit\n--- BEGIN UNTRUSTED WEB PREVIEW ELEMENT ---\n{}\n--- END UNTRUSTED WEB PREVIEW ELEMENT ---' : 'Hello'
      await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text }] })
      await turns.idle()
      if (mode === 'stand') {
        expect(workspaceFocus).toHaveBeenCalledWith(conv.id)
        expect(makeToolFetch).not.toHaveBeenCalled()
        expect(rec.last()?.prompt).toContain('Открыт стенд «Demo»')
        expect(rec.last()?.prompt).not.toContain('<make-current-file')
        expect(rec.last()?.makeMcpUrl).toContain('http://stand/make')
      } else {
        expect(makeToolFetch).toHaveBeenCalled()
        if (mode !== 'text') expect(rec.last()?.prompt).toContain('<h1>Hi</h1>')
      }
      if (['text', 'disabled', 'selected'].includes(mode)) expect(workspaceFocus).not.toHaveBeenCalled()
    } finally {
      if (mode === 'disabled') vi.unstubAllEnvs()
      await db.close()
    }
  })

it('a model API stand keeps its own MCP tools while the provider relays them', async () => {
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U, 'Workspace', 'make', null, 'make')
    await db.chat.setConversationAssistantMode(U, conv.id, 'workspace')
    const rec = recorder()
    let relayed = true
    const makeToolFetch = vi.fn<typeof fetch>(async (_url, init) => {
      const name = (JSON.parse(String(init?.body)) as { params: { name: string } }).params.name
      return Response.json({ result: { content: [{ type: 'text', text: name === 'make_list_files' ? 'index.html (10 байт)' : '<h1>Hi</h1>' }] } })
    })
    const turns = createTurnManager({ db, claude: rec.client, chatModelApi: true, modelApiTools: () => relayed,
      makeMcpBaseUrl: 'http://stand/make?token=test', kbMcpBaseUrl: 'http://stand/kb?token=test', makeToolFetch })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'Hello' }] })
    await turns.idle()
    // The stand's own endpoints go on the wire; the transit client replaces them with placeholders.
    expect(rec.last()).toMatchObject({ toolOnly: true, makeMcpUrl: expect.stringContaining('http://stand/make?token=test') })
    expect(rec.last()).not.toHaveProperty('textOnly', true)
    // The text protocol for Make files belongs to the tool-free stand only: a turn with tools reads
    // the project snapshot (list and read) and never writes through Core.
    const called = makeToolFetch.mock.calls.map(([, init]) => (JSON.parse(String(init?.body)) as { params: { name: string } }).params.name)
    expect(called).toEqual(['make_list_files', 'make_read_file'])
    expect(rec.last()?.prompt).toContain('<make-current-file path="index.html">\n<h1>Hi</h1>\n</make-current-file>')
    expect(rec.last()?.prompt).not.toContain('<make-file path=')
    relayed = false
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'Again' }] })
    await turns.idle()
    expect(rec.last()).toMatchObject({ textOnly: true, executionDisabled: true })
    expect(rec.last()).not.toHaveProperty('makeMcpUrl', expect.anything())
  } finally { await db.close() }
})

it('a text-only model API stand keeps the Make text protocol even when the provider relays tools', async () => {
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U, 'Make', 'make', null, 'make')
    const rec = recorder()
    const makeToolFetch = vi.fn<typeof fetch>(async () => Response.json({ result: { content: [{ type: 'text', text: 'index.html (10 байт)' }] } }))
    const turns = createTurnManager({ db, claude: rec.client, chatModelApi: true, chatTextOnly: true, modelApiTools: () => true,
      makeMcpBaseUrl: 'http://stand/make?token=test', makeToolFetch })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'Hello' }] })
    await turns.idle()
    expect(rec.last()).toMatchObject({ textOnly: true })
    expect(rec.last()).not.toHaveProperty('makeMcpUrl', expect.anything())
    expect(rec.last()).not.toHaveProperty('toolOnly', true)
    // The project files travel as text: without that the model has neither tools nor files.
    expect(makeToolFetch).toHaveBeenCalled()
  } finally { await db.close() }
})

it('a cold-start prompt with history ends with the current message', async () => {
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U, 'Workspace')
    await db.chat.setConversationAssistantMode(U, conv.id, 'workspace')
    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client })
    // One message: nothing to tell apart, the prompt is not repeated.
    const first = await db.chat.addMessage(U, conv.id, 'u1', 'Выпусти Core', '10:00')
    await turns.start({ userId: U, conversationId: conv.id, messageId: first.id, segments: [{ speakerId: 1, text: first.text }] })
    await turns.idle()
    expect(rec.last()?.prompt).not.toContain(CURRENT_MESSAGE_TAIL)
    // A stateless engine gets the history again: the rules follow it, the current message closes the prompt.
    await db.chat.setClaudeSession(U, conv.id, null)
    const second = await db.chat.addMessage(U, conv.id, 'u1', 'Обнови стенды на m2', '10:05')
    await turns.start({ userId: U, conversationId: conv.id, messageId: second.id, segments: [{ speakerId: 1, text: second.text }] })
    await turns.idle()
    const prompt = rec.last()?.prompt ?? ''
    expect(prompt).toContain('Пользователь: Выпусти Core')
    expect(prompt.endsWith(`${CURRENT_MESSAGE_TAIL}\nОбнови стенды на m2`)).toBe(true)
    expect(currentMessageTail('Обнови', 'Стенды')).toContain('выбран сценарий «Стенды»')
    expect(currentMessageTail('x'.repeat(5000))).toBe('')
  } finally { await db.close() }
})

it('a first message is repeated after long rules', async () => {
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U, 'Workspace')
    await db.chat.setConversationAssistantMode(U, conv.id, 'workspace')
    const settings = await db.settings.getSettings(U)
    await db.settings.saveSettings(U, { ...settings, chatInstructions: settings.chatInstructions.map((item) =>
      item.id === 'questions' ? { ...item, enabled: true, text: 'Rule. '.repeat(2_000) } : item) })
    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client })
    const first = await db.chat.addMessage(U, conv.id, 'u1', 'Выпусти Core', '10:00')
    await turns.start({ userId: U, conversationId: conv.id, messageId: first.id, segments: [{ speakerId: 1, text: first.text }] })
    await turns.idle()
    expect(rec.last()?.prompt.endsWith(`${CURRENT_MESSAGE_TAIL}\nВыпусти Core`)).toBe(true)
  } finally { await db.close() }
})

it('a workspace prompt opens with the mark of the user message', async () => {
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U, 'Workspace')
    await db.chat.setConversationAssistantMode(U, conv.id, 'workspace')
    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client })
    const message = await db.chat.addMessage(U, conv.id, 'u1', 'Запомни решение: тесты по расписанию не запускать', '10:00')
    await turns.start({ userId: U, conversationId: conv.id, messageId: message.id, segments: [{ speakerId: 1, text: message.text }] })
    await turns.idle()
    // The statement must not read as one more rule of the instructions that follow it.
    const prompt = rec.last()?.prompt ?? ''
    expect(prompt.startsWith(USER_MESSAGE_MARK + '\n\n')).toBe(true)
    // Claude CLI receives the prompt as an argument: a leading dash is parsed as an option.
    expect(prompt.startsWith('-')).toBe(false)
    expect(prompt.indexOf('Запомни решение')).toBeGreaterThan(0)
    expect(prompt.indexOf('Запомни решение')).toBeLessThan(USER_MESSAGE_MARK.length + 200)
    expect(rec.last()?.systemPrompt).toBeUndefined()
  } finally { await db.close() }
})

it.each([true, undefined] as const)('a text-only Claude turn rebuilds history without resuming (thin=%s)', async thin => {
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U, 'Chat')
    await db.chat.setClaudeSession(U, conv.id, 'claude:d2a85602-62e1-4348-838c-47e78d74f229')
    await db.chat.addMessage(U, conv.id, 'u1', 'Remember 61', '10:00')
    await db.chat.addMessage(U, conv.id, 'ai', 'Accepted', '10:00')
    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client, chatModelApi: true })
    const question = await db.chat.addMessage(U, conv.id, 'u1', 'Which number?', '10:01')
    await turns.start({ userId: U, conversationId: conv.id, messageId: question.id, thin, segments: [{ speakerId: 1, text: question.text }] })
    await turns.idle()
    expect(rec.last()).toMatchObject({ textOnly: true })
    expect(rec.last()?.sessionId ?? null).toBeNull()
    expect(rec.last()?.systemPromptMode).toBe(thin ? 'replace' : undefined)
    expect(rec.last()?.prompt).toContain('Remember 61')
    expect(rec.last()?.prompt).toContain('Which number?')
    expect(rec.last()?.prompt).not.toContain('```questions')
    expect(rec.last()?.systemPrompt).toContain('```questions')
    expect(rec.last()?.systemPrompt).not.toContain('Remember 61')
    expect(rec.last()?.systemPrompt).not.toContain('Which number?')
    // Without tools the model is told so, otherwise it answers with made-up tool calls.
    expect(rec.last()?.systemPrompt).toContain(TOOL_FREE_TURN_HINT)
  } finally { await db.close() }
})

it('model API stands carry Make files as text: project files go into the prompt and answer blocks are written', async () => {
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U, 'Site', 'make', null, 'make')
    const calls: { url: string; name: string; args: Record<string, unknown> }[] = []
    const makeToolFetch = (async (url: string, init: RequestInit) => {
      const { params } = JSON.parse(String(init.body)) as { params: { name: string; arguments: Record<string, unknown> } }
      calls.push({ url, name: params.name, args: params.arguments })
      const text = params.name === 'make_list_files' ? 'index.html (12 байт)' : params.name === 'make_read_file' ? '<h1>Old</h1>' : 'Записано файлов: 1. Файлов в проекте: 1.'
      return Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }] } })
    }) as typeof fetch
    const reply = 'Готово.\n<make-file path="index.html">\n<h1>New</h1>\n</make-file>'
    let request: LlmRequest | undefined
    const claude: LlmClient = { send(req, h) { request = req; void h.onDelta(reply); void h.onDone(reply); return { cancel: () => {} } } }
    const turns = createTurnManager({ db, claude, chatModelApi: true, makeMcpBaseUrl: 'http://stand/mcp/make?k=test', makeToolFetch })
    const tokens: string[] = []
    const done = new Promise<void>(resolve => turns.subscribe(message => {
      if (message.t === 'claude.token') tokens.push(message.delta)
      if (message.t === 'claude.done') resolve()
    }))
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'Сделай заголовок' }] })
    await done
    expect(request).toMatchObject({ textOnly: true, executionDisabled: true })
    expect(request).not.toHaveProperty('makeMcpUrl', expect.anything())
    expect(request!.systemPrompt).toContain('<make-file path="css/app.css">')
    expect(request!.systemPrompt).not.toContain('<h1>Old</h1>')
    expect(request!.systemPrompt).not.toContain(TOOL_FREE_TURN_HINT)
    expect(request!.prompt).toContain('<make-current-file path="index.html">\n<h1>Old</h1>\n</make-current-file>')
    expect(tokens.join('')).toBe('Готово.\n\n📄 index.html…\n')
    const write = calls.at(-1)!
    expect(write).toMatchObject({ name: 'make_apply_changes', args: { files: [{ path: 'index.html', content: '<h1>New</h1>' }] } })
    expect(write.url).toContain(`&conv=${conv.id}&turn=`)
    expect(write.url).toContain('&note=' + encodeURIComponent('Сделай заголовок'))
    expect((await db.chat.listMessages(U, conv.id)).at(-1)!.text).toBe('Готово.\n\nФайлы проекта обновлены: `index.html`.')
  } finally { await db.close() }
})

it('refuses a client message id that is not stored in the conversation, before the model or the queue', async () => {
  const db = await freshDb()
  try {
    const conversation = await db.chat.createConversation(U, 'Chat')
    const other = await db.chat.createConversation(U, 'Other')
    const foreign = await db.chat.addMessage(U, other.id, 'u0', 'Elsewhere', '10:00')
    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client })
    const errors: string[] = []
    turns.subscribe(message => { if (message.t === 'claude.error') errors.push(message.message) })
    for (const messageId of [randomUUID(), foreign.id]) {
      await turns.start({ userId: U, conversationId: conversation.id, messageId, segments: [{ speakerId: 1, text: 'Hi' }] })
    }
    await turns.idle()
    expect(rec.last()).toBeNull()
    expect(errors).toEqual(['message_not_found', 'message_not_found'])
    expect(await db.chat.listQueuedTurns(U, conversation.id)).toEqual([])
  } finally { await db.close() }
})

it('denies a disabled application on fresh turn admission despite tenant entitlement', async () => {
  const db = await freshDb()
  try {
    const conversation = await db.chat.createConversation(U, 'Make', 'make', null, 'make')
    expect((await db.identity.getAccountAccess(U))?.capabilities).toContain('make.use')
    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client,
      deployment: { coreId: 'test-core', applications: parseApplications('chat') },
    })
    await turns.start({ userId: U, conversationId: conversation.id, segments: [{ speakerId: 1, text: 'Build a page' }] })
    await turns.idle()
    expect(rec.last()).toBeNull()
  } finally { await db.close() }
})

it('persists token-only text as a distinct message before execution without REST write access', async () => {
  const { ChatDelegation } = await import('./auth/delegation.js')
  const db = await freshDb()
  try {
    const conversation = await db.chat.createConversation(U, 'External application')
    const tenantId = (await db.identity.getAccountAccess(U))!.tenant.id
    const application = await db.identity.createApplication(U, tenantId, 'Synthetic')
    const issued = (await db.identity.issueApplicationGrant(U, tenantId, application.id, {
      audience: 'core', expiresAt: Date.now() + 60_000,
      permissions: [{ resource: { tenantId, type: 'conversation', id: conversation.id }, scopes: ['read', 'execute'] }]
    }))!
    const delegation = new ChatDelegation({ introspect: async ({ token, audience }) => {
      const principal = await db.identity.introspectApplicationGrant(token, audience)
      return principal ? { version: 1, active: true, principal } : { version: 1, active: false }
    } }, db)
    const reference = await delegation.bind(issued.token, U, tenantId)
    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client, delegation,
      accounting: { wrap: (client: LlmClient) => client } as unknown as ChatAccounting })
    for (const text of ['First delegated message', 'Second delegated message']) {
      await turns.start({ userId: U, conversationId: conversation.id, delegation: reference,
        segments: [{ speakerId: 1, text }] })
      await turns.idle()
    }
    const messages = (await db.chat.listMessages(U, conversation.id)).filter(message => message.role !== 'ai')
    expect(messages.map(message => message.text)).toEqual(['First delegated message', 'Second delegated message'])
    expect(new Set(messages.map(message => message.id)).size).toBe(2)
    expect(JSON.stringify(messages)).not.toContain(issued.token)
  } finally { await db.close() }
})

it('rejects a queued delegated turn after its grant is revoked, before model or billing admission', async () => {
  const { ChatDelegation } = await import('./auth/delegation.js')
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U, 'Delegated')
    const tenantId = (await db.chat.getConversation(U, conv.id))!.tenantId!
    let active = true
    const delegation = new ChatDelegation({ introspect: async () => active ? { version: 1, active: true, principal: {
      kind: 'delegated', userId: U, tenantId, applicationId: 'assistant', grantId: 'grant', audience: 'core',
      issuedAt: 0, expiresAt: Date.now() + 60_000,
      permissions: [{ resource: { tenantId, type: 'conversation', id: conv.id }, scopes: ['read', 'execute'] }]
    } } : { version: 1, active: false } }, db)
    const reference = await delegation.bind(fixtureCredential1, U, tenantId)
    const message = await db.chat.addMessage(U, conv.id, 'u0', 'Run', '10:00')
    const payload = { segments: [{ speakerId: 1, text: 'Run' }], delegation: reference }
    await db.chat.enqueueTurn(U, conv.id, message.id, payload)
    const queued = await db.chat.takeQueuedTurn(U, conv.id)
    expect(queued?.payload.delegation).toEqual(reference)
    active = false
    const rec = recorder()
    const wrap = vi.fn((client: LlmClient) => client)
    const turns = createTurnManager({ db, claude: rec.client, delegation, accounting: { wrap } as unknown as ChatAccounting })
    await turns.start({ userId: U, conversationId: conv.id, messageId: message.id, ...queued!.payload })
    expect(rec.last()).toBeNull()
    expect(wrap).not.toHaveBeenCalled()
    await turns.idle()
    expect(await db.chat.listQueuedTurns(U, conv.id)).toEqual([
      expect.objectContaining({ messageId: message.id, status: 'failed' })
    ])
    expect(await db.chat.isTurnQueuePaused(U, conv.id)).toBe(true)
  } finally { await db.close() }
})

it('resumes a scoped token-only queue with delegated billing and refuses the same reference after restart', async () => {
  const { ChatDelegation } = await import('./auth/delegation.js')
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U, 'Delegated paid queue')
    const tenantId = (await db.chat.getConversation(U, conv.id))!.tenantId!
    const introspect = async () => ({ version: 1 as const, active: true as const, principal: {
      kind: 'delegated' as const, userId: U, tenantId, applicationId: 'assistant', grantId: 'grant', audience: 'core',
      issuedAt: 0, expiresAt: Date.now()+60_000,
      permissions: [{ resource: { tenantId, type: 'conversation' as const, id: conv.id }, scopes: ['read', 'execute'] as ('read' | 'execute')[] }]
    } })
    const delegation = new ChatDelegation({ introspect }, db)
    const reference = await delegation.bind(fixtureCredential1, U, tenantId)
    const message = await db.chat.addMessage(U, conv.id, 'u0', 'Run', '10:00')
    await db.chat.enqueueTurn(U, conv.id, message.id, { segments: [{ speakerId: 1, text: 'Run' }], delegation: reference })
    const queued = (await db.chat.takeQueuedTurn(U, conv.id))!
    const rec = recorder()
    const wrap = vi.fn((client: LlmClient, turn: import('./billing/chatAccounting.js').AccountingTurn) => {
      expect(turn.session).toBeUndefined()
      expect(turn.application?.originApplicationId).toBe('assistant')
      expect(turn.delegatedAuthorization).toBeTypeOf('function')
      return client
    })
    const turns = createTurnManager({ db, claude: rec.client, delegation, accounting: { wrap } as unknown as ChatAccounting })
    await turns.start({ userId: U, conversationId: conv.id, messageId: message.id, ...queued.payload })
    await turns.idle()
    expect(wrap).toHaveBeenCalledOnce()
    expect(rec.last()).toMatchObject({ textOnly: true, application: { originApplicationId: 'assistant' } })
    const admission = await wrap.mock.calls[0]![1].delegatedAuthorization!()
    expect(admission.principal).toMatchObject({ tenantId, delegationId: 'grant' })
    expect(admission.authorization).toBe('Bearer '+fixtureCredential1)
    const restarted = createTurnManager({ db, claude: rec.client, delegation: new ChatDelegation({ introspect }, db),
      accounting: { wrap } as unknown as ChatAccounting })
    await restarted.start({ userId: U, conversationId: conv.id, messageId: message.id, ...queued.payload })
    await restarted.idle()
    expect(wrap).toHaveBeenCalledOnce()
  } finally { await db.close() }
})

it('never runs a standalone application through the unmetered legacy fallback', async () => {
  const { ChatDelegation } = await import('./auth/delegation.js')
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U, 'Delegated')
    const tenantId = (await db.chat.getConversation(U, conv.id))!.tenantId!
    const delegation = new ChatDelegation({ introspect: async () => ({ version: 1, active: true, principal: {
      kind: 'delegated', userId: U, tenantId, applicationId: 'assistant', grantId: 'grant', audience: 'core',
      issuedAt: 0, expiresAt: Date.now() + 60_000,
      permissions: [{ resource: { tenantId, type: 'conversation', id: conv.id }, scopes: ['read', 'execute'] }]
    } }) }, db)
    const reference = await delegation.bind(fixtureCredential1, U, tenantId)
    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client, delegation })
    await turns.start({ userId: U, conversationId: conv.id, delegation: reference,
      segments: [{ speakerId: 1, text: 'Run' }] })
    await turns.idle()
    expect(rec.last()).toBeNull()
  } finally { await db.close() }
})

/** Мок движка: запоминает запрос и сразу завершает ход. */
function recorder(): { client: LlmClient; last: () => LlmRequest | null } {
  let last: LlmRequest | null = null
  return {
    client: {
      send(req, h) {
        last = req
        void h.onDone('ок')
        return { cancel: () => {} }
      }
    },
    last: () => last
  }
}

/** БД с пользователем-владельцем: телеметрия БЗ пишется на его чаты. */
async function freshDb(): Promise<VoiceChatDb> {
  const db = new VoiceChatDb(':memory:')
  await db.identity.createUser(U, '', 'admin')
  return db
}

/** Реестр «машина всегда онлайн» — чтобы ход пошёл по удалённой ветке. */
const onlineAgents = {
  isOnline: () => true,
  nameOf: () => 'Ноутбук',
  policyOf: () => DEFAULT_AGENT_POLICY
}

it('saves the first AI title separately and respects a concurrent rename', async () => {
  const db = await freshDb()
  try {
    const chat = await db.chat.createConversation(U)
    await db.chat.setConversationExecTarget(U, chat.id, undefined, undefined, undefined, 'claude', 'sonnet')
    await db.chat.addMessage(U, chat.id, 'u1', 'привет', '10:00')
    let instruction = ''
    await runTurn({ send(req, h) {
      instruction = [req.systemPrompt, req.prompt].join(' ')
      void h.onDelta('<chat-ti')
      void h.onDelta('tle>Знакомство с помощником</chat-title>\nПривет!')
      void h.onDone('')
      return { cancel: () => {} }
    } }, db, chat.id)
    expect(instruction).toContain('<chat-title>')
    expect((await db.chat.getConversation(U, chat.id))?.title).toBe('Знакомство с помощником')
    expect((await db.chat.listMessages(U, chat.id)).at(-1)?.text).toBe('Привет!')
    await db.chat.renameConversation(U, chat.id, 'Моё название')
    expect(await db.chat.setInitialChatTitle(U, chat.id, chat.title, 'Запоздалая тема')).toBeNull()
    expect((await db.chat.getConversation(U, chat.id))?.title).toBe('Моё название')
  } finally { await db.close() }
})

async function runTurn(client: LlmClient, db: VoiceChatDb, conversationId: string): Promise<void> {
  const turns = createTurnManager({
    db,
    claude: client,
    agents: onlineAgents,
    mcpBaseUrl: 'http://127.0.0.1:8787/mcp/remote-bash?k=secret'
  })
  await new Promise<void>(async (resolve) => {
    const off = turns.subscribe((m) => {
      if (m.t === 'claude.done' || m.t === 'claude.error') {
        off()
        resolve()
      }
    })
    await turns.start({ userId: U, conversationId, segments: [{ speakerId: 1, text: 'привет' }] })
  })
}

// @testCase TC-INT-01
it('applies saved model, reasoning effort and deep thinking to the next turn', async () => {
  const db = await freshDb()
  try {
    const conversation = await db.chat.createConversation(U, 'Reasoning')
    await db.chat.setConversationExecTarget(U, conversation.id, undefined, undefined, undefined, 'claude', 'sonnet', undefined, undefined, 'xhigh', true)
    const rec = recorder()
    await runTurn(rec.client, db, conversation.id)
    expect(rec.last()).toMatchObject({ model: 'claude-sonnet-5-6', reasoningEffort: 'xhigh', deepThinking: true })
  } finally { await db.close() }
})

it.each([
  ['Chat', undefined, 'chat', 'chat'],
  ['Make', 'make', 'make', 'make'],
  ['Images', 'images', 'images', 'image-studio'],
  ['Web Reader', 'web-recorder', 'web-reader', 'web-reader'],
  ['Playwright Reader', 'playwright-reader', 'playwright-reader', 'playwright-reader'],
  ['Console', 'console-reader', 'console', 'machines']
] as const)('attributes %s model execution to %s', async (title, assistantKind, scope, originModuleId) => {
  const db = await freshDb()
  const conversation = await db.chat.createConversation(U, title, assistantKind, null, scope)
  const rec = recorder()
  const wrap = vi.fn((client: LlmClient) => client)
  const turns = createTurnManager({ db, claude: rec.client, accounting: { wrap } as unknown as ChatAccounting })
  await new Promise<void>((resolve) => {
    const off = turns.subscribe(message => {
      if (message.t === 'claude.done' || message.t === 'claude.error') { off(); resolve() }
    })
    void turns.start({ userId: U, conversationId: conversation.id, segments: [{ speakerId: 1, text: 'Run' }] })
  })
  expect(wrap).toHaveBeenCalledWith(rec.client, expect.objectContaining({ login: U, originModuleId }))
  await turns.idle()
  db.close()
})

describe('turns: канбан-ассистент', () => {
  it('инъектирует безопасный контекст виджета в обычный LLM-ход, но не в историю', async () => {
    const db = await freshDb()
    const project = await db.projects.createProject(U, { name: 'Board' })
    const conv = (await db.chat.ensureKanbanAssistantConversation(U, project.id))!
    await db.chat.addMessage(U, conv.id, 'u0', 'Что делать?', '10:00')
    const rec = recorder()
    const turns = createTurnManager({ db: await db, claude: rec.client })
    await new Promise<void>((resolve) => {
      const off = turns.subscribe((message) => { if (message.t === 'claude.done') { off(); resolve() } })
      void turns.start({
        userId: U,
        conversationId: conv.id,
        segments: [{ speakerId: 1, text: 'Что делать?' }],
        assistantContext: { version: 1, widget: { kind: 'kanban', instanceId: project.id, title: 'Board' }, project: { id: project.id, name: 'Board', description: '', technologies: [], skills: [], typeChain: project.typeChain }, selection: null, recentActions: [] }
      })
    })
    expect(rec.last()?.prompt).toContain('## Режим канбан-ассистента')
    expect(rec.last()?.prompt).toContain('"kind":"kanban"')
    expect((await db.chat.listMessages(U, conv.id))[0]?.text).toBe('Что делать?')
    await turns.idle()
    db.close()
  })

  it('подключает инструменты канбана и приватному чату ассистента, и обычному чату проекта из его панели', async () => {
    const db = await freshDb()
    const project = await db.projects.createProject(U, { name: 'Board' })
    const contexts: Array<{ conversationId: string; turnId: string }> = []
    const context = { version: 1 as const, widget: { kind: 'kanban', instanceId: project.id, title: 'Board' }, project: null, selection: null, recentActions: [] }
    const run = async (conversationId: string): Promise<void> => {
      const rec = recorder()
      const turns = createTurnManager({
        db: await db,
        claude: rec.client,
        kanbanMcpBaseUrl: 'http://127.0.0.1:8787/mcp/kanban?k=secret',
        widgetContexts: { remember: (id, turnId) => { contexts.push({ conversationId: id, turnId }) } }
      })
      await new Promise<void>((resolve) => {
        const off = turns.subscribe((message) => { if (message.t === 'claude.done') { off(); resolve() } })
        void turns.start({ userId: U, conversationId, segments: [{ speakerId: 1, text: 'Что на доске?' }], assistantContext: context })
      })
      expect(rec.last()?.kanbanMcpUrl).toContain(`conv=${conversationId}`)
    }

    const assistantChat = (await db.chat.ensureKanbanAssistantConversation(U, project.id))!
    await run(assistantChat.id)

    // Обычный чат проекта, выбранный в селекторе панели: его признак — сам факт
    // присланного assistantContext, других отличий от чата сайдбара у него нет.
    const projectChat = await db.chat.createConversation(U, 'Обычный чат')
    await db.chat.setConversationProject(U, projectChat.id, project.id)
    await run(projectChat.id)

    expect(contexts.map((entry) => entry.conversationId)).toEqual([assistantChat.id, projectChat.id])
    db.close()
  })

  it('connects the board tools to an operator conversation without the widget snapshot', async () => {
    const db = await freshDb()
    const project = await db.projects.createProject(U, { name: 'Board' })
    const conv = await db.chat.createConversation(U, 'Оператор')
    await db.chat.setConversationProject(U, conv.id, project.id)
    await db.chat.setConversationAssistantMode(U, conv.id, 'operator')
    const rec = recorder()
    const turns = createTurnManager({ db: await db, claude: rec.client, kanbanMcpBaseUrl: 'http://127.0.0.1:8787/mcp/kanban?k=secret' })
    await new Promise<void>((resolve) => {
      const off = turns.subscribe((message) => { if (message.t === 'claude.done') { off(); resolve() } })
      void turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'Что требует внимания на доске?' }] })
    })
    expect(rec.last()?.kanbanMcpUrl).toContain(`conv=${conv.id}`)
    await turns.idle()
    db.close()
  })

  it('канбан-ход без машины: инструменты доски без ro=1, Claude — не в native plan и без встроенных инструментов', async () => {
    const db = await freshDb()
    const project = await db.projects.createProject(U, { name: 'Board' })
    const conv = (await db.chat.ensureKanbanAssistantConversation(U, project.id))!
    const context = { version: 1 as const, widget: { kind: 'kanban', instanceId: project.id, title: 'Board' }, project: null, selection: null, recentActions: [] }
    const rec = recorder()
    const turns = createTurnManager({ db: await db, claude: rec.client, codex: rec.client, kanbanMcpBaseUrl: 'http://127.0.0.1:8787/mcp/kanban?k=secret' })
    const run = async (): Promise<void> => new Promise<void>((resolve) => {
      const off = turns.subscribe((message) => { if (message.t === 'claude.done' || message.t === 'claude.error') { off(); resolve() } })
      void turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'Создай задачу' }], assistantContext: context, execTarget: 'none' })
    })
    await run()
    expect(rec.last()?.kanbanMcpUrl).toContain('conv=')
    expect(rec.last()?.kanbanMcpUrl).not.toContain('ro=1')
    expect(rec.last()?.permissionMode).toBe('default')
    expect(rec.last()?.disallowedTools).toEqual(expect.arrayContaining(['Bash', 'Edit', 'Write', 'Read']))

    // Codex остаётся в plan (read-only sandbox), но доска по-прежнему не read-only.
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: 'codex' })
    await run()
    expect(rec.last()?.permissionMode).toBe('plan')
    expect(rec.last()?.kanbanMcpUrl).not.toContain('ro=1')

    // Явный «План» этого разговора — единственное, что делает доску read-only.
    await db.chat.setConversationExecTarget(U, conv.id, 'none', undefined, undefined, undefined, undefined, 'plan')
    await run()
    expect(rec.last()?.kanbanMcpUrl).toContain('ro=1')
    await turns.idle()
    db.close()
  })

  it('с «Автопилотом» канбан-ассистенту не даётся task-launch, без него — даётся', async () => {
    const db = await freshDb()
    const project = await db.projects.createProject(U, { name: 'Board' })
    const conv = (await db.chat.ensureKanbanAssistantConversation(U, project.id))!
    const context = { version: 1 as const, widget: { kind: 'kanban', instanceId: project.id, title: 'Board' }, project: null, selection: null, recentActions: [] }
    const rec = recorder()
    const turns = createTurnManager({ db: await db, claude: rec.client, kanbanMcpBaseUrl: 'http://127.0.0.1:8787/mcp/kanban?k=secret' })
    const run = async (): Promise<void> => new Promise<void>((resolve) => {
      const off = turns.subscribe((message) => { if (message.t === 'claude.done' || message.t === 'claude.error') { off(); resolve() } })
      void turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'Разрули упавшие карточки' }], assistantContext: context, execTarget: 'none' })
    })
    await run()
    expect(rec.last()?.prompt).not.toContain('task-launch')
    expect(rec.last()?.prompt).toContain('```questions')

    await db.chat.setConversationAutonomy(U, conv.id, 'confirm')
    await run()
    expect(rec.last()?.prompt).toContain('task-launch')
    await turns.idle()
    db.close()
  })

  it('без базы MCP канбан-ход остаётся в режиме предложений', async () => {
    const db = await freshDb()
    const project = await db.projects.createProject(U, { name: 'Board' })
    const conv = (await db.chat.ensureKanbanAssistantConversation(U, project.id))!
    const rec = recorder()
    const turns = createTurnManager({ db: await db, claude: rec.client })
    await new Promise<void>((resolve) => {
      const off = turns.subscribe((message) => { if (message.t === 'claude.done') { off(); resolve() } })
      void turns.start({
        userId: U,
        conversationId: conv.id,
        segments: [{ speakerId: 1, text: 'Что на доске?' }],
        assistantContext: { version: 1, widget: { kind: 'kanban', instanceId: project.id, title: 'Board' }, project: null, selection: null, recentActions: [] }
      })
    })
    expect(rec.last()?.kanbanMcpUrl).toBeUndefined()
    expect(rec.last()?.prompt).toContain('propose.task-update')
    await turns.idle()
    db.close()
  })
})

describe('turns: расход хода Codex', () => {
  /** Codex-like engine: thread.started, then the cumulative thread totals in turn.completed. */
  function codexThread(totals: Array<{ input: number; cached: number; output: number; thread?: string | null }>): { client: LlmClient; sessions: Array<string | null> } {
    let call = 0
    const sessions: Array<string | null> = []
    return {
      sessions,
      client: {
        send(req, h) {
          sessions.push(req.sessionId ?? null)
          const t = totals[Math.min(call++, totals.length - 1)]
          const meta = {
            inputTokens: t.input, cacheReadTokens: t.cached, outputTokens: t.output,
            codexThreadUsage: { inputTokens: t.input, cacheReadTokens: t.cached, outputTokens: t.output, cacheCreationTokens: 0 }
          }
          if (t.thread !== null) void h.onSession(t.thread ?? 'thread-1')
          h.onUsage?.(meta)
          void h.onDone('ок', meta)
          return { cancel: () => {} }
        }
      }
    }
  }

  async function setupCodex() {
    const db = await freshDb()
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: 'codex', codexModel: 'gpt-6-luna' })
    const conv = await db.chat.createConversation(U, 'Codex')
    const engine = codexThread([
      { input: 1_000, cached: 800, output: 10 },
      { input: 2_500, cached: 2_000, output: 30 },
      { input: 3_000, cached: 2_200, output: 40, thread: null }
    ])
    const turns = createTurnManager({ db, claude: engine.client, codex: engine.client })
    const liveUsage: unknown[] = []
    const run = async (): Promise<void> => new Promise<void>((resolve) => {
      const off = turns.subscribe((m) => {
        if (m.t === 'claude.usage') liveUsage.push(m.usage)
        if (m.t === 'claude.done' || m.t === 'claude.error') { off(); resolve() }
      })
      void turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'раз' }] })
    })
    const replies = async () => {
      await turns.idle()
      return (await db.chat.listMessages(U, conv.id)).filter(m => m.role === 'ai')
    }
    return { db, conv, engine, liveUsage, run, replies }
  }

  it('prices a cold start from zero even without thread.started and with larger totals', async () => {
    const { db, conv, engine, run, replies, liveUsage } = await setupCodex()
    await run()
    await run()
    await db.chat.setClaudeSession(U, conv.id, null)
    await run()
    const expected = { inputTokens: 800, cacheReadTokens: 2_200, outputTokens: 40, costUsd: 122 / 1e6 }
    expect(engine.sessions[2]).toBeNull()
    expect((await replies())[2].meta).toMatchObject(expected)
    expect(liveUsage[2]).toMatchObject(expected)
    db.close()
  })

  it('uses the new model rate for the resumed thread delta', async () => {
    const { db, conv, run, replies } = await setupCodex()
    await run()
    await db.llm.upsertModelPrice({
      provider: 'codex', model: 'gpt-6-sol', inputPerMillion: 3, cachedInputPerMillion: 1,
      cacheWritePerMillion: 4, outputPerMillion: 12, effectiveAt: 1, sourceUrl: 'https://example.org'
    })
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), codexModel: 'gpt-6-sol' })
    await run()
    const messages = await replies()
    expect(messages[0].meta).toMatchObject({ model: 'gpt-6-luna', costUsd: 33 / 1e6 })
    expect(messages[1].meta).toMatchObject({
      model: 'gpt-6-sol', inputTokens: 300, cacheReadTokens: 1_200, outputTokens: 20, costUsd: 2340 / 1e6
    })
    const stages = (await db.chat.turnStages(U, conv.id))!.stages
    expect(stages.find(stage => stage.kind === 'model')?.costUsd).toBe(2340 / 1e6)
    expect(stages.reduce((sum, stage) => sum + (stage.costUsd ?? 0), 0)).toBeCloseTo(messages[1].meta!.costUsd!, 10)
    db.close()
  })

  it('turn.completed totals of the thread are stored as the difference from the previous reply', async () => {
    const { db, engine, run, liveUsage, replies: getReplies } = await setupCodex()
    await run()
    await run()
    const replies = await getReplies()
    expect(replies).toHaveLength(2)
    // First turn: input without the cached part; totals kept for the next turn.
    expect(replies[0].meta).toMatchObject({
      inputTokens: 200, cacheReadTokens: 800, outputTokens: 10,
      codexThreadUsage: { sessionId: 'thread-1', inputTokens: 1_000, cacheReadTokens: 800, outputTokens: 10 }
    })
    // Second turn resumed the thread: its spend is the growth of the totals.
    expect(engine.sessions[1]).toBe('thread-1')
    expect(replies[1].meta).toMatchObject({
      inputTokens: 300, cacheReadTokens: 1_200, outputTokens: 20,
      codexThreadUsage: { sessionId: 'thread-1', inputTokens: 2_500, cacheReadTokens: 2_000, outputTokens: 30 }
    })
    // The live counter shows the same per-turn numbers, not the thread totals.
    expect(liveUsage[1]).toMatchObject({ inputTokens: 300, cacheReadTokens: 1_200, outputTokens: 20 })
    db.close()
  })
})

describe('turns: claude.start', () => {
  it('в начале хода сервер сообщает движок, модель и машину', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Чат')
    await db.chat.addMessage(U, conv.id, 'u0', 'привет', '10:00')
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: 'codex', codexModel: 'gpt-6.1-sol' })
    const rec = recorder()
    const turns = createTurnManager({ db: await db, claude: rec.client, codex: rec.client, agents: onlineAgents, mcpBaseUrl: 'http://127.0.0.1:8787/mcp/remote-bash?k=secret' })
    const starts: unknown[] = []
    await new Promise<void>(async (resolve) => {
      const off = turns.subscribe((m) => {
        if (m.t === 'claude.start') starts.push(m)
        if (m.t === 'claude.done' || m.t === 'claude.error') { off(); resolve() }
      })
      await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'привет' }] })
    })
    expect(starts).toEqual([expect.objectContaining({ t: 'claude.start', conversationId: conv.id, provider: 'codex', model: 'gpt-6.1-sol', execTarget: null })])
    await turns.idle()
    expect(turns.active(U)).toEqual([])
    db.close()
  })
})

describe('turns: актуальная main проекта', () => {
  async function projectChat(db: VoiceChatDb) {
    const project = await db.projects.createProject(U, { name: 'P', gitUrl: 'https://example.test/p.git' })
    const agent = await db.machines.createAgent(U, 'Mac')
    await db.machines.linkMachine(U, project.id, agent.id)
    await db.machines.setProjectMachinePath(U, project.id, agent.id, '/srv/project')
    await dbSeed.setProjectDefaultMachine(db, U, project.id, agent.id)
    const conv = await db.chat.createConversation(U, 'Проектный чат')
    await db.chat.setConversationProject(U, conv.id, project.id)
    await db.chat.addMessage(U, conv.id, 'u0', 'проверь код', '10:00')
    return { project, agent, conv }
  }

  it('до LLM подтверждает origin/main и добавляет фактический SHA в промпт', async () => {
    const db = await freshDb()
    const { project, agent, conv } = await projectChat(db)
    const rec = recorder()
    const calls: unknown[] = []
    const turns = createTurnManager({
      db: await db, claude: rec.client, agents: onlineAgents,
      mcpBaseUrl: 'http://127.0.0.1:8787/mcp/remote-bash?k=secret',
      ensureProjectMainCurrent: async (args) => { calls.push(args); return { baseSha: 'a'.repeat(40) } }
    })
    await new Promise<void>((resolve) => {
      const off = turns.subscribe((message) => { if (message.t === 'claude.done' || message.t === 'claude.error') { off(); resolve() } })
      void turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'проверь код' }] })
    })
    expect(calls).toEqual([expect.objectContaining({ projectId: project.id, agentId: agent.id, path: '/srv/project', branch: 'main', gitUrl: 'https://example.test/p.git' })])
    expect(rec.last()?.prompt).toContain(`main @ ${'a'.repeat(40)}`)
    await turns.idle()
    db.close()
  })

  it('чат Git-проекта без привязанной машины не блокируется: preflight пропущен, модель предупреждена', async () => {
    const db = await freshDb()
    // Свежий проект: gitUrl задан, машин к проекту не привязано, ход идёт на
    // машину пользователя по умолчанию.
    const project = await db.projects.createProject(U, { name: 'P', gitUrl: 'https://example.test/p.git' })
    await db.machines.createAgent(U, 'Mac')
    const conv = await db.chat.createConversation(U, 'Проектный чат')
    await db.chat.setConversationProject(U, conv.id, project.id)
    await db.chat.addMessage(U, conv.id, 'u0', 'проверь код', '10:00')
    const rec = recorder()
    const calls: unknown[] = []
    const turns = createTurnManager({
      db: await db, claude: rec.client, agents: onlineAgents,
      mcpBaseUrl: 'http://127.0.0.1:8787/mcp/remote-bash?k=secret',
      ensureProjectMainCurrent: async (args) => { calls.push(args); return { baseSha: 'a'.repeat(40) } }
    })
    const errors: string[] = []
    await new Promise<void>((resolve) => {
      const off = turns.subscribe((message) => {
        if (message.t === 'claude.error') errors.push(message.message)
        if (message.t === 'claude.done' || message.t === 'claude.error') { off(); resolve() }
      })
      void turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'проверь код' }] })
    })
    expect(errors).toEqual([])
    expect(calls).toEqual([])
    expect(rec.last()?.prompt).toContain('не привязана к проекту')
    expect(rec.last()?.prompt).not.toContain('Системный preflight подтвердил')
    await turns.idle()
    db.close()
  })

  it('рассказывает модели про автолечение копии, чтобы исчезнувшие правки не были загадкой', async () => {
    const db = await freshDb()
    const { conv } = await projectChat(db)
    const rec = recorder()
    const turns = createTurnManager({
      db: await db, claude: rec.client, agents: onlineAgents,
      mcpBaseUrl: 'http://127.0.0.1:8787/mcp/remote-bash?k=secret',
      ensureProjectMainCurrent: async () => ({ baseSha: 'b'.repeat(40), autoHealed: 'незакоммиченные изменения (1 зап.: M app.css) спрятаны в stash «vc-autosync-20260904-105025»' })
    })
    await new Promise<void>((resolve) => {
      const off = turns.subscribe((message) => { if (message.t === 'claude.done' || message.t === 'claude.error') { off(); resolve() } })
      void turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'проверь код' }] })
    })
    const prompt = rec.last()?.prompt ?? ''
    expect(prompt).toContain('Системный preflight подтвердил')
    expect(prompt).toContain('vc-autosync-20260904-105025')
    expect(prompt).toContain('Не восстанавливай спрятанное сам')
    await turns.idle()
    db.close()
  })

  it('к отказу по грязной копии прикладывает готовое исправление для кнопки', async () => {
    const db = await freshDb()
    const { conv } = await projectChat(db)
    const rec = recorder()
    const turns = createTurnManager({
      db: await db, claude: rec.client, agents: onlineAgents,
      mcpBaseUrl: 'http://127.0.0.1:8787/mcp/remote-bash?k=secret',
      ensureProjectMainCurrent: async () => { throw new Error('Рабочая копия проекта содержит локальные изменения; синхронизация с origin/main остановлена. Копия: /srv/project. Изменено записей: 2. Первые: M value.txt; ?? scratch.log.') }
    })
    let fix: { label: string; prompt: string; skipProjectSync?: boolean } | undefined
    await new Promise<void>((resolve) => {
      const off = turns.subscribe((message) => {
        if (message.t === 'claude.error') { fix = message.fix; off(); resolve() }
      })
      void turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'проверь код' }] })
    })
    // Пользователю остаётся нажать кнопку: промпт уже собран и помечен как
    // ход-исправление, иначе он упёрся бы в тот же самый отказ.
    expect(fix?.label).toBe('Исправить копию')
    expect(fix?.skipProjectSync).toBe(true)
    expect(fix?.prompt).toContain('/srv/project')
    expect(fix?.prompt).toContain('локальные изменения')
    expect(fix?.prompt).toContain('status --porcelain')
    expect(rec.last()).toBeNull()
    await turns.idle()
    db.close()
  })

  it('ход-исправление пропускает preflight и честно предупреждает модель', async () => {
    const db = await freshDb()
    const { conv } = await projectChat(db)
    const rec = recorder()
    const calls: unknown[] = []
    const turns = createTurnManager({
      db: await db, claude: rec.client, agents: onlineAgents,
      mcpBaseUrl: 'http://127.0.0.1:8787/mcp/remote-bash?k=secret',
      ensureProjectMainCurrent: async (args) => { calls.push(args); return { baseSha: 'a'.repeat(40) } }
    })
    await new Promise<void>((resolve) => {
      const off = turns.subscribe((message) => { if (message.t === 'claude.done' || message.t === 'claude.error') { off(); resolve() } })
      void turns.start({ userId: U, conversationId: conv.id, skipProjectSync: true, segments: [{ speakerId: 1, text: 'почини копию' }] })
    })
    expect(calls).toEqual([])
    expect(rec.last()?.prompt).toContain('preflight общей копии проекта пропущен')
    expect(rec.last()?.prompt).not.toContain('Системный preflight подтвердил')
    await turns.idle()
    db.close()
  })

  it('не запускает LLM, если origin/main нельзя подтвердить', async () => {
    const db = await freshDb()
    const { conv } = await projectChat(db)
    const rec = recorder()
    const turns = createTurnManager({
      db: await db, claude: rec.client, agents: onlineAgents,
      mcpBaseUrl: 'http://127.0.0.1:8787/mcp/remote-bash?k=secret',
      ensureProjectMainCurrent: async () => {
        throw new Error('fatal: refusing to merge unrelated histories\nhttps://user:private@example.org/repo?token=hidden Authorization: Bearer sensitive')
      }
    })
    const errors: string[] = []
    await new Promise<void>((resolve) => {
      const off = turns.subscribe((message) => {
        if (message.t === 'claude.error') { errors.push(message.message, message.fix?.prompt ?? ''); off(); resolve() }
      })
      void turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'проверь код' }] })
    })
    expect(rec.last()).toBeNull()
    expect(errors[0]).toContain('нет общей истории')
    await turns.idle()
    const stages = (await db.chat.turnStages(U, conv.id))!.stages
    expect(stages.find(stage => stage.kind === 'assembly')).toMatchObject({
      status: 'error', errorReason: 'tool_failed', recovery: 'stop', errorMessage: errors[0]
    })
    expect(JSON.stringify([errors, stages])).not.toMatch(/private|example\.org|hidden|sensitive/)
    db.close()
  })
})

describe('turns: инструкции чата', () => {
  it('по умолчанию модель получает подсказку про терминал; выключенная в настройках — нет', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Чат')
    // Подсказки дописываются только к непустому промпту — нужна реплика в истории.
    await db.chat.addMessage(U, conv.id, 'u0', 'открой консоль', '10:00')
    const rec = recorder()
    await runTurn(rec.client, db, conv.id)
    expect(rec.last()?.prompt).toContain('"kind": "console"')
    expect(rec.last()?.prompt).toContain('```questions')

    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), chatInstructions: (await db.settings.getSettings(U)).chatInstructions.map((item) => ['console', 'questions'].includes(item.id) ? { ...item, enabled: false } : item) })
    await runTurn(rec.client, db, conv.id)
    expect(rec.last()?.prompt).not.toContain('"kind": "console"')
    expect(rec.last()?.prompt).not.toContain('```questions')
    // Проводник и картинки не трогали — остаются.
    expect(rec.last()?.prompt).toContain('"kind": "explorer"')
    expect(rec.last()?.prompt).toContain('```image')
    db.close()
  })

  it('у «Консоли с ассистентом» подсказки про tool-блок console нет, проводник остаётся', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Консоль', 'console-reader')
    await db.chat.addMessage(U, conv.id, 'u0', 'открой консоль', '10:00')
    const rec = recorder()
    await runTurn(rec.client, db, conv.id)
    expect(rec.last()?.prompt).not.toContain('"kind": "console"')
    expect(rec.last()?.prompt).toContain('"kind": "explorer"')
    db.close()
  })

  it('у Make нет подсказок task-launch и console — ассистент сразу правит файлы инструментами make_*', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Проект', 'make')
    await db.chat.addMessage(U, conv.id, 'u0', 'сделай лендинг', '10:00')
    const rec = recorder()
    const turns = createTurnManager({ db: await db, claude: rec.client, agents: onlineAgents, mcpBaseUrl: 'http://127.0.0.1:8787/mcp/remote-bash?k=secret', makeMcpBaseUrl: 'http://127.0.0.1:8787/mcp/make?k=secret' })
    await new Promise<void>(async (resolve) => {
      const off = turns.subscribe((m) => { if (m.t === 'claude.done' || m.t === 'claude.error') { off(); resolve() } })
      await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'сделай лендинг' }] })
    })
    expect(rec.last()?.prompt).not.toContain('task-launch')
    expect(rec.last()?.prompt).not.toContain('"kind": "console"')
    expect(rec.last()?.prompt).toContain('```questions')
    expect(rec.last()?.makeMcpUrl).toMatch(/\/mcp\/make\?k=secret&conv=.+&turn=.+/)
    expect(rec.last()?.previewMcpUrl).toBeUndefined()
    await turns.idle()
    db.close()
  })

  it('у студии картинок подключает MCP текущего пользователя и делает его read-only в плане', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Студия', 'images')
    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client, imageStudioMcpBaseUrl: 'http://127.0.0.1:8787/mcp/image-studio?k=secret' })
    const run = async (): Promise<void> => new Promise<void>((resolve) => {
      const off = turns.subscribe((message) => { if (message.t === 'claude.done' || message.t === 'claude.error') { off(); resolve() } })
      void turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'отретушируй лицо' }] })
    })
    await run()
    expect(rec.last()?.imageStudioMcpUrl).toContain(`conv=${conv.id}&user=admin`)
    expect(rec.last()?.imageStudioMcpUrl).not.toContain('ro=1')
    await db.chat.setConversationExecTarget(U, conv.id, 'none', undefined, undefined, undefined, undefined, 'plan')
    await run()
    expect(rec.last()?.imageStudioMcpUrl).toContain('ro=1')
    await turns.idle()
    db.close()
  })

  // @testCase TC-SRV-01
  it('Make у не-admin без машины (Claude): сохраняет development, запрещает встроенные инструменты и не добавляет ro', async () => {
    const db = await freshDb()
    await db.identity.createUser('dev', '', 'developer')
    const conv = await db.chat.createConversation('dev', 'Проект', 'make')
    await db.chat.setConversationExecTarget('dev', conv.id, null, undefined, undefined, undefined, undefined, 'acceptEdits')
    await db.chat.addMessage('dev', conv.id, 'u0', 'поправь кнопку', '10:00')
    const rec = recorder()
    const turns = createTurnManager({ db: await db, claude: rec.client, agents: onlineAgents, mcpBaseUrl: 'http://127.0.0.1:8787/mcp/remote-bash?k=secret', makeMcpBaseUrl: 'http://127.0.0.1:8787/mcp/make?k=secret' })
    await new Promise<void>(async (resolve) => {
      const off = turns.subscribe((m) => { if (m.t === 'claude.done' || m.t === 'claude.error') { off(); resolve() } })
      await turns.start({ userId: 'dev', conversationId: conv.id, segments: [{ speakerId: 1, text: 'поправь кнопку' }] })
    })
    expect(rec.last()?.permissionMode).toBe('acceptEdits')
    expect(rec.last()?.disallowedTools).toEqual(expect.arrayContaining(['Bash', 'Write', 'Edit', 'Read']))
    expect(rec.last()?.makeMcpUrl).not.toContain('ro=1')
    await turns.idle()
    db.close()
  })

  it('Make does not inherit the project default machine', async () => {
    const db = await freshDb() // владелец — admin: раньше именно у него Make получал Bash и файлы
    const project = await db.projects.createProject(U, { name: 'Проект' })
    const agent = await db.machines.createAgent(U, 'Ноутбук')
    await db.machines.linkMachine(U, project.id, agent.id)
    await db.machines.setProjectMachinePath(U, project.id, agent.id, '/repo')
    // A project default does not grant Make access to its working copy.
    await db.machines.setUserProjectDefaultMachine(U, project.id, agent.id)
    const conv = (await db.chat.createConversation(U, 'Витрина', 'make', project.id))!
    await db.chat.addMessage(U, conv.id, 'u0', 'поправь кнопку', '10:00')
    const rec = recorder()
    const turns = createTurnManager({ db: await db, claude: rec.client, agents: onlineAgents, mcpBaseUrl: 'http://127.0.0.1:8787/mcp/remote-bash?k=secret', makeMcpBaseUrl: 'http://127.0.0.1:8787/mcp/make?k=secret' })
    await new Promise<void>(async (resolve) => {
      const off = turns.subscribe((m) => { if (m.t === 'claude.done' || m.t === 'claude.error') { off(); resolve() } })
      await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'поправь кнопку' }] })
    })
    // Общая копия проекта принадлежит git-потоку: доступа к машине у Make нет.
    expect(rec.last()?.remote).toBeUndefined()
    expect(rec.last()?.disallowedTools).toEqual(expect.arrayContaining(['Bash', 'Write', 'Edit', 'Read']))
    // Мастерская при этом работает: make_* остаются подключёнными и не read-only.
    expect(rec.last()?.makeMcpUrl).toContain('/mcp/make?k=secret')
    expect(rec.last()?.makeMcpUrl).not.toContain('ro=1')
    await turns.idle()
    db.close()
  })

  it.each(['claude', 'codex'] as const)('Make exposes attachments and the explicit machine to %s', async provider => {
    const db = await freshDb()
    const agent = await db.machines.createAgent(U, 'Laptop')
    const conv = await db.chat.createConversation(U, 'Make', 'make')
    await db.chat.setConversationExecTarget(U, conv.id, agent.id, '/assets', undefined, provider, null, 'plan')
    const rec = recorder()
    const broker = { register: vi.fn(), unregister: vi.fn() }
    const turns = createTurnManager({ db, claude: rec.client, codex: rec.client, agents: onlineAgents,
      mcpBaseUrl: 'http://localhost/mcp/remote-bash?k=secret', remoteFileTool: broker,
      resolveUpload: () => ({ serverPath: '/runner/private.png', runnerName: 'photo.png', dataBase64: 'aGVsbG8=' }) })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'inspect' }], attachments: ['upload-1'] })
    await turns.idle()
    expect(rec.last()?.toolOnly).toBe(true)
    expect(rec.last()?.remote?.mcpUrl).toContain('&make=1')
    expect(rec.last()?.remote?.mcpUrl).toContain('&agent=' + agent.id)
    expect(rec.last()?.remote?.mcpUrl).toContain('&cwd=%2Fassets')
    expect(new URL(rec.last()!.remote!.mcpUrl).searchParams.getAll('ro')).toEqual(['1'])
    expect(rec.last()?.prompt).toContain('"uploadId":"upload-1"')
    expect(rec.last()?.prompt).toContain('photo.png')
    expect(rec.last()?.prompt).not.toContain('/runner/private.png')
    expect(broker.register).toHaveBeenCalledWith(expect.any(String), [expect.objectContaining({ uploadId: 'upload-1' })], { userId: U, conversationId: conv.id })
    expect(broker.unregister).toHaveBeenCalled()
    await db.close()
  })

  // @testCase TC-SRV-02
  it('Make на Codex сохраняет development и остаётся MCP-only', async () => {
    const db = await freshDb()
    const conv = (await db.chat.createConversation(U, 'Витрина', 'make'))!
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: 'codex' })
    await db.chat.setConversationExecTarget(U, conv.id, null, undefined, undefined, undefined, undefined, 'acceptEdits')
    await db.chat.addMessage(U, conv.id, 'u0', 'поправь кнопку', '10:00')
    const rec = recorder()
    const turns = createTurnManager({ db: await db, claude: rec.client, codex: rec.client, agents: onlineAgents, mcpBaseUrl: 'http://127.0.0.1:8787/mcp/remote-bash?k=secret', makeMcpBaseUrl: 'http://127.0.0.1:8787/mcp/make?k=secret' })
    await new Promise<void>(async (resolve) => {
      const off = turns.subscribe((m) => { if (m.t === 'claude.done' || m.t === 'claude.error') { off(); resolve() } })
      await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'поправь кнопку' }] })
    })
    expect(rec.last()?.permissionMode).toBe('acceptEdits')
    expect(rec.last()?.makeMcpUrl).not.toContain('ro=1')
    expect(rec.last()?.remote).toBeUndefined()
    expect(rec.last()?.disallowedTools).toEqual(expect.arrayContaining(['Bash', 'Write', 'Edit', 'Read', 'WebFetch', 'Task']))
    await turns.idle()
    db.close()
  })

  // @testCase TC-SRV-03
  it.each(['claude', 'codex'] as const)('Make в явном «Плане» через %s получает ro=1 и остаётся MCP-only', async (provider) => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Проект', 'make')
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: provider })
    await db.chat.setConversationExecTarget(U, conv.id, null, undefined, undefined, undefined, undefined, 'plan')
    await db.chat.addMessage(U, conv.id, 'u0', 'почему кнопка красная?', '10:00')
    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client, codex: rec.client, agents: onlineAgents, mcpBaseUrl: 'http://127.0.0.1:8787/mcp/remote-bash?k=secret', makeMcpBaseUrl: 'http://127.0.0.1:8787/mcp/make?k=secret' })
    await new Promise<void>(async (resolve) => {
      const off = turns.subscribe((m) => { if (m.t === 'claude.done' || m.t === 'claude.error') { off(); resolve() } })
      await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'почему кнопка красная?' }] })
    })
    expect(rec.last()?.permissionMode).toBe('plan')
    expect(rec.last()?.prompt).toContain('## Режим вопроса')
    expect(rec.last()?.prompt).not.toContain('## Режим плана')
    expect(rec.last()?.makeMcpUrl).toContain('ro=1')
    expect(rec.last()?.remote).toBeUndefined()
    expect(rec.last()?.disallowedTools).toEqual(expect.arrayContaining(['Bash', 'Write', 'Edit', 'Read', 'WebFetch', 'Task']))
    await turns.idle()
    db.close()
  })

  it.each([false, true])('respects workspace shared mode confirmations (%s) for Make', async confirmations => {
    const db = await freshDb()
    try {
      const { builtinOperatorMode } = await import('@voicechat/shared')
      const mode = { ...builtinOperatorMode(1), id: 'dev', createdBy: U, builtin: false,
        assistantMode: 'workspace' as const, options: { confirmations, requireMachine: false } }
      await db.settings.saveSharedMode(mode, null)
      const conv = await db.chat.createConversation(U, 'Dev', 'make')
      await db.chat.setConversationAssistantMode(U, conv.id, 'workspace', mode.id)
      await db.chat.setConversationExecTarget(U, conv.id, null, undefined, undefined, undefined, undefined, 'acceptEdits')
      const rec = recorder()
      const turns = createTurnManager({ db, claude: rec.client, makeMcpBaseUrl: 'http://localhost/make' })
      await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'Переделай полностью' }] })
      await turns.idle()
      expect(rec.last()?.permissionMode).toBe(confirmations ? 'plan' : 'acceptEdits')
    } finally { await db.close() }
  })

  it('executes a Make form answer even when the question quotes a large request', async () => {
    const db = await freshDb()
    try {
      const { id } = await db.chat.createConversation(U, 'Make', 'make')
      await db.chat.setConversationExecTarget(U, id, null, undefined, undefined, undefined, undefined, 'acceptEdits')
      const question = await db.chat.addMessage(U, id, 'ai', 'Подтверждаете весь план?', '10:00')
      const text = '1. Подтверждаете весь план: переделать весь сайт с нуля? — Да, выполняй полностью 2. Цвет оставить? — Да'
      const answer = await db.chat.addMessage(U, id, 'u1', text, '10:01')
      const rec = recorder()
      const turns = createTurnManager({ db, claude: rec.client, makeMcpBaseUrl: 'http://localhost/make' })
      await turns.start({ userId: U, conversationId: id, messageId: answer.id, answerQuestionId: question.id,
        segments: [{ speakerId: 1, text }] })
      await turns.idle()
      expect(rec.last()?.permissionMode).toBe('acceptEdits')
      expect(rec.last()?.makeMcpUrl).not.toContain('ro=1')
    } finally { await db.close() }
  })

  // @testCase TC-SRV-04
  it.each(['claude', 'codex'] as const)('автоплан большого Make-запроса через %s действует один ход', async (provider) => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Проект', 'make')
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: provider })
    await db.chat.setConversationExecTarget(U, conv.id, null, undefined, undefined, undefined, undefined, 'acceptEdits')
    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client, codex: rec.client, makeMcpBaseUrl: 'http://127.0.0.1:8787/mcp/make?k=secret' })
    const run = async (text: string): Promise<void> => new Promise<void>((resolve) => {
      const off = turns.subscribe((m) => { if (m.t === 'claude.done' || m.t === 'claude.error') { off(); resolve() } })
      void turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text }] })
    })

    await run('сделай полный редизайн проекта')
    expect(rec.last()?.permissionMode).toBe('plan')
    expect(rec.last()?.prompt).toContain('## Режим плана')
    expect(rec.last()?.makeMcpUrl).toContain('ro=1')

    await run('переделай весь сайт с нуля')
    expect(rec.last()?.permissionMode).toBe('acceptEdits')
    expect(rec.last()?.makeMcpUrl).not.toContain('ro=1')
    await run('переделай весь сайт с нуля')
    expect(rec.last()?.permissionMode).toBe('plan')

    await db.chat.addMessage(U, conv.id, 'ai', 'Жду вашего подтверждения.', '10:00')
    await run('Переделай полностью')
    expect(rec.last()?.permissionMode).toBe('acceptEdits')

    await run('Переделай без плана ' + 'а'.repeat(2100))
    expect(rec.last()?.permissionMode).toBe('acceptEdits')
    await run('поправь кнопку')
    expect(rec.last()?.permissionMode).toBe('acceptEdits')
    expect(rec.last()?.prompt).not.toContain('## Режим плана')
    expect(rec.last()?.makeMcpUrl).not.toContain('ro=1')
    expect((await db.chat.getConversation(U, conv.id))?.permissionMode).toBe('acceptEdits')
    await turns.idle()
    db.close()
  })

  // @testCase TC-GATE-01
  // @testCase TC-SRV-05
  it('обычный чат non-admin без машины по-прежнему принудительно работает в plan', async () => {
    const db = await freshDb()
    await db.identity.createUser('dev-no-machine', '', 'developer')
    const conv = await db.chat.createConversation('dev-no-machine', 'Чат')
    await db.chat.setConversationExecTarget('dev-no-machine', conv.id, null, undefined, undefined, undefined, undefined, 'acceptEdits')
    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client })
    await new Promise<void>((resolve) => {
      const off = turns.subscribe((m) => { if (m.t === 'claude.done' || m.t === 'claude.error') { off(); resolve() } })
      void turns.start({ userId: 'dev-no-machine', conversationId: conv.id, segments: [{ speakerId: 1, text: 'поправь файл' }], execTarget: 'none' })
    })
    expect(rec.last()?.permissionMode).toBe('plan')
    await turns.idle()
    db.close()
  })

  it('инструкция, выключенная в инспекторе разговора, не попадает в промпт при включённой настройке', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Чат')
    await db.chat.addMessage(U, conv.id, 'u0', 'открой консоль', '10:00')
    await db.chat.setConversationContextEnabled(U, conv.id, 'instruction-console', false)
    const rec = recorder()
    await runTurn(rec.client, db, conv.id)
    expect(rec.last()?.prompt).not.toContain('"kind": "console"')
    expect(rec.last()?.prompt).toContain('"kind": "explorer"')
    db.close()
  })

  it('tool-блок выключенной консоли вырезается из сохранённого ответа', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Чат')
    await db.chat.addMessage(U, conv.id, 'u0', 'открой консоль', '10:00')
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), chatInstructions: (await db.settings.getSettings(U)).chatInstructions.map((item) => item.id === 'console' ? { ...item, enabled: false } : item) })
    const client: LlmClient = {
      send(_req, h) {
        void h.onDone('Открываю.\n\n```tool\n{"kind":"console"}\n```')
        return { cancel: () => {} }
      }
    }
    await runTurn(client, db, conv.id)
    const last = (await db.chat.listMessages(U, conv.id)).at(-1)
    expect(last?.role).toBe('ai')
    expect(last?.text).toBe('Открываю.')
    db.close()
  })
})

const createTurnManagerIdle = async (turns: ReturnType<typeof createTurnManager>, conversationId: string) => {
  await turns.start({ userId: U, conversationId, segments: [{ speakerId: 1, text: 'Привет' }] })
  await turns.idle()
}
describe('turns: персонализация', () => {
  it('updates the saved name between Codex turns and drops it outside advanced mode', async () => {
    const db = await freshDb()
    try {
      const conv = await db.chat.createConversation(U, 'Чат')
      await db.chat.setConversationAssistantMode(U, conv.id, 'chat')
      const settings = await db.settings.getSettings(U)
      const codex = recorder()
      const turns = createTurnManager({ db, claude: recorder().client, codex: codex.client, chatTextOnly: true, chatModelApi: true })
      for (const [contextMode, preferredName] of [['advanced','Ира'], ['advanced','Оля'], ['normal','Оля']] as const) {
        await db.settings.saveSettings(U, { ...settings, llmProvider: 'codex',
          personalization: { ...settings.personalization, contextMode, preferredName, responseStyle: 'step-by-step' } })
        await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'Как меня зовут?' }] })
        await turns.idle()
        const system = codex.last()?.systemPrompt ?? ''
        expect(system).toContain('Стиль ответа: пошагово')
        expect(system.includes('Обращение к пользователю: Ира.')).toBe(preferredName === 'Ира')
        expect(system.includes('Обращение к пользователю: Оля.')).toBe(contextMode === 'advanced' && preferredName === 'Оля')
        expect(system.includes('На вопрос об имени')).toBe(contextMode === 'advanced')
      }
    } finally { await db.close() }
  })

  it('names the answering model, because earlier answers can belong to another one', async () => {
    expect(modelNameHint('claude', 'qwen-4-35b-a3b-direct')).toContain('модель Qwen 4 35B A3B, её предоставляет Sislexa.')
    expect(modelNameHint('claude', 'claude-sonnet-5-6')).toContain('модель Claude Sonnet 5.6.')
    expect(modelNameHint('codex', 'gpt-6.1-terra')).toContain('модель gpt-6.1-terra.')
    const db = await freshDb()
    try {
      const conv = await db.chat.createConversation(U, 'Чат')
      await db.chat.setConversationAssistantMode(U, conv.id, 'chat')
      await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: 'claude', model: 'qwen-4-35b-a3b-direct' })
      const rec = recorder()
      await createTurnManagerIdle(createTurnManager({ db, claude: rec.client, chatTextOnly: true, chatModelApi: true }), conv.id)
      expect(rec.last()?.systemPrompt).toContain('Сейчас отвечает модель Qwen 4 35B A3B, её предоставляет Sislexa.')
    } finally { await db.close() }
  })

  it('a chat-only installation sends neither tool blocks nor the instructions of a coding CLI', async () => {
    const db = await freshDb()
    try {
      const conv = await db.chat.createConversation(U, 'Чат')
      await db.chat.setConversationAssistantMode(U, conv.id, 'chat')
      const send = async (chatTextOnly: boolean) => {
        const rec = recorder()
        await createTurnManagerIdle(createTurnManager({ db, claude: rec.client, chatTextOnly, chatModelApi: true }), conv.id)
        return rec.last()!
      }
      const small = await send(true), usual = await send(false)
      expect(small.systemPromptMode).toBe('replace')
      expect(usual.systemPromptMode).toBeUndefined()
      expect(small.systemPrompt).toContain('questions')
      expect(small.systemPrompt).not.toContain('explorer')
      expect(usual.systemPrompt).toContain('explorer')
      expect(small.systemPrompt!.length).toBeLessThan(usual.systemPrompt!.length / 1.5)
    } finally { await db.close() }
  })

  it.each([true, false])('Chat sends advanced profile in system instructions only when enabled: %s', async enabled => {
    const db = await freshDb()
    try {
      const conv = await db.chat.createConversation(U, 'Чат')
      await db.chat.setConversationAssistantMode(U, conv.id, 'chat')
      const settings = await db.settings.getSettings(U)
      await db.settings.saveSettings(U, { ...settings, personalization: {
        ...settings.personalization, contextMode: 'advanced', preferredName: 'Николай',
        addressForm: 'informal', examples: 'avoid', responseLanguage: 'ru', birthYear: 1997
      } })
      if (!enabled) await db.chat.setConversationContextEnabled(U, conv.id, 'personalization', false)
      const rec = recorder()
      const turns = createTurnManager({ db, claude: rec.client, chatTextOnly: true, chatModelApi: true })
      const message = await db.chat.addMessage(U, conv.id, 'u1', 'Как меня зовут?', '10:00')
      await turns.start({ userId: U, conversationId: conv.id, messageId: message.id, segments: [{ speakerId: 1, text: 'Как меня зовут?' }] })
      await turns.idle()
      const system = rec.last()?.systemPrompt ?? ''
      expect(rec.last()?.prompt).toContain('Как меня зовут?')
      for (const line of ['Николай', 'Обращайся на «ты»', 'Обходись без примеров', 'Возраст пользователя']) {
        expect(system.includes(line)).toBe(enabled)
      }
      expect(system).not.toContain('1997')
    } finally { db.close() }
  })

  it.each([true, false])('Chat учитывает настройки ответа без данных профиля, включено: %s', async enabled => {
    const db = await freshDb()
    try {
      const conv = await db.chat.createConversation(U, 'Чат')
      await db.chat.setConversationAssistantMode(U, conv.id, 'chat')
      const settings = await db.settings.getSettings(U)
      await db.settings.saveSettings(U, { ...settings, personalization: {
        ...settings.personalization, responseStyle: 'step-by-step', tone: 'business',
        responseLanguage: 'de', preferredName: 'Никита', birthYear: 1990
      } })
      if (!enabled) await db.chat.setConversationContextEnabled(U, conv.id, 'personalization', false)
      const rec = recorder()
      const turns = createTurnManager({ db, claude: rec.client, chatTextOnly: true, chatModelApi: true })
      const message = await db.chat.addMessage(U, conv.id, 'u1', 'Привет', '10:00')
      await turns.start({ userId: U, conversationId: conv.id, messageId: message.id, segments: [{ speakerId: 1, text: 'Привет' }] })
      await turns.idle()
      expect(rec.last()?.prompt).toContain('Привет')
      const system = rec.last()?.systemPrompt ?? ''
      for (const line of ['Стиль ответа: пошагово', 'Тон общения: деловой', 'Обычный язык ответа: de']) {
        expect(system.includes(line)).toBe(enabled)
      }
      expect(system).not.toContain('Никита')
      expect(system).not.toContain('Возраст пользователя')
    } finally { db.close() }
  })

  it('добавляет короткие предпочтения и возраст, но не полную дату рождения', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Чат')
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), personalization: { preferredName: 'Лёша', birthDay: 12, birthMonth: 4, birthYear: 1990, responseLanguage: 'ru', responseStyle: 'brief', tone: 'friendly' } })
    const rec = recorder()
    await runTurn(rec.client, db, conv.id)
    expect(rec.last()?.prompt).toContain('## Персонализация пользователя')
    expect(rec.last()?.prompt).toContain('Обращение к пользователю: Лёша')
    expect(rec.last()?.prompt).toContain('явная просьба в текущем сообщении имеет приоритет')
    expect(rec.last()?.prompt).toContain('Возраст пользователя:')
    expect(rec.last()?.prompt).not.toContain('12.04.1990')
    db.close()
  })

  it('одинаково передаёт персонализацию клиенту Codex', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Чат')
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: 'codex', personalization: { ...(await db.settings.getSettings(U)).personalization, tone: 'business' } })
    const claude = recorder()
    const codex = recorder()
    const turns = createTurnManager({ db: await db, claude: claude.client, codex: codex.client })
    await new Promise<void>((resolve) => {
      const off = turns.subscribe((m) => { if (m.t === 'claude.done') { off(); resolve() } })
      void turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'привет' }] })
    })
    expect(codex.last()?.prompt).toContain('Тон общения: деловой')
    expect(claude.last()).toBeNull()
    await turns.idle()
    db.close()
  })
})

describe('turns: инспектор контекста — выключенное не попадает ассистенту', () => {
  it('выключенная персонализация не идёт в промпт, выключенный MCP-инструмент уходит в disallowedTools', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Чат')
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), personalization: { ...(await db.settings.getSettings(U)).personalization, preferredName: 'Лёша', responseStyle: 'brief', tone: 'friendly', responseLanguage: 'ru' } })
    // По умолчанию персонализация была бы в промпте — выключаем её и один инструмент.
    await db.chat.setConversationContextEnabled(U, conv.id, 'personalization', false)
    await db.chat.setConversationContextEnabled(U, conv.id, 'mcp-remote-bash', false)
    const rec = recorder()
    await runTurn(rec.client, db, conv.id)
    expect(rec.last()?.prompt).not.toContain('## Персонализация пользователя')
    expect(rec.last()?.disallowedTools ?? []).toContain('mcp__remote__bash')
    db.close()
  })

  it('включённая персонализация остаётся в промпте (контроль)', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Чат')
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), personalization: { ...(await db.settings.getSettings(U)).personalization, preferredName: 'Лёша' } })
    const rec = recorder()
    await runTurn(rec.client, db, conv.id)
    expect(rec.last()?.prompt).toContain('## Персонализация пользователя')
    db.close()
  })
})

describe('turns: рабочий каталог разговора принадлежит машине, а не серверу', () => {
  it('серверный settings.workdir уходит исполнителю как желаемый cwd без локальной проверки', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), workdir: '/definitely/missing/workdir' })

    const rec = recorder()
    await runTurn(rec.client, db, conv.id)

    expect(rec.last()?.cwd).toBe('/definitely/missing/workdir')
    db.close()
  })

  // Регрессия: `conversations.workdir` выбирается через проводник МАШИНЫ — это
  // путь на её хосте. Подставленный спавну claude в контейнере, он роняет chdir
  // ещё до запуска CLI («spawn claude EACCES» на /root, ENOENT на чужом пути),
  // то есть ломает вообще любой ход, где каталог задан.
  it('workdir машины не уходит в cwd локального CLI', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    const agent = await db.machines.createAgent(U, 'Ноутбук')
    await db.chat.setConversationExecTarget(U, conv.id, agent.id, '/root/dir-on-machine')

    const rec = recorder()
    await runTurn(rec.client, db, conv.id)

    expect(rec.last()?.remote).toBeDefined() // ход действительно пошёл на машину
    expect(rec.last()?.cwd).toBeUndefined()
    db.close()
  })

  it('каталог машины уходит в MCP-мост — там `cd` делается на агенте', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    const agent = await db.machines.createAgent(U, 'Ноутбук')
    await db.chat.setConversationExecTarget(U, conv.id, agent.id, '/root/dir-on-machine')

    const rec = recorder()
    await runTurn(rec.client, db, conv.id)

    expect(rec.last()?.remote?.mcpUrl).toContain(`cwd=${encodeURIComponent('/root/dir-on-machine')}`)
    expect(rec.last()?.remote?.policySummary).toContain('разрешено: remote:edit и remote:bash. Песочница «только чтение»')
    db.close()
  })

  it('план с машиной запускает CLI вне native plan, а remote-мост — только для чтения', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    const agent = await db.machines.createAgent(U, 'Ноутбук')
    await db.chat.setConversationExecTarget(U, conv.id, agent.id, '/root/dir-on-machine')
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), permissionMode: 'plan' })

    const rec = recorder()
    await runTurn(rec.client, db, conv.id)

    expect(rec.last()?.permissionMode).toBe('default')
    expect(rec.last()?.remote?.policySummary).not.toContain('Песочница')
    expect(rec.last()?.readOnlyRemote).toBe(true)
    expect(rec.last()?.remote?.mcpUrl).toContain('&ro=1')
    db.close()
  })
})

describe('turns: наследование персональной машины чата', () => {
  it('offline default проектного чата заменяет первой доступной online-машиной', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Чат')
    const offline = await db.machines.createAgent(U, 'Offline')
    const fallback = await db.machines.createAgent(U, 'Fallback')
    const project = await db.projects.createProject(U, { name: 'P' })
    await db.machines.linkMachine(U, project.id, offline.id)
    await db.machines.linkMachine(U, project.id, fallback.id)
    await db.chat.setConversationProject(U, conv.id, project.id)
    await db.machines.setUserProjectDefaultMachine(U, project.id, offline.id)
    expect((await db.chat.getConversation(U, conv.id))?.execTarget).toBeNull()

    const rec = recorder()
    const turns = createTurnManager({
      db: await db,
      claude: rec.client,
      agents: {
        isOnline: (id) => id === fallback.id,
        nameOf: (id) => id === fallback.id ? 'Fallback' : 'Offline',
        policyOf: () => DEFAULT_AGENT_POLICY
      },
      mcpBaseUrl: 'http://127.0.0.1/mcp'
    })
    await new Promise<void>((resolve) => {
      const off = turns.subscribe((message) => {
        if (message.t === 'claude.done' || message.t === 'claude.error') { off(); resolve() }
      })
      void turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'привет' }] })
    })

    expect(rec.last()?.remote?.mcpUrl).toContain(`agent=${fallback.id}`)
    expect((await db.chat.getConversation(U, conv.id))?.execTarget).toBeNull()
    await turns.idle()
    db.close()
  })
})

describe('turns: машины проекта в remote MCP', () => {
  it('чат проекта несёт project в mcpUrl и имена других машин для хинта', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Чат')
    const mac = await db.machines.createAgent(U, 'Мак')
    const srv = await db.machines.createAgent(U, 'Сервер')
    const project = await db.projects.createProject(U, { name: 'P' })
    await db.machines.linkMachine(U, project.id, mac.id)
    await db.machines.linkMachine(U, project.id, srv.id)
    await db.machines.setProjectMachinePath(U, project.id, srv.id, '/srv/proj')
    await db.chat.setConversationProject(U, conv.id, project.id)
    await db.chat.setConversationExecTarget(U, conv.id, mac.id, '/Users/dev/proj')

    const rec = recorder()
    await runTurn(rec.client, db, conv.id)

    expect(rec.last()?.remote?.mcpUrl).toContain(`&project=${encodeURIComponent(project.id)}`)
    expect(rec.last()?.remote?.projectMachines).toEqual(['Сервер'])
    db.close()
  })

  it('only an operator conversation of a project names the repository account', async () => {
    const db = await freshDb()
    const mac = await db.machines.createAgent(U, 'Мак')
    const project = await db.projects.createProject(U, { name: 'P', gitUrl: 'https://github.com/sislex/core.git' })
    await db.machines.linkMachine(U, project.id, mac.id)
    const url = async (operator: boolean) => {
      const conv = await db.chat.createConversation(U, 'Чат')
      await db.chat.setConversationProject(U, conv.id, project.id)
      await db.chat.setConversationExecTarget(U, conv.id, mac.id, '/Users/dev/proj')
      if (operator) await db.chat.setConversationAssistantMode(U, conv.id, 'operator')
      const rec = recorder()
      await runTurn(rec.client, db, conv.id)
      return rec.last()?.remote?.mcpUrl
    }
    expect(await url(true)).toContain('&repos=github.com%2Fsislex')
    expect(await url(false)).not.toContain('&repos=')
    db.close()
  })

  it('чат без проекта — прежний mcpUrl без project и списка машин', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Чат')
    const agent = await db.machines.createAgent(U, 'Ноутбук')
    await db.chat.setConversationExecTarget(U, conv.id, agent.id, '/root/dir-on-machine')

    const rec = recorder()
    await runTurn(rec.client, db, conv.id)

    expect(rec.last()?.remote?.mcpUrl).not.toContain('&project=')
    expect(rec.last()?.remote?.projectMachines).toBeUndefined()
    db.close()
  })

  it('единственная машина проекта не включает адресацию: project и список не передаются', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Чат')
    const mac = await db.machines.createAgent(U, 'Мак')
    const project = await db.projects.createProject(U, { name: 'P' })
    await db.machines.linkMachine(U, project.id, mac.id)
    await db.chat.setConversationProject(U, conv.id, project.id)
    await db.chat.setConversationExecTarget(U, conv.id, mac.id, '/Users/dev/proj')

    const rec = recorder()
    await runTurn(rec.client, db, conv.id)

    expect(rec.last()?.remote?.mcpUrl).not.toContain('&project=')
    expect(rec.last()?.remote?.projectMachines).toBeUndefined()
    db.close()
  })
})

describe('turns: VC_MCP_PUBLIC_BASE', () => {
  it('remote mcpUrl и kbMcpUrl строятся от публичной базы, секрет сохраняется', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Чат')
    const agent = await db.machines.createAgent(U, 'Ноутбук')
    await db.chat.setConversationExecTarget(U, conv.id, agent.id, '/root/dir-on-machine')
    await db.chat.setConversationKbContextMode(U, conv.id, 'manual')
    const kb = {
      status: async () => ({
        available: true,
        mode: 'source' as const,
        searchMode: 'lexical' as const,
        version: 'x',
        createdAt: 'now',
        documents: 1,
        chunks: 1,
        staleDocuments: 0
      }),
      topics: async () => [],
      document: async () => null,
      search: async () => [],
      context: async () => ({
        query: 'q',
        confidence: 'high' as const,
        autoInjectAllowed: true,
        sections: [],
        relatedFiles: [],
        relatedDocuments: [],
        staleWarnings: [],
        estimatedTokens: 0
      })
    }

    const config = loadConfig({ PORT: '8787', VC_MCP_PUBLIC_BASE: 'http://voicechat:8787' })
    const rec = recorder()
    const turns = createTurnManager({
      db: await db,
      claude: rec.client,
      kb,
      kbToolEnabled: true,
      agents: onlineAgents,
      mcpBaseUrl: buildPublicMcpUrl(config, REMOTE_BASH_MCP_PATH, 'secret'),
      kbMcpBaseUrl: buildPublicMcpUrl(config, KB_MCP_PATH, 'secret')
    })

    await new Promise<void>(async (resolve) => {
      const off = turns.subscribe((m) => {
        if (m.t === 'claude.done' || m.t === 'claude.error') {
          off()
          resolve()
        }
      })
      await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'привет' }] })
    })

    expect(rec.last()?.remote?.mcpUrl).toContain('http://voicechat:8787/mcp/remote-bash?k=secret')
    expect(rec.last()?.kbMcpUrl).toContain('http://voicechat:8787/mcp/kb?k=secret&turn=')
    await turns.idle()
    db.close()
  })
})

describe('turns: вложения для удалённого исполнителя', () => {
  it('передаёт вложение байтами вместе с исходным serverPath', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    const dir = mkdtempSync(join(tmpdir(), 'vc-attachment-'))
    const file = join(dir, 'report.txt')
    writeFileSync(file, 'attachment-body')

    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client, resolveUpload: () => file })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'прочитай' }], attachments: ['a1'] })

    expect(rec.last()?.prompt).toContain(file)
    expect(rec.last()?.attachments).toEqual([
      {
        serverPath: file,
        runnerName: 'report.txt',
        dataBase64: Buffer.from('attachment-body').toString('base64')
      }
    ])

    rmSync(dir, { recursive: true, force: true })
    // idle() здесь не ждём намеренно: перекладка картинок «зависла» по сценарию теста.
    db.close()
  })

  it('a tool-free turn gets a text attachment inside the prompt and sends no file to the executor', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client, chatTextOnly: true, resolveUpload: (id) => id === 'a1'
      ? { serverPath: 'storage:space/2026-11-18/notes.txt', runnerName: 'notes.txt', dataBase64: Buffer.from('Секретное слово: ромашка').toString('base64'), preserveServerPath: true }
      : { serverPath: 'storage:space/2026-11-18/photo.png', runnerName: 'photo.png', dataBase64: Buffer.from([0x89, 0x50, 0, 1]).toString('base64'), preserveServerPath: true } })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'что в файле?' }], attachments: ['a1', 'a2'] })

    const sent = rec.last()
    expect(sent?.prompt).toContain('<attached-file name="notes.txt">\nСекретное слово: ромашка\n</attached-file>')
    expect(sent?.prompt).toContain('- photo.png (4 Б): изображение')
    expect(sent?.prompt).not.toContain('storage:space')
    expect(sent?.prompt).not.toContain('прочитай их')
    expect(sent?.attachments).toBeUndefined()
    db.close()
  })

  it('a turn with tools does not send attachments that exceed one executor request', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    const rec = recorder()
    const turns = createTurnManager({ db, claude: rec.client, resolveUpload: (id) => id === 'a1'
      ? { serverPath: '/srv/uploads/notes.txt', runnerName: 'notes.txt', dataBase64: Buffer.from('Кодовое слово: клён').toString('base64') }
      : { serverPath: '/srv/uploads/archive.bin', runnerName: 'archive.bin', dataBase64: 'A'.repeat(24 * 1024 * 1024 + 4) } })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'разбери вложения' }], attachments: ['a1', 'a2'] })

    const sent = rec.last()
    expect(sent?.attachments).toBeUndefined()
    expect(sent?.prompt).toContain('<attached-file name="notes.txt">\nКодовое слово: клён\n</attached-file>')
    expect(sent?.prompt).toContain('- archive.bin (18.0 МБ): не передан из-за общего размера вложений')
    expect(sent?.prompt).not.toContain('/srv/uploads/archive.bin')
    db.close()
  })

  it('принимает уже прочитанное с пользовательской машины вложение', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    const remote = {
      serverPath: '/home/user/.voicechat_uploads/photo.png',
      runnerName: 'photo.png',
      dataBase64: Buffer.from('remote-image').toString('base64'),
      preserveServerPath: true
    }
    const agent = await db.machines.createAgent(U, 'Windows test')
    await db.chat.setConversationExecTarget(U, conv.id, agent.id, 'C:\\repos\\task')
    const registered: Array<{ path: string; name: string; dataBase64: string }> = []
    const rec = recorder()
    const turns = createTurnManager({
      db,
      claude: rec.client,
      resolveUpload: async () => remote,
      agents: onlineAgents,
      mcpBaseUrl: 'http://127.0.0.1/mcp?k=test',
      remoteFileTool: { register: (_token, files) => registered.push(...files), unregister: () => {} }
    })

    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'измени фото' }], attachments: ['a1'] })

    expect(rec.last()?.prompt).toContain(remote.serverPath)
    expect(rec.last()?.attachments).toEqual([remote])
    expect(rec.last()?.remote?.mcpUrl).toMatch(/agent=.*&files=/)
    expect(registered).toEqual([{ uploadId: 'a1', path: remote.serverPath, name: remote.runnerName, dataBase64: remote.dataBase64 }])
    await turns.idle()
    db.close()
  })
})

describe('turns: движок и модель разговора приоритетнее общих настроек', () => {
  function managers(db: VoiceChatDb) {
    const claude = recorder()
    const codex = recorder()
    const turns = createTurnManager({ db, claude: claude.client, codex: codex.client })
    const run = (conversationId: string): Promise<void> =>
      new Promise(async (resolve) => {
        const off = turns.subscribe((m) => {
          if (m.t === 'claude.done' || m.t === 'claude.error') {
            off()
            resolve()
          }
        })
        await turns.start({ userId: U, conversationId, segments: [{ speakerId: 1, text: 'привет' }] })
      })
    return { claude, codex, run }
  }

  it('разговор с llmProvider=codex идёт в codex со своей моделью при общих настройках claude', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    await db.chat.setConversationExecTarget(U, conv.id, null, undefined, undefined, 'codex', 'gpt-6.2-astra')

    const { claude, codex, run } = managers(db)
    await run(conv.id)

    expect(claude.last()).toBeNull()
    expect(codex.last()?.model).toBe('gpt-6.2-astra')
    db.close()
  })

  it('модель claude разговора переопределяет модель из настроек', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    await db.chat.setConversationExecTarget(U, conv.id, null, undefined, undefined, 'claude', 'haiku')

    const { claude, run } = managers(db)
    await run(conv.id)

    expect(claude.last()?.model).toBe('claude-haiku-5-5')
    db.close()
  })

  // @testCase TC-INT-01
  it('snapshots persisted model, reasoning effort and deep thinking into the next runner request', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    await db.chat.setConversationExecTarget(U, conv.id, null, undefined, undefined, 'codex', 'gpt-6.1-sol', undefined, undefined, 'high', true)

    const { codex, run } = managers(db)
    await run(conv.id)

    expect(codex.last()).toMatchObject({ model: 'gpt-6.1-sol', reasoningEffort: 'high', deepThinking: true })
    await db.close()
  })

  it('без переопределения действуют общие настройки (модель из settings)', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')

    const { claude, codex, run } = managers(db)
    await run(conv.id)

    expect(codex.last()).toBeNull()
    expect(claude.last()?.model).toBe('claude-sonnet-5-6')
    db.close()
  })
})

describe('turns: остановка сервера (flushInterrupted)', () => {
  /** Мок «зависшего» хода: стримит активность и начало ответа, done не зовёт. */
  function hanging(): { client: LlmClient; cancelled: () => boolean } {
    let cancelled = false
    return {
      client: {
        send(_req, h) {
          h.onActivity?.({ kind: 'tool_use', summary: 'Bash: ls', raw: '{}' })
          void h.onDelta('Начало отве')
          return {
            cancel: () => {
              cancelled = true
            }
          }
        }
      },
      cancelled: () => cancelled
    }
  }

  it('excludes laboratory turns from deployment waits', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Lab')
    const sandbox = await LabEffects.create(conv.id, false, false)
    const turns = createTurnManager({ db, claude: hanging().client })
    await db.chat.setConversationExecTarget(U, conv.id, null, null, [], 'claude', 'claude-sonnet-5-6')
    try {
      await turns.start({ userId: U, conversationId: conv.id, labRun: true, segments: [{ speakerId: 1, text: 'test' }] })
      expect(turns.active(U)).toHaveLength(1)
      expect(turns.countUserTurns('another-operator')).toBe(0)
    } finally {
      await turns.flushInterrupted()
      await sandbox.close(0, async () => {})
      await db.close()
    }
  })

  it('частичный текст сохраняется в БД с пометкой interrupted и активностью', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    const { client, cancelled } = hanging()
    const turns = createTurnManager({ db, claude: client })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'привет' }] })

    // Снапшот активного хода отдаёт активность — счётчик действий переживает reconnect.
    expect(turns.active(U)[0]?.activity).toHaveLength(1)
    expect(turns.countUserTurns(U)).toBe(0)
    expect(turns.countUserTurns('another-operator')).toBe(1)

    await turns.flushInterrupted()
    expect(cancelled()).toBe(true)
    expect(turns.active(U)).toHaveLength(0)
    const ai = (await db.chat.listMessages(U, conv.id)).find((m) => m.role === 'ai')
    expect(ai?.text).toBe('Начало отве')
    expect(ai?.meta?.interrupted).toBe(true)
    expect((await db.chat.messageServiceData(U, conv.id, ai!.id))?.activity).toHaveLength(1)
    await turns.idle()
    db.close()
  })

  it('ход без набранного текста оставляет пометку о перезапуске', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    const client: LlmClient = { send: () => ({ cancel: () => {} }) }
    const turns = createTurnManager({ db, claude: client })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'привет' }] })
    await turns.flushInterrupted()
    const ai = (await db.chat.listMessages(U, conv.id)).find((m) => m.role === 'ai')
    expect(ai?.text).toBe(INTERRUPTED_BY_RESTART)
    expect(ai?.meta?.interrupted).toBe(true)
    await turns.idle()
    db.close()
  })

  it('завершённый ход сохраняется при остановке сервера, пока перекладка картинок в полёте', async () => {
    // Регрессия: модель ЗАВЕРШИЛА ответ (onDone), но запись в БД идёт после
    // перекладки картинок на машину — сетевого шага. В этом окне ход уже убран
    // из активных, поэтому прежде flushInterrupted его не находил и последнее
    // сообщение пропадало насовсем при пересборке контейнера.
    const dir = mkdtempSync(join(tmpdir(), 'vc-relocate-'))
    const imgPath = join(dir, 'pic.png')
    writeFileSync(imgPath, Buffer.from('89504e470d0a1a0a', 'hex')) // PNG-заголовок
    const answer = `Готово.\n\n${imageBlock({ path: imgPath })}`

    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    const agent = await db.machines.createAgent(U, 'Ноутбук')
    await db.chat.setConversationExecTarget(U, conv.id, agent.id)

    // Движок сразу отдаёт готовый ответ с картинкой.
    const client: LlmClient = {
      send: (_r, h) => {
        void h.onDone(answer)
        return { cancel: () => {} }
      }
    }
    const turns = createTurnManager({
      db,
      claude: client,
      agents: {
        ...onlineAgents,
        fsList: () => new Promise(() => {}), // машина «зависла» — перекладка не завершается
        fsMkdir: async () => ({}),
        fsWrite: async () => ({})
      },
      readServerFile: async (_userId, path) => path.startsWith(dir) ? { name: 'pic.png', dataBase64: readFileSync(path).toString('base64') } : null,
      mcpBaseUrl: 'http://127.0.0.1:8787/mcp/remote-bash?k=secret'
    })

    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'нарисуй' }] })

    // Reconnect must still see the turn while image persistence is blocked.
    expect(turns.active(U)).toEqual([{ conversationId: conv.id, partial: '' }])
    expect((await db.chat.listMessages(U, conv.id)).some((m) => m.role === 'ai')).toBe(false)

    // Остановка сервера: аварийно сохраняем готовый ответ целиком, без interrupted.
    await turns.flushInterrupted()
    const ai = (await db.chat.listMessages(U, conv.id)).find((m) => m.role === 'ai')
    expect(ai?.text).toBe(answer)
    expect(ai?.meta?.interrupted).toBeUndefined()

    rmSync(dir, { recursive: true, force: true })
    // idle() здесь не ждём намеренно: перекладка картинок «зависла» по сценарию теста.
    db.close()
  })
})

describe('turns: automatic context with the candidate enabled', () => {
  beforeEach(() => {
    const policy = vi.spyOn(autoPolicy, 'kbAutoContextEnabled').mockReturnValue(true)
    return () => { policy.mockRestore() }
  })
  const bundle = {
    query: 'как устроены ходы', confidence: 'high' as const, autoInjectAllowed: true,
    sections: [{ documentId:'project-knowledge-base',chunkId:'project-knowledge-base#flow',title:'База знаний проекта',heading:'Поток поиска',excerpt:'Сначала exact и BM25.',text:'Сначала exact и BM25.',score:12,matchTypes:['symbol' as const],explanation:'Точное совпадение символа',freshness:'current' as const,sourcePath:'docs/kb/features/project-knowledge-base.md',anchor:'flow',symbols:[],relatedFiles:[] }],
    relatedFiles:[], relatedDocuments:['project-knowledge-base'], staleWarnings:[], estimatedTokens:20
  }
  const kb = { status: async () => ({ available:true,mode:'source' as const,searchMode:'lexical' as const,version:'x',createdAt:'now',documents:1,chunks:1,staleDocuments:0 }), topics: async () => [], document: async () => null, search: async () => [], context: async () => bundle }

  it('режим auto добавляет только high-confidence bundle в промпт', async () => {
    const db = new VoiceChatDb(':memory:'); await db.identity.createUser(U,'','admin'); const conv=await db.chat.createConversation(U,'Чат'); const rec=recorder(); const turns=createTurnManager({db,claude:rec.client,kb})
    await turns.start({userId:U,conversationId:conv.id,segments:[{speakerId:1,text:'как устроены ходы'}]})
    expect(rec.last()?.prompt).toContain('Контекст базы знаний voiceAIChat')
    expect(rec.last()?.prompt).toContain('Сначала exact и BM25.')
    await turns.idle()
    db.close()
  })

  it('режим off не вызывает KB и не меняет промпт', async () => {
    const db = new VoiceChatDb(':memory:'); await db.identity.createUser(U,'','admin'); const conv=await db.chat.createConversation(U,'Чат'); await db.chat.setConversationKbContextMode(U,conv.id,'off'); let calls=0; const offKb={...kb,context:async()=>{calls++;return bundle}}; const rec=recorder(); const turns=createTurnManager({db,claude:rec.client,kb:offKb})
    await turns.start({userId:U,conversationId:conv.id,segments:[{speakerId:1,text:'как устроены ходы'}]})
    expect(calls).toBe(0); expect(rec.last()?.prompt).not.toContain('Контекст базы знаний voiceAIChat')
    await turns.idle()
    db.close()
  })

  it('символы обращения совпадают с реально дописанным в промпт текстом', async () => {
    const db = await freshDb(); const conv = await db.chat.createConversation(U, 'Чат'); const rec = recorder()
    const usage = createKbUsageTracker({ db: await db })
    const turns = createTurnManager({ db: await db, claude: rec.client, kb, kbUsage: usage })
    const before = rec.last()
    expect(before).toBeNull()
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'как устроены ходы' }] })
    await turns.idle()
    const report = (await db.kb.kbUsageReport(U, conv.id))!
    expect(report.recent).toHaveLength(1)
    const q = report.recent[0]
    expect(q).toMatchObject({ source: 'auto', status: 'delivered', injected: true, confidence: 'high', sectionsCount: 1 })
    // Ровно длина блока «## Контекст базы знаний …» — его и увидела модель
    // (дальше в промпте идут хинты формата, они к БЗ не относятся).
    const prompt = rec.last()!.prompt
    const block = prompt.slice(prompt.indexOf('\n\n## Контекст базы знаний voiceAIChat'), prompt.indexOf('\n\n## Контекст базы знаний voiceAIChat') + q.chars)
    expect(block).toContain('Сначала exact и BM25.')
    expect(block.endsWith('Сначала exact и BM25.')).toBe(true)
    expect(q.sections[0]).toMatchObject({ documentId: 'project-knowledge-base', anchor: 'flow' })
    // Итоги хода дописаны: панель показывает долю БЗ в промпте.
    expect(q.promptChars).toBeGreaterThan(q.chars)
    expect(q.messageId).not.toBeNull()
    await turns.idle()
    db.close()
  })

  it('низкая уверенность bundle → обращение записано как empty, промпт не тронут', async () => {
    const db = await freshDb(); const conv = await db.chat.createConversation(U, 'Чат'); const rec = recorder()
    const weak = { ...kb, context: async () => ({ ...bundle, confidence: 'medium' as const, autoInjectAllowed: false }) }
    const turns = createTurnManager({ db: await db, claude: rec.client, kb: weak, kbUsage: createKbUsageTracker({ db: await db }) })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'как устроены ходы' }] })
    expect(rec.last()?.prompt).not.toContain('Контекст базы знаний voiceAIChat')
    expect((await db.kb.kbUsageReport(U, conv.id))!.recent[0]).toMatchObject({ status: 'empty', chars: 0 })
    await turns.idle()
    db.close()
  })

  it('падение kb.context не ломает ход: ответ сохранён, обращение помечено error', async () => {
    const db = await freshDb(); const conv = await db.chat.createConversation(U, 'Чат'); const rec = recorder()
    const broken = { ...kb, context: async () => { throw new Error('индекс недоступен') } }
    const turns = createTurnManager({ db: await db, claude: rec.client, kb: broken, kbUsage: createKbUsageTracker({ db: await db }) })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'как устроены ходы' }] })
    await turns.idle()
    // Ход завершён и ответ модели лежит в БД — БЗ его не уронила.
    expect((await db.chat.listMessages(U, conv.id)).some((m) => m.role === 'ai' && m.text === 'ок')).toBe(true)
    expect((await db.kb.kbUsageReport(U, conv.id))!.recent[0]).toMatchObject({ status: 'error', error: 'индекс недоступен' })
    await turns.idle()
    db.close()
  })
})

describe('turns: conversation history MCP', () => {
  const HISTORY_MCP = 'http://127.0.0.1:8787/mcp/history?k=secret'
  function broker() {
    const live = new Set<string>()
    return { register: (token: string) => live.add(token), unregister: (token: string) => live.delete(token), live: () => [...live] }
  }

  it('connects for a normal turn and revokes its token when the turn ends', async () => {
    const db = await freshDb(); const conversation = await db.chat.createConversation(U, 'History'); const rec = recorder(); const tool = broker()
    const turns = createTurnManager({ db, claude: rec.client, historyMcpBaseUrl: HISTORY_MCP, historyTool: tool })
    await turns.start({ userId: U, conversationId: conversation.id, segments: [{ speakerId: 1, text: 'continue' }] })
    expect(rec.last()?.historyMcpUrl).toContain('/mcp/history?k=secret&turn=')
    expect(tool.live()).toEqual([])
    await turns.idle(); await db.close()
  })

  it('honours the mcp-history context toggle', async () => {
    const db = await freshDb(); const conversation = await db.chat.createConversation(U, 'History'); const rec = recorder(); const tool = broker()
    await db.chat.setConversationContextEnabled(U, conversation.id, 'mcp-history', false)
    const turns = createTurnManager({ db, claude: rec.client, historyMcpBaseUrl: HISTORY_MCP, historyTool: tool })
    await turns.start({ userId: U, conversationId: conversation.id, segments: [{ speakerId: 1, text: 'continue' }] })
    expect(rec.last()?.historyMcpUrl).toBeUndefined()
    expect(tool.live()).toEqual([])
    await turns.idle(); await db.close()
  })

  it('gives a roles turn the latest messages and the way to the older ones', async () => {
    vi.stubEnv('VC_ROLES_HISTORY_CHARS', '300')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const db = await freshDb(); const conversation = await db.chat.createConversation(U, 'Roles')
    for (let index = 1; index <= 40; index++) await db.chat.addMessage(U, conversation.id, index % 2 ? 'u1' : 'ai', `message ${index}.`, '10:00')
    const prompt = async (roles: boolean, history = true) => {
      const ask = await db.chat.addMessage(U, conversation.id, 'u1', 'continue', '10:01')
      await db.chat.setConversationProcessing(U, conversation.id, roles ? 'roles' : 'normal')
      const rec = recorder()
      const turns = createTurnManager({ db, claude: rec.client, rolesMode: true, ...(history ? { historyMcpBaseUrl: HISTORY_MCP, historyTool: broker() } : {}) })
      await turns.start({ userId: U, conversationId: conversation.id, messageId: ask.id, segments: [{ speakerId: 1, text: 'continue' }] })
      await turns.idle()
      return rec.last()!.prompt
    }
    const short = await prompt(true)
    expect(short).toContain('message 40.')
    expect(short).toContain('continue')
    expect(short).toContain('history_search')
    expect(short).not.toContain('message 1.')
    // Without the tool nothing could bring the older messages back.
    expect(await prompt(true, false)).toContain('message 1.')
    expect(await prompt(false)).toContain('message 1.')
    await db.close()
  })

  it('adds a discovery hint only for long conversations', async () => {
    const db = await freshDb(); const conversation = await db.chat.createConversation(U, 'Long'); const rec = recorder(); const tool = broker()
    for (let index = 0; index < 201; index++) await db.chat.addMessage(U, conversation.id, 'u1', `message ${index}`, '10:00')
    const turns = createTurnManager({ db, claude: rec.client, historyMcpBaseUrl: HISTORY_MCP, historyTool: tool })
    await turns.start({ userId: U, conversationId: conversation.id, segments: [{ speakerId: 1, text: 'continue' }] })
    expect(rec.last()?.prompt).toContain('mcp__history__history_search')
    await turns.idle(); await db.close()
  })
})

describe('turns: режим Chat', () => {
  it.each([true, false])('uses visual fallback only with executor support=%s', async supported => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Fallback')
    await db.chat.setConversationAssistantMode(U, conv.id, 'chat')
    const rec = recorder()
    const sharp = (await import('sharp')).default
    const bytes = await sharp({ create: { width: 20, height: 20, channels: 3, background: 'red' } }).png().toBuffer()
    const turns = createTurnManager({
      db, claude: { ...rec.client, supportsInputImages: async () => supported },
      chatTextOnly: true, chatModelApi: true, modelApiTools: () => false,
      chatFileStorage: {} as never,
      resolveUpload: () => ({ serverPath: 'storage:s/image.png', runnerName: 'image.png', dataBase64: bytes.toString('base64') })
    })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'Что на картинке?' }], attachments: ['upload'] })
    await turns.idle()
    expect(rec.last()?.textOnly).toBe(true)
    expect(rec.last()?.historyMcpUrl).toBeUndefined()
    expect(rec.last()?.prompt).not.toContain('chat_files_write')
    expect(rec.last()?.systemPrompt ?? '').not.toContain('chat_image_generate')
    if (supported) {
      expect(rec.last()?.attachments).toHaveLength(1)
      expect(rec.last()?.prompt).toContain('визуальные входы')
      expect(rec.last()?.prompt).not.toContain('модель изображений не получает')
    } else {
      expect(rec.last()?.attachments).toBeUndefined()
      expect(rec.last()?.prompt).toContain('модель изображений не получает')
    }
    await db.close()
  })

  it.each(['claude', 'codex'].flatMap(provider => [false, true].flatMap(chatTextOnly => [false, true].map(chatModelApi => ({ provider, chatTextOnly, chatModelApi })))))('gives $provider only conversation file tools (textOnly=$chatTextOnly, modelApi=$chatModelApi)', async ({ provider, chatTextOnly, chatModelApi }) => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Files')
    await db.chat.setConversationAssistantMode(U, conv.id, 'chat')
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: provider as 'claude' | 'codex' })
    await db.chat.replaceConversationDisabledContext(U, conv.id, chatTextOnly ? ['required-only'] : ['mcp-history'])
    const rec = recorder()
    const tool = { register: vi.fn(), unregister: vi.fn() }
    const storage = {
      listSpaces: async () => [{ id: 'space', kind: 'chat', ownerId: U, ref: conv.id }],
      listEntries: async () => ({ entries: [{ path: 'image.png', size: 123, mimeType: 'image/png' }] })
    } as unknown as import('../../../packages/file-storage/src/service.js').FileStorageService
    const turns = createTurnManager({
      db, claude: rec.client, codex: rec.client, chatTextOnly, chatModelApi, modelApiTools: () => true,
      chatFileStorage: storage, historyTool: tool, historyMcpBaseUrl: 'http://local/mcp/history?k=secret',
      resolveUpload: () => ({ serverPath: 'storage:space/image.png', runnerName: 'image.png', dataBase64: '' })
    })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'Что на картинке?' }], attachments: ['upload'] })
    await turns.idle()
    expect(rec.last()).toMatchObject({ toolOnly: true, executionDisabled: true, sessionId: null })
    expect(rec.last()?.textOnly).toBeUndefined()
    expect(rec.last()?.remote).toBeUndefined()
    expect(rec.last()?.kbMcpUrl).toBeUndefined()
    expect(rec.last()?.makeMcpUrl).toBeUndefined()
    expect(rec.last()?.previewMcpUrl).toBeUndefined()
    expect(rec.last()?.attachments).toBeUndefined()
    expect(rec.last()?.disallowedTools ?? []).not.toContain('mcp__history__*')
    expect(rec.last()?.historyMcpUrl).toContain('/mcp/history')
    expect(rec.last()?.prompt).toContain('storage:space/image.png')
    expect(rec.last()?.prompt).toContain('mcp__history__chat_files_read')
    expect(rec.last()?.prompt).not.toContain('модель изображений не получает')
    expect(rec.last()?.systemPrompt).not.toContain(TOOL_FREE_TURN_HINT)
    expect(tool.register).toHaveBeenCalledWith(expect.any(String), { userId: U, conversationId: conv.id, filesOnly: true, computer: false, output: expect.any(Object) })
    expect(tool.unregister).toHaveBeenCalled()
    await db.close()
  })

  it('оставляет только диалог и инструкции без MCP, навыков и машины', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'Chat mode')
    await db.chat.setConversationAssistantMode(U, conversation.id, 'chat')
    // A cold start rebuilds the prompt from stored history; the WS handler stores the reply first.
    await db.chat.addMessage(U, conversation.id, 'u1', 'Только диалог', '10:00')
    const rec = recorder()
    const tool = { register: vi.fn(), unregister: vi.fn() }
    const turns = createTurnManager({
      db,
      claude: rec.client,
      historyMcpBaseUrl: 'http://127.0.0.1:8787/mcp/history?k=secret',
      historyTool: tool
    })

    await turns.start({ userId: U, conversationId: conversation.id, segments: [{ speakerId: 1, text: 'Только диалог' }] })
    await turns.idle()

    expect(rec.last()).toMatchObject({ textOnly: true })
    expect(rec.last()?.prompt).toContain('Только диалог')
    expect(rec.last()?.historyMcpUrl).toBeUndefined()
    expect(rec.last()?.kbMcpUrl).toBeUndefined()
    expect(rec.last()?.previewMcpUrl).toBeUndefined()
    expect(rec.last()?.remote).toBeUndefined()
    expect(tool.register).not.toHaveBeenCalled()
    await db.close()
  })
})

describe('turns: MCP-инструменты базы знаний и режимы kbContextMode', () => {
  const bundle = {
    query: 'как устроены ходы', confidence: 'high' as const, autoInjectAllowed: true,
    sections: [{ documentId:'project-knowledge-base',chunkId:'project-knowledge-base#flow',title:'База знаний проекта',heading:'Поток поиска',excerpt:'Сначала exact и BM25.',text:'Сначала exact и BM25.',score:12,matchTypes:['symbol' as const],explanation:'Точное совпадение символа',freshness:'current' as const,sourcePath:'docs/kb/features/project-knowledge-base.md',anchor:'flow',symbols:[],relatedFiles:[] }],
    relatedFiles:[], relatedDocuments:['project-knowledge-base'], staleWarnings:[], estimatedTokens:20
  }
  const kb = { status: async () => ({ available:true,mode:'source' as const,searchMode:'lexical' as const,version:'x',createdAt:'now',documents:1,chunks:1,staleDocuments:0 }), topics: async () => [], document: async () => null, search: async () => [], context: async () => bundle }
  const KB_MCP = 'http://127.0.0.1:8787/mcp/kb?k=secret'

  /** Брокер токенов хода: следим за выдачей и — важнее — за освобождением. */
  function broker(): { register: (t: string, e: unknown) => void; unregister: (t: string) => void; live: () => string[] } {
    const live = new Set<string>()
    return { register: (t) => live.add(t), unregister: (t) => live.delete(t), live: () => [...live] }
  }

  it('lets the main model hand a page check to a clean stage and adds its cost to the turn', async () => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Check', 'web-recorder')
    await db.chat.setConversationProcessing(U, conv.id, 'roles')
    await db.chat.setConversationKbContextMode(U, conv.id, 'manual')
    const sent: LlmRequest[] = []
    let entry: { pageCheck?: () => StageTool | undefined } | undefined
    let checked: unknown
    const client: LlmClient = { send(req, h) {
      if (req.textOnly) { void h.onDone('{"kind":"forward","reason":"Правка"}'); return { cancel() {} } }
      sent.push(req)
      const cost = { inputTokens: 1, outputTokens: 1, costUsd: 0.25 }
      if (req.toolOnly) void h.onDone(JSON.stringify({ kind: 'result', summary: 'ok', output: '1 — да' }), cost)
      else void (async () => {
        checked = await entry!.pageCheck!()!({ task: 'Открой http://localhost:1/ и проверь кнопку' })
        await h.onDone('Исправил', cost)
      })()
      return { cancel() {} }
    } }
    const turns = createTurnManager({ db, claude: client, rolesMode: true, rolesExecute: true, kb, kbMcpBaseUrl: KB_MCP, kbToolEnabled: true,
      kbTool: { register: (_token, value) => { entry = value }, unregister() {} },
      previewMcpBaseUrl: 'http://localhost/preview?k=test', previewTurns: { issue: () => 'browser' } })
    const done = new Promise<void>(resolve => { turns.subscribe(m => { if (m.t === 'claude.done') resolve() }) })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'Исправь кнопку и проверь' }] })
    await done
    await turns.idle()
    expect(checked).toEqual({ status: 'done', text: '1 — да' })
    expect(sent).toHaveLength(2)
    expect(sent[0]!.prompt).toContain('page_check')
    expect(sent[1]).toMatchObject({ sessionId: null, toolOnly: true })
    expect(sent[1]!.prompt).not.toContain('Исправь кнопку')
    const answer = (await db.chat.listMessages(U, conv.id)).at(-1)!
    expect(answer.text).toContain('Исправил')
    expect(answer.meta?.costUsd).toBe(0.5)
    expect(entry!.pageCheck!()).toBeDefined()
    expect(await entry!.pageCheck!()!({ task: 'Ещё' })).toMatchObject({ status: 'error' })
    await db.close()
  })

  describe('a direct code change in an ordinary Make conversation', () => {
    async function make(answers: { gate: string; dispatch?: string }, patch: Record<string, unknown> = {}, lost?: { up: boolean }, shot?: string) {
      const db = await freshDb()
      const conv = await db.chat.createConversation(U, 'Make', 'make')
      await db.chat.setConversationExecTarget(U, conv.id, null, undefined, undefined, 'codex', 'gpt-6.3-astra')
      await db.chat.setConversationKbContextMode(U, conv.id, 'manual')
      if (Object.keys(patch).length) await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), ...patch })
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ result: { content: [{ text: JSON.stringify({
        stands: [{ id: 's', number: 2, name: 'Стенд', machineId: 'm', folder: '/s' }], markers: { develop: ['s'] } }) }] } }))))
      const main: LlmRequest[] = [], stages: LlmRequest[] = []
      const codex: LlmClient = { send(req, h) {
        void (async () => {
          const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0.25 }
          if (!req.textOnly) {
            main.push(req)
            if (lost && main.length === 1) {
              lost.up = false
              setTimeout(() => { lost.up = true }, 900)
              return h.onError(TOOL_TRANSIT_UNAVAILABLE_MESSAGE)
            }
            await h.onSession?.('main')
            return h.onDone('Обычный ответ ' + main.length, usage)
          }
          stages.push(req)
          const system = req.systemPrompt ?? ''
          await h.onDone(answers.dispatch && system.startsWith('You are the dispatcher of Sislexa') ? answers.dispatch
            : system.includes('описываешь снимки экрана') ? '{"clear":true,"text":"Кнопка «Новый чат»"}'
            : system.includes('можно ли выполнить просьбу') ? answers.gate
            : req.prompt.includes('Выбери, что нужно посмотреть') ? '{"files":["src/a.ts"],"patterns":["a"]}'
            : system.startsWith('Ты отвечаешь на вопрос пользователя о коде') ? 'Описание поля.'
            : req.prompt.includes('Назови места,') || req.prompt.includes('Назови все места') ? '{"summary":"a","places":[{"path":"src/a.ts","from":1,"to":2}],"texts":[]}'
            : req.prompt.includes('строгий рецензент') ? 'ГОТОВО'
            : '@@@ src/a.ts\n<<<<<<< НАЙТИ\nx\n=======\ny\n>>>>>>>\nИТОГ: Кнопка синяя.\nСТРАНИЦА: нет', usage)
        })()
        return { cancel() {} }
      }, supportsInputImages: async () => true }
      const code = vi.fn(async (_user: string, _stand: unknown, input: { op: string }) => input.op === 'apply' ? { done: ['src/a.ts'], bad: [] } : { text: 'код', hits: '', tree: '' })
      const turns = createTurnManager({ db, claude: recorder().client, codex, rolesMode: true, rolesExecute: true, kb, kbMcpBaseUrl: KB_MCP, kbToolEnabled: true, kbTool: broker(),
        makeMcpBaseUrl: 'http://stand/mcp/make?k=test', ...(shot ? { resolveUpload: () => shot } : {}),
        standCode: { code: code as never, check: async () => lost ? { ok: false, failures: [{ path: 'src/a.test.ts', test: 'a', message: 'expected y' }] }
          : { ok: true, runs: [{ check: 'tests', dir: '.', status: 'ok', total: 3 }] } } as never, ...(lost ? { chatModelApi: true, modelApiTools: () => lost.up } : {}) })
      const ask = async (text: string, lab = {}) => {
        const done = new Promise<void>((resolve, reject) => { const off = turns.subscribe(m => {
          if (m.t === 'claude.done') { off(); resolve() }
          if (m.t === 'claude.error') { off(); reject(Error(m.message)) }
        }) })
        const message = await db.chat.addMessage(U, conv.id, 'u1', text, '10:00')
        await turns.start({ ...lab, userId: U, conversationId: conv.id, messageId: message.id, segments: [{ speakerId: 1, text }] })
        await done
        await turns.idle()
        return (await db.chat.listMessages(U, conv.id)).at(-1)!
      }
      return { db, conv, main, stages, code, ask }
    }
    const change = '{"kind":"change","stand":2,"context":"","check":false,"same":false}'
    afterEach(() => { vi.unstubAllGlobals() })

    const explanation = JSON.stringify({ path: 'worker', history: 'none', data: ['project_code'], format: 'explanation' })

    it.each([
      'На странице доставки не работает выбор даты',
      'Кнопка оплаты не нажимается',
      'После сохранения пропадают строки каталога',
      'В таблице дублируются записи',
      'Фильтр сбрасывается при переходе назад',
      'В карточке заказа неверная сумма'
    ])('routes a Make defect to the editor despite an explanation choice: %s', async text => {
      const run = await make({ gate: change, dispatch: explanation })
      await run.db.chat.setConversationProcessing(U, run.conv.id, 'dispatcher')
      await run.ask(text)
      expect(run.code.mock.calls.map(call => call[2].op)).toContain('apply')
    })

    it.each([
      'Что означает поле доставки?',
      'Для чего нужна кнопка оплаты',
      'Только объясни, почему пропадают строки каталога',
      'В таблице дублируются записи. Проверь без правок',
      'Фильтр сбрасывается. Составь план исправления',
      'В карточке заказа неверная сумма. Ничего не меняй',
      'Как работает фильтр, если страница не открывается?'
    ])('keeps a Make question out of the editor: %s', async text => {
      const run = await make({ gate: change, dispatch: explanation })
      await run.db.chat.setConversationProcessing(U, run.conv.id, 'dispatcher')
      expect((await run.ask(text)).text).toBe('Описание поля.')
      expect(run.code.mock.calls.map(call => call[2].op)).not.toContain('apply')
    })

    it('keeps Make tools available for a defect in a rehearsed workshop', async () => {
      const run = await make({ gate: change, dispatch: explanation })
      await run.db.chat.setConversationProcessing(U, run.conv.id, 'dispatcher')
      await run.db.chat.setConversationAssistantMode(U, run.conv.id, 'make', null)
      const sandbox = await LabEffects.create(run.conv.id, true, false)
      sandbox.workshop = true
      try {
        await run.ask('В таблице дублируются записи', { labRun: true })
        expect(run.main[0]?.makeMcpUrl).toBeTruthy()
        expect(run.main[0]?.readOnlyRemote).toBe(false)
        expect(run.main[0]?.prompt).toContain('исправь дефект')
        expect(run.code).not.toHaveBeenCalled()
      } finally { await sandbox.close(0, async () => {}) }
    })

    it('repeats the change in a laboratory copy under the number of the original stand', async () => {
      const run = await make({ gate: change.replace('"stand":2', '"stand":6') }, { directCodeChange: false })
      const sandbox = await LabEffects.create(run.conv.id, false, false)
      sandbox.copy = { number: 6 }
      try {
        const answer = await run.ask('Сделай кнопку синей на стенде 6', { labRun: true, labDirect: true })
        expect(run.main).toHaveLength(0)
        expect(answer.meta?.answeredBy).toMatchObject({ role: 'worker' })
        // The copy already holds the kept files and is removed with the attempt.
        expect(run.code.mock.calls.map(call => call[2].op)).not.toContain('keep')
      } finally { await sandbox.close(0, async () => {}) }
    })

    it('reads a screenshot of the request once and changes the code from its words', async () => {
      const { default: sharp } = await import('sharp')
      const shot = join(mkdtempSync(join(tmpdir(), 'shot-')), 'screen.png')
      await sharp({ create: { width: 2000, height: 1000, channels: 3, background: 'red' } }).png().toFile(shot)
      const run = await make({ gate: change }, {}, undefined, shot)
      const answer = await run.ask('Сделай кнопку со снимка синей', { attachments: ['up'] })
      expect(answer.text).toContain('Кнопка синяя.')
      expect(run.main).toHaveLength(0)
      expect(run.stages.map(item => item.attachments?.length ?? 0)).toEqual([0, 1, 0, 0, 0, 0].slice(0, run.stages.length))
      const sent = await sharp(Buffer.from(run.stages[1]!.attachments![0]!.dataBase64, 'base64')).metadata()
      expect(sent).toMatchObject({ width: 1600, format: 'jpeg' })
      expect(run.stages[2]!.prompt).toContain('Кнопка «Новый чат»')
    })

    it('changes several places without asking the planner, unless the user speaks of a plan', async () => {
      const run = await make({ gate: change, dispatch: '{"path":"plan","parts":["menu","settings","input"],"history":"none","data":["project_code"],"format":"code_change","reason":"правка"}' })
      await run.db.chat.setConversationProcessing(U, run.conv.id, 'dispatcher')
      const answer = await run.ask('Исправь кнопки в меню, настройках и поле ввода')
      expect(answer.text).toContain('Кнопка синяя.')
      expect(answer.meta?.dispatch?.path).toBe('worker')
      expect(run.stages.some(item => /план/i.test(item.systemPrompt?.slice(0, 200) ?? ''))).toBe(false)
      run.stages.length = 0
      await run.ask('Составь план и исправь кнопки в меню, настройках и поле ввода').catch(() => {})
      expect(run.stages[1]!.systemPrompt).toMatch(/план/i)
    })

    it('checks a few places on pages without the planner', async () => {
      const ask = async (parts: string[], text: string) => {
        const run = await make({ gate: change, dispatch: JSON.stringify({ path: 'plan', parts, history: 'none', data: ['open_page'], format: 'report', reason: 'проверка' }) })
        await run.db.chat.setConversationProcessing(U, run.conv.id, 'dispatcher')
        await run.ask(text).catch(() => {})
        return run.stages.some(item => /^Ты планировщик/.test(item.systemPrompt ?? ''))
      }
      expect(await ask(['menu', 'settings', 'input'], 'Проверь меню, настройки и поле ввода')).toBe(false)
      expect(await ask(['a', 'b', 'c', 'd', 'e', 'f'], 'Проверь шесть экранов')).toBe(true)
    })

    it('makes the change apart from the thread and tells the thread about it with the next message', async () => {
      const run = await make({ gate: change })
      await run.ask('Что здесь за стенд?')
      expect(run.stages).toHaveLength(0)
      const answer = await run.ask('Сделай кнопку синей на стенде 2')
      expect(run.main).toHaveLength(1)
      expect(answer.text).toContain('Кнопка синяя.')
      // The files are remembered before the first edit of the turn and once more after it.
      const ops = run.code.mock.calls.map(call => call[2].op).join(' ')
      expect(ops).toMatch(/^keep keep .*keep .*apply .*keep$/)
      expect(answer.meta?.answeredBy).toMatchObject({ role: 'worker', model: 'gpt-6.3-astra' })
      expect(answer.meta?.costUsd).toBe(0.25 * run.stages.length)
      expect(run.stages[0]!.prompt).toContain('Обычный ответ 1')
      expect((await run.db.chat.getConversation(U, run.conv.id))?.claudeSessionId).toBe('codex:main')
      await run.ask('Почему она синяя?')
      expect(run.main[1]).toMatchObject({ sessionId: 'main' })
      expect(run.main[1]!.prompt).toContain('Сделай кнопку синей')
      expect(run.main[1]!.prompt).toContain('Кнопка синяя.')
      expect(run.main[1]!.prompt.match(/Почему она синяя/g)).toHaveLength(1)
      await run.ask('А почему не красная?')
      expect(run.main[2]!.prompt).not.toContain('Сделай кнопку синей')
      await run.db.close()
    })

    it('leaves other requests to the ordinary answer and adds the cost of the gate', async () => {
      const run = await make({ gate: '{"kind":"forward","reason":"Вопрос"}' })
      const answer = await run.ask('Объясни, как устроена эта кнопка')
      expect(answer.text).toContain('Обычный ответ 1')
      expect(run.stages).toHaveLength(1)
      expect(answer.meta?.costUsd).toBe(0.5)
      // The ordinary answer may write too, so the files are remembered; nothing else is asked for.
      expect(run.code.mock.calls.map(call => call[2].op)).toEqual(['keep', 'keep'])
      await run.db.close()
    })

    it('retries with tools and says which files the change already touched when the tool channel was lost', async () => {
      const run = await make({ gate: change }, {}, { up: true })
      const answer = await run.ask('Сделай кнопку синей на стенде 2')
      expect(answer.text).toContain('Обычный ответ 2')
      expect(run.main[1]!.textOnly).toBeUndefined()
      expect(run.main[1]!.prompt).toContain('уже изменила файлы стенда 2: src/a.ts')
      expect(run.code.mock.calls.filter(call => call[2].op === 'map')).toHaveLength(1)
      await run.db.close()
    })

    it('can be switched off in the settings', async () => {
      const run = await make({ gate: change }, { directCodeChange: false })
      expect((await run.ask('Сделай кнопку синей на стенде 2')).text).toContain('Обычный ответ 1')
      expect(run.stages).toHaveLength(0)
      await run.db.close()
    })
  })

  it.each(['preparation', 'silent runner', 'long answer', 'cancel'])('bounds Codex startup: %s', async mode => {
    const db = await freshDb()
    const conv = await db.chat.createConversation(U, 'Оператор')
    await db.chat.setConversationExecTarget(U, conv.id, null, undefined, undefined, 'codex', 'gpt-6.3-astra')
    await db.chat.setConversationKbContextMode(U, conv.id, 'manual')
    const tool = broker()
    const cancel = vi.fn()
    let stream: LlmStreamHandlers | undefined
    const send = vi.fn((_req: LlmRequest, handlers: LlmStreamHandlers) => {
      stream = handlers
      return { cancel }
    })
    let resume!: () => void
    const blocked = new Promise<void>(resolve => { resume = resolve })
    const turns = createTurnManager({ db, claude: recorder().client, codex: { send },
      kb: { ...kb, async status() {
        if (mode === 'preparation') await blocked
        return kb.status()
      } }, kbMcpBaseUrl: KB_MCP, kbToolEnabled: true, kbTool: tool })
    const errors: string[] = []
    turns.subscribe(m => { if (m.t === 'claude.error' && m.conversationId === conv.id) errors.push(m.message) })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const request = { userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'Привет' }] }
      const pending = turns.start(request)
      await vi.advanceTimersByTimeAsync(0)
      if (mode !== 'preparation') {
        await pending
        expect(send).toHaveBeenCalledOnce()
        expect(tool.live()).toHaveLength(1)
      }
      if (mode === 'long answer') await stream!.onSession('thread')
      if (mode === 'cancel') await turns.cancel(conv.id)
      await vi.advanceTimersByTimeAsync(240_000)
      await pending
      await turns.idle()
      if (mode === 'long answer') {
        expect(turns.active(U)).toHaveLength(1)
        expect(cancel).not.toHaveBeenCalled()
        await stream!.onDone('Ответ')
        await turns.idle()
      }
      expect(tool.live()).toEqual([])
      expect(turns.active(U)).toEqual([])
      if (mode === 'preparation' || mode === 'silent runner') {
        expect(errors).toHaveLength(1)
        expect(errors[0]).toContain('90 с')
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('[turns]'), expect.stringContaining(conv.id))
      } else expect(errors).toEqual([])
      if (mode === 'preparation') {
        resume()
        await vi.advanceTimersByTimeAsync(0)
        expect(send).not.toHaveBeenCalled()
        await turns.start(request)
        expect(send).toHaveBeenCalledOnce()
        await turns.cancel(conv.id)
      } else if (mode !== 'long answer') {
        expect(cancel).toHaveBeenCalledTimes(mode === 'silent runner' ? 2 : 1)
        if (mode === 'silent runner') {
          expect(send).toHaveBeenCalledTimes(2)
          const report = await db.chat.turnStages(U, conv.id)
          expect(report?.stages.filter(row => row.kind === 'model')).toMatchObject([
            { stageId: 'model', attempt: 1, status: 'error', errorReason: 'timeout', recovery: 'retry' },
            { stageId: 'model', attempt: 2, status: 'error', errorReason: 'timeout', recovery: 'stop' }
          ])
        }
        await stream!.onError('late')
        expect(errors).not.toContain('late')
      }
    } finally {
      resume()
      vi.useRealTimers()
      warn.mockRestore()
      await turns.idle()
      await db.close()
    }
  })

  it('auto: инструмент подключён и без машины, режим хинта — auto', async () => {
    const db = await freshDb(); const conv = await db.chat.createConversation(U, 'Чат'); const rec = recorder(); const tool = broker()
    const turns = createTurnManager({ db: await db, claude: rec.client, kb, kbUsage: createKbUsageTracker({ db }), kbMcpBaseUrl: KB_MCP, kbToolEnabled: true, kbTool: tool })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'как устроены ходы' }] })
    expect((await db.kb.kbUsageReport(U, conv.id))?.recent ?? []).toEqual([])
    expect(rec.last()?.remote).toBeUndefined() // машины нет — а инструмент БЗ есть
    expect(rec.last()?.kbMcpUrl).toContain('/mcp/kb?k=secret&turn=')
    expect(rec.last()?.kbMode).toBe('auto')
    expect(rec.last()?.prompt).not.toContain('Контекст базы знаний voiceAIChat')
    expect(tool.live()).toEqual([]) // ход завершился — токен снят
    await turns.idle()
    db.close()
  })

  it('manual: авто-инъекции нет, инструмент есть, хинт усиленный', async () => {
    const db = await freshDb(); const conv = await db.chat.createConversation(U, 'Чат'); await db.chat.setConversationKbContextMode(U, conv.id, 'manual')
    let contextCalls = 0
    const manualKb = { ...kb, context: async () => { contextCalls++; return bundle } }
    const rec = recorder()
    const turns = createTurnManager({ db: await db, claude: rec.client, kb: manualKb, kbMcpBaseUrl: KB_MCP, kbToolEnabled: true, kbTool: broker(), kbUsage: createKbUsageTracker({ db: await db }) })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'как устроены ходы' }] })
    expect(contextCalls).toBe(0)
    expect(rec.last()?.prompt).not.toContain('Контекст базы знаний voiceAIChat')
    expect(rec.last()?.kbMcpUrl).toBeDefined()
    expect(rec.last()?.kbMode).toBe('manual')
    // Обращений нет: их создаёт сама модель через mcp__kb__*, а не сервер.
    expect((await db.kb.kbUsageReport(U, conv.id))!.totals.queries).toBe(0)
    await turns.idle()
    db.close()
  })

  it('manual + VC_KB_TOOL=off вырождается в off: ни инъекции, ни инструмента', async () => {
    const db = await freshDb(); const conv = await db.chat.createConversation(U, 'Чат'); await db.chat.setConversationKbContextMode(U, conv.id, 'manual')
    const rec = recorder()
    const turns = createTurnManager({ db: await db, claude: rec.client, kb, kbMcpBaseUrl: KB_MCP, kbToolEnabled: false, kbTool: broker() })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'как устроены ходы' }] })
    expect(rec.last()?.kbMcpUrl).toBeUndefined()
    expect(rec.last()?.prompt).not.toContain('Контекст базы знаний voiceAIChat')
    await turns.idle()
    db.close()
  })

  it('off: инструмент не подключается', async () => {
    const db = await freshDb(); const conv = await db.chat.createConversation(U, 'Чат'); await db.chat.setConversationKbContextMode(U, conv.id, 'off')
    const rec = recorder()
    const turns = createTurnManager({ db: await db, claude: rec.client, kb, kbMcpBaseUrl: KB_MCP, kbToolEnabled: true, kbTool: broker() })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'как устроены ходы' }] })
    expect(rec.last()?.kbMcpUrl).toBeUndefined()
    await turns.idle()
    db.close()
  })

  it('недоступный индекс БЗ не даёт подключить инструмент', async () => {
    const db = await freshDb(); const conv = await db.chat.createConversation(U, 'Чат'); const rec = recorder()
    const emptyKb = { ...kb, status: async () => ({ ...await kb.status(), available: false, documents: 0, chunks: 0 }) }
    const turns = createTurnManager({ db: await db, claude: rec.client, kb: emptyKb, kbMcpBaseUrl: KB_MCP, kbToolEnabled: true, kbTool: broker() })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'как устроены ходы' }] })
    expect(rec.last()?.kbMcpUrl).toBeUndefined()
    await turns.idle()
    db.close()
  })

  it('отмена хода освобождает токен инструмента (иначе утечка на каждый cancel)', async () => {
    const db = await freshDb(); const conv = await db.chat.createConversation(U, 'Чат'); const tool = broker()
    // Движок, который держит ход открытым: отмену делаем сами.
    const client = { send: () => ({ cancel: () => {} }) }
    const turns = createTurnManager({ db: await db, claude: client, kb, kbMcpBaseUrl: KB_MCP, kbToolEnabled: true, kbTool: tool })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'как устроены ходы' }] })
    expect(tool.live()).toHaveLength(1)
    await turns.cancel(conv.id)
    expect(tool.live()).toEqual([])
    await turns.idle()
    db.close()
  })

  it('остановка сервера тоже освобождает токен', async () => {
    const db = await freshDb(); const conv = await db.chat.createConversation(U, 'Чат'); const tool = broker()
    const client = { send: (_req: LlmRequest, h: Parameters<LlmClient['send']>[1]) => { void h.onDelta('часть'); return { cancel: () => {} } } }
    const turns = createTurnManager({ db: await db, claude: client, kb, kbMcpBaseUrl: KB_MCP, kbToolEnabled: true, kbTool: tool })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'как устроены ходы' }] })
    expect(tool.live()).toHaveLength(1)
    await turns.flushInterrupted()
    expect(tool.live()).toEqual([])
    await turns.idle()
    db.close()
  })
})

describe('turns: MCP-инструменты веб-превью (mcp__browser__*)', () => {
  const PREVIEW_MCP = 'http://127.0.0.1:8787/mcp/preview?k=secret'

  /** Подписанные токены ходов: в тесте — подпись из контекста, чтобы проверить, кому выдан токен. */
  function tokens(): { issue: (e: { userId: string; conversationId: string }) => string; entries: Array<{ userId: string; conversationId: string }> } {
    const entries: Array<{ userId: string; conversationId: string }> = []
    return { issue: (e) => { entries.push(e); return `signed:${e.userId}:${e.conversationId}` }, entries }
  }

  it('ход разговора получает previewMcpUrl с токеном, привязанным к пользователю и чату', async () => {
    const db = await freshDb(); const conv = await db.chat.createConversation(U, 'Чат'); const rec = recorder(); const tool = tokens()
    const turns = createTurnManager({ db: await db, claude: rec.client, previewMcpBaseUrl: PREVIEW_MCP, previewTurns: tool })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'открой сайт' }] })
    expect(rec.last()?.previewMcpUrl).toBe(`${PREVIEW_MCP}&turn=${encodeURIComponent(`signed:${U}:${conv.id}`)}`)
    expect(tool.entries).toEqual([{ userId: U, conversationId: conv.id }])
    await turns.idle()
    db.close()
  })

  it('не подключает выключенные browser, Make и Console MCP и не рекламирует их модели', async () => {
    const db = await freshDb()
    const rec = recorder()
    const tool = tokens()
    const turns = createTurnManager({
      db,
      claude: rec.client,
      previewMcpBaseUrl: PREVIEW_MCP,
      previewTurns: tool,
      makeMcpBaseUrl: 'http://127.0.0.1:8787/mcp/make?k=secret',
      consoleMcpBaseUrl: 'http://127.0.0.1:8787/mcp/console?k=secret'
    })

    const chat = await db.chat.createConversation(U, 'Без браузера')
    await db.chat.setConversationContextEnabled(U, chat.id, 'mcp-browser-preview', false)
    await turns.start({ userId: U, conversationId: chat.id, segments: [{ speakerId: 1, text: 'открой сайт' }] })
    expect(rec.last()?.previewMcpUrl).toBeUndefined()
    expect(rec.last()?.disallowedTools).toContain('mcp__browser__*')

    const make = await db.chat.createConversation(U, 'Make без инструментов', 'make')
    await db.chat.setConversationContextEnabled(U, make.id, 'mcp-browser-preview', false)
    await db.chat.setConversationContextEnabled(U, make.id, 'mcp-make-files', false)
    await turns.start({ userId: U, conversationId: make.id, segments: [{ speakerId: 1, text: 'прочитай проект' }] })
    expect(rec.last()?.previewMcpUrl).toBeUndefined()
    expect(rec.last()?.makeMcpUrl).toBeUndefined()
    expect(rec.last()?.prompt).not.toContain('## Превью Make')
    expect(rec.last()?.disallowedTools).toEqual(expect.arrayContaining(['mcp__browser__*', 'mcp__make__*']))
    // Neither disabled browser issued a preview token.
    expect(tool.entries).toEqual([])

    const console = await db.chat.createConversation(U, 'Консоль без инструментов', 'console-reader')
    await db.chat.setConversationContextEnabled(U, console.id, 'mcp-console-pty', false)
    await turns.start({ userId: U, conversationId: console.id, segments: [{ speakerId: 1, text: 'прочитай терминал' }] })
    expect(rec.last()?.consoleMcpUrl).toBeUndefined()
    expect(rec.last()?.disallowedTools).toContain('mcp__console__*')
    await turns.idle()
    db.close()
  })

  it('Make-чат действует в браузере привязанного Web Reader-чата того же пользователя', async () => {
    const db = await freshDb(); const make = await db.chat.createConversation(U, 'Витрина', 'make')
    const reader = await db.chat.createConversation(U, 'Сайт клиента', 'web-recorder')
    await db.chat.setConversationPreviewUrl(U, reader.id, 'https://example.com/', 'chromium')
    await db.chat.setConversationMakeBrowserSession(U, make.id, reader.id)
    const rec = recorder(); const tool = tokens()
    const makeService = {
      browserTarget: async () => null,
      promptContext: async () => '',
      turnSnapshot: () => undefined,
      taskSources: () => [],
    } as never
    const turns = createTurnManager({ db: await db, claude: rec.client, make: makeService, previewMcpBaseUrl: PREVIEW_MCP, previewTurns: tool, makeMcpBaseUrl: 'http://127.0.0.1:8787/mcp/make?k=secret' })
    await turns.start({ userId: U, conversationId: make.id, segments: [{ speakerId: 1, text: 'прочитай сайт' }] })
    expect(rec.last()?.previewMcpUrl).toBe(`${PREVIEW_MCP}&turn=${encodeURIComponent(`signed:${U}:${reader.id}`)}`)
    expect(rec.last()?.previewSurface).toBe('chromium')
    expect(rec.last()?.makeMcpUrl).toMatch(/\/mcp\/make\?k=secret/)
    expect(rec.last()?.prompt).toContain('## Браузер Make')
    expect(rec.last()?.prompt).toContain('browser-runner')
    expect(rec.last()?.prompt).toContain('browser_capabilities')
    expect(rec.last()?.prompt).toContain('make_preview_link')
    expect(rec.last()?.prompt).toContain('https://example.com/')
    const prompt = rec.last()?.prompt
    expect(prompt).not.toContain('Браузер нужен только для просмотра и проверки')
    expect(prompt).toContain('Файлы самого проекта Make меняй только инструментами make_*')
    expect(prompt).toContain('На внешних сайтах, в админке и на хостинге выполняй через браузер действия, о которых пользователь попросил или которые разрешил')
    expect(prompt).toContain('Разрешение действует на всю задачу. Не спрашивай его повторно')
    expect(prompt).toContain('Для удаления, перезаписи, переключения домена и оплаты требуется отдельное согласие')
    expect(tool.entries).toEqual([{ userId: U, conversationId: reader.id }])
    await turns.idle()
    db.close()
  })

  it('Web Reader в режиме прокси подключается как панель пользователя', async () => {
    const db = await freshDb(); const make = await db.chat.createConversation(U, 'Витрина', 'make')
    const reader = await db.chat.createConversation(U, 'Сайт', 'web-recorder')
    await db.chat.setConversationMakeBrowserSession(U, make.id, reader.id)
    const rec = recorder()
    const turns = createTurnManager({ db: await db, claude: rec.client, previewMcpBaseUrl: PREVIEW_MCP, previewTurns: tokens() })
    await turns.start({ userId: U, conversationId: make.id, segments: [{ speakerId: 1, text: 'открой' }] })
    expect(rec.last()?.previewSurface).toBe('panel')
    expect(rec.last()?.prompt).toContain('панели пользователя')
    await turns.idle()
    db.close()
  })

  it('чужой, не читательский или не Make-чат привязать нельзя', async () => {
    const db = await freshDb(); const make = await db.chat.createConversation(U, 'Витрина', 'make')
    const foreign = await db.chat.createConversation('other', 'Чужой', 'web-recorder')
    const plain = await db.chat.createConversation(U, 'Обычный')
    const reader = await db.chat.createConversation(U, 'Сайт', 'web-recorder')
    await expect(db.chat.setConversationMakeBrowserSession(U, make.id, foreign.id)).rejects.toThrow(/Web Reader or Playwright Reader/)
    await expect(db.chat.setConversationMakeBrowserSession(U, make.id, plain.id)).rejects.toThrow(/Web Reader or Playwright Reader/)
    await expect(db.chat.setConversationMakeBrowserSession(U, plain.id, reader.id)).rejects.toThrow(/Make conversation/)
    expect((await db.chat.getConversation(U, make.id))?.makeBrowserSessionId).toBeNull()
    expect((await db.chat.setConversationMakeBrowserSession(U, make.id, reader.id))?.makeBrowserSessionId).toBe(reader.id)
    expect((await db.chat.setConversationMakeBrowserSession(U, make.id, null))?.makeBrowserSessionId).toBeNull()
    db.close()
  })

  it('Make without a bound browser gets tools for its own visible preview', async () => {
    const db = await freshDb(); const make = await db.chat.createConversation(U, 'Витрина', 'make'); const rec = recorder()
    const turns = createTurnManager({ db: await db, claude: rec.client, previewMcpBaseUrl: PREVIEW_MCP, previewTurns: tokens() })
    await turns.start({ userId: U, conversationId: make.id, segments: [{ speakerId: 1, text: 'открой сайт' }] })
    expect(rec.last()?.previewMcpUrl).toBe(`${PREVIEW_MCP}&turn=${encodeURIComponent(`signed:${U}:${make.id}`)}`)
    expect(rec.last()?.previewSurface).toBe('make-preview')
    expect(rec.last()?.prompt).toContain('## Превью Make (make-preview)')
    expect(rec.last()?.prompt).toContain('Пользователь видит каждое действие')
    expect(rec.last()?.prompt).toContain('browser_capabilities')
    expect(rec.last()?.prompt).toContain('make_preview_closed')
    expect(rec.last()?.prompt).toContain('make_stand_proxy_off')
    expect(rec.last()?.prompt).toContain('screenshot')
    expect(rec.last()?.prompt).toContain('иначе read')
    await turns.idle()
    db.close()
  })

  it('выбранный встроенный стенд Make имеет приоритет над прежней привязкой Reader', async () => {
    const db = await freshDb(); const make = await db.chat.createConversation(U, 'Витрина', 'make')
    const reader = await db.chat.createConversation(U, 'Старый Reader', 'web-recorder')
    await db.chat.setConversationPreviewUrl(U, reader.id, 'https://old-reader.example/', 'chromium')
    await db.chat.setConversationMakeBrowserSession(U, make.id, reader.id)
    const rec = recorder(); const tool = tokens()
    const makeService = {
      browserTarget: async () => ({ standId: 'stand-piara', name: 'Piara', url: 'http://localhost:4200/' }),
      promptContext: async () => '',
      turnSnapshot: () => undefined,
      taskSources: () => [],
    } as never
    const turns = createTurnManager({ db: await db, claude: rec.client, make: makeService, previewMcpBaseUrl: PREVIEW_MCP, previewTurns: tool })
    await turns.start({ userId: U, conversationId: make.id, segments: [{ speakerId: 1, text: 'проверь стенд' }] })
    expect(rec.last()?.previewMcpUrl).toBe(`${PREVIEW_MCP}&turn=${encodeURIComponent(`signed:${U}:${make.id}`)}`)
    expect(rec.last()?.previewSurface).toBe('make-preview')
    expect(rec.last()?.prompt).toContain('Текущий тестовый стенд: «Piara» (http://localhost:4200/)')
    expect(rec.last()?.prompt).toContain('stand_roles переключает следующие браузерные действия')
    expect(rec.last()?.prompt).not.toContain('https://old-reader.example/')
    expect(tool.entries).toEqual([{ userId: U, conversationId: make.id }])
    await turns.idle()
    db.close()
  })

  it('без previewMcpBaseUrl инструменты превью не подключаются', async () => {
    const db = await freshDb(); const conv = await db.chat.createConversation(U, 'Чат'); const rec = recorder()
    const turns = createTurnManager({ db: await db, claude: rec.client, previewTurns: tokens() })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: 'открой сайт' }] })
    expect(rec.last()?.previewMcpUrl).toBeUndefined()
    await turns.idle()
    db.close()
  })
})

describe('turns: контекст проекта в промпте', () => {
  it('привязанный к проекту чат получает блок «Контекст проекта» с git/технологиями', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const p = await db.projects.createProject(U, { name: 'Мой проект', gitUrl: 'git@x:repo.git', technologies: ['ts', 'sqlite'] })
    const conv = await db.chat.createConversation(U, 'Чат')
    await db.chat.setConversationProject(U, conv.id, p.id)
    const rec = recorder()
    await runTurn(rec.client, db, conv.id)
    const prompt = rec.last()!.prompt
    expect(prompt).toContain('Контекст проекта «Мой проект»')
    expect(prompt).toContain('git@x:repo.git')
    expect(prompt).toContain('ts, sqlite')
  })

  it('чат без проекта не получает блок проекта', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    const rec = recorder()
    await runTurn(rec.client, db, conv.id)
    expect(rec.last()!.prompt).not.toContain('Контекст проекта')
  })
})

describe('turns: чередование действий (смещение at)', () => {
  /** Мок стрима: «Привет » → действие → «мир», затем done с заданным текстом. */
  function streamer(finalText: string): LlmClient {
    return {
      send(_req, h) {
        void h.onDelta('Привет ')
        h.onActivity?.({ kind: 'tool_use', summary: 'Bash: ls', raw: '{}' })
        void h.onDelta('мир')
        void h.onDone(finalText)
        return { cancel: () => {} }
      }
    }
  }

  async function run(client: LlmClient, db: VoiceChatDb, conversationId: string): Promise<void> {
    const turns = createTurnManager({ db, claude: client })
    await new Promise<void>(async (resolve) => {
      const off = turns.subscribe((m) => {
        if (m.t === 'claude.done' || m.t === 'claude.error') {
          off()
          resolve()
        }
      })
      await turns.start({ userId: U, conversationId, segments: [{ speakerId: 1, text: 'привет' }] })
    })
  }

  it('onActivity проставляет at = длине уже накопленного текста', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    // Пустой финальный текст → сервер берёт partial, смещения валидны.
    await run(streamer(''), db, conv.id)
    const ai = (await db.chat.listMessages(U, conv.id)).find((m) => m.role === 'ai')
    expect(ai?.text).toBe('Привет мир')
    expect((await db.chat.messageServiceData(U, conv.id, ai!.id))?.activity?.[0]?.at).toBe('Привет '.length)
    expect(typeof (await db.chat.messageServiceData(U, conv.id, ai!.id))?.activity?.[0]?.ts).toBe('number')
    db.close()
  })

  it('финальный текст ≠ накопленному снимает at (fallback)', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser(U, '', 'admin')
    const conv = await db.chat.createConversation(U, 'Чат')
    await run(streamer('Совсем другой итоговый текст'), db, conv.id)
    const ai = (await db.chat.listMessages(U, conv.id)).find((m) => m.role === 'ai')
    expect(ai?.text).toBe('Совсем другой итоговый текст')
    expect((await db.chat.messageServiceData(U, conv.id, ai!.id))?.activity?.[0]?.at).toBeUndefined()
    // ts не привязан к тексту и остаётся (для длительностей в кратком виде).
    expect(typeof (await db.chat.messageServiceData(U, conv.id, ai!.id))?.activity?.[0]?.ts).toBe('number')
    db.close()
  })
})

describe('turns: управляемая персистентная очередь', () => {
  function controlled() {
    const handlers: LlmStreamHandlers[] = []
    const requests: Parameters<LlmClient['send']>[0][] = []
    let cancels = 0
    const client: LlmClient = {
      send(req, next) {
        requests.push(req)
        handlers.push(next)
        return { cancel: () => { cancels += 1 } }
      }
    }
    return { client, handlers, requests, cancels: () => cancels }
  }



  it('drains a Make preset inserted just after the previous turn finished and retries with the same model', async () => {
    const db = await freshDb()
    vi.stubEnv('TURN_MAX_ATTEMPTS', '2')
    try {
      const { id } = await db.chat.createConversation(U, 'Project', 'make')
      await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: 'codex',
        contextPresets: [{ id: 'qa', name: 'QA test', assistantMode: 'make', model: 'claude:haiku', version: 1, disabled: [] }] })
      const claude = controlled()
      const codex = controlled()
      const turns = createTurnManager({ db, claude: claude.client, codex: codex.client })
      const send = async (text: string) => {
        const msg = await db.chat.addMessage(U, id, 'u0', text, '10:00')
        await turns.start({ userId: U, conversationId: id, messageId: msg.id, segments: [{ speakerId: 1, text }] })
        return msg.id
      }
      await send('First')
      const enqueue = db.chat.enqueueTurn.bind(db.chat)
      vi.spyOn(db.chat, 'enqueueTurn').mockImplementationOnce(async (...args) => {
        await codex.handlers[0]!.onDone('Done')
        await turns.idle()
        return enqueue(...args)
      })
      const messageId = await send('/mode "QA test" Check changes')
      await turns.idle()
      expect(claude.requests).toHaveLength(1)
      const before = Date.now()
      await claude.handlers[0]!.onError('runner unavailable')
      await turns.idle()
      expect(Date.now() - before).toBeGreaterThanOrEqual(450)
      expect(claude.requests).toHaveLength(2)
      await claude.handlers[1]!.onError('runner unavailable')
      await turns.idle()
      const items = await db.chat.listQueuedTurns(U, id)
      expect(items).toMatchObject([{ messageId, status: 'failed', error: 'runner unavailable' }])
      await turns.sendQueuedNow(U, id, items[0]!.id)
      await turns.idle()
      expect(claude.requests).toHaveLength(3)
      for (const request of claude.requests) {
        expect(request.model).toContain('haiku')
        expect(request.prompt).toContain('Check changes')
      }
      expect(codex.requests).toHaveLength(1)
      await claude.handlers[2]!.onDone('Checked')
      await turns.idle()
      expect(await db.chat.listQueuedTurns(U, id)).toEqual([])
      expect((await db.chat.listMessages(U, id)).filter(m => m.id === messageId)).toHaveLength(1)
    } finally { vi.unstubAllEnvs(); await db.close() }
  })

  it('retries an unavailable runner only up to the configured attempt count', async () => {
    const db = await freshDb()
    vi.stubEnv('TURN_MAX_ATTEMPTS', '3')
    try {
      const { id } = await db.chat.createConversation(U, 'Retry')
      const msg = await db.chat.addMessage(U, id, 'u1', 'Run', '10:00')
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      await turns.start({ userId: U, conversationId: id, messageId: msg.id, segments: [{ speakerId: 1, text: msg.text }] })
      for (let i = 0; i < 3; i++) {
        expect(llm.requests).toHaveLength(i + 1)
        await llm.handlers[i]!.onError('runner unavailable')
        await llm.handlers[i]!.onError('late duplicate')
        await turns.idle()
      }
      expect(llm.requests).toHaveLength(3)
      const report = await db.chat.turnStages(U, id)
      expect(report?.limits?.used.attempts).toBe(3)
      expect(report?.limits?.stopReason).toBe('limit_reached')
      expect(report?.stages.filter(row => row.kind === 'model')).toMatchObject([1, 2, 3].map(attempt => ({
        turnId: report!.turnId, stageId: 'model', attempt, status: 'error',
        errorReason: 'runner_unavailable', recovery: attempt === 3 ? 'stop' : 'retry'
      })))
      expect(await db.chat.listQueuedTurns(U, id)).toMatchObject([{ status: 'failed' }])
    } finally { vi.unstubAllEnvs(); await db.close() }
  })

  it('waits and repeats a turn the provider refused for too many requests, once', async () => {
    const db = await freshDb()
    try {
      const { id } = await db.chat.createConversation(U, 'Busy')
      const msg = await db.chat.addMessage(U, id, 'u1', 'Run', '10:00')
      const llm = controlled(), errors: string[] = []
      const turns = createTurnManager({ db, claude: llm.client, busyPauseMs: 1, onTurnError: (_user, _id, message) => { errors.push(message) } })
      await turns.start({ userId: U, conversationId: id, messageId: msg.id, segments: [{ speakerId: 1, text: msg.text }] })
      await llm.handlers[0]!.onError('exceeded retry limit, last status: 429 Too Many Requests')
      await vi.waitFor(() => expect(llm.requests).toHaveLength(2))
      expect(errors).toEqual([])
      await llm.handlers[1]!.onError('exceeded retry limit, last status: 429 Too Many Requests')
      await turns.idle()
      expect(llm.requests).toHaveLength(2)
      expect(errors).toHaveLength(1)
      expect((await db.chat.turnStages(U, id))?.stages.filter(row => row.kind === 'model')).toMatchObject([
        { attempt: 1, errorReason: 'provider_busy', recovery: 'retry' }, { attempt: 2, errorReason: 'provider_busy', recovery: 'switch_model' }])
    } finally { await db.close() }
  })

  it('keeps the question and refuses the other m5 model until one recovery attempt succeeds', async () => {
    const db = await freshDb()
    try {
      let time = 0
      const availability = new ModelAvailability(() => time)
      const llm = controlled(), errors: string[] = []
      const turns = createTurnManager({ db, claude: llm.client, availability })
      turns.subscribe(message => { if (message.t === 'claude.error') errors.push(message.message) })
      const qwen = 'qwen-4-35b-a3b-direct', inkling = 'inkling-2-mini-direct'
      async function send(model: typeof qwen | typeof inkling) {
        await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: 'claude', model })
        const { id } = await db.chat.createConversation(U, 'Local')
        const msg = await db.chat.addMessage(U, id, 'u1', 'Question', '10:00')
        await turns.start({ userId: U, conversationId: id, messageId: msg.id, segments: [{ speakerId: 1, text: msg.text }] })
        return id
      }
      const first = await send(qwen)
      await llm.handlers[0]!.onError('Model endpoint is unreachable: fetch failed')
      await turns.idle()
      expect((await db.chat.turnStages(U, first))?.stages.find(row => row.kind === 'model')).toMatchObject({
        errorReason: 'model_unavailable', recovery: 'switch_model' })
      expect(availability.blocked('claude', inkling)).toBe(true)
      time = 59_999
      const second = await send(inkling)
      expect(llm.requests).toHaveLength(1)
      expect(errors).toEqual([expect.stringContaining('Модель Qwen 4 сейчас недоступна'),
        expect.stringContaining('Модель Inkling 2 mini сейчас недоступна')])
      expect(await db.chat.listMessages(U, second)).toContainEqual(expect.objectContaining({ text: 'Question' }))
      time++
      await send(inkling)
      await send(qwen)
      expect(llm.requests).toHaveLength(2)
      await llm.handlers[1]!.onDone('Recovered')
      await turns.idle()
      expect(availability.blocked('claude', qwen)).toBe(false)
    } finally { await db.close() }
  })

  it('tells the user that the machine with the model is off without repeating the turn', async () => {
    const db = await freshDb()
    try {
      const { id } = await db.chat.createConversation(U, 'Offline model')
      const msg = await db.chat.addMessage(U, id, 'u1', 'Run', '10:00')
      const llm = controlled(), errors: string[] = []
      const turns = createTurnManager({ db, claude: llm.client, onTurnError: (_user, _id, message) => { errors.push(message) } })
      await turns.start({ userId: U, conversationId: id, messageId: msg.id, segments: [{ speakerId: 1, text: msg.text }] })
      await llm.handlers[0]!.onError('Model endpoint is unreachable: fetch failed')
      await turns.idle()
      expect(llm.requests).toHaveLength(1)
      expect(errors).toEqual([expect.stringMatching(/^Модель .+ сейчас недоступна/)])
      expect((await db.chat.turnStages(U, id))?.stages.find(row => row.kind === 'model')).toMatchObject({
        errorReason: 'model_unavailable', recovery: 'switch_model' })
      expect(await db.chat.listQueuedTurns(U, id)).toMatchObject([{ status: 'failed' }])
    } finally { await db.close() }
  })

  it.each(['pending', 'completed', 'cancel', 'limit'])('never repeats a tool-bearing attempt (%s)', async mode => {
    const db = await freshDb()
    if (mode === 'limit') vi.stubEnv('TURN_MAX_TOOL_CALLS', '1')
    try {
      const { id } = await db.chat.createConversation(U, 'Tools')
      const msg = await db.chat.addMessage(U, id, 'u1', 'Run', '10:00')
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      await turns.start({ userId: U, conversationId: id, messageId: msg.id, segments: [{ speakerId: 1, text: msg.text }] })
      const stream = llm.handlers[0]!
      stream.onActivity?.({ kind: 'tool_use', tool: 'write', toolUseId: 'a', summary: '', raw: '{}' })
      if (mode === 'completed') stream.onActivity?.({ kind: 'tool_result', toolUseId: 'a', summary: '', detail: 'done', raw: '{}' })
      if (mode === 'cancel') await turns.cancel(id)
      await stream.onError('runner unavailable')
      stream.onActivity?.({ kind: 'tool_use', tool: 'late', summary: '', raw: '{}' })
      await turns.idle()
      const report = await db.chat.turnStages(U, id)
      expect(report?.stages.filter(row => row.kind === 'tool')).toMatchObject([
        { toolName: 'write', status: mode === 'completed' ? 'completed' : 'cancelled' }
      ])
      expect(report?.stages.find(row => row.kind === 'model')).toMatchObject({
        recovery: 'stop', errorReason: mode === 'limit' ? 'limit_reached' : mode === 'cancel' ? 'cancelled' : 'runner_unavailable'
      })
      expect(report?.limits?.used.toolCalls).toBe(1)
      expect(llm.requests).toHaveLength(1)
    } finally { vi.unstubAllEnvs(); await db.close() }
  })

  it('does not recover a lost session after a completed tool call', async () => {
    const db = await freshDb()
    try {
      await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: 'codex' })
      const { id } = await db.chat.createConversation(U, 'Tools')
      await db.chat.setClaudeSession(U, id, 'codex:01a0423d-0b8d-7931-ba8f-c7282aa63583')
      const msg = await db.chat.addMessage(U, id, 'u1', 'Run', '10:00')
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client, codex: llm.client })
      await turns.start({ userId: U, conversationId: id, messageId: msg.id, segments: [{ speakerId: 1, text: msg.text }] })
      expect(llm.requests[0]?.sessionId).toBeTruthy()
      const stream = llm.handlers[0]!
      stream.onActivity?.({ kind: 'tool_use', tool: 'write', toolUseId: 'w', summary: '', raw: '{}' })
      stream.onActivity?.({ kind: 'tool_result', toolUseId: 'w', detail: 'done', summary: '', raw: '{}' })
      await stream.onError('thread/resume failed: no rollout found for thread id x')
      await turns.idle()
      expect(llm.requests).toHaveLength(1)
      expect((await db.chat.turnStages(U, id))?.stages.find(row => row.kind === 'model')).toMatchObject({
        status: 'error', attempt: 1, recovery: 'stop'
      })
      expect(await db.chat.listQueuedTurns(U, id)).toMatchObject([{ status: 'failed' }])
    } finally { await db.close() }
  })

  it('stops at the turn deadline even after receiving the first event', async () => {
    const db = await freshDb()
    const { id } = await db.chat.createConversation(U, 'Deadline')
    vi.stubEnv('TURN_MAX_DURATION_MS', '5000')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      await turns.start({ userId: U, conversationId: id, segments: [{ speakerId: 1, text: 'Run' }] })
      llm.handlers[0]!.onDelta('started')
      await vi.advanceTimersByTimeAsync(5001)
      await turns.idle()
      expect(llm.cancels()).toBe(1)
      expect(llm.requests).toHaveLength(1)
      expect((await db.chat.turnStages(U, id))?.stages.find(row => row.kind === 'model'))
        .toMatchObject({ errorReason: 'limit_reached', recovery: 'stop' })
    } finally { vi.useRealTimers(); vi.unstubAllEnvs(); await db.close() }
  })

  it('uses the same Claude session delta for budget, message and pinned totals', async () => {
    const db = await freshDb()
    vi.stubEnv('TURN_MAX_COST_USD', '0.06')
    try {
      const { id } = await db.chat.createConversation(U, 'Session')
      await db.chat.setConversationAssistantMode(U, id, 'workspace')
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      const sid = randomUUID()
      for (const [index, amount] of [0.037, 0.086].entries()) {
        const msg = await db.chat.addMessage(U, id, 'u1', 'Run', '10:00')
        await turns.start({ userId: U, conversationId: id, messageId: msg.id, segments: [{ speakerId: 1, text: msg.text }] })
        if (index) expect(llm.requests[index]?.sessionId).toBe(sid)
        await llm.handlers[index]!.onSession(sid)
        await llm.handlers[index]!.onDone('Answer', { costUsd: amount, claudeSessionCostUsd: amount })
        await turns.idle()
        expect(await db.chat.lastClaudeSessionCost(id, sid)).toBe(amount)
      }
      expect(await db.chat.lastClaudeSessionCost(id, randomUUID())).toBeNull()
      const stages = await db.chat.turnStages(U, id)
      expect(stages?.limits?.used.costUsd).toBe(0.049)
      expect(stages?.stages.find(stage => stage.kind === 'model')?.costUsd).toBe(0.049)
      expect((await db.chat.listMessages(U, id)).at(-1)?.meta?.costUsd).toBe(0.049)
      const report = await db.chat.studioUsageReport(U, { scope: 'work', period: 'all' }, Date.now() + 100)
      expect(report.totals.costUsd).toBeCloseTo(0.086, 10)
      await db.chat.addMessage(U, id, 'ai', 'Legacy reply', '10:01', 'claude', { sessionId: sid, costUsd: 0.045 })
      expect(await db.chat.lastClaudeSessionCost(id, sid)).toBeNull()
    } finally { vi.unstubAllEnvs(); await db.close() }
  })

  it('carries spend to the next attempt and stops on a cumulative budget boundary', async () => {
    const db = await freshDb()
    vi.stubEnv('TURN_MAX_COST_USD', '1')
    vi.stubEnv('TURN_MAX_ATTEMPTS', '4')
    try {
      const { id } = await db.chat.createConversation(U, 'Budget')
      const msg = await db.chat.addMessage(U, id, 'u1', 'Run', '10:00')
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      await turns.start({ userId: U, conversationId: id, messageId: msg.id, segments: [{ speakerId: 1, text: msg.text }] })
      const usage = { costUsd: 0.5, inputTokens: 10 }
      llm.handlers[0]!.onUsage?.(usage)
      llm.handlers[0]!.onUsage?.(usage)
      await llm.handlers[0]!.onError('runner unavailable')
      await turns.idle()
      expect(llm.requests).toHaveLength(2)
      llm.handlers[1]!.onUsage?.(usage)
      await llm.handlers[1]!.onError('runner unavailable')
      await turns.idle()
      expect(llm.requests).toHaveLength(2)
      expect(llm.cancels()).toBe(1)
      const report = await db.chat.turnStages(U, id)
      expect(report?.limits?.used).toMatchObject({ costUsd: 1, attempts: 2 })
      expect(report?.stages.filter(row => row.kind === 'model')).toMatchObject([
        { attempt: 1, recovery: 'retry' }, { attempt: 2, recovery: 'stop', errorReason: 'budget_exhausted' }
      ])
    } finally { vi.unstubAllEnvs(); await db.close() }
  })

  it('rejects a zero budget before sending anything', async () => {
    const db = await freshDb()
    vi.stubEnv('TURN_MAX_COST_USD', '0')
    try {
      const { id } = await db.chat.createConversation(U, 'Budget')
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      await turns.start({ userId: U, conversationId: id, segments: [{ speakerId: 1, text: 'Run' }] })
      await turns.idle()
      expect(llm.requests).toHaveLength(0)
      expect(await db.chat.turnStages(U, id)).toMatchObject({
        stages: [{ errorReason: 'budget_exhausted', recovery: 'stop' }],
        limits: { configured: { maxCostUsd: 0 }, used: { attempts: 0 } }
      })
    } finally { vi.unstubAllEnvs(); await db.close() }
  })

  it.each(['denied', 'exception'] as const)('retains a dequeued request after admission %s', async (failure) => {
    const db = await freshDb()
    try {
      const cid = (await db.chat.createConversation(U, 'Queue admission recovery')).id
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      await turns.queueControl(U, { conversationId: cid, action: 'auto', autoSend: false })
      for (const text of ['Active', 'Recover me', 'Stay behind']) {
        const message = await db.chat.addMessage(U, cid, 'u1', text, '10:00')
        await turns.start({ userId: U, conversationId: cid, messageId: message.id, segments: [{ speakerId: 1, text }] })
      }
      await llm.handlers[0].onDone('Finished.')
      await turns.idle()
      const [head, tail] = await db.chat.listQueuedTurns(U, cid)
      const account = await db.identity.getUser(U)
      if (!account) throw new Error('test account missing')
      const getUser = vi.spyOn(db.identity, 'getUser')
      if (failure === 'exception') getUser.mockRejectedValueOnce(new Error('admission unavailable'))
      else getUser.mockResolvedValueOnce({ ...account, blocked: true })
      await turns.sendQueuedNow(U, cid, head.id)
      await turns.idle()
      getUser.mockRestore()
      const recovered = await db.chat.listQueuedTurns(U, cid)
      expect(recovered.map(item => item.messageId)).toEqual([head.messageId, tail.messageId])
      expect(recovered[0].status).toBe('failed')
      expect(await db.chat.isTurnQueuePaused(U, cid)).toBe(true)
      expect(llm.handlers).toHaveLength(1)
      await turns.sendQueuedNow(U, cid, recovered[0].id)
      await turns.idle()
      expect(llm.handlers).toHaveLength(2)
      await llm.handlers[1].onDone('Recovered.')
      await turns.idle()
      expect(llm.handlers).toHaveLength(2)
    } finally { vi.restoreAllMocks(); await db.close() }
  })

  it('does not release a paused queue for a stale Send now id', async () => {
    const db = await freshDb()
    try {
      const cid = (await db.chat.createConversation(U, 'Stale queue action')).id
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      const message = await db.chat.addMessage(U, cid, 'u1', 'Keep waiting', '10:00')
      await db.chat.enqueueTurn(U, cid, message.id, { segments: [{ speakerId: 1, text: message.text }] })
      await db.chat.setTurnQueuePaused(U, cid, true)
      const before = await db.chat.listQueuedTurns(U, cid)
      await turns.sendQueuedNow(U, cid, 'deleted-item')
      await turns.idle()
      expect(await db.chat.isTurnQueuePaused(U, cid)).toBe(true)
      expect(await db.chat.listQueuedTurns(U, cid)).toEqual(before)
      expect(llm.handlers).toHaveLength(0)
    } finally { await db.close() }
  })

  it('holds a manual first item until send now without changing auto-send', async () => {
    const db = await freshDb()
    try {
      const cid = (await db.chat.createConversation(U, 'Manual first')).id
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      const message = await db.chat.addMessage(U, cid, 'u1', 'Later', '10:00')
      await turns.start({ userId: U, conversationId: cid, messageId: message.id, queueOnly: true,
        segments: [{ speakerId: 1, text: 'Later' }] })
      await turns.idle()
      expect(llm.handlers).toHaveLength(0)
      const [head] = await db.chat.listQueuedTurns(U, cid)
      expect(head.messageId).toBe(message.id)
      expect(await db.chat.queuePreferences(U, cid)).toEqual({ autoSend: true, waiting: true })
      await turns.sendQueuedNow(U, cid, head.id)
      await turns.idle()
      expect(llm.handlers).toHaveLength(1)
      expect(await db.chat.queuePreferences(U, cid)).toEqual({ autoSend: true, waiting: false })
      await llm.handlers[0].onDone('Finished.')
      await turns.idle()
    } finally { await db.close() }
  })

  it('appends fresh submissions behind a manually waiting queue without releasing it', async () => {
    const db = await freshDb()
    try {
      const cid = (await db.chat.createConversation(U, 'Waiting queue FIFO')).id
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      await turns.queueControl(U, { conversationId: cid, action: 'auto', autoSend: false })
      const submit = async (text: string) => {
        const message = await db.chat.addMessage(U, cid, 'u1', text, '10:00')
        await turns.start({ userId: U, conversationId: cid, messageId: message.id, segments: [{ speakerId: 1, text }] })
        return message.id
      }
      await submit('Active request')
      const second = await submit('Waiting request')
      await llm.handlers[0].onDone('Finished.')
      await turns.idle()
      await turns.queueControl(U, { conversationId: cid, action: 'wait' })
      const third = await submit('New request')
      await turns.idle()
      expect(llm.handlers).toHaveLength(1)
      expect((await db.chat.listQueuedTurns(U, cid)).map(item => item.messageId)).toEqual([second, third])
      expect(await db.chat.queuePreferences(U, cid)).toEqual({ autoSend: false, waiting: true })
      const [head] = await db.chat.listQueuedTurns(U, cid)
      await turns.sendQueuedNow(U, cid, head.id)
      await turns.idle()
      expect(llm.handlers).toHaveLength(2)
      expect(llm.requests[1].prompt).toContain('Waiting request')
      await llm.handlers[1].onDone('Finished.')
      await turns.idle()
      expect(llm.handlers).toHaveLength(2)
      expect((await db.chat.listQueuedTurns(U, cid)).map(item => item.messageId)).toEqual([third])
    } finally { await db.close() }
  })

  it('asks again after forcing a queued item into an active turn while manual waiting is set', async () => {
    const db = await freshDb()
    try {
      const cid = (await db.chat.createConversation(U, 'Forced queue approval')).id
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      const snapshots: Array<{ autoSend: boolean; waiting: boolean; approvalId?: string }> = []
      turns.subscribe(event => {
        if (event.t === 'claude.queue' && event.control) snapshots.push(event.control)
      })
      await turns.queueControl(U, { conversationId: cid, action: 'auto', autoSend: false })
      for (const text of ['Active request', 'Forced request', 'Remaining request']) {
        const message = await db.chat.addMessage(U, cid, 'u1', text, '10:00')
        await turns.start({ userId: U, conversationId: cid, messageId: message.id, segments: [{ speakerId: 1, text }] })
      }
      const [forced, remaining] = await db.chat.listQueuedTurns(U, cid)
      await turns.queueControl(U, { conversationId: cid, action: 'wait' })
      await turns.sendQueuedNow(U, cid, forced.id)
      await turns.idle()
      expect(llm.cancels()).toBe(1)
      expect(llm.handlers).toHaveLength(2)
      expect(await db.chat.queuePreferences(U, cid)).toEqual({ autoSend: false, waiting: false })
      expect(snapshots.at(-1)?.approvalId).toBeUndefined()
      await llm.handlers[1].onDone('Finished.')
      await turns.idle()
      expect(llm.handlers).toHaveLength(2)
      expect(snapshots.at(-1)).toEqual({ autoSend: false, waiting: false, approvalId: remaining.id })
      expect((await db.chat.listQueuedTurns(U, cid)).map(item => item.id)).toEqual([remaining.id])
    } finally { await db.close() }
  })

  it('persists a question arriving during deployment and starts it once in the new Core', async () => {
    const db = await freshDb()
    try {
      const { id } = await db.chat.createConversation(U, 'Deploy')
      const llm = controlled()
      const old = createTurnManager({ db, claude: llm.client })
      const notices: string[] = []
      old.subscribe(frame => { if (frame.t === 'claude.error') notices.push(frame.message) })
      old.holdStarts()
      const message = await db.chat.addMessage(U, id, 'u1', 'Keep this', '10:00')
      await old.start({ userId: U, conversationId: id, messageId: message.id, reservedTurnId: 'saved',
        segments: [{ speakerId: 1, text: 'Keep this' }] })
      await old.resumeQueues(U)
      expect(llm.handlers).toHaveLength(0)
      expect(notices.join()).toContain('после обновления')
      let now = Date.now()
      const fresh = createTurnManager({ db, claude: llm.client, now: () => now })
      await fresh.resumeDeploymentQueue()
      await fresh.idle()
      await fresh.resumeQueues(U)
      expect(llm.handlers).toHaveLength(1)
      expect(llm.requests[0].prompt).toContain('Keep this')
      now += 950_000
      await llm.handlers[0].onDelta('still working')
      expect(fresh.userTurns('operator')).toMatchObject([{ userId: U, lastActivityAt: now }])
      await llm.handlers[0].onDone('Finished.')
      await fresh.idle()
      expect((await db.chat.listMessages(U, id)).at(-1)?.meta?.turnId).toBe('saved')
    } finally { await db.close() }
  })

  it('requires one approval per queued turn, persists Wait, and resumes only the selected item', async () => {
    const db = await freshDb()
    try {
      const conversation = await db.chat.createConversation(U, 'Queue consent')
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      const cid = conversation.id
      await turns.queueControl(U, { conversationId: cid, action: 'auto', autoSend: false })
      for (const text of ['First request', 'Second request', 'Third request']) {
        const message = await db.chat.addMessage(U, cid, 'u1', text, '10:00')
        await turns.start({ userId: U, conversationId: cid, messageId: message.id, segments: [{ speakerId: 1, text }] })
      }
      await llm.handlers[0].onDone('Finished.')
      await turns.idle()
      expect(llm.handlers).toHaveLength(1)
      const items = await db.chat.listQueuedTurns(U, cid)
      expect(items).toHaveLength(2)
      await turns.queueControl(U, { conversationId: cid, action: 'wait' })
      const resumed = createTurnManager({ db, claude: llm.client })
      await resumed.resumeQueues(U)
      await resumed.idle()
      expect(await db.chat.queuePreferences(U, cid)).toEqual({ autoSend: false, waiting: true })
      expect(llm.handlers).toHaveLength(1)
      await resumed.sendQueuedNow(U, cid, items[1].id)
      await resumed.idle()
      expect(llm.requests[1].prompt).toContain('Third request')
      await llm.handlers[1].onDone('Finished.')
      await resumed.idle()
      expect(llm.handlers).toHaveLength(2)
      expect(await db.chat.queuePreferences(U, cid)).toEqual({ autoSend: false, waiting: false })
      await resumed.queueControl(U, { conversationId: cid, action: 'approve', id: items[0].id })
      await resumed.queueControl(U, { conversationId: cid, action: 'approve', id: items[0].id })
      await resumed.idle()
      expect(llm.handlers).toHaveLength(3)
      expect(llm.requests[2].prompt).toContain('Second request')
      expect(await db.chat.listQueuedTurns(U, cid)).toHaveLength(0)
      await llm.handlers[2].onDone('Finished.')
      await resumed.idle()
    } finally { await db.close() }
  })

  it('enabling automatic sending releases FIFO while an outstanding model question still blocks approval', async () => {
    const db = await freshDb()
    try {
      const conversation = await db.chat.createConversation(U, 'Queue gates')
      const cid = conversation.id
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      await turns.queueControl(U, { conversationId: cid, action: 'auto', autoSend: false })
      for (const text of ['First request', 'Second request']) {
        const message = await db.chat.addMessage(U, cid, 'u1', text, '10:00')
        await turns.start({ userId: U, conversationId: cid, messageId: message.id, segments: [{ speakerId: 1, text }] })
      }
      await llm.handlers[0].onDone('Finished.')
      await turns.idle()
      expect(llm.handlers).toHaveLength(1)
      await turns.queueControl(U, { conversationId: cid, action: 'auto', autoSend: true })
      await turns.idle()
      expect(llm.handlers).toHaveLength(2)
      const message = await db.chat.addMessage(U, cid, 'u1', 'Third request', '10:01')
      await turns.start({ userId: U, conversationId: cid, messageId: message.id, segments: [{ speakerId: 1, text: message.text }] })
      await llm.handlers[1].onDone('Выберите вариант: (1 / 2)')
      await turns.idle()
      const [item] = await db.chat.listQueuedTurns(U, cid)
      await turns.queueControl(U, { conversationId: cid, action: 'approve', id: item.id })
      await turns.idle()
      expect(llm.handlers).toHaveLength(2)
      expect(await db.chat.listQueuedTurns(U, cid)).toHaveLength(1)
    } finally { await db.close() }
  })

  it.each([false, true])('queues composer input behind a question (existing backlog: %s)', async (backlog) => {
    const db = await freshDb()
    try {
      const cid = (await db.chat.createConversation(U, 'Questions gate')).id
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      const send = async (text: string) => {
        const message = await db.chat.addMessage(U, cid, 'u1', text, '10:00')
        await turns.start({ userId: U, conversationId: cid, messageId: message.id, segments: [{ speakerId: 1, text }] })
        return message
      }
      await send('Ask for a choice')
      if (backlog) await send('Earlier queued topic')
      await llm.handlers[0].onDone('Выберите вариант: (1 / 2)')
      await turns.idle()
      const question = await db.chat.pendingUserInput(U, cid)
      expect(question).toBeDefined()
      await turns.queueControl(U, { conversationId: cid, action: 'wait' })
      const answer = await send('My answer or a new topic')
      expect(llm.handlers).toHaveLength(1)
      const items = await db.chat.listQueuedTurns(U, cid)
      expect(items.at(-1)?.messageId).toBe(answer.id)
      expect(items).toHaveLength(backlog ? 2 : 1)
      expect(await db.chat.queuePreferences(U, cid)).toEqual({ autoSend: false, waiting: true })
      const resumed = createTurnManager({ db, claude: llm.client })
      await resumed.resumeQueues(U)
      await resumed.sendQueuedNow(U, cid, 'deleted-item')
      await resumed.idle()
      expect((await db.chat.pendingUserInput(U, cid))?.id).toBe(question!.id)
      expect(llm.handlers).toHaveLength(1)
      const selected = items.at(-1)!
      await resumed.sendQueuedNow(U, cid, selected.id)
      await resumed.idle()
      expect(llm.handlers).toHaveLength(2)
      expect(llm.requests[1].prompt).toContain(answer.text)
      expect(await db.chat.pendingUserInput(U, cid)).toBeUndefined()
      await llm.handlers[1].onDone('Finished.')
      await resumed.idle()
      expect(llm.handlers).toHaveLength(2)
      expect(await db.chat.queuePreferences(U, cid)).toEqual({ autoSend: false, waiting: false })
      expect((await db.chat.listQueuedTurns(U, cid)).map(item => item.id)).toEqual(items.slice(0, -1).map(item => item.id))
    } finally { await db.close() }
  })

  const editorContext = '\n\n[Контекст редактора Make] Выбрана корзина'
  it.each([
    { action: 'Да, продолжить', kind: 'answer' },
    { action: 'Закрыть без ответа', kind: 'close' },
    { action: '/dismiss', kind: 'dismiss' },
    { action: '/dismiss' + editorContext, kind: 'dismiss' },
    { action: '/dismiss в тексте' + editorContext, kind: 'queued' },
    { action: '/DISMISS' + editorContext, kind: 'queued' }
  ])('handles Make form action $action', async ({ action, kind }) => {
    const db = await freshDb()
    try {
      const { id } = await db.chat.createConversation(U, 'Make', 'make')
      const settings = await db.settings.getSettings(U)
      await db.settings.saveSettings(U, { ...settings, model: 'sonnet', contextPresets: [
        { id: 'qa', name: 'QA test', assistantMode: 'chat', model: 'claude:haiku', disabled: ['instruction-console'] }
      ] })
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      const send = async (text: string, answerQuestionId?: string) => {
        const message = await db.chat.addMessage(U, id, 'u1', text, '10:00')
        await turns.start({ userId: U, conversationId: id, messageId: message.id, answerQuestionId,
          segments: [{ speakerId: 1, text }] })
      }
      await db.chat.addMessage(U, id, 'u1', 'unrelated history', '09:59')
      await send('/mode "QA test" Проверь корзину')
      expect(llm.requests[0]?.model).toContain('haiku')
      await llm.handlers[0].onDone('```questions\n[{"q":"Продолжить проверку?","options":["Да, продолжить","Нет"]}]\n```')
      await turns.idle()
      const question = await db.chat.pendingUserInput(U, id)
      expect(question?.text).toContain('Закрыть без ответа')
      await send(action, kind === 'answer' || kind === 'close' ? question!.id : undefined)
      if (kind === 'queued') {
        expect((await db.chat.pendingUserInput(U, id))?.id).toBe(question!.id)
        expect(await db.chat.listQueuedTurns(U, id)).toHaveLength(1)
        expect(llm.requests).toHaveLength(1)
        return
      }
      expect(await db.chat.pendingUserInput(U, id)).toBeUndefined()
      expect(await db.chat.listQueuedTurns(U, id)).toEqual([])
      if (kind === 'answer') {
        expect(llm.requests[1]?.model).toContain('haiku')
        expect(llm.requests[1]?.prompt).toContain('Продолжить проверку?')
        expect(llm.requests[1]?.prompt).not.toContain('unrelated history')
        await llm.handlers[1].onDone('Готово')
        await turns.idle()
      } else {
        expect(llm.requests).toHaveLength(1)
        expect((await db.chat.getMessage(U, id, question!.id))?.meta?.userInput).toEqual({ dismissed: true })
      }
      await send('Новая задача')
      expect(llm.requests.at(-1)?.model).toContain('sonnet')
    } finally { await db.close() }
  })

  it.each([
    { matching: true, backlog: false, starts: true },
    { matching: false, backlog: false, starts: false },
    { matching: true, backlog: true, starts: false }
  ])('form answer admission (matching: $matching, backlog: $backlog)', async ({ matching, backlog, starts }) => {
    const db = await freshDb()
    try {
      const cid = (await db.chat.createConversation(U, 'Form answer')).id
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      const send = async (text: string, answerQuestionId?: string) => {
        const message = await db.chat.addMessage(U, cid, 'u1', text, '10:00')
        await turns.start({ userId: U, conversationId: cid, messageId: message.id, answerQuestionId,
          segments: [{ speakerId: 1, text }] })
        return message.id
      }
      await send('Ask for confirmation')
      const earlier = backlog ? [await send('Earlier topic')] : []
      await llm.handlers[0].onDone('```questions\n[{"q":"Start?","options":["Yes","No"]}]\n```')
      await turns.idle()
      const question = await db.chat.pendingUserInput(U, cid)
      expect(question).toBeDefined()
      const answer = await send('Yes', matching ? question!.id : 'other-question')
      await turns.idle()
      expect(llm.handlers).toHaveLength(starts ? 2 : 1)
      expect((await db.chat.listQueuedTurns(U, cid)).map(item => item.messageId))
        .toEqual(starts ? [] : [...earlier, answer])
      expect((await db.chat.pendingUserInput(U, cid))?.id).toBe(starts ? undefined : question!.id)
      const saved = (await db.chat.listMessages(U, cid)).find(message => message.id === question!.id)
      expect(saved?.meta?.userInput?.answeredBy).toBe(starts ? answer : undefined)
    } finally { await db.close() }
  })

  it('explicit selection releases a legacy question and a repeated question still holds FIFO', async () => {
    const db = await freshDb()
    try {
      const cid = (await db.chat.createConversation(U, 'Legacy choice')).id
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      await turns.queueControl(U, { conversationId: cid, action: 'auto', autoSend: false })
      const first = await db.chat.addMessage(U, cid, 'u1', 'Ask for a choice', '10:00')
      await turns.start({ userId: U, conversationId: cid, messageId: first.id, segments: [{ speakerId: 1, text: first.text }] })
      for (const text of ['Keep waiting', 'A different topic']) {
        const message = await db.chat.addMessage(U, cid, 'u1', text, '10:01')
        await turns.start({ userId: U, conversationId: cid, messageId: message.id, segments: [{ speakerId: 1, text }], attachments: ['queue-file'] })
      }
      await llm.handlers[0].onDone('Finished.')
      await turns.idle()
      await db.chat.addMessage(U, cid, 'ai', 'Выберите вариант: (1 / 2)', '10:02')
      const resumed = createTurnManager({ db, claude: llm.client })
      await resumed.queueControl(U, { conversationId: cid, action: 'auto', autoSend: true })
      await resumed.resumeQueues(U)
      const [head, selected] = await db.chat.listQueuedTurns(U, cid)
      expect(llm.handlers).toHaveLength(1)
      await resumed.sendQueuedNow(U, cid, selected.id)
      await resumed.idle()
      expect(llm.handlers).toHaveLength(2)
      expect(llm.requests[1].prompt).toContain('A different topic')
      expect(await db.chat.pendingUserInput(U, cid)).toBeUndefined()
      expect((await db.chat.listQueuedTurns(U, cid)).map(item => item.id)).toEqual([head.id])
      expect((await db.chat.queuedTurnPayload(U, cid, head.id))?.attachments).toEqual(['queue-file'])
      await llm.handlers[1].onDone('Выберите вариант: (A / B)')
      await resumed.idle()
      expect(await db.chat.pendingUserInput(U, cid)).toBeDefined()
      await resumed.resumeQueues(U)
      expect(llm.handlers).toHaveLength(2)
      await resumed.sendQueuedNow(U, cid, head.id)
      await resumed.idle()
      expect(llm.handlers).toHaveLength(3)
      await llm.handlers[2].onDone('Finished.')
      await resumed.idle()
      expect(await db.chat.listQueuedTurns(U, cid)).toEqual([])
    } finally { await db.close() }
  })

  it('continues a public queue held by the unsettled previous turn once its subject is settled', async () => {
    const db = await freshDb()
    try {
      const conversation = await db.chat.createConversation(U, 'Public queue')
      const first = await db.chat.addMessage(U, conversation.id, 'u0', 'First', '10:00')
      const second = await db.chat.addMessage(U, conversation.id, 'u0', 'Second', '10:01')
      const llm = controlled()
      let pending = false
      const subject = (await db.identity.getAccountAccess(U))!.userId
      const wrap = vi.fn((client: LlmClient) => ({ send: (req: LlmRequest, handlers: LlmStreamHandlers) => {
        pending = true
        return client.send(req, handlers)
      } }))
      const turns = createTurnManager({ db, claude: llm.client, chatTextOnly: true,
        accounting: { wrap, hasPendingUser: (id: string) => id === subject && pending, stopsInBackground: () => true } as unknown as ChatAccounting })
      const queueEvents: Array<{ paused: boolean; pauseReason?: string }> = []
      turns.subscribe((m) => { if (m.t === 'claude.queue') queueEvents.push({ paused: m.paused, pauseReason: (m as { pauseReason?: string }).pauseReason }) })
      await turns.start({ userId: U, conversationId: conversation.id, messageId: first.id, segments: [{ speakerId: 1, text: first.text }] })
      await turns.start({ userId: U, conversationId: conversation.id, messageId: second.id, segments: [{ speakerId: 1, text: second.text }] })
      // The runner receipt lags behind the reply: the queue waits for settlement instead of failing.
      await llm.handlers[0].onDone('Reply 1')
      await turns.idle()
      expect(wrap).toHaveBeenCalledTimes(1)
      expect(await db.chat.isTurnQueuePaused(U, conversation.id)).toBe(true)
      // The UI must tell a wait for settlement from a queue stopped by an error.
      expect(queueEvents.filter(e => e.paused).at(-1)).toEqual({ paused: true, pauseReason: 'accounting' })
      pending = false
      await turns.resumeAfterAccounting('another-subject')
      expect(await db.chat.isTurnQueuePaused(U, conversation.id)).toBe(true)
      await turns.resumeAfterAccounting(subject!)
      await vi.waitFor(() => expect(wrap).toHaveBeenCalledTimes(2))
      expect(await db.chat.isTurnQueuePaused(U, conversation.id)).toBe(false)
      expect(await db.chat.listQueuedTurns(U, conversation.id)).toEqual([])
    } finally { await db.close() }
  })

  it('preserves a stopped public queue and rejects resume/send-now across conversations until stable-user settlement', async () => {
    const db = await freshDb()
    try {
      const conversation = await db.chat.createConversation(U, 'Public chat')
      const other = await db.chat.createConversation(U, 'Other chat')
      const active = await db.chat.addMessage(U, conversation.id, 'u0', 'Active', '10:00')
      const queued = await db.chat.addMessage(U, conversation.id, 'u0', 'Queued', '10:01')
      const elsewhere = await db.chat.addMessage(U, other.id, 'u0', 'Other request', '10:02')
      const llm = controlled()
      let pending = false
      const stableUserId = (await db.identity.getAccountAccess(U))!.userId
      const hasPendingUser = vi.fn((id: string) => id === stableUserId && pending)
      const wrap = vi.fn((client: LlmClient) => ({ send: (req: LlmRequest, handlers: LlmStreamHandlers) => {
        pending = true
        return client.send(req, handlers)
      } }))
      const turns = createTurnManager({ db, claude: llm.client, chatTextOnly: true,
        accounting: { wrap, hasPendingUser, stopsInBackground: (origin: string, delegated: boolean) => origin === 'chat' && !delegated } as unknown as ChatAccounting })
      const events: import('@voicechat/shared').ServerMessage[] = []
      turns.subscribe(event => events.push(event))
      await turns.start({ userId: U, conversationId: conversation.id, messageId: active.id, segments: [{ speakerId: 1, text: active.text }] })
      await turns.start({ userId: U, conversationId: conversation.id, messageId: queued.id, segments: [{ speakerId: 1, text: queued.text }] })
      const queueId = (await db.chat.listQueuedTurns(U, conversation.id))[0]!.id
      llm.handlers[0].onDelta('Visible partial')
      await turns.cancel(conversation.id); await turns.cancel(conversation.id)
      await turns.sendQueuedNow(U, conversation.id, queueId)
      await turns.resumeQueues(U)
      await turns.start({ userId: U, conversationId: other.id, messageId: elsewhere.id, segments: [{ speakerId: 1, text: elsewhere.text }] })
      await turns.idle()
      expect(wrap).toHaveBeenCalledTimes(1)
      expect(hasPendingUser).toHaveBeenCalledWith(stableUserId)
      expect(await db.chat.isTurnQueuePaused(U, conversation.id)).toBe(true)
      expect(await db.chat.listQueuedTurns(U, conversation.id)).toEqual([expect.objectContaining({ id: queueId, messageId: queued.id, status: 'queued', text: queued.text })])
      // A question sent while the stopped answer is still settling waits in the paused queue instead of failing.
      expect(events.filter(event => event.t === 'claude.error' && event.conversationId === other.id)).toEqual([])
      expect(await db.chat.isTurnQueuePaused(U, other.id)).toBe(true)
      expect(await db.chat.listQueuedTurns(U, other.id)).toEqual([expect.objectContaining({ messageId: elsewhere.id, status: 'queued' })])
      expect(events).toContainEqual(expect.objectContaining({ t: 'claude.queue', conversationId: other.id, pauseReason: 'accounting' }))
      llm.handlers[0].onDelta('Hidden'); llm.handlers[0].onDone('Hidden complete'); llm.handlers[0].onError('Hidden failure')
      await turns.idle()
      const answers = (await db.chat.listMessages(U, conversation.id)).filter(message => message.role === 'ai')
      expect(answers).toEqual([expect.objectContaining({ text: 'Visible partial', meta: expect.objectContaining({ interrupted: true }) })])
      expect(events.filter(event => event.t === 'claude.done')).toHaveLength(1)
      pending = false
      await turns.resumeQueues(U); await turns.idle()
      expect(wrap).toHaveBeenCalledTimes(1)
      await turns.sendQueuedNow(U, conversation.id, queueId); await turns.idle()
      expect(wrap).toHaveBeenCalledTimes(2)
      expect(await db.chat.listQueuedTurns(U, conversation.id)).toEqual([])
      llm.handlers[1].onDone('Next complete'); pending = false
      await turns.idle()
    } finally { await db.close() }
  })

  it('restores extracted public queue work when another conversation reserves the user before admission', async () => {
    const db = await freshDb()
    try {
      const conversation = await db.chat.createConversation(U, 'Queue admission race')
      const messages = await Promise.all(['First', 'Second'].map(text => db.chat.addMessage(U, conversation.id, 'u0', text, '10:00')))
      const payload = { segments: [{ speakerId: 1, text: 'First' }], verbose: true, execTarget: 'none', billingSession: { userId: 'subject', tenantId: 'tenant', sid: 'sid' } }
      await db.chat.enqueueTurn(U, conversation.id, messages[0].id, payload)
      await db.chat.enqueueTurn(U, conversation.id, messages[1].id, { segments: [{ speakerId: 1, text: 'Second' }] })
      let pending = false
      const take = db.chat.takeQueuedTurn.bind(db.chat)
      vi.spyOn(db.chat, 'takeQueuedTurn').mockImplementation(async (...args) => {
        const result = await take(...args)
        pending = true
        return result
      })
      const wrap = vi.fn((client: LlmClient) => client)
      const turns = createTurnManager({ db, claude: controlled().client, chatTextOnly: true,
        accounting: { wrap, hasPendingUser: () => pending, stopsInBackground: () => true } as unknown as ChatAccounting })
      await turns.resumeQueues(U); await turns.idle()
      expect(wrap).not.toHaveBeenCalled()
      expect(await db.chat.isTurnQueuePaused(U, conversation.id)).toBe(true)
      const queue = await db.chat.listQueuedTurns(U, conversation.id)
      expect(queue.map(item => [item.messageId, item.status])).toEqual(messages.map(message => [message.id, 'queued']))
      expect(await db.chat.queuedTurnPayload(U, conversation.id, queue[0].id)).toEqual(payload)
      expect(await db.chat.listMessages(U, conversation.id)).toEqual([])
    } finally { await db.close() }
  })

  it('restores merged send-now work if the original public execution becomes billable during the merge', async () => {
    const db = await freshDb()
    try {
      const conversation = await db.chat.createConversation(U, 'Send now admission race')
      const active = await db.chat.addMessage(U, conversation.id, 'u0', 'First', '10:00')
      const queued = await db.chat.addMessage(U, conversation.id, 'u0', 'Second', '10:01')
      const llm = controlled()
      let pending = false
      const wrap = vi.fn((client: LlmClient) => client)
      const turns = createTurnManager({ db, claude: llm.client, chatTextOnly: true,
        accounting: { wrap, hasPendingUser: () => pending, stopsInBackground: () => true } as unknown as ChatAccounting })
      await turns.start({ userId: U, conversationId: conversation.id, messageId: active.id, segments: [{ speakerId: 1, text: 'First' }] })
      await turns.start({ userId: U, conversationId: conversation.id, messageId: queued.id, segments: [{ speakerId: 1, text: 'Second' }] })
      const queueId = (await db.chat.listQueuedTurns(U, conversation.id))[0].id
      const merge = db.chat.mergeQueuedTurnIntoMessage.bind(db.chat)
      vi.spyOn(db.chat, 'mergeQueuedTurnIntoMessage').mockImplementation(async (...args) => {
        const result = await merge(...args)
        pending = true
        return result
      })
      await turns.sendQueuedNow(U, conversation.id, queueId)
      await vi.waitFor(async () => expect(await db.chat.isTurnQueuePaused(U, conversation.id)).toBe(true))
      expect(wrap).toHaveBeenCalledTimes(1)
      const queue = await db.chat.listQueuedTurns(U, conversation.id)
      expect(queue).toHaveLength(1)
      expect(queue[0]).toMatchObject({ text: 'First\n\nSecond', status: 'queued' })
      expect((await db.chat.queuedTurnPayload(U, conversation.id, queue[0].id))?.segments).toEqual([
        { speakerId: 1, text: 'First' }, { speakerId: 1, text: 'Second' }
      ])
    } finally { await db.close() }
  })

  it('starts the next public turn on a fresh thread after a background Stop', async () => {
    const db = await freshDb()
    try {
      const conversation = await db.chat.createConversation(U, 'Stop then ask')
      const question = await db.chat.addMessage(U, conversation.id, 'u0', 'Long answer', '10:00')
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client, chatTextOnly: true,
        accounting: { wrap: (client: LlmClient) => client, hasPendingUser: () => false, stopsInBackground: () => true } as unknown as ChatAccounting })
      await turns.start({ userId: U, conversationId: conversation.id, messageId: question.id, segments: [{ speakerId: 1, text: 'Long answer' }] })
      await llm.handlers[0].onSession('thread-1')
      expect((await db.chat.getConversation(U, conversation.id))?.claudeSessionId).toContain('thread-1')
      await turns.cancel(conversation.id)
      expect((await db.chat.getConversation(U, conversation.id))?.claudeSessionId ?? null).toBeNull()
    } finally { await db.close() }
  })

  it('keeps the first public queue item queued when Billing rejects an admission race', async () => {
    const db = await freshDb()
    try {
      const conversation = await db.chat.createConversation(U, 'Billing admission race')
      const messages = await Promise.all(['First', 'Second'].map(text => db.chat.addMessage(U, conversation.id, 'u0', text, '10:00')))
      for (const message of messages) await db.chat.enqueueTurn(U, conversation.id, message.id, { segments: [{ speakerId: 1, text: message.text }] })
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client, chatTextOnly: true,
        accounting: { wrap: (client: LlmClient) => client, hasPendingUser: () => false, stopsInBackground: () => true } as unknown as ChatAccounting })
      await turns.resumeQueues(U); await turns.idle()
      expect(llm.handlers).toHaveLength(1)
      await llm.handlers[0].onError(ACCOUNTING_PENDING_MESSAGE)
      await turns.idle()
      expect(await db.chat.isTurnQueuePaused(U, conversation.id)).toBe(true)
      expect((await db.chat.listQueuedTurns(U, conversation.id)).map(item => [item.messageId, item.status])).toEqual(messages.map(message => [message.id, 'queued']))
      expect(await db.chat.listMessages(U, conversation.id)).toEqual([])
      expect(llm.handlers).toHaveLength(1)
    } finally { await db.close() }
  })

  it('Stop завершает CLI, сохраняет partial и однократно продвигает очередь', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'queue')
    const activeMessage = await db.chat.addMessage(U, conversation.id, 'u1', 'Активный', '10:00')
    const queuedMessage = await db.chat.addMessage(U, conversation.id, 'u1', 'Следующий', '10:01')
    const llm = controlled()
    const turns = createTurnManager({ db: await db, claude: llm.client })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: activeMessage.id, segments: [{ speakerId: 1, text: 'Активный' }] })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: queuedMessage.id, segments: [{ speakerId: 1, text: 'Следующий' }] })
    await llm.handlers[0].onDelta('Часть ответа')
    await turns.cancel(conversation.id)
    await turns.idle()

    expect(llm.cancels()).toBe(1)
    expect(llm.handlers).toHaveLength(2)
    expect((await db.chat.listMessages(U, conversation.id)).find((message) => message.role === 'ai' && message.meta?.interrupted)).toMatchObject({ role: 'ai', text: 'Часть ответа', meta: { interrupted: true } })
    expect(await db.chat.isTurnQueuePaused(U, conversation.id)).toBe(false)
    expect(await db.chat.listQueuedTurns(U, conversation.id)).toEqual([])
    expect((await db.chat.listMessages(U, conversation.id)).at(-1)).toMatchObject({ id: queuedMessage.id, text: 'Следующий' })
    await llm.handlers[0].onDelta(' поздний токен')
    expect((await db.chat.listMessages(U, conversation.id)).find((message) => message.role === 'ai' && message.meta?.interrupted)?.text).toBe('Часть ответа')
    await turns.idle()
    db.close()
  })

  it('два одновременных start дают один CLI-ход и один элемент очереди', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'queue')
    const first = await db.chat.addMessage(U, conversation.id, 'u1', 'Первый', '10:00')
    const second = await db.chat.addMessage(U, conversation.id, 'u1', 'Второй', '10:01')
    const llm = controlled()
    const turns = createTurnManager({ db: await db, claude: llm.client })
    await Promise.all([
      await turns.start({ userId: U, conversationId: conversation.id, messageId: first.id, segments: [{ speakerId: 1, text: 'Первый' }] }),
      await turns.start({ userId: U, conversationId: conversation.id, messageId: second.id, segments: [{ speakerId: 1, text: 'Второй' }] }),
      await turns.start({ userId: U, conversationId: conversation.id, messageId: second.id, segments: [{ speakerId: 1, text: 'Второй' }] })
    ])
    expect(llm.handlers).toHaveLength(1)
    expect(await db.chat.listQueuedTurns(U, conversation.id)).toHaveLength(1)
    expect((await db.chat.listMessages(U, conversation.id)).map((message) => message.text)).toEqual(['Первый'])

    await llm.handlers[0].onDone('Ответ 1')
    await turns.idle()
    expect(llm.handlers).toHaveLength(2)
    expect((await db.chat.listMessages(U, conversation.id)).map((message) => message.text)).toEqual(['Первый', 'Ответ 1', 'Второй'])
    expect((await db.chat.listMessages(U, conversation.id))[2]?.id).toBe(second.id)
    await turns.idle()
    db.close()
  })

  it('сохраняет полный порядок очереди и запускает сообщения строго по нему', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'queue')
    const active = await db.chat.addMessage(U, conversation.id, 'u1', 'Активный', '10:00')
    const queued = await Promise.all(['A', 'B', 'C'].map(async (text, index) => await db.chat.addMessage(U, conversation.id, 'u1', text, `10:0${index + 1}`)))
    const llm = controlled()
    const turns = createTurnManager({ db: await db, claude: llm.client })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: active.id, segments: [{ speakerId: 1, text: active.text }] })
    for (const message of queued) {
      await turns.start({ userId: U, conversationId: conversation.id, messageId: message.id, segments: [{ speakerId: 1, text: message.text }] })
    }
    const snapshot = await db.chat.listQueuedTurns(U, conversation.id)
    await turns.reorderQueued(U, conversation.id, [snapshot[2]!.id, snapshot[0]!.id, snapshot[1]!.id])
    expect((await db.chat.listQueuedTurns(U, conversation.id)).map((item) => item.text)).toEqual(['C', 'A', 'B'])

    await llm.handlers[0]!.onDone('done')
    await turns.idle()
    expect(llm.handlers).toHaveLength(2)
    expect(llm.requests[1]?.prompt).toContain('C')
    expect((await db.chat.listQueuedTurns(U, conversation.id)).map((item) => item.text)).toEqual(['A', 'B'])
    await turns.idle()
    db.close()
  })

  it('a lost Codex thread is forgotten and the message is retried in a fresh thread', async () => {
    const db = await freshDb()
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: 'codex' })
    const conversation = await db.chat.createConversation(U, 'make')
    await db.chat.setClaudeSession(U, conversation.id, 'codex:01a0423d-0b8d-7931-ba8f-c7282aa63583')
    await db.chat.addMessage(U, conversation.id, 'u1', 'OLD-COLD-HISTORY' + 'x'.repeat(200_000), '09:00')
    const message = await db.chat.addMessage(U, conversation.id, 'u1', 'Сделай кнопку', '10:00')
    const llm = controlled()
    const errors: string[] = []
    const turns = createTurnManager({ db: await db, claude: llm.client, codex: llm.client })
    turns.subscribe((m) => { if (m.t === 'claude.error') errors.push(m.message) })

    await turns.start({ userId: U, conversationId: conversation.id, messageId: message.id, segments: [{ speakerId: 1, text: message.text }] })
    expect(llm.requests[0]?.sessionId).toBe('01a0423d-0b8d-7931-ba8f-c7282aa63583')
    await llm.handlers[0]!.onError('thread/resume: thread/resume failed: no rollout found for thread id 01a0423d-0b8d-7931-ba8f-c7282aa63583 (code -32600)')
    await turns.idle()

    expect(llm.handlers).toHaveLength(2)
    expect(llm.requests[1]?.sessionId ?? null).toBeNull()
    expect(llm.requests[1]?.prompt).toContain('Сделай кнопку')
    expect(llm.requests[1]?.prompt).toContain('1 ранних сообщений опущены')
    expect(llm.requests[1]?.prompt).not.toContain('OLD-COLD-HISTORY')
    expect(errors).toEqual([])
    expect(await db.chat.isTurnQueuePaused(U, conversation.id)).toBe(false)

    await llm.handlers[1]!.onError('thread/resume failed: no rollout found for thread id x')
    await turns.idle()
    expect((await db.chat.turnStages(U, conversation.id))?.stages.filter(row => row.kind === 'model')).toMatchObject([
      { stageId: 'model', attempt: 1, recovery: 'retry' },
      { stageId: 'model', attempt: 2, recovery: 'stop' }
    ])
    expect(llm.handlers).toHaveLength(2)
    expect(errors).toHaveLength(1)
    db.close()
  })

  it('a model API stand forgets a Claude session of a previous provider and retries on a fresh one', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'make')
    await db.chat.setClaudeSession(U, conversation.id, 'claude:11111111-2222-3333-4444-555555555555')
    const message = await db.chat.addMessage(U, conversation.id, 'u1', 'Сделай кнопку', '10:00')
    const llm = controlled()
    const errors: string[] = []
    const turns = createTurnManager({ db: await db, claude: llm.client, codex: llm.client, chatModelApi: true, modelApiTools: () => true })
    turns.subscribe((m) => { if (m.t === 'claude.error') errors.push(m.message) })

    await turns.start({ userId: U, conversationId: conversation.id, messageId: message.id, segments: [{ speakerId: 1, text: message.text }] })
    expect(llm.requests[0]?.sessionId).toBe('11111111-2222-3333-4444-555555555555')
    await llm.handlers[0]!.onError('No conversation found with session ID: 11111111-2222-3333-4444-555555555555')
    await turns.idle()

    expect(llm.handlers).toHaveLength(2)
    expect(llm.requests[1]?.sessionId ?? null).toBeNull()
    expect(llm.requests[1]?.prompt).toContain('Сделай кнопку')
    expect(errors).toEqual([])
    db.close()
  })

  it('Stop on a model API stand frees the conversation: the stopped answer is kept and the next message starts a fresh thread', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'stop')
    const first = await db.chat.addMessage(U, conversation.id, 'u1', 'Напиши статью', '10:00')
    const llm = controlled()
    const turns = createTurnManager({ db, claude: llm.client, chatModelApi: true })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: first.id, segments: [{ speakerId: 1, text: first.text }] })
    await llm.handlers[0]!.onSession('thread-one')
    await llm.handlers[0]!.onDelta('Начало статьи')
    await turns.cancel(conversation.id)

    const stopped = (await db.chat.listMessages(U, conversation.id)).find((m) => m.role === 'ai')
    expect(stopped).toMatchObject({ text: 'Начало статьи', meta: { interrupted: true, stopped: true, costPending: true } })
    expect((await db.chat.getConversation(U, conversation.id))?.claudeSessionId ?? null).toBeNull()

    const second = await db.chat.addMessage(U, conversation.id, 'u1', 'Короче', '10:01')
    await turns.start({ userId: U, conversationId: conversation.id, messageId: second.id, segments: [{ speakerId: 1, text: second.text }] })
    expect(llm.requests[1]?.sessionId ?? null).toBeNull()
    expect(llm.requests[1]?.prompt).toContain('Начало статьи')
    expect(llm.requests[1]?.prompt).toContain('Короче')
    await llm.handlers[1]!.onDone('Готово')
    await turns.idle()
    db.close()
  })

  it('Stop before the first text on a model API stand keeps an empty stopped answer that stays out of the next prompt', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'stop-empty')
    const first = await db.chat.addMessage(U, conversation.id, 'u1', 'Напиши статью', '10:00')
    const llm = controlled()
    const done: unknown[] = []
    const turns = createTurnManager({ db, claude: llm.client, chatModelApi: true })
    turns.subscribe((m) => { if (m.t === 'claude.done') done.push(m.message) })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: first.id, segments: [{ speakerId: 1, text: first.text }] })
    await turns.cancel(conversation.id)

    const stopped = (await db.chat.listMessages(U, conversation.id)).find((m) => m.role === 'ai')
    expect(stopped).toMatchObject({ text: '', meta: { interrupted: true, stopped: true, costPending: true } })
    expect(done).toEqual([expect.objectContaining({ id: stopped!.id })])
    expect(await db.chat.historyText(U, conversation.id)).toEqual([{ role: 'u1', text: 'Напиши статью' }, { role: 'ai', text: STOPPED_EMPTY_NOTE }])

    const second = await db.chat.addMessage(U, conversation.id, 'u1', 'Короче', '10:01')
    await turns.start({ userId: U, conversationId: conversation.id, messageId: second.id, segments: [{ speakerId: 1, text: second.text }] })
    expect(llm.requests[1]?.prompt).toContain('Короче')
    // The stopped request stays in the prompt as cancelled, so the model does not carry it out again.
    expect(llm.requests[1]?.prompt).toContain(STOPPED_EMPTY_NOTE)
    await llm.handlers[1]!.onDone('Готово')
    await turns.idle()
    db.close()
  })

  it('runs one turn across concurrent delivery, execution, saving and replay, then permits branch retry', async () => {
    const db = await freshDb()
    try {
      const { id: conversationId } = await db.chat.createConversation(U, 'redelivery')
      const msg = await db.chat.addMessage(U, conversationId, 'u1', 'Hello', '10:00')
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client, chatModelApi: true })
      const send = () => turns.start({ userId: U, conversationId, messageId: msg.id, segments: [{ speakerId: 1, text: msg.text }] })
      await Promise.all([send(), send()])
      await send()
      expect(llm.requests).toHaveLength(1)
      expect(await db.chat.listQueuedTurns(U, conversationId)).toEqual([])
      const saving = llm.handlers[0]!.onDone('First')
      await send()
      await saving
      await turns.idle()
      await send()
      expect(llm.requests).toHaveLength(1)
      expect(turns.active(U)).toEqual([])
      const answer = (await db.chat.listMessages(U, conversationId)).find(m => m.role === 'ai')!
      await db.chat.branchMessage(U, conversationId, answer.id, 'retry')
      await send()
      expect(llm.requests).toHaveLength(2)
      await llm.handlers[1]!.onDone('Second')
      await turns.idle()
    } finally { await db.close() }
  })

  it('a cold start ends at the message of its turn, not at a message queued behind it', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'queued-behind')
    const first = await db.chat.addMessage(U, conversation.id, 'u1', 'Напиши три предложения про лес', '10:00')
    const queued = await db.chat.addMessage(U, conversation.id, 'u1', 'Ответь одним словом: очередь', '10:00')
    expect(await db.chat.historyText(U, conversation.id, first.id)).toEqual([{ role: 'u1', text: first.text }])
    expect(await db.chat.historyText(U, conversation.id, queued.id)).toHaveLength(2)
    expect(await db.chat.historyText(U, conversation.id, 'missing')).toHaveLength(2)
    const llm = controlled()
    const turns = createTurnManager({ db, claude: llm.client, chatModelApi: true })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: first.id, segments: [{ speakerId: 1, text: first.text }] })
    expect(llm.requests[0]?.prompt).toContain('про лес')
    expect(llm.requests[0]?.prompt).not.toContain('очередь')
    await llm.handlers[0]!.onDone('Лес шумит.')
    await turns.idle()
    // The later message is the branch leaf, but the answer belongs to the first one.
    const reconnected = createTurnManager({ db, claude: llm.client, chatModelApi: true })
    const events: string[] = []
    reconnected.subscribe(frame => events.push(frame.t))
    const send = (messageId: string) => reconnected.start({ userId: U, conversationId: conversation.id, messageId,
      segments: [{ speakerId: 1, text: first.text }] })
    await send(first.id)
    expect(llm.requests).toHaveLength(1)
    await db.chat.enqueueTurn(U, conversation.id, queued.id, { segments: [{ speakerId: 1, text: queued.text }] })
    await send(queued.id)
    expect(events).toEqual([])
    expect(await db.chat.listQueuedTurns(U, conversation.id)).toHaveLength(1)
    db.close()
  })

  it('a partly written stopped answer is closed with a note in the next cold start', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'stopped-partial')
    await db.chat.addMessage(U, conversation.id, 'u1', 'Выполни sleep 40', '10:00')
    await db.chat.addMessage(U, conversation.id, 'ai', 'Запускаю', '10:00', 'claude', { interrupted: true, stopped: true })
    await db.chat.addMessage(U, conversation.id, 'ai', 'Обрыв', '10:00', 'claude', { interrupted: true })
    expect(await db.chat.historyText(U, conversation.id)).toEqual([
      { role: 'u1', text: 'Выполни sleep 40' },
      { role: 'ai', text: `Запускаю\n\n${STOPPED_PARTIAL_NOTE}` },
      { role: 'ai', text: 'Обрыв' }
    ])
    db.close()
  })

  it('a stopped model API answer gets its actual cost once the provider has settled the run', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'stop-cost')
    const first = await db.chat.addMessage(U, conversation.id, 'u1', 'Напиши статью', '10:00')
    const statuses: Array<{ state: 'running' | 'settling' | 'done'; costUsd?: number }> = [{ state: 'settling' }, { state: 'done', costUsd: 0.0123 }]
    const llm = controlled()
    const client: LlmClient = { send(req, h) { const handle = llm.client.send(req, h); return { ...handle, outcome: async () => statuses.shift() } } }
    const updates: Array<{ id: string; meta?: unknown }> = []
    const turns = createTurnManager({ db, claude: client, chatModelApi: true, stoppedCostPollMs: 5 })
    turns.subscribe((m) => { if (m.t === 'chat.message') updates.push(m.message) })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: first.id, segments: [{ speakerId: 1, text: first.text }] })
    await turns.cancel(conversation.id)
    const stopped = (await db.chat.listMessages(U, conversation.id)).find((m) => m.role === 'ai')!
    expect(stopped.meta).toMatchObject({ costPending: true })

    await vi.waitFor(() => expect(updates).toEqual([expect.objectContaining({ id: stopped.id, meta: expect.objectContaining({ costPending: false, costUsd: 0.0123, stopped: true }) })]))
    expect((await db.chat.listMessages(U, conversation.id)).find((m) => m.id === stopped.id)?.meta).toMatchObject({ costPending: false, costUsd: 0.0123 })
    await turns.idle()
    expect((await db.chat.turnStages(U, conversation.id))?.limits?.used.costUsd).toBe(0.0123)
    const settled = await db.chat.studioUsageReport(U, { scope: 'work', period: 'all' }, Date.now() + 100)
    expect(settled.totals.costUsd).toBe(0.0123)
    expect(statuses).toEqual([])
    await turns.idle()
    db.close()
  })

  it('a stopped model API answer the provider does not know clears the pending cost note', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'stop-unknown-run')
    const first = await db.chat.addMessage(U, conversation.id, 'u1', 'Привет', '10:00')
    const llm = controlled()
    const client: LlmClient = { send(req, h) { const handle = llm.client.send(req, h); return { ...handle, outcome: async () => undefined } } }
    const updates: Array<{ id: string; meta?: unknown }> = []
    const turns = createTurnManager({ db, claude: client, chatModelApi: true, stoppedCostPollMs: 5 })
    turns.subscribe((m) => { if (m.t === 'chat.message') updates.push(m.message) })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: first!.id, segments: [{ speakerId: 1, text: first!.text }] })
    await turns.cancel(conversation.id)
    const stopped = (await db.chat.listMessages(U, conversation.id)).find((m) => m.role === 'ai')!
    await vi.waitFor(() => expect(updates).toEqual([expect.objectContaining({ id: stopped.id, meta: expect.objectContaining({ costPending: false, stopped: true }) })]))
    expect((await db.chat.listMessages(U, conversation.id)).find((m) => m.id === stopped.id)?.meta).not.toHaveProperty('costUsd')
    await turns.idle()
    db.close()
  })

  it('Stop before the first text on a runner keeps an empty stopped answer without a tool-free permission mode', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'stop-local')
    const llm = controlled()
    const done: unknown[] = []
    const turns = createTurnManager({ db, claude: llm.client })
    turns.subscribe((m) => { if (m.t === 'claude.done') done.push(m.message) })
    await turns.start({ userId: U, conversationId: conversation.id, segments: [{ speakerId: 1, text: 'Привет' }] })
    await turns.cancel(conversation.id)
    const answers = (await db.chat.listMessages(U, conversation.id)).filter((m) => m.role === 'ai')
    expect(answers).toHaveLength(1)
    expect(answers[0]).toMatchObject({ text: '', meta: { interrupted: true, stopped: true } })
    expect(answers[0]!.meta?.costPending).toBeUndefined()
    expect(done).toEqual([expect.objectContaining({ id: answers[0]!.id })])
    expect(await db.chat.historyText(U, conversation.id)).toEqual([{ role: 'ai', text: STOPPED_EMPTY_NOTE }])
    await turns.idle()
    db.close()
  })

  it('a thread still held by a stopped model API run is forgotten and the message is retried at once', async () => {
    const db = await freshDb()
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: 'codex' })
    const conversation = await db.chat.createConversation(U, 'busy')
    await db.chat.setClaudeSession(U, conversation.id, 'codex:thread-held')
    const message = await db.chat.addMessage(U, conversation.id, 'u1', 'Следующий вопрос', '10:00')
    const llm = controlled()
    const errors: string[] = []
    const turns = createTurnManager({ db, claude: llm.client, codex: llm.client, chatModelApi: true })
    turns.subscribe((m) => { if (m.t === 'claude.error') errors.push(m.message) })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: message.id, segments: [{ speakerId: 1, text: message.text }] })
    expect(llm.requests[0]?.sessionId).toBe('thread-held')
    await llm.handlers[0]!.onError(THREAD_BUSY_MESSAGE)
    await turns.idle()

    expect(llm.handlers).toHaveLength(2)
    expect(llm.requests[1]?.sessionId ?? null).toBeNull()
    expect(llm.requests[1]?.prompt).toContain('Следующий вопрос')
    expect(errors).toEqual([])
    expect((await db.chat.listQueuedTurns(U, conversation.id)).filter((item) => item.status === 'failed')).toEqual([])
    await llm.handlers[1]!.onDone('Ответ')
    await turns.idle()
    db.close()
  })

  describe('Make thread rollover', () => {
    async function twoTurns(kind: 'make' | 'chat', firstContextTokens: number) {
      const db = await freshDb()
      const conversation = kind === 'make'
        ? await db.chat.createConversation(U, 'Make', 'make', null, 'make')
        : await db.chat.createConversation(U, 'Chat')
      const first = await db.chat.addMessage(U, conversation.id, 'u1', 'Сделай страницу', '10:00')
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      await turns.start({ userId: U, conversationId: conversation.id, messageId: first.id, segments: [{ speakerId: 1, text: first.text }] })
      await llm.handlers[0]!.onSession('thread-one')
      await llm.handlers[0]!.onDone('Страница готова', { model: 'claude-haiku-5-5', inputTokens: 10, contextInputTokens: firstContextTokens })
      await turns.idle()
      const next = await db.chat.addMessage(U, conversation.id, 'u1', 'Перекрась кнопку', '10:01')
      await turns.start({ userId: U, conversationId: conversation.id, messageId: next.id, segments: [{ speakerId: 1, text: next.text }] })
      return { db, conversation, llm, turns }
    }
    afterEach(() => { delete process.env.VC_MAKE_THREAD_ROLLOVER_TOKENS })

    it('keeps the session while the Make context stays below the threshold', async () => {
      const { db, llm } = await twoTurns('make', 89_999)
      expect(llm.requests[1]?.sessionId).toBe('thread-one')
      db.close()
    })

    it('starts a fresh thread with the summary once the Make context reaches the threshold', async () => {
      const { db, conversation, llm } = await twoTurns('make', 90_000)
      expect(llm.requests[1]?.sessionId ?? null).toBeNull()
      expect(llm.requests[1]?.prompt).toContain('Перекрась кнопку')
      const after = await db.chat.getConversation(U, conversation.id)
      expect(after?.summary?.text).toContain('Сделай страницу')
      const texts = (await db.chat.listMessages(U, conversation.id)).map(m => m.text)
      expect(texts).toContain('Начат новый тред: контекст беседы превысил 90 тыс. токенов, предыдущее сохранено в сводке.')
      db.close()
    })

    it('follows the configured threshold and turns off at zero', async () => {
      process.env.VC_MAKE_THREAD_ROLLOVER_TOKENS = '20000'
      const low = await twoTurns('make', 25_000)
      expect(low.llm.requests[1]?.sessionId ?? null).toBeNull()
      low.db.close()
      process.env.VC_MAKE_THREAD_ROLLOVER_TOKENS = '0'
      const off = await twoTurns('make', 500_000)
      expect(off.llm.requests[1]?.sessionId).toBe('thread-one')
      off.db.close()
    })

    it('a restarted Make thread takes the history after the summary with a short verbatim tail', async () => {
      const db = await freshDb()
      const conversation = await db.chat.createConversation(U, 'Make', 'make', null, 'make')
      const ids: string[] = []
      for (let i = 1; i <= 8; i++) ids.push((await db.chat.addMessage(U, conversation.id, i % 2 ? 'u1' : 'ai', `M${i}`, '10:00')).id)
      const after = await db.chat.historyText(U, conversation.id, undefined, { afterMessageId: ids[3]!, minMessages: 2 })
      expect(after.map(m => m.text)).toEqual(['M5', 'M6', 'M7', 'M8'])
      const tail = await db.chat.historyText(U, conversation.id, undefined, { afterMessageId: ids[6]!, minMessages: 4 })
      expect(tail.map(m => m.text)).toEqual(['M5', 'M6', 'M7', 'M8'])
      db.close()
    })

    it('leaves conversations other than Make on their session', async () => {
      const { db, llm } = await twoTurns('chat', 150_000)
      expect(llm.requests[1]?.sessionId).toBe('thread-one')
      db.close()
    })
  })

  it('persists latest context fill and clears it when the provider starts another thread', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'context fill')
    const message = await db.chat.addMessage(U, conversation.id, 'u1', 'Привет', '10:00')
    const llm = controlled()
    const turns = createTurnManager({ db, claude: llm.client })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: message.id, segments: [{ speakerId: 1, text: message.text }] })
    await llm.handlers[0]!.onSession('thread-one')
    await llm.handlers[0]!.onDone('Ответ', { model: 'claude-sonnet-4-5', inputTokens: 10, cacheReadTokens: 20, cacheCreationTokens: 5 })
    await turns.idle()
    expect((await db.chat.getConversation(U, conversation.id))?.contextUsage).toMatchObject({ usedTokens: 35, windowTokens: 200_000, provider: 'claude' })

    const next = await db.chat.addMessage(U, conversation.id, 'u1', 'Ещё', '10:01')
    await turns.start({ userId: U, conversationId: conversation.id, messageId: next.id, segments: [{ speakerId: 1, text: next.text }] })
    await llm.handlers[1]!.onSession('thread-two')
    expect((await db.chat.getConversation(U, conversation.id))?.contextUsage).toBeUndefined()
    await llm.handlers[1]!.onDone('Ещё ответ', { model: 'claude-sonnet-4-5', inputTokens: 12 })
    await turns.idle()
    await turns.idle()
    db.close()
  })

  it('saves the real Claude model next to the picked alias; Codex leaves it unset', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'resolved model')
    await db.chat.setConversationExecTarget(U, conversation.id, undefined, undefined, undefined, 'claude', 'haiku')
    const llm = controlled()
    const done: Array<Record<string, unknown> | undefined> = []
    const turns = createTurnManager({ db, claude: llm.client, codex: llm.client })
    turns.subscribe((m) => { if (m.t === 'claude.done') done.push(m.message?.meta as Record<string, unknown> | undefined) })
    const ask = async (text: string): Promise<void> => {
      const message = await db.chat.addMessage(U, conversation.id, 'u1', text, '10:00')
      await turns.start({ userId: U, conversationId: conversation.id, messageId: message.id, segments: [{ speakerId: 1, text }] })
    }
    const replies = async () => (await db.chat.listMessages(U, conversation.id)).filter((m) => m.role === 'ai').map((m) => m.meta)

    // The init event names the model the alias resolved to.
    await ask('One')
    await llm.handlers[0]!.onSession('s-1')
    llm.handlers[0]!.onInit?.({ model: 'claude-haiku-5-5' })
    await llm.handlers[0]!.onDone('First', { inputTokens: 10 })
    await turns.idle()
    expect((await replies())[0]).toMatchObject({ model: 'claude-haiku-5-5', resolvedModel: 'claude-haiku-5-5' })
    expect(done[0]).toMatchObject({ model: 'claude-haiku-5-5', resolvedModel: 'claude-haiku-5-5' })

    // The result's modelUsage wins: a "haiku" turn answered and billed as Sonnet is visible.
    await ask('Two')
    await llm.handlers[1]!.onSession('s-2')
    llm.handlers[1]!.onInit?.({ model: 'claude-haiku-5-5' })
    await llm.handlers[1]!.onDone('Second', { inputTokens: 10, resolvedModel: 'claude-sonnet-5-5' })
    await turns.idle()
    expect((await replies())[1]).toMatchObject({ model: 'claude-haiku-5-5', resolvedModel: 'claude-sonnet-5-5' })

    // A stopped turn keeps what init reported.
    await ask('Three')
    await llm.handlers[2]!.onSession('s-3')
    llm.handlers[2]!.onInit?.({ model: 'claude-haiku-5-5' })
    await llm.handlers[2]!.onDelta('Partial')
    await turns.cancel(conversation.id)
    expect((await replies())[2]).toMatchObject({ model: 'claude-haiku-5-5', resolvedModel: 'claude-haiku-5-5', stopped: true })

    await db.chat.setConversationExecTarget(U, conversation.id, undefined, undefined, undefined, 'codex', 'gpt-5.6-luna')
    await ask('Four')
    await llm.handlers[3]!.onSession('thread-1')
    await llm.handlers[3]!.onDone('Fourth', { inputTokens: 10 })
    await turns.idle()
    const codexReply = (await replies())[3]!
    expect(codexReply.model).toBe('gpt-5.6-luna')
    expect(codexReply).not.toHaveProperty('resolvedModel')
    db.close()
  })

  // Decision record (docs/kb/llm.md, "Provider switch and thread resume"): one conversation keeps one
  // session slot. A Codex thread that missed a Claude turn must not be resumed — it would answer
  // without that turn — so the turn after a provider switch starts a fresh thread from the full history.
  it.each([
    ['model API stand', true],
    ['direct runner', false]
  ])('a Codex turn after a Claude turn starts a fresh thread with the whole history (%s)', async (_name, chatModelApi) => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'alternating models')
    const llm = controlled()
    const turns = createTurnManager({ db, claude: llm.client, codex: llm.client, chatModelApi })
    let n = 0
    const turn = async (provider: 'claude' | 'codex', model: string, text: string, sessionId: string, answer: string): Promise<LlmRequest> => {
      await db.chat.setConversationExecTarget(U, conversation.id, undefined, undefined, undefined, provider, model)
      const message = await db.chat.addMessage(U, conversation.id, 'u1', text, '10:00')
      await turns.start({ userId: U, conversationId: conversation.id, messageId: message.id, segments: [{ speakerId: 1, text }] })
      const index = n++
      await llm.handlers[index]!.onSession(sessionId)
      await llm.handlers[index]!.onDone(answer, { inputTokens: 10 })
      await turns.idle()
      return llm.requests[index]!
    }
    await turn('claude', 'haiku', 'Remember 61', 'claude-1', 'Haiku noted 61')
    const luna = await turn('codex', 'gpt-5.6-luna', 'Add 1', 'thread-luna', 'Luna says 62')
    expect(luna.sessionId ?? null).toBeNull()
    expect(luna.prompt).toContain('Haiku noted 61')
    await turn('claude', 'sonnet', 'Double it', 'claude-2', 'Sonnet says 124')
    const terra = await turn('codex', 'gpt-6.1-terra', 'Subtract 4', 'thread-terra', 'Terra says 120')
    // `thread-luna` never saw "Sonnet says 124": resuming it would lose that turn.
    expect(terra.sessionId ?? null).toBeNull()
    expect(terra.prompt).toContain('Luna says 62')
    expect(terra.prompt).toContain('Sonnet says 124')
    // Consecutive Codex turns do resume, also across Codex models.
    const again = await turn('codex', 'gpt-5.6-luna', 'And now?', 'thread-terra', 'Still 120')
    expect(again.sessionId).toBe('thread-terra')
    expect(again.prompt).not.toContain('Sonnet says 124')
    db.close()
  })

  it('isLostCodexThread recognises only the missing rollout error', () => {
    expect(isLostCodexThread('Error: thread/resume: thread/resume failed: no rollout found for thread id abc (code -32600)')).toBe(true)
    expect(isLostCodexThread('runner failed')).toBe(false)
  })

  it('a turn that fails after its conversation was deleted does not reject the error handler', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'deleted while failing')
    const message = await db.chat.addMessage(U, conversation.id, 'u1', 'Вопрос', '10:00')
    const llm = controlled()
    const turns = createTurnManager({ db: await db, claude: llm.client })

    await turns.start({ userId: U, conversationId: conversation.id, messageId: message.id, segments: [{ speakerId: 1, text: message.text }] })
    await db.chat.deleteConversation(U, conversation.id)
    // The LLM client calls onError without awaiting it: a rejection here is an unhandled rejection.
    await expect(llm.handlers[0]!.onError('runner failed')).resolves.toBeUndefined()
    await turns.idle()
  })

  it('ошибка активного хода фиксируется и однократно продвигает следующий элемент', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'queue')
    const active = await db.chat.addMessage(U, conversation.id, 'u1', 'Активный', '10:00')
    const queued = await db.chat.addMessage(U, conversation.id, 'u1', 'Следующий', '10:01')
    const llm = controlled()
    const turns = createTurnManager({ db: await db, claude: llm.client })

    await turns.start({ userId: U, conversationId: conversation.id, messageId: active.id, segments: [{ speakerId: 1, text: active.text }] })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: queued.id, segments: [{ speakerId: 1, text: queued.text }] })
    await llm.handlers[0]!.onError('runner failed')
    await turns.idle()

    expect(llm.handlers).toHaveLength(2)
    expect(llm.requests[1]?.prompt).toContain('Следующий')
    expect(await db.chat.isTurnQueuePaused(U, conversation.id)).toBe(false)
    expect(await db.chat.listQueuedTurns(U, conversation.id)).toEqual([
      expect.objectContaining({ messageId: active.id, status: 'failed' })
    ])

    await llm.handlers[1]!.onDone('Ответ следующего')
    await turns.idle()
    expect(llm.handlers).toHaveLength(2)
    expect(await db.chat.listQueuedTurns(U, conversation.id)).toEqual([
      expect.objectContaining({ messageId: active.id, status: 'failed' })
    ])
    await turns.idle()
    db.close()
  })

  it('отклоняет reorder с неполным набором без потери очереди', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'queue')
    const messages = await Promise.all(['A', 'B'].map(async (text) => await db.chat.addMessage(U, conversation.id, 'u1', text, '10:00')))
    for (const message of messages) await db.chat.enqueueTurn(U, conversation.id, message.id, { segments: [{ speakerId: 1, text: message.text }] })
    const before = await db.chat.listQueuedTurns(U, conversation.id)
    await db.chat.reorderQueuedTurns(U, conversation.id, [before[1]!.id])
    expect((await db.chat.listQueuedTurns(U, conversation.id)).map((item) => item.id)).toEqual(before.map((item) => item.id))
    db.close()
  })

  it('Отправить сейчас отменяет partial и перезапускает один объединённый запрос', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'queue')
    const duplicate = { uploadId: 'same-file', path: '/same.png', name: 'same.png', mimeType: 'image/png', size: 1 }
    const active = await db.chat.addMessage(U, conversation.id, 'u1', 'Базовый вопрос', '10:00', undefined, undefined, undefined, [duplicate])
    const first = await db.chat.addMessage(U, conversation.id, 'u1', 'Первый ожидающий', '10:01')
    const priority = await db.chat.addMessage(U, conversation.id, 'u1', 'Приоритетный', '10:02', undefined, undefined, undefined, [duplicate])
    const llm = controlled()
    const turns = createTurnManager({
      db: await db,
      claude: llm.client,
      resolveUpload: (id) => ({ serverPath: `/uploads/${id}`, runnerName: id, dataBase64: 'eA==' })
    })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: active.id, segments: [{ speakerId: 1, text: active.text }], attachments: ['same-file'] })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: first.id, segments: [{ speakerId: 1, text: first.text }] })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: priority.id, segments: [{ speakerId: 1, text: priority.text }], attachments: ['same-file'] })
    await llm.handlers[0].onDelta('Старый partial')
    const selected = (await db.chat.listQueuedTurns(U, conversation.id))[1]
    await turns.sendQueuedNow(U, conversation.id, selected.id)
    await turns.sendQueuedNow(U, conversation.id, selected.id)
    await turns.idle()

    expect(llm.cancels()).toBe(1)
    expect(llm.handlers).toHaveLength(2)
    expect((await db.chat.listQueuedTurns(U, conversation.id)).map((item) => item.messageId)).toEqual([first.id])
    const mergedMessages = await db.chat.listMessages(U, conversation.id)
    expect(mergedMessages).toHaveLength(1)
    expect(mergedMessages[0]).toMatchObject({ text: 'Базовый вопрос\n\nПриоритетный' })
    expect(mergedMessages[0]?.id).not.toBe(active.id)
    expect(mergedMessages[0]?.id).not.toBe(priority.id)
    expect(mergedMessages[0]?.attachments).toEqual([duplicate, duplicate])
    expect(llm.requests[1]?.prompt).toContain('Базовый вопрос')
    expect(llm.requests[1]?.prompt).toContain('Приоритетный')
    expect(llm.requests[1]?.attachments?.map((item) => item.runnerName)).toEqual(['same-file', 'same-file'])
    expect((await db.chat.getConversation(U, conversation.id))?.claudeSessionId).toBeNull()
    await turns.idle()
    db.close()
  })

  it('ошибка отмены сохраняет объединённый запрос failed и не запускает второй ход', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'queue')
    const active = await db.chat.addMessage(U, conversation.id, 'u1', 'Активный', '10:00')
    const queued = await db.chat.addMessage(U, conversation.id, 'u1', 'Новый', '10:01')
    let starts = 0
    const client: LlmClient = {
      send() {
        starts += 1
        return { cancel: () => { throw new Error('cancel failed') } }
      }
    }
    const turns = createTurnManager({ db: await db, claude: client })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: active.id, segments: [{ speakerId: 1, text: active.text }] })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: queued.id, segments: [{ speakerId: 1, text: queued.text }] })
    await turns.sendQueuedNow(U, conversation.id, (await db.chat.listQueuedTurns(U, conversation.id))[0]!.id)
    await turns.idle()

    expect(starts).toBe(1)
    expect(await db.chat.isTurnQueuePaused(U, conversation.id)).toBe(true)
    expect(await db.chat.listQueuedTurns(U, conversation.id)).toEqual([
      expect.objectContaining({ status: 'failed', text: 'Активный\n\nНовый' })
    ])
    expect(await db.chat.listMessages(U, conversation.id)).toEqual([
      expect.objectContaining({ text: 'Активный\n\nНовый' })
    ])
    await turns.idle()
    db.close()
  })

  it('Отправить сейчас запускает выбранный элемент, если активного хода уже нет', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'queue')
    const queued = await db.chat.addMessage(U, conversation.id, 'u1', 'Ожидающий вопрос', '10:00')
    await db.chat.enqueueTurn(U, conversation.id, queued.id, {
      segments: [{ speakerId: 1, text: queued.text }]
    })
    const llm = controlled()
    const turns = createTurnManager({ db: await db, claude: llm.client })
    const item = (await db.chat.listQueuedTurns(U, conversation.id))[0]

    await turns.sendQueuedNow(U, conversation.id, item.id)
    await turns.idle()

    expect(llm.handlers).toHaveLength(1)
    expect(await db.chat.listQueuedTurns(U, conversation.id)).toEqual([])
    expect(await db.chat.listMessages(U, conversation.id)).toEqual([
      expect.objectContaining({ id: queued.id, text: 'Ожидающий вопрос' })
    ])
    await turns.idle()
    db.close()
  })

  it('Отправить сейчас повторяет упавший элемент очереди', async () => {
    const db = await freshDb()
    const conversation = await db.chat.createConversation(U, 'queue')
    const failed = await db.chat.addMessage(U, conversation.id, 'u1', 'Упавший вопрос', '10:00')
    const llm = controlled()
    const turns = createTurnManager({ db: await db, claude: llm.client })
    await turns.start({ userId: U, conversationId: conversation.id, messageId: failed.id, segments: [{ speakerId: 1, text: failed.text }] })
    await llm.handlers[0]!.onError('stream disconnected before completion')
    await turns.idle()
    const item = (await db.chat.listQueuedTurns(U, conversation.id))[0]!
    expect(item).toMatchObject({ messageId: failed.id, status: 'failed' })

    await turns.sendQueuedNow(U, conversation.id, item.id)
    await turns.idle()

    expect(llm.handlers).toHaveLength(2)
    expect(llm.requests[1]?.prompt).toContain('Упавший вопрос')
    expect(await db.chat.listQueuedTurns(U, conversation.id)).toEqual([])
    await llm.handlers[1]!.onDone('Ответ')
    await turns.idle()
    db.close()
  })

  it('sends sparse private snapshots to five tabs and clears a stale selection on reconnect', async () => {
    const { createSession } = await import('./session.js')
    type Frame = Extract<import('@voicechat/shared').ServerMessage, { t: 'claude.queue' }>
    const db = await freshDb()
    try {
      const ids: string[] = []
      for (let i = 0; i < 300; i++) ids.push((await db.chat.createConversation(U, String(i))).id)
      const [cid, paused, question, waiting] = ids
      await db.chat.setTurnQueuePaused(U, paused, true)
      await db.chat.addMessage(U, question, 'ai', 'Выберите вариант: (1 / 2)', '10:00')
      await db.chat.setQueuePreferences(U, waiting, false, true)
      const attachment = { name: 'file', path: '/file', size: 12, mimeType: 'image/png',
        retouch: { mask: 'x'.repeat(155000) } as unknown as import('@voicechat/shared').MessageAttachment['retouch'] }
      const message = await db.chat.addMessage(U, cid, 'u0', 'Edit me', '10:00', undefined, undefined, null, [attachment])
      const [item] = await db.chat.enqueueTurn(U, cid, message.id, { segments: [], attachments: ['upload'] })
      await db.chat.setTurnQueuePaused(U, cid, true)
      const turns = createTurnManager({ db, claude: controlled().client })
      const scan = vi.spyOn(db.chat, 'listTurnQueueConversationIds')
      function tab(cache = new Map<string, Frame>()) {
        const frames: Frame[] = []
        const handlers = createSession({ user: { name: U }, turns, db } as unknown as import('./session.js').SessionDeps)
        const ctx = { send(frame: import('@voicechat/shared').ServerMessage) {
          if (frame.t !== 'claude.queue') return
          frames.push(frame)
          cache.set(frame.conversationId, frame)
        }, sendBinary: vi.fn() }
        return { frames, cache, open: () => handlers.onOpen?.(ctx), close: () => handlers.onClose?.(ctx),
          read: () => handlers.onMessage?.({
          t: 'claude.queue.control', action: 'read', conversationId: cid
        }, ctx) }
      }
      const tabs = Array.from({ length: 5 }, tab)
      await Promise.all(tabs.map(t => t.open()))
      expect(scan).toHaveBeenCalledTimes(1)
      for (const { frames } of tabs) {
        expect(frames.map(f => f.conversationId).sort()).toEqual([cid, paused, question, waiting].sort())
        expect(frames.find(f => f.conversationId === question)?.pauseReason).toBe('user-input')
        expect(frames.find(f => f.conversationId === cid)?.items[0]).toMatchObject({
          text: 'Edit me', attachments: ['upload'], attachmentDetails: [{ name: 'file' }]
        })
        expect(Buffer.byteLength(JSON.stringify(frames))).toBeLessThan(2048)
      }
      const reconnect = tab()
      await reconnect.open()
      expect(reconnect.frames.find(f => f.conversationId === cid)?.items[0]?.id).toBe(item.id)
      reconnect.close()
      await turns.deleteQueued(U, cid, item.id)
      for (const { frames } of tabs) {
        expect(frames).toHaveLength(5)
        expect(frames.at(-1)).toMatchObject({ conversationId: cid, items: [] })
      }
      await db.chat.setTurnQueuePaused(U, cid, false)
      const restored = tab(reconnect.cache)
      await restored.open()
      expect(restored.cache.get(cid)?.items[0]?.id).toBe(item.id)
      expect(restored.frames.some(f => f.conversationId === cid)).toBe(false)
      await restored.read()
      expect(restored.cache.get(cid)).toMatchObject({ conversationId: cid, items: [], paused: false })
      expect(tabs.every(t => t.frames.length === 5)).toBe(true)
    } finally { await db.close() }
  })

  it('dispatches a deferred turn only once across concurrent opens', async () => {
    const db = await freshDb()
    try {
      const { id } = await db.chat.createConversation(U, 'Deferred')
      const msg = await db.chat.addMessage(U, id, 'u0', 'Run once', '10:00')
      await db.chat.enqueueTurn(U, id, msg.id, { segments: [{ speakerId: 1, text: msg.text }] })
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      await Promise.all(Array.from({ length: 5 }, () => turns.resumeQueues(U)))
      await turns.idle()
      expect(llm.requests).toHaveLength(1)
      await llm.handlers[0].onDone('Done')
      await turns.idle()
    } finally { await db.close() }
  })

  it('restores a failed queue item of a non-chat conversation in the connect snapshot', async () => {
    const db = await freshDb()
    try {
      const make = await db.chat.createConversation(U, 'Project', 'make')
      expect(make.scope).toBe('make')
      const message = await db.chat.addMessage(U, make.id, 'u0', 'Rejected', '10:00')
      await db.chat.enqueueTurn(U, make.id, message.id, { segments: [{ speakerId: 1, text: message.text }] }, false)
      await db.chat.markQueuedTurnFailed(U, make.id, message.id, 'runner unavailable')
      const llm = controlled()
      const turns = createTurnManager({ db, claude: llm.client })
      const events: import('@voicechat/shared').ServerMessage[] = []
      await turns.resumeQueues(U, event => events.push(event)); await turns.idle()
      expect(events).toEqual([expect.objectContaining({ t: 'claude.queue', conversationId: make.id,
        items: [expect.objectContaining({ messageId: message.id, status: 'failed', error: 'runner unavailable' })] })])
      // A failed item waits for the user's decision; the reload must not rerun it.
      expect(llm.requests).toHaveLength(0)
    } finally { await db.close() }
  })
})

describe('ProjectMainSnapshotCoordinator', () => {
  const identity = { projectId: 'p-1', machineId: 'm-1', storageId: 's-1' }
  it('coalesces concurrent refresh and gives parallel readers one pinned SHA', async () => {
    let resolve!: (value: { baseSha: string; path: string }) => void
    let calls = 0
    const manager = new ProjectMainSnapshotCoordinator({ refresh: async () => {
      calls++
      return await new Promise((done) => { resolve = done })
    } })
    const first = manager.acquireReadSnapshot(identity)
    const second = manager.acquireReadSnapshot(identity)
    await Promise.resolve()
    expect(calls).toBe(1)
    resolve({ baseSha: 'a'.repeat(40), path: '/storage/projects/p-1/worktree' })
    const [a, b] = await Promise.all([first, second])
    expect(a.baseSha).toBe(b.baseSha)
    a.release(); b.release()
  })

  it('waits for active readers before refreshing', async () => {
    const shas = ['a'.repeat(40), 'b'.repeat(40)]
    let calls = 0
    const manager = new ProjectMainSnapshotCoordinator({ refresh: async () => ({ baseSha: shas[calls++]!, path: '/worktree' }) })
    const reader = await manager.acquireReadSnapshot(identity)
    let updated = false
    const update = manager.invalidateProjectMain(identity).then((value) => { updated = true; return value })
    await Promise.resolve()
    expect(updated).toBe(false)
    reader.release(); reader.release()
    expect((await update).baseSha).toBe(shas[1])
  })
})


describe('deployment model allowlist at execution', () => {
  const chatModels = parseChatModelPolicy('codex:gpt-5.6-luna,codex:gpt-6.1-terra,codex:gpt-6.1-sol')
  it.each(['unknown-model', 'gpt-6.1-sol'])('narrows a saved model %s before sending to the runner', async requested => {
    const db = await freshDb()
    try {
      const conversation = await db.chat.createConversation(U, 'Public chat')
      await db.chat.setConversationExecTarget(U, conversation.id, null, undefined, undefined, 'codex', requested)
      const claude = recorder(), codex = recorder()
      const turns = createTurnManager({ db, claude: claude.client, codex: codex.client, chatModels, chatTextOnly: true })
      await turns.start({ userId: U, conversationId: conversation.id, segments: [{ speakerId: 1, text: 'Hello' }] })
      await turns.idle()
      expect(codex.last()?.model).toBe(requested === 'unknown-model' ? 'gpt-5.6-luna' : requested)
      expect(codex.last()?.textOnly).toBe(true)
      expect(claude.last()).toBeNull()
    } finally { await db.close() }
  })

  it.each(['missing-runner', 'user-denied'])('never falls back to a forbidden provider when %s', async scenario => {
    const db = await freshDb()
    try {
      if (scenario === 'user-denied') await db.identity.setUserLlmAccess(U, [{ provider: 'codex', modelId: '*' }])
      const conversation = await db.chat.createConversation(U, 'Public chat')
      const claude = recorder(), codex = recorder()
      const turns = createTurnManager({ db, claude: claude.client,
        ...(scenario === 'missing-runner' ? {} : { codex: codex.client }), chatModels })
      const errors: string[] = []
      turns.subscribe(message => { if (message.t === 'claude.error') errors.push(message.message) })
      await turns.start({ userId: U, conversationId: conversation.id, segments: [{ speakerId: 1, text: 'Hello' }] })
      await turns.idle()
      expect(claude.last()).toBeNull()
      expect(codex.last()).toBeNull()
      expect(errors).toHaveLength(1)
    } finally { await db.close() }
  })
})

it.each(['runner unavailable', 'spawn E2BIG'])('stops a failed preset without invoking the conversation model: %s', async failure => {
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U, 'Mode')
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: 'codex',
      contextPresets: [{ id: 'qa', name: 'QA test', model: 'claude:haiku', version: 1, disabled: [] }] })
    const codex = recorder()
    const requests: LlmRequest[] = []
    const errors: string[] = []
    const turns = createTurnManager({ db, codex: codex.client, claude: {
      send(req, handlers) {
        requests.push(req)
        void handlers.onError(failure)
        return { cancel() {} }
      }
    } })
    turns.subscribe(m => { if (m.t === 'claude.error') errors.push(m.message) })
    await turns.start({ userId: U, conversationId: conv.id, segments: [{ speakerId: 1, text: '/mode "QA test" Проверь' }] })
    await turns.idle()
    expect(requests).toHaveLength(1)
    expect(requests[0]!.model).toContain('haiku')
    expect(codex.last()).toBeNull()
    const size = Buffer.byteLength(requests[0]!.prompt) + Buffer.byteLength(requests[0]!.systemPrompt ?? '')
    expect((await db.chat.turnStages(U, conv.id))?.stages.find(row => row.kind === 'model')).toMatchObject({
      inputBytes: size, recovery: 'stop', status: 'error'
    })
    expect(errors).toHaveLength(1)
    if (failure === 'spawn E2BIG') {
      expect(errors[0]).toContain(size + ' байт')
      expect(errors[0]).toContain('128 КБ')
      expect(errors[0]).toContain('Сократите набор мода')
    } else expect(errors[0]).toContain(failure)
  } finally { await db.close() }
})

it('invokes a named mode for one turn without persisting the model or exclusions', async () => {
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U,'Mode')
    const settings = await db.settings.getSettings(U)
    await db.settings.saveSettings(U,{...settings,contextPresets:[
      {id:'base',name:'Base',disabled:['instruction-console']},
      {id:'qa',name:'QA test',assistantMode:'chat',parentId:'base',model:'claude:haiku',version:1,disabled:[]}
    ]})
    const rec = recorder()
    const turns = createTurnManager({db,claude:rec.client})
    await db.chat.addMessage(U,conv.id,'u1','unrelated prior history','10:00')
    await turns.start({userId:U,conversationId:conv.id,segments:[{speakerId:1,text:'/mode "QA test" Answer briefly'}]})
    await turns.idle()
    expect(rec.last()?.prompt).toContain('Answer briefly')
    expect(rec.last()?.prompt).not.toContain('unrelated prior history')
    expect(rec.last()?.prompt).not.toContain('/mode "QA test"')
    expect(rec.last()?.model).toContain('haiku')
    expect(rec.last()?.sessionId).toBeNull()
    const saved = await db.chat.getConversation(U,conv.id)
    expect(saved?.llmModel).toBe(conv.llmModel)
    expect(saved?.disabledContext).toEqual(conv.disabledContext)
  } finally { await db.close() }
})

it('routes an exact leading tag for one turn without persisting the model or exclusions', async () => {
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U,'Mode')
    const settings = await db.settings.getSettings(U)
    await db.settings.saveSettings(U,{...settings,contextPresets:[
      {id:'base',name:'Base',disabled:['instruction-console']},
      {id:'qa',autoTag:'#ревью',name:'QA test',assistantMode:'chat',parentId:'base',model:'claude:haiku',version:1,disabled:[]}
    ]})
    const rec = recorder()
    const turns = createTurnManager({db,claude:rec.client})
    await db.chat.addMessage(U,conv.id,'u1','unrelated prior history','10:00')
    await turns.start({userId:U,conversationId:conv.id,segments:[{speakerId:1,text:'#РЕВЬЮ Answer briefly'}]})
    await turns.idle()
    expect(rec.last()?.prompt).toContain('Answer briefly')
    expect(rec.last()?.prompt).not.toContain('unrelated prior history')
    expect(rec.last()?.prompt).not.toContain('#РЕВЬЮ')
    expect(rec.last()?.model).toContain('haiku')
    expect(rec.last()?.sessionId).toBeNull()
    for (const text of ['#ревью2 задание','позже #ревью задание','#ревью','/mode base #ревью задание']) {
      const {id:messageId} = await db.chat.addMessage(U,conv.id,'u1',text,'10:01')
      await turns.start({userId:U,conversationId:conv.id,messageId,segments:[{speakerId:1,text}]})
      await turns.idle()
      expect(rec.last()?.prompt?.includes(text.replace('/mode base ','')),text).toBe(true)
      if (text.startsWith('/mode')) expect(rec.last()?.prompt).not.toContain('/mode base')
      expect(rec.last()?.model).not.toContain('haiku')
    }
    await db.settings.saveSettings(U,{...await db.settings.getSettings(U),permissionMode:'plan'})
    const plan = await db.chat.addMessage(U,conv.id,'u1','#ревью план','10:02')
    await turns.start({userId:U,conversationId:conv.id,messageId:plan.id,segments:[{speakerId:1,text:'#ревью план'}]})
    await turns.idle()
    expect(rec.last()?.prompt).toContain('#ревью план')
    expect(rec.last()?.model).not.toContain('haiku')
    const saved = await db.chat.getConversation(U,conv.id)
    expect(saved?.llmModel).toBe(conv.llmModel)
    expect(saved?.disabledContext).toEqual(conv.disabledContext)
  } finally { await db.close() }
})

it('composes explicit modes once, retaining outer restrictions and the selected model', async () => {
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U,'Nested')
    await db.settings.saveSettings(U,{...await db.settings.getSettings(U),contextPresets:[
      {id:'outer',name:'Outer QA',version:1,model:'claude:haiku',disabled:['instruction-console']},
      {id:'inner',name:'Inner',disabled:['instruction-explorer']}
    ]})
    const rec = recorder()
    const turns = createTurnManager({db,claude:rec.client})
    await turns.start({userId:U,conversationId:conv.id,segments:[
      {speakerId:1,text:'/mode "Outer QA" /mode inner Проверь\nкорзину'},
      {speakerId:1,text:'Второй фрагмент'}
    ]})
    await turns.idle()
    const request = rec.last()
    expect(request?.model).toContain('haiku')
    expect(request?.sessionId).toBeNull()
    expect(request?.prompt).toContain('Проверь\nкорзину')
    expect(request?.prompt).toContain('Второй фрагмент')
    expect(request?.prompt).not.toContain('/mode')
    expect(request?.prompt).not.toContain('"kind": "console"')
    expect(request?.prompt).not.toContain('"kind": "explorer"')
    expect((await db.chat.getConversation(U,conv.id))?.disabledContext).toEqual(conv.disabledContext)
  } finally { await db.close() }
})

it('rejects invalid nested paths before dispatch and releases the conversation',async()=>{
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U,'Nested')
    await db.settings.saveSettings(U,{...await db.settings.getSettings(U),contextPresets:[
      ...['a','b','c','d','e','f'].map(id=>({id,name:'Mode '+id,disabled:[]})),
      {id:'plain',name:'Plain',assistantMode:'chat',disabled:[]}
    ]})
    const rec = recorder()
    const turns = createTurnManager({db,claude:rec.client})
    const errors:string[] = []
    turns.subscribe(m=>{ if(m.t==='claude.error') errors.push(m.message) })
    async function run(text:string) {
      await turns.start({userId:U,conversationId:conv.id,segments:[{speakerId:1,text}]})
      await turns.idle()
    }
    for (const [path,reason] of [
      ['plain /mode b task','расширять'],
      ['a /mode "Mode a" task','Повторный'],
      ['a /mode bad task','не найден'],
      ['a /mode b','Формат'],
      ['a /mode b /mode c /mode d /mode e /mode f task','пяти']
    ] as const) {
      await run('/mode '+path)
      expect(errors.pop()).toContain(reason)
      expect(rec.last()).toBeNull()
    }
    await run('/mode a /mode b /mode c /mode d /mode e task')
    expect(rec.last()?.prompt).toContain('task')
  } finally { await db.close() }
})

it('does not pass Make files through the text protocol after narrowing to chat',async()=>{
  const db = await freshDb()
  try {
    const conv = await db.chat.createConversation(U,'Make','make',null,'make')
    await db.settings.saveSettings(U,{...await db.settings.getSettings(U),contextPresets:[
      {id:'site',name:'Site',assistantMode:'make',disabled:[]},
      {id:'plain',name:'Plain',assistantMode:'chat',disabled:[]}
    ]})
    const rec = recorder()
    const makeToolFetch = vi.fn<typeof fetch>(async()=>Response.json({result:{content:[]}}))
    const turns = createTurnManager({db,claude:rec.client,chatModelApi:true,chatTextOnly:true,
      makeMcpBaseUrl:'http://stand/make',makeToolFetch})
    await turns.start({userId:U,conversationId:conv.id,segments:[{speakerId:1,text:'/mode site /mode plain Hello'}]})
    await turns.idle()
    expect(rec.last()?.prompt).toContain('Hello')
    expect(rec.last()?.textOnly).toBe(true)
    expect(makeToolFetch).not.toHaveBeenCalled()
    expect((await db.chat.getConversation(U,conv.id))?.assistantMode).toBe('make')
  } finally { await db.close() }
})

it.each([true,false])('gates Make reference images on executor support=%s',async supported=>{
  const db=await freshDb()
  const transport=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,init)=>{
    const call=JSON.parse(String(init?.body)).params.name
    const text=call==='make_list_files'?'index.html (4 байт)':'test'
    return Response.json({result:{content:[{type:'text',text}]}})
  })
  try {
    const conv=await db.chat.createConversation(U,'Make','make',null,'make')
    const rec=recorder()
    const sharp=(await import('sharp')).default
    const bytes=await sharp({create:{width:980,height:120,channels:3,background:'red'}}).png().toBuffer()
    const client={...rec.client,supportsInputImages:async()=>supported}
    const turns=createTurnManager({db,claude:client,codex:client,agents:onlineAgents,
      makeMcpBaseUrl:'http://stand/make?k=test',
      resolveUpload:()=>({serverPath:'storage:s/private.png',runnerName:'private.png',dataBase64:bytes.toString('base64')})})
    const text='/parallel --graph '+JSON.stringify({image:true,nodes:[
      {id:'sample',task:'compare',files:['index.html'],expected:'pass'}
    ]})
    await turns.start({userId:U,conversationId:conv.id,segments:[{speakerId:1,text}],attachments:['upload']})
    await vi.waitFor(async()=>expect((await db.chat.listMessages(U,conv.id)).length).toBeGreaterThan(0))
    await turns.idle()
    if (!supported) {
      expect(rec.last()).toBeNull()
      expect(transport).not.toHaveBeenCalled()
      expect((await db.chat.listMessages(U,conv.id)).at(-1)?.text).toContain('не подтвердил поддержку изображений')
    } else {
      const request=rec.last()
      expect(request?.attachments).toHaveLength(1)
      const image=request!.attachments![0]!
      expect(image.serverPath).toBe('input-0.jpg')
      expect(request?.prompt).not.toContain('private.png')
      expect(await sharp(Buffer.from(image.dataBase64,'base64')).metadata()).toMatchObject({width:768,format:'jpeg'})
    }
  } finally { transport.mockRestore(); await db.close() }
})

it.each(['daily','weekly','monthly'])('blocks %s quota before calling the shared Model API', async period => {
  const db=await freshDb()
  try {
    const conv=await db.chat.createConversation(U,'Quota')
    const rec=recorder()
    let checked=false
    const turns=createTurnManager({db,claude:rec.client,chatTextOnly:true,chatModelApi:true,
      checkChatLimits:async login=>{
        checked=login===U
        return period+'_user_budget_exhausted'
      }})
    await turns.start({userId:U,conversationId:conv.id,segments:[{speakerId:1,text:'test'}]})
    await turns.idle()
    expect(checked).toBe(true)
    expect(rec.last()).toBeNull()
  } finally { db.close() }
})

describe('Studio routing on saved requests', () => {
  async function run(text: string, fastRouting?: boolean, roles = false) {
    const db = await freshDb()
    const { id } = await db.chat.createConversation(U, 'Routing')
    await db.chat.setConversationExecTarget(U, id, null, undefined, undefined, 'codex', 'gpt-6.2-astra')
    if (roles) await db.chat.setConversationProcessing(U, id, 'roles')
    setCapabilityDraft(id, {
      dispatcher: { enabled: true, model: 'claude:haiku', ...(fastRouting === undefined ? {} : { fastRouting }) },
      instructions: [], skills: [], scenarios: [{ id: 'report', title: 'Report', when: 'prepare report',
        inputs: [{ name: 'date', required: true, description: 'Report date' }],
        steps: ['Collect totals'], done: 'Ready', tools: [], skills: [], models: ['claude:sonnet'] }]
    })
    const requests: Pick<LlmRequest, 'prompt' | 'systemPrompt' | 'model'>[] = []
    try {
      const client: LlmClient = {
        send({ prompt, systemPrompt, model }, handlers) {
          requests.push({ prompt, systemPrompt, model })
          handlers.onDone(text.startsWith('Prepare report') ? '{"scenario":"report"}' : '{}')
          return { cancel() {} }
        }
      }
      const turns = createTurnManager({ db, claude: client, codex: client, rolesMode: roles })
      await turns.start({ userId: U, conversationId: id, segments: [{ speakerId: 1, text }] })
      await turns.idle()
      const stages = (await db.chat.turnStages(U, id))!.stages
      return { requests, decision: stages.find(stage => stage.kind === 'dispatcher')?.decision }
    } finally {
      setCapabilityDraft(id, null)
      await db.close()
    }
  }


  it('records the shadow dispatcher beside a turn that neither waits for it nor changes', async () => {
    const plain = await run('Prepare report date: today')
    process.env.VC_SHADOW_DISPATCHER = '1'
    const db = await freshDb()
    try {
      const { id } = await db.chat.createConversation(U, 'Shadow')
      await db.chat.setConversationExecTarget(U, id, null, undefined, undefined, 'codex', 'gpt-6.2-astra')
      const sent: LlmRequest[] = []
      let release = () => {}
      const client: LlmClient = { send(request, handlers) {
        sent.push(request)
        if (request.systemPrompt?.startsWith('You are the dispatcher of Sislexa')) release = () => handlers.onDone('{"path":"worker","history":"none","data":[],"reason":"отчёт"}')
        else handlers.onDone('Готово')
        return { cancel() {} }
      } }
      const turns = createTurnManager({ db, claude: client, codex: client })
      await turns.start({ userId: U, conversationId: id, segments: [{ speakerId: 1, text: 'Prepare report date: today' }] })
      await vi.waitFor(async () => expect((await db.chat.listMessages(U, id)).at(-1)?.text).toBe('Готово'))
      release()
      await turns.idle()
      await vi.waitFor(async () => {
        const stages = (await db.chat.turnStages(U, id))!.stages
        expect(stages.filter(stage => stage.stageId === 'shadow-dispatcher')).toEqual([expect.objectContaining({ kind: 'dispatcher', status: 'completed' })])
      })
      expect(sent.filter(request => !request.systemPrompt?.startsWith('You are the dispatcher'))).toHaveLength(1)
      expect(plain.requests.every(request => !request.systemPrompt?.startsWith('You are the dispatcher of Sislexa'))).toBe(true)
    } finally { delete process.env.VC_SHADOW_DISPATCHER; await db.close() }
  })

  describe('processing by the dispatcher', () => {
    const HISTORY_MCP = 'http://local/mcp/history?k=test'
    const isDispatcher = (request: LlmRequest) => !!request.systemPrompt?.startsWith('You are the dispatcher of Sislexa')
    const talk = async (choice: string | null, tool?: { register: ReturnType<typeof vi.fn>; unregister: ReturnType<typeof vi.fn> }) => {
      const db = await freshDb()
      const { id } = await db.chat.createConversation(U, 'Dispatcher')
      await db.chat.setConversationExecTarget(U, id, null, undefined, undefined, 'codex', 'gpt-6.2-astra')
      const sent: LlmRequest[] = []
      const client: LlmClient = { send(request, handlers) {
        sent.push(request)
        if (isDispatcher(request)) {
          if (choice === null) handlers.onError('dispatcher is down')
          else handlers.onDone(choice)
        } else {
          handlers.onSession?.('thread-1')
          handlers.onDone('Готово')
        }
        return { cancel() {} }
      } }
      if (tool) await db.chat.setConversationAssistantMode(U, id, 'chat')
      const turns = createTurnManager({ db, claude: client, codex: client, rolesMode: true,
        ...(tool && { historyTool: tool, historyMcpBaseUrl: HISTORY_MCP,
          chatFileStorage: { listSpaces: async () => [] } as never }) })
      const ask = async (text: string) => {
        const message = await db.chat.addMessage(U, id, 'u1', text, '10:00')
        await turns.start({ userId: U, conversationId: id, messageId: message.id, segments: [{ speakerId: 1, text }] })
        await turns.idle()
        return (await db.chat.listMessages(U, id)).at(-1)!
      }
      await ask('Стенд 6 не перезапускай. Кодовое слово янтарь.')
      sent.length = 0
      await db.chat.setConversationProcessing(U, id, 'dispatcher')
      return { db, id, sent, ask }
    }

    it.each(['Запиши с камеры 5 секунд', 'Запиши короткое видео', 'Record a video'])('routes %s to a Chat worker with camera tools even when the dispatcher answers directly', async text => {
      const tool = { register: vi.fn(), unregister: vi.fn() }
      const { db, sent, ask } = await talk('{"path":"answer","history":"none","data":[],"reason":"нет камеры","answer":"Не могу"}', tool)
      try {
        const answer = await ask(text)
        expect(answer.meta?.dispatch?.path).toBe('worker')
        const worker = sent.at(-1)!
        expect(worker.historyMcpUrl).toContain(HISTORY_MCP)
        expect(worker.remote).toBeUndefined()
        expect(worker.prompt + worker.systemPrompt).toContain('mcp__history__machine_camera_record')
        expect(tool.register.mock.calls.at(-1)?.[1]).toMatchObject({ filesOnly: true, computer: true, cameraRecord: { text, selected: null } })
      } finally { await db.close() }
    })

    it('retains the request for a computer name reply, then drops the recording grant', async () => {
      const tool = { register: vi.fn(), unregister: vi.fn() }
      const { db, id, sent, ask } = await talk('{"path":"answer","history":"none","data":[],"reason":"ответ","answer":"Ок"}', tool)
      try {
        const mac = await db.machines.createAgent(U, 'Mac')
        await db.machines.createAgent(U, 'PC')
        await db.chat.addMessage(U, id, 'u1', 'Запиши видео', '10:01')
        await db.chat.addMessage(U, id, 'ai', 'На каком компьютере записать видео?', '10:02')
        await ask('Mac')
        expect(sent.at(-1)?.prompt).toContain('Запиши видео')
        expect(tool.register.mock.calls.at(-1)?.[1].cameraRecord).toEqual({ text: 'Mac', selected: mac.id })
        await ask('Не записывай видео')
        expect(tool.register.mock.calls.at(-1)?.[1].cameraRecord).toBeUndefined()
        await db.chat.replaceConversationDisabledContext(U, id, ['instruction-computer'])
        await ask('Запиши видео')
        expect(tool.register.mock.calls.at(-1)?.[1].computer).toBe(false)
        expect(tool.register.mock.calls.at(-1)?.[1].cameraRecord).toBeUndefined()
      } finally { await db.close() }
    })

    it('answers a simple request itself with one call', async () => {
      const { db, id, sent, ask } = await talk('{"path":"answer","history":"none","data":[],"reason":"счёт","answer":"4"}')
      try {
        const answer = await ask('Сколько будет 2+2?')
        expect(sent).toHaveLength(1)
        expect(answer.text).toBe('4')
        expect(answer.meta?.dispatch).toMatchObject({ path: 'answer', messages: 0, reason: 'счёт' })
        expect(answer.meta?.answeredBy?.role).toBe('dispatcher')
        expect((await db.chat.turnStages(U, id))!.stages.map(stage => stage.stageId)).not.toContain('shadow-dispatcher')
      } finally { await db.close() }
    })

    it('gives the worker only the chosen messages, the limits of the user and no thread', async () => {
      const { db, id, sent, ask } = await talk('{"path":"worker","history":"none","data":[],"reason":"текст"}')
      try {
        const answer = await ask('Напиши тост')
        expect(sent).toHaveLength(2)
        const worker = sent[1]!
        expect(worker.model).toBe('gpt-6.2-astra')
        expect(worker.sessionId ?? null).toBeNull()
        const content = worker.prompt + worker.systemPrompt
        expect(content).toContain('Стенд 6 не перезапускай.')
        expect(content).not.toContain('янтарь')
        expect(content).toContain('Напиши тост')
        expect(answer.meta?.dispatch).toMatchObject({ path: 'worker', history: 'none', messages: 0 })
        // The next ordinary turn continues its own thread and is told what happened outside it.
        await db.chat.setConversationProcessing(U, id, 'normal')
        sent.length = 0
        await ask('Ещё один')
        const next = sent.at(-1)!
        expect(next.sessionId).toBe('thread-1')
        expect(next.prompt).toContain('Напиши тост')
      } finally { await db.close() }
    })

    it('adds the latest messages when they are asked for', async () => {
      const { db, sent, ask } = await talk('{"path":"worker","history":"recent","data":[],"reason":"ссылка"}')
      try {
        expect((await ask('Какое было слово?')).meta?.dispatch).toMatchObject({ history: 'recent', messages: 2 })
        expect(sent[1]!.prompt).toContain('янтарь')
      } finally { await db.close() }
    })

    it('takes another mode for one request, but never over the mode the user chose', async () => {
      const { db, id, sent, ask } = await talk('{"path":"worker","mode":"shared:letters","history":"none","data":[],"reason":"письмо"}')
      const mode = (key: string, extra: Partial<import('@voicechat/shared').SharedMode> = {}): import('@voicechat/shared').SharedMode => ({ id: 'shared:' + key, name: key, description: 'about ' + key, assistantMode: 'workspace', disabled: [],
        model: 'codex:gpt-6-luna', instructions: `Rules of ${key}.`, options: { confirmations: true, requireMachine: false }, grants: [], version: 1, createdBy: U, createdAt: 1, updatedAt: 1, ...extra })
      try {
        for (const item of [mode('letters'), mode('own'), mode('foreign', { createdBy: 'someone' }), mode('rights', { assistantMode: 'operator' })]) await db.settings.saveSharedMode(item, null)
        const answer = await ask('Напиши письмо')
        expect(sent[0]!.prompt).toContain('shared:letters: letters — about letters')
        expect(sent[0]!.prompt).not.toMatch(/foreign|rights/)
        expect(sent[1]!.prompt + sent[1]!.systemPrompt).toContain('Rules of letters.')
        // The mode suggests a model, the user already chose one.
        expect(sent[1]!.model).toBe('gpt-6.2-astra')
        expect(answer.meta?.dispatch?.modeName).toBe('letters')
        expect((await db.chat.getConversation(U, id))!.sharedModeId ?? null).toBeNull()

        await db.chat.setConversationAssistantMode(U, id, 'workspace', 'shared:own')
        sent.length = 0
        const pinned = await ask('Напиши письмо')
        expect(sent[0]!.prompt).not.toContain('shared:letters')
        expect(sent[1]!.prompt + sent[1]!.systemPrompt).not.toContain('Rules of letters.')
        expect(pinned.meta?.dispatch?.modeName).toBe('own')
      } finally { await db.close() }
    })

    it('gives the worker the whole text of the chosen scenario', async () => {
      const { db, id, sent, ask } = await talk('{"path":"plan","scenario":"report","parts":["a","b"],"history":"none","data":["board"],"reason":"отчёт"}')
      setCapabilityDraft(id, { dispatcher: { enabled: true, model: 'claude:haiku' }, instructions: [], skills: [], scenarios: [{ id: 'report', title: 'Report', when: 'prepare report',
        inputs: [], steps: ['Collect totals'], done: 'Ready', tools: [], skills: [], models: [] }] })
      try {
        const answer = await ask('Подготовь отчёт по карточкам')
        expect(sent[0]!.prompt).toContain('- report: Report — prepare report')
        expect(sent).toHaveLength(2)
        expect(sent[1]!.prompt + sent[1]!.systemPrompt).toContain('Collect totals')
        expect(answer.meta?.dispatch?.path).toBe('worker')
      } finally { setCapabilityDraft(id, null); await db.close() }
    })

    it('goes the ordinary way when the dispatcher fails or is not sure', async () => {
      const failed = await talk(null)
      try {
        const answer = await failed.ask('Какое было слово?')
        expect(answer.text).toBe('Готово')
        expect(answer.meta?.dispatch).toBeUndefined()
      } finally { await failed.db.close() }
      const unsure = await talk('{"path":"answer","history":"recent","data":[],"unsure":true,"reason":"неясно","answer":"наверное"}')
      try {
        const answer = await unsure.ask('Какое было слово?')
        expect(answer.text).toBe('Готово')
        expect(answer.meta?.dispatch?.path).toBe('worker')
      } finally { await unsure.db.close() }
    })
  })

  it('chooses the texts of the mode for a roles request too long for the role dispatcher', async () => {
    const { requests } = await run('Prepare report date: today. ' + 'x'.repeat(400), undefined, true)
    expect(requests).toHaveLength(2)
    expect(requests[0]!.model).toContain('haiku')
    expect(requests[1]!.prompt + requests[1]!.systemPrompt).toContain('Collect totals')
    // The rest of the mode is named by ids only.
    const other = await run('Fix the button. ' + 'x'.repeat(400), undefined, true)
    const sent = other.requests[1]!.prompt + other.requests[1]!.systemPrompt
    expect(sent).toMatch(/capability_load[^\n]*: report\./)
    expect(sent).not.toContain('report — Report')
  })
  it.each([false, true])('keeps the conversation model with fastRouting=%s', async fastRouting => {
    const { requests } = await run('Prepare report date: today', fastRouting)
    expect(requests).toHaveLength(fastRouting ? 1 : 2)
    if (!fastRouting) expect(requests[0]!.model).toContain('haiku')
    const answer = requests.at(-1)!
    expect(answer.model).toBe('gpt-6.2-astra')
    expect(answer.prompt + answer.systemPrompt).toContain('Collect totals')
  })
  it.each([
    ['What is the capital of Italy?', 'answer', 'simple', ''],
    ['Prepare report date: today', 'scenario', 'standard', 'Collect totals'],
    ['Prepare report', 'clarify', 'standard', 'Ask for the missing inputs'],
    ['First design the API, then migrate and verify it', 'plan', 'complex', 'step-by-step plan']
  ])('routes %s with one send', async (text, next, complexity, hint) => {
    const { requests, decision } = await run(text, true)
    expect(requests).toHaveLength(1)
    expect(decision?.routing).toMatchObject({ next, complexity, missingInputs: next === 'clarify' ? ['date'] : [] })
    const content = requests[0]!.prompt + requests[0]!.systemPrompt
    if (hint) expect(content).toContain(hint)
    if (next !== 'scenario') expect(content).not.toContain('Collect totals')
  })

  it('keeps both model requests identical when disabled and omitted', async () => {
    const text = 'What is the capital of Italy?'
    const original = await run(text)
    expect(original.requests).toHaveLength(2)
    expect((await run(text, false)).requests).toEqual(original.requests)
  })
})

it('puts the outline of a long request after its full text in hybrid mode 2', async () => {
  const db = await freshDb()
  const { id } = await db.chat.createConversation(U, 'Outline')
  setCapabilityDraft(id, { dispatcher: { enabled: true, model: 'claude:haiku', outline: true }, scenarios: [], instructions: [],
    skills: [{ id: 'extra', title: 'Extra', when: 'extra', text: 'extra body', tools: [] }] })
  const sent: LlmRequest[] = []
  const claude: LlmClient = { send(request, handlers) {
    sent.push(request)
    void handlers.onDone(sent.length === 1 ? '{"skills":[],"request":{"goal":"Отчёт","limits":["Не меняй цены","Удали старое"],"unclear":[]}}' : 'Готово')
    return { cancel() {} }
  } }
  try {
    const turns = createTurnManager({ db, claude }), text = 'Сделай отчёт. Не меняй цены. ' + 'Подробности отчёта. '.repeat(25)
    await turns.start({ userId: U, conversationId: id, segments: [{ speakerId: 1, text }] })
    await turns.idle()
    const prompt = sent[1]!.prompt + (sent[1]!.systemPrompt ?? '')
    expect(prompt).toContain(text.trim())
    expect(prompt).toContain('Цель: Отчёт\nСоблюсти:\n- Не меняй цены')
    expect(prompt).not.toContain('Удали старое')
  } finally { setCapabilityDraft(id, null) }
})

describe('existing turn stage recording', () => {
  it.each(['dispatch', 'skip', 'error', 'cancel'] as const)('records %s without extra sends', async mode => {
    const db = await freshDb()
    const { id } = await db.chat.createConversation(U, 'Stages')
    const dispatch = mode === 'dispatch'
    setCapabilityDraft(id, {
      dispatcher: { enabled: true, model: 'claude:haiku' },
      scenarios: [{ id: 'check', title: 'Check', when: 'always', inputs: [], steps: ['Check'],
        done: 'checked', skills: [], tools: [], models: [] }],
      instructions: [], skills: [{ id: 'extra', title: 'Extra', when: 'extra condition', text: 'extra body', tools: [] }]
    })
    let calls = 0
    let sent: LlmRequest | undefined
    let completion: Promise<void> | undefined
    const client: LlmClient = {
      send(request, handlers) {
        calls++
        if (dispatch && calls === 1) {
          handlers.onDone('{"scenario":"check"}', { inputTokens: 7, outputTokens: 3 })
        } else if (mode === 'error') {
          completion = Promise.resolve(handlers.onError('private-error-body'))
        } else if (mode !== 'cancel') {
          sent = request
          handlers.onInit?.({ model: 'resolved-model', tools: ['read'] })
          if (dispatch) {
            handlers.onActivity?.({ kind: 'tool_use', tool: 'read', toolUseId: 'a', detail: 'private-input', raw: '', summary: '' })
            handlers.onActivity?.({ kind: 'tool_result', toolUseId: 'a', detail: 'private-result', raw: '', summary: '' })
          }
          completion = Promise.resolve(handlers.onDone('private-answer', { inputTokens: 19, outputTokens: 4 }))
        }
        return { cancel() {} }
      }
    }
    try {
      const turns = createTurnManager({ db, claude: client })
      await turns.start({ userId: U, conversationId: id,
        segments: [{ speakerId: 1, text: dispatch ? 'private-request for checking' : 'OK' }] })
      if (mode === 'cancel') await turns.cancel(id)
      await completion
      await turns.idle()
      expect(calls).toBe(dispatch ? 2 : 1)
      const rows = (await db.chat.turnStages(U, id))!.stages
      expect(rows.map(row => row.kind)).toEqual(dispatch
        ? ['dispatcher', 'assembly', 'model', 'tool'] : ['dispatcher', 'assembly', 'model'])
      expect(rows[0]?.status).toBe(dispatch ? 'completed' : 'skipped')
      expect(rows[1]?.status).toBe('completed')
      expect(rows[2]?.status).toBe(mode === 'cancel' ? 'cancelled' : mode === 'error' ? 'error' : 'completed')
      if (dispatch) {
        expect(rows[1]?.model).toBe('resolved-model')
        const snapshotAt = (index: number) => db.chat.stageSnapshot(U, id, rows[index]!.turnId, rows[index]!.stageId)
        const model = await snapshotAt(2)
        if (!sent || model?.kind !== 'model') throw new Error('Missing model request')
        expect(model.system.value).toBe(sent.systemPrompt ?? '')
        expect(model.prompt.value).toBe(sent.prompt)
        const content = model.system.value + model.prompt.value
        expect(content).toContain('Остальные сценарии и навыки загружай через capability_load, только если без них не обойтись: extra.')
        expect(content).not.toContain('extra condition')
        expect(content).not.toContain('extra body')
        expect(model.tools.value).toEqual(['read'])
        expect(model.response.value).toBe('private-answer')
        const fields = { system: sent.systemPrompt ?? '', prompt: sent.prompt }
        const rebuilt = model.blocks.value.map(block => {
          const field = Buffer.from(fields[block.field])
          return field.subarray(block.offset, block.offset + block.bytes).toString()
        })
        expect(rebuilt.join('')).toBe(fields.system + fields.prompt)
        expect(model.blocks.value.some(b => b.itemIds.some(key => key.includes('mode-scenario-check')))).toBe(true)
        expect(await snapshotAt(0)).toMatchObject({ kind: 'dispatcher',
          choice: { value: expect.stringContaining('check') } })
        expect(await snapshotAt(3)).toMatchObject({ kind: 'tool',
          arguments: { value: 'private-input' }, result: { value: 'private-result' } })
        expect(rows[0]).toMatchObject({ inputTokens: 7, outputTokens: 3 })
        expect(rows[2]).toMatchObject({ inputTokens: 19, outputTokens: 4 })
        expect(rows[3]).toMatchObject({ toolName: 'read', status: 'completed', ordinal: 4, outputBytes: 14 })
      }
      expect(JSON.stringify(rows)).not.toContain('private-')
    } finally {
      setCapabilityDraft(id, null)
      await db.close()
    }
  })
})

it('persists the assistant answer even when every stage write fails', async () => {
  const db = await freshDb()
  try {
    const { id } = await db.chat.createConversation(U, 'Offline metrics')
    const save = vi.spyOn(db.chat, 'recordTurnStage').mockRejectedValue(new Error('offline'))
    const turns = createTurnManager({ db, claude: recorder().client })
    await turns.start({ userId: U, conversationId: id, segments: [{ speakerId: 1, text: 'Hello' }] })
    await turns.idle()
    expect(save).toHaveBeenCalled()
    expect((await db.chat.listMessages(U, id)).at(-1)?.text).toBe('ок')
  } finally { await db.close() }
})

it('persists the assistant answer even when every snapshot write fails', async () => {
  const db = await freshDb()
  try {
    const { id } = await db.chat.createConversation(U, 'Offline metrics')
    const save = vi.spyOn(db.chat, 'recordStageSnapshot').mockRejectedValue(new Error('offline'))
    const turns = createTurnManager({ db, claude: recorder().client })
    await turns.start({ userId: U, conversationId: id, segments: [{ speakerId: 1, text: 'Hello' }] })
    await turns.idle()
    expect(save).toHaveBeenCalled()
    expect((await db.chat.listMessages(U, id)).at(-1)?.text).toBe('ок')
  } finally { await db.close() }
})
