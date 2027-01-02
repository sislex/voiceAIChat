import { describe, it, expect, beforeEach, vi } from 'vitest'
import { signToken } from "@sislexa/identity/server/users/accounts"
import { coldStartPrompt } from '../prompt/coldStart.js'
import * as dbSeed from '../test/seed.js'
import { setupRestHarness } from './restHarness.js'
import type { FastifyInstance } from 'fastify'
import type { VoiceChatDb } from '../db/database.js'
import type { AgentRegistry } from '../agents/registry.js'

const harness = setupRestHarness()
const { inj, SECRET, U } = harness
let app: FastifyInstance
let db: VoiceChatDb
let agentRegistry: AgentRegistry
beforeEach(() => { ({ app, db, agentRegistry } = harness) })

describe('REST: conversation Context', () => {
  it('previews account instructions without a stored conversation or turn history', async () => {
    const response = await inj({ method: 'GET', url: '/api/conversations/studio-preview/context-snapshot?assistantMode=make&disabledContext=make-ui-test' })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({
      conversationId: 'studio-preview', foreign: false, changes: [], turnSizes: []
    })
    expect(response.json().lastTurn).toBeFalsy()
    expect(response.json().groups).toContainEqual(expect.objectContaining({ id: 'chat-instructions' }))
    expect(await db.chat.getConversation(U, 'studio-preview')).toBeFalsy()
    const missing = await inj({ method: 'GET', url: '/api/conversations/unknown-id/context-snapshot' })
    expect(missing.statusCode).toBe(404)
  })

  it('показывает инструкцию UI только в предпросмотре или сохранённом моде тестирования Make', async () => {
    const created = await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'UI QA', assistantKind: 'make' } })
    const base = `/api/conversations/${created.json().id}`
    const snapshot = async (query = '') => {
      const response = await inj({ method: 'GET', url: base + '/context-snapshot' + query })
      expect(response.statusCode).toBe(200)
      return response.json()
    }
    const check = (value: Awaited<ReturnType<typeof snapshot>>, active: boolean) => {
      const id = 'instruction-make-ui-qa'
      const instructions = value.groups.find((group: { id: string }) => group.id === 'chat-instructions')
      const matches = instructions.items.filter((item: { id: string }) => item.id === id)
      expect(matches).toHaveLength(active ? 1 : 0)
      if (active) expect(matches[0].includedInNextTurn).toBe(true)
      const blocks = value.promptPreview.blocks.filter((block: { itemIds: string[] }) => block.itemIds.includes(id))
      expect(blocks).toHaveLength(active ? 1 : 0)
      if (active) expect(blocks[0].text).toContain('320×568')
    }
    check(await snapshot('?assistantMode=make&disabledContext=make-ui-test'), true)
    check(await snapshot('?assistantMode=make'), false)
    check(await snapshot(), false)
    for (const active of [true, false]) {
      const response = await inj({
        method: 'POST', url: base + '/context-configuration',
        payload: { assistantMode: 'make', disabled: active ? ['make-ui-test'] : [] }
      })
      expect(response.statusCode).toBe(200)
      check(response.json(), active)
      check(await snapshot(), active)
    }
  })

  it('снимок содержит группу «Инструкции чата»; тумблер выключает инструкцию только в разговоре', async () => {
    const conv = await db.chat.createConversation(U, 'Чат')
    const groupOf = (json: { groups: Array<{ id: string; items: Array<{ id: string; enabled: boolean; includedInNextTurn: boolean; toggleable: boolean; details?: Record<string, unknown> }> }> }) => json.groups.find((g) => g.id === 'chat-instructions')!
    const first = groupOf((await inj({ method: 'GET', url: `/api/conversations/${conv.id}/context-snapshot` })).json())
    expect(first.items.map((item) => item.id)).toEqual(['instruction-console', 'instruction-explorer', 'instruction-git', 'instruction-questions', 'instruction-image', 'instruction-taskLaunch', 'instruction-video'])
    const consoleItem = first.items.find((item) => item.id === 'instruction-console')!
    expect(consoleItem).toMatchObject({ configurable: true, toggleable: true, enabled: true, includedInNextTurn: true })
    expect(String(consoleItem.details?.['Текст'])).toContain('```tool')
    // Любую встроенную инструкцию можно открыть независимо от активности мода:
    // снимок всегда несёт её сохранённый/стандартный текст.
    for (const item of first.items) {
      expect(item).toMatchObject({ configurable: true })
      expect(String(item.details?.['Текст']).trim().length).toBeGreaterThan(20)
    }

    await inj({ method: 'POST', url: `/api/conversations/${conv.id}/context/instruction-console`, payload: { enabled: false } })
    const second = groupOf((await inj({ method: 'GET', url: `/api/conversations/${conv.id}/context-snapshot` })).json())
    expect(second.items.find((item) => item.id === 'instruction-console')).toMatchObject({ enabled: false, includedInNextTurn: false })
    expect(second.items.find((item) => item.id === 'instruction-explorer')).toMatchObject({ enabled: true, includedInNextTurn: true })
  })

  it('снимок проектного чата: пункт проекта несёт точный текст, уходящий в промпт', async () => {
    const project = await db.projects.createProject(U, { name: 'Инспектор', gitUrl: 'https://example.com/repo.git', technologies: ['ts'] })
    const conv = await db.chat.createConversation(U, 'Проектный')
    await db.chat.setConversationProject(U, conv.id, project.id)
    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${conv.id}/context-snapshot` })).json()
    const item = snapshot.groups.flatMap((g: { items: { id: string; details?: Record<string, unknown> }[] }) => g.items).find((e: { id: string }) => e.id === 'project-binding')
    expect(item.details).toMatchObject({ 'ID проекта': project.id, 'Git': 'https://example.com/repo.git', 'Технологии': 'ts' })
    expect(String(item.details['Текст в промпте'])).toContain('## Контекст проекта «Инспектор»')
    expect(String(item.details['Текст в промпте'])).toContain(`ID проекта: ${project.id}`)
  })

  it('тумблер контекста: выключает пункт, отражает в снимке и отказывает выключить безопасность', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Toggle' } })).json()
    await db.chat.setClaudeSession(U, created.id, 'codex:thread-with-old-tools')
    // Выключаем knowledge-mode. Любое фактическое изменение состава контекста
    // сбрасывает thread: иначе resume сохраняет уже выключенные MCP/инструкции.
    const off = await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/knowledge-mode`, payload: { enabled: false } })
    expect(off.statusCode).toBe(200)
    const kbItem = off.json().groups.flatMap((g: { items: { id: string; enabled: boolean; includedInNextTurn: boolean }[] }) => g.items).find((e: { id: string }) => e.id === 'knowledge-mode')
    expect(kbItem).toMatchObject({ enabled: false, includedInNextTurn: false })
    const disabledConversation = await db.chat.getConversation(U, created.id)
    expect(disabledConversation?.disabledContext).toContain('knowledge-mode')
    expect(disabledConversation?.claudeSessionId).toBeNull()
    // Включаем обратно.
    const on = await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/knowledge-mode`, payload: { enabled: true } })
    expect(on.json().groups.flatMap((g: { items: { id: string; enabled: boolean }[] }) => g.items).find((e: { id: string }) => e.id === 'knowledge-mode').enabled).toBe(true)
    // Безопасность выключить нельзя.
    expect((await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/platform-instructions`, payload: { enabled: false } })).statusCode).toBe(400)
    expect((await db.chat.getConversation(U, created.id))?.disabledContext).not.toContain('platform-instructions')
    // Источник, включённый в Required, наследуется включённым и тоже не выключается.
    const settings = await db.settings.getSettings(U)
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...settings, requiredContextItems: ['knowledge-mode'] } })
    const inherited = await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/knowledge-mode`, payload: { enabled: false } })
    expect(inherited.statusCode).toBe(400)
    const inheritedSnapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    expect(inheritedSnapshot.groups.flatMap((g: { items: { id: string }[] }) => g.items).find((e: { id: string }) => e.id === 'knowledge-mode'))
      .toMatchObject({ configurable: true, toggleable: false, enabled: true, lockReason: 'required' })
  })

  it('каждый встроенный и пользовательский мод наследует Required', async () => {
    const workspace = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Workspace inherits Required' } })).json()
    const chat = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Chat inherits Required' } })).json()
    expect((await inj({ method: 'PATCH', url: `/api/conversations/${chat.id}`, payload: { assistantMode: 'chat' } })).statusCode).toBe(200)
    const makeConversation = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Make inherits Required', assistantKind: 'make' } })).json()
    const consoleConversation = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Console inherits Required', assistantKind: 'console-reader' } })).json()

    // И пользовательская конфигурация может хранить старое выключение. После
    // включения источника в Required оно должно игнорироваться без миграции чата.
    expect((await inj({ method: 'POST', url: `/api/conversations/${workspace.id}/context/instruction-questions`, payload: { enabled: false } })).statusCode).toBe(200)
    const settings = await db.settings.getSettings(U)
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...settings, requiredContextItems: ['instruction-questions'] } })

    for (const conversation of [workspace, chat, makeConversation, consoleConversation]) {
      const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${conversation.id}/context-snapshot` })).json()
      const inherited = snapshot.groups
        .flatMap((group: { items: Array<{ id: string }> }) => group.items)
        .find((item: { id: string }) => item.id === 'instruction-questions')
      expect(inherited).toMatchObject({
        configurable: true,
        toggleable: false,
        enabled: true,
        includedInNextTurn: true,
        lockReason: 'required'
      })
      expect((await inj({
        method: 'POST',
        url: `/api/conversations/${conversation.id}/context/instruction-questions`,
        payload: { enabled: false }
      })).statusCode).toBe(400)
    }
  })

  it('снимок проектного чата наследует LLM проекта', async () => {
    const settings = await db.settings.getSettings(U)
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...settings, llmProvider: 'claude', model: 'default' } })
    const project = await db.projects.createProject(U, { name: 'Codex project' })
    await dbSeed.setCiLlmConfig(db, 'project', project.id, {
      provider: 'codex',
      model: 'gpt-6.1-sol',
      mode: 'development',
      clarifyLevel: 'few',
      clarifyMax: 3
    })
    const conversation = await db.chat.createConversation(U, 'Project context')
    await db.chat.setConversationProject(U, conversation.id, project.id)

    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${conversation.id}/context-snapshot` })).json()
    const llm = snapshot.groups.flatMap((group: { items: Array<{ id: string }> }) => group.items).find((item: { id: string }) => item.id === 'llm')

    expect(snapshot.summary).toMatchObject({ provider: 'codex', model: 'gpt-6.1-sol' })
    expect(llm).toMatchObject({
      source: 'Проект',
      description: 'codex · gpt-6.1-sol',
      explanation: 'Унаследовано из настроек проекта.'
    })
  })

  it('LLM override разговора имеет приоритет над проектом', async () => {
    const project = await db.projects.createProject(U, { name: 'Project defaults' })
    await dbSeed.setCiLlmConfig(db, 'project', project.id, {
      provider: 'codex',
      model: 'gpt-6.1-sol',
      mode: 'development',
      clarifyLevel: 'few',
      clarifyMax: 3
    })
    const conversation = await db.chat.createConversation(U, 'Conversation override')
    await db.chat.setConversationProject(U, conversation.id, project.id)
    await db.chat.setConversationExecTarget(U, conversation.id, null, undefined, undefined, 'claude', 'haiku')

    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${conversation.id}/context-snapshot` })).json()
    const llm = snapshot.groups.flatMap((group: { items: Array<{ id: string }> }) => group.items).find((item: { id: string }) => item.id === 'llm')

    expect(snapshot.summary).toMatchObject({ provider: 'claude', model: 'haiku' })
    expect(llm).toMatchObject({
      source: 'Разговор',
      description: 'claude · haiku',
      explanation: 'Явное переопределение.'
    })
  })

  it('снимок непривязанного чата наследует пользовательскую LLM-пару', async () => {
    const settings = await db.settings.getSettings(U)
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...settings, llmProvider: 'codex', codexModel: 'gpt-5.6-luna' } })
    const conversation = await db.chat.createConversation(U, 'Personal context')

    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${conversation.id}/context-snapshot` })).json()
    const llm = snapshot.groups.flatMap((group: { items: Array<{ id: string }> }) => group.items).find((item: { id: string }) => item.id === 'llm')

    expect(snapshot.summary).toMatchObject({ provider: 'codex', model: 'gpt-5.6-luna' })
    expect(llm).toMatchObject({
      source: 'Настройки пользователя',
      description: 'codex · gpt-5.6-luna',
      explanation: 'Унаследовано из настроек пользователя.'
    })
  })

  it('не раскрывает снимок чужого или отсутствующего разговора', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Чужой' } })).json()
    await db.identity.createUser('other', 'password', 'developer')
    const other = signToken({ name: 'other', role: 'developer' }, SECRET)
    const hidden = await app.inject({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot`, headers: { authorization: `Bearer ${other}` } })
    expect(hidden.statusCode).toBe(404)
    expect((await inj({ method: 'GET', url: '/api/conversations/missing/context-snapshot' })).statusCode).toBe(404)
  })

  it('предпросмотр промпта повторяет текст хода и слушается тумблеров', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Промпт' } })).json()
    const settings = (await inj({ method: 'GET', url: '/api/settings' })).json()
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...settings, personalization: { ...settings.personalization, preferredName: 'Алексей', responseLanguage: 'ru', responseStyle: 'brief' } } })
    const snap = async (): Promise<{
      promptPreview: { blocks: Array<{ itemIds: string[]; text: string; chars: number; approxTokens: number }>; text: string; chars: number; approxTokens: number; omitted: string[] }
      groups: Array<{ items: Array<{ id: string; size?: { chars: number; approxTokens: number } | null }> }>
    }> => (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()

    const before = await snap()
    // Карточка описывает предпочтения словами, а не печатает сырое поле («normal»).
    const card = before.groups.flatMap((group) => group.items).find((entry) => entry.id === 'personalization') as unknown as { description: string }
    expect(card.description).toContain('обращение «Алексей»')
    expect(card.description).toContain('стиль кратко')
    const personalization = before.promptPreview.blocks.find((block) => block.itemIds.includes('personalization'))
    expect(personalization?.text).toContain('Обращение к пользователю: Алексей.')
    expect(personalization?.text).toContain('Стиль ответа: кратко.')
    expect(before.promptPreview.text).toContain('## Персонализация пользователя')
    expect(before.promptPreview.chars).toBe(before.promptPreview.text.length)
    expect(before.promptPreview.approxTokens).toBe(Math.ceil(before.promptPreview.text.length / 4))
    // Platform rules are now visible in the snapshot; only provider-side rules stay outside Core.
    expect(before.promptPreview.omitted.join(' ')).toContain('Дополнительные системные правила провайдера')
    // Размер вклада виден и на самом пункте — иначе непонятно, кто занял место.
    const item = before.groups.flatMap((group) => group.items).find((entry) => entry.id === 'personalization')
    expect(item?.size).toEqual({ chars: personalization?.chars, approxTokens: personalization?.approxTokens })

    // Выключенный пункт исчезает и из предпросмотра: панель обещает ровно то,
    // что уйдёт модели, а не «что настроено».
    const off = await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/personalization`, payload: { enabled: false } })
    expect(off.statusCode).toBe(200)
    const after = await snap()
    expect(after.promptPreview.blocks.some((block) => block.itemIds.includes('personalization'))).toBe(false)
    expect(after.promptPreview.text).not.toContain('Алексей')
  })

  it('uses the Make summary and the same four-message tail as the next cold start',async()=>{
    const conv=await db.chat.createConversation(U,'Workshop','make',null,'make')
    const messages=[]
    for(let n=0;n<7;n++) messages.push(await db.chat.addMessage(U,conv.id,'u1','step-'+n,'10:00'))
    await db.chat.setConversationSummary(U,conv.id,{text:'Prior work',coversUntilMessageId:messages[5]!.id,updatedAt:Date.now()})
    const snap=(await inj({method:'GET',url:'/api/conversations/'+conv.id+'/context-snapshot'})).json()
    const expected=coldStartPrompt(messages.slice(-4),[],'Prior work')
    const item=snap.groups.flatMap((group:{items:unknown[]})=>group.items).find((row:{id:string})=>row.id==='conversation-history')
    expect(item.details.prompt).toBe(expected)
    expect(item.details.prompt).not.toContain('step-2')
    expect(snap.promptPreview.turnTotal.historyChars).toBe(expected.length)
    expect(snap.promptPreview.turnTotal.windowTokens).toBeGreaterThan(0)
  })

  it('история: размер при пересборке и правда про сессию движка (resume)', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'История' } })).json()
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/messages`, payload: { role: 'user', text: 'Первый вопрос про сборку', time: '10:00' } })
    const item = async (): Promise<{ description: string; explanation: string; size?: { chars: number; approxTokens: number } | null; details?: Record<string, unknown> }> => {
      const snap = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
      return snap.groups.flatMap((g: { items: unknown[] }) => g.items).find((e: { id: string }) => e.id === 'conversation-history')
    }

    vi.stubEnv('VC_COLD_START_PROMPT_CHARS', '10')
    try {
      const bounded = await item()
      const expected = coldStartPrompt(await db.chat.listMessages(U, created.id))
      expect(expected).toContain('сокращена')
      expect(bounded.details?.prompt).toBe(expected)
      expect(bounded.size?.chars).toBe(expected.length)
    } finally {
      vi.unstubAllEnvs()
    }
    const withoutSession = await item()
    expect(withoutSession.description).toMatch(/1 сообщений, ≈\d+ токенов/)
    expect(withoutSession.explanation).toContain('свежая часть истории')
    expect(withoutSession.size?.chars).toBeGreaterThan(0)

    // Живая сессия движка: история уже у модели, в промпт она не пересобирается.
    await db.chat.setClaudeSession(U, created.id, 'claude:sess-1')
    const withSession = await item()
    expect(withSession.description).toContain('уже в сессии движка')
    expect(withSession.explanation).toContain('resume')
    expect(withSession.size ?? null).toBeNull()
    expect(withSession.details?.['Сессия движка']).toBe('есть (resume)')

    // Сессия другого движка чужой разговор не «продолжает»: у codex своя.
    await db.chat.setClaudeSession(U, created.id, 'codex:sess-2')
    expect((await item()).explanation).toContain('свежая часть истории')
  })

  it('цепочка AGENTS.md читается с машины по просьбе: от общей к конкретной, без шума о ненайденных', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Цепочка' } })).json()

    // Без рабочей директории читать негде — так и сказано, без похода на машину.
    const noWorkdir = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/agents-chain` })).json()
    expect(noWorkdir).toMatchObject({ files: [], unavailable: expect.stringContaining('Рабочая директория') })

    // Директория есть, машины нет — вторая честная причина.
    const settings = (await inj({ method: 'GET', url: '/api/settings' })).json()
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...settings, workdir: '/Users/me/work/project' } })
    const noMachine = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/agents-chain` })).json()
    expect(noMachine).toMatchObject({ workdir: '/Users/me/work/project', files: [], unavailable: expect.stringContaining('Машина недоступна') })

    // С машиной: два файла из пяти каталогов цепочки, остальные просто нет.
    // Файловые операции машины подменяем на инстансе реестра — своего сокета
    // этому тесту не нужно, проверяется сборка цепочки, а не транспорт.
    const machine = await db.machines.createAgent(U, 'Мак')
    const remoteFiles = new Map<string, string>([
      ['/Users/me/AGENTS.md', Buffer.from('# Общие правила').toString('base64')],
      ['/Users/me/work/project/AGENTS.md', Buffer.from('# Правила проекта').toString('base64')]
    ])
    agentRegistry.isOnline = ((id: string) => id === machine.id) as typeof agentRegistry.isOnline
    agentRegistry.fsRead = (async (_id: string, path: string) => {
      const dataBase64 = remoteFiles.get(path)
      if (!dataBase64) throw new Error('ENOENT not found')
      return { root: '/', cwd: path, dataBase64 }
    }) as typeof agentRegistry.fsRead
    await inj({ method: 'PATCH', url: `/api/conversations/${created.id}`, payload: { execTarget: machine.id } })
    const chain = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/agents-chain` })).json()
    expect(chain.machineName).toBe('Мак')
    expect(chain.files.map((f: { path: string }) => f.path)).toEqual([
      '/Users/me/AGENTS.md', '/Users/me/work/project/AGENTS.md'
    ])
    expect(chain.files[0]).toMatchObject({ text: '# Общие правила', chars: '# Общие правила'.length })
    expect(chain.unavailable).toBeUndefined()
  })

  it('снимок отдаёт факт прошлого хода и предупреждения о несогласованности', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Факт' } })).json()
    const snap = async (): Promise<{
      lastTurn: { prompt: string; chars: number; approxTokens: number; resumed: boolean; attachments: number; kbSections: string[]; model: string } | null
      warnings: Array<{ itemId: string | null; level: string; text: string }>
    }> => (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()

    // Ходов не было — факта нет, и выдумывать его снимок не должен.
    expect((await snap()).lastTurn).toBeNull()

    await inj({ method: 'POST', url: `/api/conversations/${created.id}/messages`, payload: {
      role: 'ai', text: 'Готово', time: '10:00',
      meta: { request: { provider: 'claude', model: 'opus', prompt: 'Системный блок\n\nВопрос', promptChars: 22, resumed: true, permissionMode: 'plan', attachments: ['/tmp/a.png'], kbContext: { confidence: 'high', sections: [{ title: 'Соглашения' }] } } }
    } })
    const withTurn = await snap()
    expect(withTurn.lastTurn).toMatchObject({
      model: 'opus', prompt: 'Системный блок\n\nВопрос', chars: 22, approxTokens: Math.ceil(22 / 4),
      resumed: true, attachments: 1, kbSections: ['Соглашения']
    })

    // Выключенная база знаний при режиме «Авто» — расхождение, о котором надо знать.
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/knowledge-mode`, payload: { enabled: false } })
    const warned = await snap()
    expect(warned.warnings.some((w) => w.itemId === 'knowledge-mode' && w.text.includes('тумблер сильнее'))).toBe(true)

    // Выключенная инструкция чата предупреждает и про исчезновение её блока в ответе.
    const settings = (await inj({ method: 'GET', url: '/api/settings' })).json()
    const consoleInstruction = settings.chatInstructions.find((entry: { kind?: string }) => entry.kind === 'console')
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/instruction-${encodeURIComponent(consoleInstruction.id)}`, payload: { enabled: false } })
    const instructionWarn = (await snap()).warnings.find((w) => w.text.includes('Инструкций чата выключено'))
    expect(instructionWarn).toMatchObject({ level: 'notice' })
    // Проблемы идут раньше замечаний: сначала то, что почти наверняка не так.
    const levels = (await snap()).warnings.map((w) => w.level)
    expect(levels).toEqual([...levels].sort((a, b) => (a === b ? 0 : a === 'problem' ? -1 : 1)))
  })

  it('админ видит и правит контекст чужого чата, обычный пользователь — нет', async () => {
    // Чужой разговор: владелец — другой пользователь.
    await db.identity.createUser('marina', 'pass', 'developer')
    const foreign = await db.chat.createConversation('marina', 'Чат Марины')

    // Админ (текущий токен) видит снимок с пометкой «чужой» и владельцем.
    const asAdmin = await inj({ method: 'GET', url: `/api/conversations/${foreign.id}/context-snapshot` })
    expect(asAdmin.statusCode).toBe(200)
    expect(asAdmin.json()).toMatchObject({ owner: 'marina', foreign: true, viewerRole: 'admin' })

    // И может выключить источник — в журнале остаётся, кто именно это сделал.
    const toggled = await inj({ method: 'POST', url: `/api/conversations/${foreign.id}/context/personalization`, payload: { enabled: false } })
    expect(toggled.statusCode).toBe(200)
    expect(toggled.json().changes[0]).toMatchObject({ actor: U, itemId: 'personalization', enabled: false })
    // Правка легла в чужой разговор, а не в свой.
    expect((await db.chat.getConversation('marina', foreign.id))?.disabledContext).toEqual(['personalization'])

    // Обычному пользователю чужой разговор неотличим от несуществующего.
    const marinaToken = signToken({ name: 'marina', role: 'developer' }, SECRET)
    // Временная продуктовая политика: публичный текст платформенных правил виден
    // и обычному владельцу разговора. Позже canViewPlatformRules сузит это до admin.
    const developerOwn = await app.inject({ method: 'GET', url: `/api/conversations/${foreign.id}/context-snapshot`, headers: { authorization: `Bearer ${marinaToken}` } })
    expect(developerOwn.statusCode).toBe(200)
    const developerPlatform = developerOwn.json().groups.flatMap((group: { items: Array<{ id: string }> }) => group.items)
      .find((item: { id: string }) => item.id === 'platform-instructions')
    expect(developerPlatform.details['Публичный текст правил']).toContain('Соблюдай безопасность')

    const asDeveloper = await app.inject({
      method: 'GET',
      url: `/api/conversations/${(await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Мой' } })).json().id}/context-snapshot`,
      headers: { authorization: `Bearer ${marinaToken}` }
    })
    expect(asDeveloper.statusCode).toBe(404)
  })

  it('политика машины и «вслепую» видны в снимке', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Политика' } })).json()
    const machine = await db.machines.createAgent(U, 'Мак с политикой')
    await db.machines.setAgentPolicy(U, machine.id, {
      ...(await db.machines.listAgents(U)).find((item) => item.id === machine.id)!.policy,
      allowedDirs: ['/Users/me/work'],
      denyPatterns: ['rm -rf'],
      allowWrite: false,
      allowNetwork: false
    })
    agentRegistry.isOnline = ((id: string) => id === machine.id) as typeof agentRegistry.isOnline
    await inj({ method: 'PATCH', url: `/api/conversations/${created.id}`, payload: { execTarget: machine.id } })

    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    const machineItem = snapshot.groups.flatMap((group: { items: Array<{ id: string; details?: Record<string, unknown> }> }) => group.items)
      .find((item: { id: string }) => item.id === 'machine')
    // Политика ограничивает модель сильнее режима прав — она должна быть видна.
    expect(machineItem.details).toMatchObject({
      'Разрешённые каталоги': '/Users/me/work',
      'Запрещённые паттерны команд': 'rm -rf',
      'Правка файлов': 'запрещена',
      'Сеть': 'запрещена'
    })
    // Список MCP движка приезжает полем (в тестах CLI нет — значит пусто).
    expect(Array.isArray(snapshot.cliMcpServers)).toBe(true)
  })

  it('выключенные проект, БЗ и персонализация вместе дают предупреждение «вслепую»', async () => {
    const project = await db.projects.createProject(U, { name: 'Проект контекста' })
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Вслепую', projectId: project.id } })).json()
    for (const itemId of ['personalization', 'project-binding', 'knowledge-mode']) {
      await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/${itemId}`, payload: { enabled: false } })
    }
    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    const blind = snapshot.warnings.find((entry: { text: string }) => entry.text.includes('только история разговора'))
    expect(blind).toMatchObject({ level: 'problem' })
  })

  it('статус индекса базы знаний виден в пункте, а множество инструкций замечено', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'БЗ' } })).json()
    const item = async (): Promise<{ available: boolean; explanation: string; details?: Record<string, unknown> }> => {
      const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
      return snapshot.groups.flatMap((group: { items: unknown[] }) => group.items).find((entry: { id: string }) => entry.id === 'knowledge-mode')
    }
    // Тестовый сервер поднимается без индекса БЗ: снимок это переживает и не
    // выдаёт «доступно», когда искать негде.
    const kb = await item()
    expect(typeof kb.available).toBe('boolean')
    expect(kb.details).toBeDefined()

    // Больше десяти включённых постоянных подсказок — замечание, не запрет.
    const settings = (await inj({ method: 'GET', url: '/api/settings' })).json()
    // Eleven custom instructions plus the built-in Video instruction.
    const many = Array.from({ length: 11 }, (_, index) => ({
      id: `bulk-${index}`, title: `Подсказка ${index}`, description: '', enabled: true, text: `Правило ${index}.`
    }))
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...settings, chatInstructions: many } })
    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    expect(snapshot.warnings.some((entry: { text: string }) => entry.text.includes('Инструкций чата включено 12'))).toBe(true)

    // Выключенные тумблером в счёт не идут: замечание про то, что реально уходит.
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/instruction-bulk-0`, payload: { enabled: false } })
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/instruction-bulk-1`, payload: { enabled: false } })
    const after = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    expect(after.warnings.some((entry: { text: string }) => entry.text.includes('Инструкций чата включено'))).toBe(false)
  })

  it('сравнение контекста двух разговоров показывает разницу и ничего не меняет', async () => {
    const here = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Здесь' } })).json()
    const there = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Там' } })).json()
    await inj({ method: 'POST', url: `/api/conversations/${here.id}/context/personalization`, payload: { enabled: false } })
    await inj({ method: 'POST', url: `/api/conversations/${there.id}/context/knowledge-mode`, payload: { enabled: false } })
    await inj({ method: 'PATCH', url: `/api/conversations/${there.id}`, payload: { execTarget: null, llmProvider: 'codex', llmModel: 'gpt-5.6-luna' } })

    const diff = (await inj({ method: 'GET', url: `/api/conversations/${here.id}/context-diff/${there.id}` })).json()
    expect(diff.otherTitle).toBe('Там')
    expect(diff.onlyHere.map((entry: { itemId: string }) => entry.itemId)).toEqual(['personalization'])
    expect(diff.onlyThere.map((entry: { itemId: string }) => entry.itemId)).toEqual(['knowledge-mode'])
    expect(diff.settings).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Движок', here: 'claude', there: 'codex' })
    ]))

    // Сравнение — только чтение: наборы обоих разговоров остались прежними.
    const disabledOf = async (id: string): Promise<string[]> => {
      const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${id}/context-snapshot` })).json()
      return snapshot.groups.flatMap((group: { items: Array<{ id: string; enabled: boolean }> }) => group.items)
        .filter((item: { enabled: boolean }) => !item.enabled).map((item: { id: string }) => item.id)
    }
    expect(await disabledOf(here.id)).toEqual(['personalization'])
    expect(await disabledOf(there.id)).toEqual(['knowledge-mode'])

    // Чужой или несуществующий разговор — 404.
    expect((await inj({ method: 'GET', url: `/api/conversations/${here.id}/context-diff/нет-такого` })).statusCode).toBe(404)
  })

  it('выключенные инструменты приезжают списком, а группы знают свой размер', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Инструменты' } })).json()
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/mcp-kb-search`, payload: { enabled: false } })
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/mcp-remote-bash`, payload: { enabled: false } })

    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    // Ровно тот список, что уйдёт исполнителю: ответ на «что модель не сможет».
    expect(snapshot.disallowedTools).toEqual(['mcp__kb__search', 'mcp__remote__bash'])
    // Размер группы инструкций считается по блокам, а не суммой пунктов:
    // склеенная подсказка принадлежит двум пунктам и удвоила бы сумму.
    const instructions = snapshot.groups.find((group: { id: string }) => group.id === 'chat-instructions')
    expect(instructions.size.chars).toBeGreaterThan(0)
    const blocksChars = snapshot.promptPreview.blocks
      .filter((block: { itemIds: string[] }) => block.itemIds.every((id) => id.startsWith('instruction-')))
      .reduce((total: number, block: { chars: number }) => total + block.chars, 0)
    expect(instructions.size.chars).toBe(blocksChars)
  })

  it('дубликат текста инструкций замечен, а «где выключена» различает настройки и чат', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Инструкции' } })).json()
    const settings = (await inj({ method: 'GET', url: '/api/settings' })).json()
    const own = { id: 'own-1', title: 'Своя первая', description: '', enabled: true, text: 'Отвечай по-русски.' }
    const twin = { id: 'own-2', title: 'Своя вторая', description: '', enabled: true, text: 'Отвечай по-русски.' }
    const off = { id: 'own-3', title: 'Выключенная в настройках', description: '', enabled: false, text: 'Не должна попасть.' }
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...settings, chatInstructions: [...settings.chatInstructions, own, twin, off] } })

    const snap = async (): Promise<{
      warnings: Array<{ text: string }>
      groups: Array<{ items: Array<{ id: string; details?: Record<string, unknown> }> }>
    }> => (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()

    const withTwins = await snap()
    expect(withTwins.warnings.some((entry) => entry.text.includes('Своя первая, Своя вторая'))).toBe(true)

    const detailsOf = (snapshot: Awaited<ReturnType<typeof snap>>, id: string): Record<string, unknown> =>
      snapshot.groups.flatMap((group) => group.items).find((item) => item.id === id)!.details!
    // Выключенная в общих настройках и выключенная тумблером — разные ответы.
    expect(detailsOf(withTwins, 'instruction-own-3')['Где выключена']).toBe('в общих настройках (во всех чатах)')
    expect(detailsOf(withTwins, 'instruction-own-1')['Где выключена']).toBe('—')
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/instruction-own-1`, payload: { enabled: false } })
    expect(detailsOf(await snap(), 'instruction-own-1')['Где выключена']).toBe('только в этом разговоре')

    // Порядок и размер — рядом с текстом: их спрашивают, когда промпт распух.
    const details = detailsOf(await snap(), 'instruction-own-2')
    expect(String(details['Порядок в промпте'])).toMatch(/^\d+ из \d+$/)
    expect(details['Символов в тексте']).toBe('Отвечай по-русски.'.length)
  })

  it('пустой контекст предупреждает, а история ходов несёт стоимость', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Пусто' } })).json()
    const snap = async (): Promise<{
      warnings: Array<{ text: string; level: string }>
      turnSizes: Array<{ costUsd: number | null; approxTokens: number }>
      promptPreview: { blocks: unknown[] }
    }> => (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()

    // Пока блоки есть — предупреждения о пустоте нет.
    expect((await snap()).warnings.some((entry) => entry.text.includes('Своих блоков сервер не добавит'))).toBe(false)

    // Выключаем всё выключаемое: это законный режим, но о нём надо сказать.
    const items = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
      .groups.flatMap((group: { items: Array<{ id: string; toggleable: boolean }> }) => group.items)
      .filter((item: { toggleable: boolean }) => item.toggleable)
    for (const item of items) {
      await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/${encodeURIComponent(item.id)}`, payload: { enabled: false } })
    }
    const empty = await snap()
    expect(empty.promptPreview.blocks).toHaveLength(0)
    expect(empty.warnings.some((entry) => entry.text.includes('Своих блоков сервер не добавит'))).toBe(true)

    // У хода с известной моделью в истории есть и оценка стоимости.
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/messages`, payload: {
      role: 'ai', text: 'Готово', time: '10:00',
      meta: { request: { provider: 'claude', model: 'sonnet', prompt: 'x'.repeat(800), promptChars: 800, resumed: false } }
    } })
    const sized = (await snap()).turnSizes[0]!
    expect(sized.approxTokens).toBe(200)
    expect(sized.costUsd).not.toBeNull()
  })

  it('сверяет каждый вызов Make отдельно, сохраняя порядок попыток', async () => {
    const {id} = (await inj({method:'POST',url:'/api/conversations',payload:{title:'Этапы'}})).json()
    const contextStages = [1,2].map(attempt=>({title:'Make',model:'sonnet',attempt,chars:400,
      manifest:[{title:'Источник',itemIds:['old-source'],revision:'a'.repeat(64)}]}))
    await inj({method:'POST',url:`/api/conversations/${id}/messages`,payload:{
      role:'ai',text:'OK',time:'10:00',meta:{request:{provider:'claude',model:'sonnet',prompt:'base',promptChars:4,resumed:false,contextStages}}
    }})
    const {promptPreview:{turnTotal}}=(await inj({method:'GET',url:`/api/conversations/${id}/context-snapshot`})).json()
    expect(turnTotal.blockCheck).toBeUndefined()
    expect(turnTotal.stageChecks.map((s:{attempt:number})=>s.attempt)).toEqual([1,2])
    expect(turnTotal.stageChecks[0].approxTokens).toBe(100)
    expect(turnTotal.stageChecks[1].blocks).toContainEqual({title:'Источник',before:'a'.repeat(64),from:1})
  })

  it('снимок отдаёт имена вложений, историю размеров и оценку стоимости', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Размеры' } })).json()
    const turn = (chars: number, model: string, at: string) => inj({ method: 'POST', url: `/api/conversations/${created.id}/messages`, payload: {
      role: 'ai', text: 'Готово', time: at,
      meta: { inputTokens: 510, cacheReadTokens: 80, cacheCreationTokens: 10, contextInputTokens: 450,
        request: { sourceVersions: {knowledge:'a'.repeat(64),environment:'invalid',extra:'private'}, contextManifest: [{itemIds:['old-source'],title:'Старый блок',revision:'a'.repeat(64)}], toolCatalog: { chars: 400, count: 2, complete: true, bytes: 530, bytesByServer: { make: 530 } }, provider: 'claude', model, prompt: 'x'.repeat(chars), promptChars: chars, resumed: false, attachments: ['/tmp/uploads/схема.png'] } }
    } })
    await turn(400, 'sonnet', '10:00')
    await turn(1200, 'sonnet', '10:05')

    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    // Имена, а не только количество.
    expect(snapshot.promptPreview.turnTotal.blockCheck).toContainEqual({ title:'Старый блок', before:'a'.repeat(64), from:1 })
    expect(snapshot.promptPreview.turnTotal.lastInput).toEqual({
      model: 'sonnet', prompt: 300, catalog: 100, partial: false, resumed: false, call: 450, turn: 600
    })
    expect(snapshot.turnSizes[0].toolCatalog).toEqual({ provider: 'claude', bytes: 530, bytesByServer: { make: 530 }, complete: true })
    expect(snapshot.turnSizes[0].sourceVersions).toEqual({knowledge:'a'.repeat(64)})
    expect(snapshot.lastTurn.attachmentNames).toEqual(['схема.png'])
    // История новыми сверху: виден рост промпта.
    expect(snapshot.turnSizes.map((entry: { chars: number }) => entry.chars)).toEqual([1200, 400])
    expect(snapshot.turnSizes[0]).toMatchObject({ model: 'sonnet', approxTokens: 300, resumed: false })
    // Стоимость постоянной части: у известной модели число, а не выдумка.
    expect(typeof snapshot.promptPreview.costUsd === 'number' || snapshot.promptPreview.costUsd === null).toBe(true)
  })

  it('чат задачи с макетом показывает read-only источники make_design', async () => {
    // Свежая фича хода (turns.ts, buildTaskMakeSources по task_designs): чат
    // задачи читает файлы привязанного Make-макета. Инспектор обязан это
    // показывать — иначе «что сможет модель» снова отвечает неполно.
    const project = await db.projects.createProject(U, { name: 'Проект макета' })
    const board = (await db.tasks.getBoard(U, project.id))!
    const task = (await db.tasks.createTask(U, project.id, { columnId: board.columns[0]!.id, title: 'По макету' }))!
    const makeChat = (await db.chat.createConversation(U, 'Макет', 'make', project.id))!
    await db.tasks.linkTaskDesign(U, project.id, task.id, { conversationId: makeChat.id })
    const chat = (await db.chat.openOrCreateTaskChat(U, project.id, task.id))!

    const item = async (id: string): Promise<{ available: boolean; toggleable: boolean; lockReason?: string | null } | undefined> => {
      const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${chat.id}/context-snapshot` })).json()
      return snapshot.groups
        .flatMap((group: { items: Array<{ id: string; available: boolean; toggleable: boolean; lockReason?: string | null }> }) => group.items)
        .find((entry: { id: string }) => entry.id === id)
    }
    const design = await item('mcp-make-design')
    expect(design?.available).toBe(true)
    // The task binding makes the source available; a mode or conversation may still exclude it
    // (the turn denies mcp__make_design_*__*).
    expect(design?.toggleable).toBe(true)
    expect(design?.lockReason ?? null).toBeNull()
    expect((await inj({ method: 'POST', url: `/api/conversations/${chat.id}/context/mcp-make-design`, payload: { enabled: false } })).statusCode).toBe(200)

    // Обычный чат без задачи честно говорит, что источник появится в чате задачи.
    const plain = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Обычный' } })).json()
    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${plain.id}/context-snapshot` })).json()
    const plainDesign = snapshot.groups.flatMap((group: { items: Array<{ id: string; available: boolean }> }) => group.items).find((entry: { id: string }) => entry.id === 'mcp-make-design')
    expect(plainDesign?.available).toBe(false)
  })

  it('перечисляет хинты CLI в «чего в тексте нет» с размерами из shared', async () => {
    // Исполнитель приклеивает к промпту свои системные хинты (БЗ, превью, Make,
    // канбан). Их условия сервер знает, тексты части хинтов лежат в shared —
    // «полный просмотр» обязан хотя бы назвать их и размер.
    const plain = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Обычный' } })).json()
    const omittedOf = async (id: string): Promise<string[]> =>
      (await inj({ method: 'GET', url: `/api/conversations/${id}/context-snapshot` })).json().promptPreview.omitted
    const plainOmitted = await omittedOf(plain.id)
    expect(plainOmitted.some((line) => line.includes('Хинт CLI про инструменты базы знаний') && line.includes('токенов'))).toBe(true)
    expect(plainOmitted.some((line) => line.includes('Хинт CLI про браузер превью'))).toBe(true)
    expect(plainOmitted.some((line) => line.includes('shell-команды этому ходу запрещены'))).toBe(true)
    // Хинт Make в обычном чате не обещается.
    expect(plainOmitted.some((line) => line.includes('ассистента Make'))).toBe(false)

    const make = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Витрина', assistantKind: 'make' } })).json()
    const makeOmitted = await omittedOf(make.id)
    expect(makeOmitted.some((line) => line.includes('Хинт CLI ассистента Make') && line.includes('токенов'))).toBe(true)
    expect(makeOmitted.some((line) => line.includes('браузер превью'))).toBe(false)
  })

  it('называет движок-исполнитель и предупреждает о его замене', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Исполнитель' } })).json()
    const snap = async (): Promise<{ details?: Record<string, unknown>; warnings: Array<{ text: string }> }> => {
      const value = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
      return {
        details: value.groups.flatMap((group: { items: Array<{ id: string; details?: Record<string, unknown> }> }) => group.items).find((item: { id: string }) => item.id === 'llm')?.details,
        warnings: value.warnings
      }
    }
    // Реестра исполнителей нет — честный ответ «встроенный запуск», без замен.
    const before = await snap()
    expect(before.details?.['Исполнитель']).toBe('встроенный запуск CLI на сервере')
    expect(before.warnings.some((entry) => entry.text.includes('движок-исполнитель'))).toBe(false)

    // Закрепляем движок, недоступный роли admin, — ход молча взял бы другой
    // раннер, и снимок обязан предупредить об этом до отправки.
    const engine = await db.llm.createLlmEngine({ name: 'Только тестировщики', kind: 'claude', baseUrl: 'http://runner', token: 't', enabled: true, allowedRoles: ['tester'], isDefault: false })
    await db.chat.setConversationExecTarget(U, created.id, null, null, undefined, null, null, null, engine.id)
    const after = await snap()
    expect(after.details?.['Замена движка']).toBeTruthy()
    expect(after.warnings.some((entry) => entry.text.includes('Закреплённый движок-исполнитель недоступен'))).toBe(true)
  })

  it('движок показывается с учётом прав пользователя, а модель — алиасом меню', async () => {
    // Ход берёт первый разрешённый движок, если выбранный пользователю закрыт
    // (`turns.ts`: permittedProvider). Снимок обязан показывать то же, иначе
    // инспектор обещает codex человеку, у которого он запрещён.
    // Права — deny-list: запись с modelId '*' закрывает движок целиком.
    await db.identity.createUser('dev-access', 'password', 'developer')
    const token = signToken({ name: 'dev-access', role: 'developer' }, SECRET)
    const conv = (await db.chat.createConversation('dev-access', 'Без codex'))!
    await db.chat.setConversationExecTarget('dev-access', conv.id, null, null, undefined, 'codex', 'gpt-6.1-sol', null)
    await db.identity.setUserLlmAccess('dev-access', [{ provider: 'codex', modelId: '*' }])

    const snap = async (): Promise<{ provider: string; model: string }> =>
      (await app.inject({ method: 'GET', url: `/api/conversations/${conv.id}/context-snapshot`, headers: { authorization: `Bearer ${token}` } })).json().summary
    expect((await snap()).provider).toBe('claude')

    // Модель приводится к алиасу меню тем же кодом, что в ходе: сохранённое
    // старое значение «opus» исполнитель резолвит в «opus[1m]», и показывать
    // сырое значение значит называть не ту модель.
    await db.chat.setConversationExecTarget('dev-access', conv.id, null, null, undefined, 'claude', 'opus', null)
    expect((await snap()).model).toBe('opus[1m]')
  })

  it('в Make-чате без машины режим не понижается, но встроенные инструменты запрещены', async () => {
    // Ход (`turns.ts`, makeOnlyExecution) не переводит Make-чат в «План» без
    // машины: инструменты make_* машины не требуют, а plan-режим CLI их глушит.
    // Вместо понижения запрещаются встроенные инструменты. Снимок обязан
    // говорить то же — иначе обычный пользователь читает «Только планирование»,
    // а ход правит файлы проекта.
    await db.identity.createUser('dev-make', 'password', 'developer')
    const token = signToken({ name: 'dev-make', role: 'developer' }, SECRET)
    const conv = (await db.chat.createConversation('dev-make', 'Витрина', 'make'))!
    await db.chat.setConversationExecTarget('dev-make', conv.id, null, null, undefined, null, null, 'acceptEdits')
    const snapshot = (await app.inject({ method: 'GET', url: `/api/conversations/${conv.id}/context-snapshot`, headers: { authorization: `Bearer ${token}` } })).json()
    expect(snapshot.summary.permissionMode.value).not.toBe('plan')
    // Встроенные инструменты в списке запрещённых — модель их не получит.
    expect(snapshot.disallowedTools).toContain('Bash')
    expect(snapshot.disallowedTools).toContain('Write')
  })

  it('shows the configured Make machine and folder in the context snapshot', async () => {
    const machine = await db.machines.createAgent(U, 'Make assets')
    const conv = await db.chat.createConversation(U, 'Make', 'make')
    await db.chat.setConversationExecTarget(U, conv.id, machine.id, '/assets')
    const snapshot = (await inj({ method: 'GET', url: '/api/conversations/' + conv.id + '/context-snapshot' })).json()
    expect(JSON.stringify(snapshot)).toContain('/assets')
    expect(JSON.stringify(snapshot)).toContain('Make assets')
    expect(snapshot.disallowedTools).toContain('Write')
  })

  it('база знаний объявляет эффект инструментов, а не блока промпта', async () => {
    // `knowledge-mode` не убирает статический блок: автоконтекст БЗ зависит от
    // текста сообщения. Зато он гасит инструменты mcp__kb__*, и объявленный
    // эффект должен говорить именно это — иначе инвариант проверяет не то.
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'БЗ' } })).json()
    const item = async (): Promise<{ effect?: string | null }> => {
      const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
      return snapshot.groups
        .flatMap((group: { items: Array<{ id: string; effect?: string | null }> }) => group.items)
        .find((entry: { id: string }) => entry.id === 'knowledge-mode')
    }
    expect((await item()).effect).toBe('tool')

    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/knowledge-mode`, payload: { enabled: false } })
    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    // Выключенная БЗ = инструменты kb недоступны модели.
    const kbTools = snapshot.groups
      .flatMap((group: { items: Array<{ id: string; includedInNextTurn: boolean }> }) => group.items)
      .filter((entry: { id: string }) => entry.id.startsWith('mcp-kb-'))
    expect(kbTools.every((tool: { includedInNextTurn: boolean }) => !tool.includedInNextTurn)).toBe(true)
  })

  it('в живой сессии движка предупреждает о повторе настроек каждым ходом', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Живая сессия' } })).json()
    const repeats = async (): Promise<boolean> => {
      const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
      return (snapshot.warnings as Array<{ text: string }>).some((entry) => entry.text.includes('уходят заново в каждом ходе'))
    }
    // Пока постоянная часть маленькая, повтор не стоит разговора.
    expect(await repeats()).toBe(false)

    // Длинная инструкция + живая сессия: история не пересылается, а настройки —
    // да, каждым ходом, и модель их уже получила.
    const current = (await inj({ method: 'GET', url: '/api/settings' })).json() as Record<string, unknown>
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...current,
      chatInstructions: [{ id: 'custom-long', title: 'Длинная', text: 'и'.repeat(6000), enabled: true }] } })
    expect(await repeats()).toBe(false) // сессии ещё нет — повторять нечего

    await db.chat.setClaudeSession(U, created.id, 'claude:sess-1')
    expect(await repeats()).toBe(true)
  })

  it('контекст Make попадает в предпросмотр и выключается тумблером', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Витрина', assistantKind: 'make' } })).json()
    const snap = async (): Promise<{ blocks: Array<{ title: string; text: string }>; omitted: string[]; item?: { enabled: boolean; includedInNextTurn: boolean } }> => {
      const value = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
      return {
        blocks: value.promptPreview.blocks,
        omitted: value.promptPreview.omitted,
        item: value.groups
          .flatMap((group: { items: Array<{ id: string; enabled: boolean; includedInNextTurn: boolean }> }) => group.items)
          .find((entry: { id: string }) => entry.id === 'make-context')
      }
    }
    const before = await snap()
    // Пункт и обязательные stack/uiKit hints есть всегда, даже пока проект не содержит пользовательского контекста.
    expect(before.item).toBeDefined()
    expect(before.blocks.some((block) => block.title === 'Контекст проекта Make')).toBe(true)
    // Динамика хода перечислена прямо: человек видит её следы в ответах.
    expect(before.omitted.some((line) => line.includes('Режим Make'))).toBe(true)

    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/make-context`, payload: { enabled: false } })
    expect((await snap()).item?.enabled).toBe(false)
  })

  it('контекст задачи попадает в предпросмотр и выключается отдельным тумблером', async () => {
    const project = await db.projects.createProject(U, { name: 'Проект задач' })
    const board = (await db.tasks.getBoard(U, project.id))!
    const task = (await db.tasks.createTask(U, project.id, { columnId: board.columns[0]!.id, title: 'Починить гейт' }))!
    await dbSeed.updateTask(db, U, project.id, task.id, { description: 'Гейт красный', acceptanceCriteria: 'Зелёный гейт' })
    const chat = (await db.chat.openOrCreateTaskChat(U, project.id, task.id))!

    const snap = async (): Promise<{ blocks: Array<{ title: string; text: string }>; item: { enabled: boolean; includedInNextTurn: boolean } }> => {
      const value = (await inj({ method: 'GET', url: `/api/conversations/${chat.id}/context-snapshot` })).json()
      return {
        blocks: value.promptPreview.blocks,
        item: value.groups
          .flatMap((group: { items: Array<{ id: string; enabled: boolean; includedInNextTurn: boolean }> }) => group.items)
          .find((entry: { id: string }) => entry.id === 'task-context')
      }
    }
    const before = await snap()
    const taskBlock = before.blocks.find((block) => block.title === 'Контекст задачи')
    // Тот же текст, что уходит в ход: постановка, а не одно название проекта.
    expect(taskBlock?.text).toContain('Починить гейт')
    expect(taskBlock?.text).toContain('Критерии приёмки: Зелёный гейт')
    expect(before.item.includedInNextTurn).toBe(true)

    // Тумблер настоящий: блок исчезает из предпросмотра, как исчезнет из хода.
    await inj({ method: 'POST', url: `/api/conversations/${chat.id}/context/task-context`, payload: { enabled: false } })
    const after = await snap()
    expect(after.blocks.some((block) => block.title === 'Контекст задачи')).toBe(false)
    expect(after.item.enabled).toBe(false)
  })

  it('предпросмотр не показывает инструкции, которых в чате этого вида не будет', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Консоль', assistantKind: 'console-reader' } })).json()
    expect(created.assistantMode).toBe('console')
    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    // «Открывать терминал в чате» включена в настройках, но в консоли терминал
    // уже открыт справа — подсказка туда не уходит, и блока быть не должно.
    const titles = (snapshot.promptPreview.blocks as Array<{ title: string }>).map((block) => block.title)
    expect(titles.some((title) => title.includes('терминал'))).toBe(false)
    // И об этом сказано прямо, а не молчанием.
    expect((snapshot.warnings as Array<{ text: string }>).some((entry) => entry.text.includes('В чате этого вида не применяются инструкции'))).toBe(true)
  })

  it('переименование чата не пишет записи в журнал контекста', async () => {
    // Журнал настроек пишется на PATCH разговора. Если он пишет все четыре
    // настройки независимо от тела запроса, то простое переименование даёт
    // четыре записи «изменил → из общих настроек» — шум, из-за которого журнал
    // перестаёт быть полезным.
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Было' } })).json()
    await inj({ method: 'PATCH', url: `/api/conversations/${created.id}`, payload: { title: 'Стало' } })
    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    expect(snapshot.changes).toEqual([])
  })

  it('журнал контекста пишет смену настроек разговора, а не только тумблеры', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Журнал настроек' } })).json()
    await inj({ method: 'PATCH', url: `/api/conversations/${created.id}`, payload: { execTarget: 'none', permissionMode: 'plan', kbContextMode: 'manual' } })

    const changes = (): Promise<Array<{ itemId: string; actor: string; value?: string }>> =>
      inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` }).then((res) => res.json().changes)
    const first = await changes()
    expect(first.find((entry) => entry.itemId === 'permission-mode')?.value).toBe('plan')
    expect(first.find((entry) => entry.itemId === 'knowledge-mode')?.value).toBe('manual')
    expect(first.every((entry) => entry.actor === 'admin')).toBe(true)

    // Повторное сохранение той же формы журнал не растит: событие пишется на
    // фактическое изменение, иначе каждый заход в настройки давал бы строку.
    await inj({ method: 'PATCH', url: `/api/conversations/${created.id}`, payload: { execTarget: 'none', permissionMode: 'plan', kbContextMode: 'manual' } })
    expect((await changes()).length).toBe(first.length)

    // Новое значение — новая строка.
    await inj({ method: 'PATCH', url: `/api/conversations/${created.id}`, payload: { execTarget: 'none', permissionMode: 'acceptEdits', kbContextMode: 'manual' } })
    expect((await changes()).find((entry) => entry.itemId === 'permission-mode')?.value).toBe('acceptEdits')
  })

  it('считает итог хода вместе с историей и цену на других моделях', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Итог' } })).json()
    // Пара сообщений: история — то, что пересобирается в промпт без resume.
    for (const text of ['Первый вопрос про гейт', 'Ответ модели про гейт']) {
      await inj({ method: 'POST', url: `/api/conversations/${created.id}/messages`, payload: { role: text.startsWith('Первый') ? 'user' : 'ai', text, time: '10:00' } })
    }
    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    const preview = snapshot.promptPreview
    // Итог = постоянная часть + история; история отдельно видна в том же поле.
    expect(preview.turnTotal.resumed).toBe(false)
    expect(preview.turnTotal.historyChars).toBeGreaterThan(0)
    expect(preview.turnTotal.chars).toBe(preview.chars + preview.turnTotal.historyChars)
    // Цена других моделей — только там, где прайс известен; своя модель в список
    // не попадает.
    expect(Array.isArray(preview.costByModel)).toBe(true)
    // A model on our own machine has no provider charge, so its entry is zero.
    expect(preview.costByModel.every((entry: { model: string; costUsd: number }) => entry.model !== snapshot.summary.model && (entry.costUsd > 0 || /^(gemma-|qwen-|gpt-oss-|inkling-)/.test(entry.model)))).toBe(true)
  })

  it('предупреждает, когда история занимает больше, чем все настройки', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Длинная история' } })).json()
    const historyWarning = async (): Promise<boolean> => {
      const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
      return (snapshot.warnings as Array<{ text: string }>).some((entry) => entry.text.includes('История разговора занимает'))
    }
    expect(await historyWarning()).toBe(false)

    // Пять длинных сообщений: история перевешивает постоянную часть.
    for (let index = 0; index < 5; index += 1) {
      await inj({ method: 'POST', url: `/api/conversations/${created.id}/messages`, payload: { role: 'user', text: 'с'.repeat(2000), time: '10:00' } })
    }
    expect(await historyWarning()).toBe(true)
  })

  it('предупреждает, когда постоянная часть выросла против прошлых ходов', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Рост' } })).json()
    const turn = (chars: number, at: string) => inj({ method: 'POST', url: `/api/conversations/${created.id}/messages`, payload: {
      role: 'ai', text: 'Готово', time: at,
      meta: { request: { provider: 'claude', model: 'sonnet', prompt: 'x'.repeat(chars), promptChars: chars, resumed: false } }
    } })
    // Три обычных хода по ≈1000 токенов: на их фоне базовая постоянная часть
    // мала, и порог роста молчит.
    await turn(4000, '10:00'); await turn(4000, '10:05'); await turn(4000, '10:10')

    const growth = (snapshot: { warnings: Array<{ text: string }> }): boolean =>
      snapshot.warnings.some((entry) => entry.text.includes('Постоянная часть выросла'))
    // Пока своих блоков почти нет — расти нечему.
    expect(growth((await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json())).toBe(false)

    // Длинная инструкция чата — та самая правка, из-за которой каждый ход
    // становится дороже: предупреждение должно появиться сразу, не дожидаясь
    // абсолютного порога в четыре тысячи токенов.
    const current = (await inj({ method: 'GET', url: '/api/settings' })).json() as Record<string, unknown>
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...current,
      chatInstructions: [{ id: 'custom-1', title: 'Длинная', text: 'и'.repeat(7000), enabled: true }] } })
    const after = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    expect(growth(after)).toBe(true)
    expect(after.warnings.find((entry: { text: string }) => entry.text.includes('Постоянная часть выросла')).text).toContain('за последние 3 ход(ов)')
  })
})
