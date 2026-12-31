// Беседы, сообщения, настройки и полнотекстовый поиск.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { signToken } from "@sislexa/identity/server/users/accounts"
import type { FastifyInstance } from 'fastify'
import { VoiceChatDb } from '../db/database.js'
import { AgentRegistry } from '../agents/registry.js'
import { setupRestHarness } from './restHarness.js'
import { coldStartPrompt } from '../prompt/coldStart.js'

// Обвязка одна на все rest.*.test.ts — см. restHarness.ts.
// Хук harness зарегистрирован первым, поэтому к моменту этого beforeEach
// поля уже пересозданы под текущий тест.
const harness = setupRestHarness()
const { inj, SECRET, U } = harness
let app: FastifyInstance
let db: VoiceChatDb
let agentRegistry: AgentRegistry
beforeEach(() => { ({ app, db, agentRegistry } = harness) })


describe('REST: conversations/messages/settings', () => {
  it('counts project chats beyond the first page and excludes local pins', async () => {
    const project = await db.projects.createProject(U, { name: 'Sislexa' })
    const create = async (title: string) => (await inj({ method: 'POST', url: '/api/conversations', payload: { title, projectId: project.id } })).json()
    const first = await create('One')
    await create('Two')
    expect((await inj({ method: 'GET', url: '/api/conversations?limit=1' })).json()).toHaveLength(1)
    const totals = async (excluded: string[]) => (await inj({ method: 'POST', url: '/api/conversations/project-counts', payload: { excluded } })).json().counts
    expect((await totals([]))[project.id]).toBe(2)
    expect((await totals([first.id]))[project.id]).toBe(1)
  })

  it('импорт desktop требует токен и идемпотентен', async () => {
    const payload = { conversations: [{ conversation: { id: 'legacy-c', title: 'Legacy', createdAt: 10, updatedAt: 20, claudeSessionId: null, execTarget: null }, messages: [{ id: 'legacy-m', conversationId: 'legacy-c', role: 'u1', text: 'hello', time: '10:00', createdAt: 15 }] }] }
    expect((await app.inject({ method: 'POST', url: '/api/migrations/desktop', payload })).statusCode).toBe(401)
    expect((await inj({ method: 'POST', url: '/api/migrations/desktop', payload })).json()).toEqual({ conversationsImported: 1, messagesImported: 1 })
    expect((await inj({ method: 'POST', url: '/api/migrations/desktop', payload })).json()).toEqual({ conversationsImported: 0, messagesImported: 0 })
  })

  it('draft endpoint атомарно создаёт проектный чат с первой репликой и повторяет ответ', async () => {
    const project = await db.projects.createProject(U, { name: 'Draft project', skills: ['ts'] })
    const payload = {
      idempotencyKey: 'draft-request-1',
      title: 'Файл README.md',
      projectId: project.id,
      message: { role: 'u1', text: '📎 README.md', time: '10:00', attachments: [{ path: '/tmp/README.md', name: 'README.md', mimeType: 'text/markdown', size: 10 }] }
    }
    const first = await inj({ method: 'POST', url: '/api/conversations/draft', payload })
    const replay = await inj({ method: 'POST', url: '/api/conversations/draft', payload })

    expect(first.statusCode).toBe(200)
    expect(first.json().created).toBe(true)
    expect(replay.json().created).toBe(false)
    expect(replay.json().conversation.id).toBe(first.json().conversation.id)
    expect(first.json().conversation).toMatchObject({ title: 'Файл README.md', projectId: project.id, skillNames: ['ts'], messageCount: 1 })
    expect(first.json().messages).toHaveLength(1)
    expect((await inj({ method: 'GET', url: '/api/conversations' })).json()).toHaveLength(1)
  })

  it('новый Make-чат проекта разово обновляет общую копию до origin, обычный чат — нет', async () => {
    // Единственное, что Make делает с репозиторием: модель к машине не ходит
    // (`turns.ts`: makeChat), поэтому копию до актуального main доводит сервер
    // здесь, один раз при создании чата.
    const project = await db.projects.createProject(U, { name: 'Витрина', gitUrl: 'https://example.com/repo.git' })
    const agent = await db.machines.createAgent(U, 'Ноутбук')
    await db.machines.linkMachine(U, project.id, agent.id)
    await db.machines.setProjectMachinePath(U, project.id, agent.id, '/repo')
    vi.spyOn(agentRegistry, 'isOnline').mockReturnValue(true)
    const exec = vi.spyOn(agentRegistry, 'exec').mockResolvedValue({
      exitCode: 0, output: `BASE_SHA=${'a'.repeat(40)}\n`, timedOut: false
    } as never)

    const made = await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Витрина', assistantKind: 'make', projectId: project.id } })
    expect(made.json().assistantKind).toBe('make')
    for (let i = 0; i < 200 && exec.mock.calls.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5))
    expect(exec.mock.calls[0]?.[0]).toBe(agent.id)
    expect(String(exec.mock.calls[0]?.[1])).toContain('merge --ff-only')

    // Chat -> Make handoff uses the atomic draft endpoint. A replay returns the
    // same Make conversation and must not refresh the shared checkout twice.
    exec.mockClear()
    const handoff = {
      idempotencyKey: 'make-handoff-1',
      title: 'Лендинг',
      projectId: project.id,
      assistantKind: 'make',
      message: { role: 'u1', text: 'Собери лендинг', time: '10:00' }
    }
    const firstHandoff = await inj({ method: 'POST', url: '/api/conversations/draft', payload: handoff })
    const replayHandoff = await inj({ method: 'POST', url: '/api/conversations/draft', payload: handoff })
    expect(firstHandoff.json()).toMatchObject({ created: true, conversation: { assistantKind: 'make', assistantMode: 'make', scope: 'make', projectId: project.id } })
    expect(replayHandoff.json()).toMatchObject({ created: false, conversation: { id: firstHandoff.json().conversation.id } })
    for (let i = 0; i < 200 && exec.mock.calls.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5))
    expect(exec).toHaveBeenCalledTimes(1)

    // Обычный чат того же проекта копию при создании не трогает: его ход
    // проходит системный preflight сам.
    exec.mockClear()
    await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Обычный', projectId: project.id } })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(exec).not.toHaveBeenCalled()
  })

  it('create → list → get', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Тест' } })).json()
    expect(created.title).toBe('Тест')

    const list = (await inj({ method: 'GET', url: '/api/conversations' })).json()
    expect(list.map((c: { id: string }) => c.id)).toContain(created.id)

    const got = (await inj({ method: 'GET', url: `/api/conversations/${created.id}` })).json()
    expect(got.conversation.title).toBe('Тест')
    expect(got.messages).toEqual([])
    expect((await inj({ method: 'GET', url: `/api/conversations/${created.id}/summary` })).json()).toBeNull()
    expect((await inj({ method: 'POST', url: `/api/conversations/${created.id}/summary/refresh` })).json()).toBeNull()
  })

  it('404 на несуществующий разговор', async () => {
    const res = await inj({ method: 'GET', url: '/api/conversations/нет' })
    expect(res.statusCode).toBe(404)
  })

  it('сбрасывает только собственный thread, usage и оставляет системную заметку для cold start', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Длинный чат' } })).json()
    await db.chat.addMessage(U, created.id, 'u1', 'Сохранённый контекст', '10:00')
    await db.chat.setClaudeSession(U, created.id, 'claude:thread-1')
    await db.chat.setConversationContextUsage(U, created.id, { usedTokens: 100, windowTokens: 200_000, provider: 'claude', model: 'claude-sonnet-4-5', measuredAt: 10 })

    await db.identity.createUser('outsider-reset', '', 'developer')
    const outsider = signToken({ name: 'outsider-reset', role: 'developer' }, SECRET)
    expect((await inj({ method: 'POST', url: `/api/conversations/${created.id}/thread-reset`, headers: { authorization: `Bearer ${outsider}` } })).statusCode).toBe(404)

    const reset = await inj({ method: 'POST', url: `/api/conversations/${created.id}/thread-reset`, payload: { summarize: false } })
    expect(reset.statusCode).toBe(200)
    expect(reset.json()).toEqual({ ok: true, summary: null })
    const after = (await inj({ method: 'GET', url: `/api/conversations/${created.id}` })).json()
    expect(after.conversation.claudeSessionId).toBeNull()
    expect(after.conversation.contextUsage).toBeUndefined()
    expect(after.messages.at(-1)).toMatchObject({ role: 'ai', text: 'Тред сброшен: в контексте было 100 токенов' })
    expect(coldStartPrompt(after.messages)).toContain('Сохранённый контекст')
  })

  it('возвращает авторизованный серверный снимок эффективного контекста', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Контекст' } })).json()
    const res = await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })
    expect(res.statusCode).toBe(200)
    const snapshot = res.json()
    expect(snapshot).toMatchObject({ schemaVersion: 1, conversationId: created.id })
    expect(new Date(snapshot.generatedAt).toISOString()).toBe(snapshot.generatedAt)
    expect(snapshot.freshnessWarning).toContain('момент формирования')
    const items = snapshot.groups.flatMap((group: { items: unknown[] }) => group.items)
    expect(items.length).toBeGreaterThan(10)
    for (const entry of items) expect(entry).toEqual(expect.objectContaining({ id: expect.any(String), type: expect.any(String), source: expect.any(String), scope: expect.any(String), priority: expect.any(String), configured: expect.any(Boolean), available: expect.any(Boolean), includedInNextTurn: expect.any(Boolean) }))
    expect(items.find((entry: { id: string }) => entry.id === 'current-message')).toMatchObject({ configured: false, available: false, includedInNextTurn: false })
    expect(items.find((entry: { id: string }) => entry.id === 'knowledge-mode').details.autoContextDocuments).toEqual([])
    // Тумблеры: безопасность не выключается, персонализация/kb — можно; по умолчанию всё включено.
    const byId = (id: string): { toggleable: boolean; enabled: boolean } => items.find((entry: { id: string }) => entry.id === id)
    expect(byId('platform-instructions')).toMatchObject({ toggleable: false, enabled: true })
    expect(byId('application-instructions')).toMatchObject({ toggleable: false, enabled: true })
    expect(byId('personalization').toggleable).toBe(true)
    expect(byId('knowledge-mode')).toMatchObject({ toggleable: true, enabled: true })
    // Drill-in: у пунктов есть полная детализация.
    const detailed = (id: string): { details?: Record<string, unknown> } => items.find((entry: { id: string }) => entry.id === id)
    expect(Object.keys(detailed('personalization').details ?? {})).toEqual(expect.arrayContaining(['Обращение', 'Язык ответа', 'Стиль', 'Тон', 'Текст в промпте']))
    expect(detailed('platform-instructions').details?.['Публичный текст правил']).toContain('Соблюдай безопасность')
    expect(detailed('application-instructions').details?.['Публичный текст правил']).toContain('Используй выбранный режим разговора')
    expect(detailed('mcp-remote-bash').details).toMatchObject({ 'Инструмент': 'mcp__remote__bash', 'Изменяет данные': true })
    expect(detailed('mcp-kb-search').details).toMatchObject({ 'Инструмент': 'mcp__kb__search' })
  })

  it('предпросматривает любой мод без изменения разговора', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Независимый Context' } })).json()
    const preview = (await inj({
      method: 'GET',
      url: `/api/conversations/${created.id}/context-snapshot?assistantMode=make&disabledContext=knowledge-mode`
    })).json()
    const previewItems = preview.groups.flatMap((group: { items: Array<{ id: string }> }) => group.items)
    expect(previewItems.find((item: { id: string }) => item.id === 'assistant-mode')).toMatchObject({ title: 'Make' })
    expect(previewItems.find((item: { id: string }) => item.id === 'knowledge-mode')).toMatchObject({ enabled: false, includedInNextTurn: false })
    expect(previewItems.find((item: { id: string }) => item.id === 'mcp-make-files')).toMatchObject({ includedInNextTurn: true })

    const stored = await db.chat.getConversation(U, created.id)
    expect(stored).toMatchObject({ assistantMode: 'workspace' })
    expect(stored?.disabledContext ?? []).not.toContain('knowledge-mode')
  })

  // @testCase TC-API-01
  it('CRUD групп сохраняет порядок и валидирует названия', async () => {
    const work = await inj({ method: 'POST', url: '/api/conversation-groups', payload: { name: ' Работа ' } })
    const personal = await inj({ method: 'POST', url: '/api/conversation-groups', payload: { name: 'Личное' } })
    expect(work.statusCode).toBe(200)
    expect(personal.statusCode).toBe(200)
    expect((await inj({ method: 'GET', url: '/api/conversation-groups' })).json().groups)
      .toMatchObject([{ id: work.json().id, name: 'Работа', position: 0 }, { id: personal.json().id, name: 'Личное', position: 1 }])
    expect((await inj({ method: 'PATCH', url: `/api/conversation-groups/${work.json().id}`, payload: { name: 'Проекты' } })).json().name).toBe('Проекты')
    const reordered = await inj({ method: 'PATCH', url: `/api/conversation-groups/${personal.json().id}`, payload: { position: 0 } })
    expect(reordered.statusCode, reordered.body).toBe(200)
    expect((await inj({ method: 'GET', url: '/api/conversation-groups' })).json().groups)
      .toMatchObject([{ id: personal.json().id, position: 0 }, { id: work.json().id, position: 1 }])
    expect((await inj({ method: 'PATCH', url: `/api/conversation-groups/${work.json().id}`, payload: { position: -1 } })).statusCode).toBe(400)
    expect((await inj({ method: 'POST', url: '/api/conversation-groups', payload: { name: '   ' } })).statusCode).toBe(400)
    expect((await inj({ method: 'DELETE', url: `/api/conversation-groups/${personal.json().id}` })).json()).toEqual({ ok: true })
    expect((await inj({ method: 'DELETE', url: `/api/conversation-groups/${personal.json().id}` })).statusCode).toBe(404)
  })

  // @testCase TC-INT-02
  // @testCase TC-UI-06
  // This Core-side consumer regression verifies the filtered payload used by both responsive layouts;
  // detailed desktop/mobile DOM coverage belongs to the external Core UI owner repository.
  it('merges device imports without resurrecting unpinned chats', async () => {
    const create = async (title: string) => (await inj({ method: 'POST', url: '/api/conversations', payload: { title } })).json().id
    const a = await create('A')
    const b = await create('B')
    const url = '/api/conversation-pins'
    const change = (action: string, ids: string[]) => inj({ method: 'PATCH', url, payload: { action, ids } })
    expect((await change('pin', [a])).statusCode).toBe(200)
    expect((await change('import', [b])).statusCode).toBe(200)
    expect((await inj({ method: 'GET', url })).json().ids).toEqual([a, b].sort())
    const tenant = (await db.identity.getAccountAccess(U))!.tenant.id
    await db.chat.changeConversationPins('another-user', tenant, [a], 'unpin')
    await db.chat.changeConversationPins(U, 'another-tenant', [b], 'unpin')
    expect(await db.chat.conversationPins(U, tenant)).toEqual([a, b].sort())
    expect(await db.chat.conversationPins('another-user', tenant)).toEqual([])
    await change('unpin', [a])
    await change('import', [a, b])
    expect((await inj({ method: 'GET', url })).json()).toMatchObject({ ids: [b], conversations: [{ id: b }] })
    await change('archive', [b])
    const snapshot = async () => (await inj({ method: 'GET', url: url + '?sidebar=1' })).json()
    expect(await snapshot()).toMatchObject({ archived: [b], archiveRows: [{ id: b }], conversations: [] })
    await db.chat.changeSidebarArchive('other', tenant, [b], 'restore')
    expect(await db.chat.sidebarArchive(U, tenant)).toEqual([b])
    await change('restore', [b])
    await change('importArchive', [b])
    expect(await snapshot()).toMatchObject({ archived: [], conversations: [{ id: b }] })
    expect((await change('invalid', [b])).statusCode).toBe(400)
  })

  it('поддерживает множественное членство и вычисляемые системные выборки', async () => {
    const first = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Первая' } })).json()
    const second = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Вторая' } })).json()
    const archived = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Архивная' } })).json()
    const one = (await inj({ method: 'POST', url: '/api/conversation-groups', payload: { name: 'Один' } })).json()
    const two = (await inj({ method: 'POST', url: '/api/conversation-groups', payload: { name: 'Два' } })).json()
    await inj({ method: 'PUT', url: `/api/conversations/${first.id}/membership`, payload: { groupIds: [one.id, two.id, one.id], archived: false } })
    await inj({ method: 'PUT', url: `/api/conversations/${archived.id}/membership`, payload: { groupIds: [], archived: true } })
    const ids = async (groupId: string) => (await inj({ method: 'GET', url: `/api/conversations?groupId=${groupId}` })).json().map((item: { id: string }) => item.id)
    expect(await ids('all')).toEqual(expect.arrayContaining([first.id, second.id]))
    expect(await ids('all')).not.toContain(archived.id)
    expect(await ids(one.id)).toEqual([first.id])
    expect(await ids(two.id)).toEqual([first.id])
    expect(await ids('archive')).toEqual([archived.id])
    const searched = await inj({ method: 'GET', url: `/api/conversations/search?q=%D0%9F%D0%B5%D1%80%D0%B2%D0%B0%D1%8F&groupId=${two.id}` })
    expect(searched.statusCode).toBe(200)
    expect(searched.json().map((item: { id: string }) => item.id)).toEqual([first.id])
    const moved = await inj({ method: 'PATCH', url: '/api/conversation-groups/' + two.id,
      payload: { conversationIds: [first.id], move: true } })
    expect(moved.statusCode).toBe(200)
    expect(await ids(one.id)).toEqual([])
    expect(await ids(two.id)).toEqual([first.id])
    expect(await ids('all')).toContain(first.id)
  })

  // @testCase TC-INT-03
  it('архивирует атомарно и разархивирует без восстановления групп', async () => {
    const conversation = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Жизненный цикл' } })).json()
    const first = (await inj({ method: 'POST', url: '/api/conversation-groups', payload: { name: 'A' } })).json()
    const second = (await inj({ method: 'POST', url: '/api/conversation-groups', payload: { name: 'B' } })).json()
    await inj({ method: 'PUT', url: `/api/conversations/${conversation.id}/membership`, payload: { groupIds: [first.id, second.id], archived: false } })
    const archived = await inj({ method: 'PUT', url: `/api/conversations/${conversation.id}/membership`, payload: { groupIds: [], archived: true } })
    expect(archived.json()).toMatchObject({ archivedAt: expect.any(Number), groupIds: [] })
    const restored = await inj({ method: 'PUT', url: `/api/conversations/${conversation.id}/membership`, payload: { groupIds: [], archived: false } })
    expect(restored.json()).toMatchObject({ archivedAt: null, groupIds: [] })
  })

  // @testCase TC-NEG-04
  it('не раскрывает чужие группы и запрещает архивное членство и системные мутации', async () => {
    const group = (await inj({ method: 'POST', url: '/api/conversation-groups', payload: { name: 'Секретная' } })).json()
    const conversation = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Архив' } })).json()
    await inj({ method: 'PUT', url: `/api/conversations/${conversation.id}/membership`, payload: { groupIds: [], archived: true } })
    expect((await inj({ method: 'PUT', url: `/api/conversations/${conversation.id}/membership`, payload: { groupIds: [group.id], archived: true } })).statusCode).toBe(409)
    for (const id of ['all', 'archive']) expect((await inj({ method: 'PATCH', url: `/api/conversation-groups/${id}`, payload: { name: 'Нет' } })).statusCode).toBe(404)
    await db.identity.createUser('outsider', '', 'developer')
    const outsider = signToken({ name: 'outsider', role: 'developer' }, SECRET)
    const headers = { authorization: `Bearer ${outsider}` }
    expect((await inj({ method: 'PATCH', url: `/api/conversation-groups/${group.id}`, headers, payload: { name: 'Украдено' } })).statusCode).toBe(404)
    expect(await inj({ method: 'GET', url: `/api/conversations?groupId=${group.id}`, headers })).toMatchObject({ statusCode: 404 })
    expect(await inj({ method: 'GET', url: '/api/conversations?groupId=missing-group' })).toMatchObject({ statusCode: 404 })
    expect((await inj({ method: 'PUT', url: `/api/conversations/${conversation.id}/membership`, headers, payload: { groupIds: [], archived: false } })).statusCode).toBe(404)
  })

  it('Make notes GET/PUT сохраняет прежний контракт stack/uiKit и частичные обновления', async () => {
    const conv = await db.chat.createConversation(U, 'Настройки Make', 'make')
    const pairs = [
      ['react', 'none'],
      ['angular', 'none'],
      ['html-js', 'bootstrap'],
      ['html-js', 'none'],
      ['html', 'none']
    ] as const
    for (const [stack, uiKit] of pairs) {
      const put = await inj({ method: 'PUT', url: `/api/make/${conv.id}/notes`, payload: { stack, uiKit } })
      expect(put.statusCode).toBe(200)
      expect(put.json()).toMatchObject({ notes: '', mode: 'balanced', stack, uiKit })
      const get = await inj({ method: 'GET', url: `/api/make/${conv.id}/notes` })
      expect(get.statusCode).toBe(200)
      expect(get.json()).toMatchObject({ notes: '', mode: 'balanced', stack, uiKit })
    }
    await inj({ method: 'PUT', url: `/api/make/${conv.id}/notes`, payload: { notes: 'Сохранить поля' } })
    expect((await inj({ method: 'GET', url: `/api/make/${conv.id}/notes` })).json()).toMatchObject({
      notes: 'Сохранить поля',
      stack: 'html',
      uiKit: 'none'
    })
  })

  it('Make: REST проекта, превью через cookie-путь, публикация /p/<token>/ без авторизации, чужой проект — 404', async () => {
    const conv = await db.chat.createConversation(U, 'Проект', 'make')
    const state = (await inj({ method: 'GET', url: `/api/make/${conv.id}` })).json() as { files: Array<{ path: string }>; published: unknown }
    expect(state.files.map((f) => f.path)).toContain('index.html')
    expect(state.published).toBeNull()
    // Превью без Bearer и без cookie — 401; с Bearer — отдаёт HTML с инспектором.
    const noAuth = await app.inject({ method: 'GET', url: `/api/preview/make/${conv.id}/index.html` })
    expect(noAuth.statusCode).toBe(401)
    const withAuth = await inj({ method: 'GET', url: `/api/preview/make/${conv.id}/index.html` })
    expect(withAuth.statusCode).toBe(200)
    expect(withAuth.headers['content-type']).toMatch(/text\/html/)
    expect(withAuth.body).toContain('data-vc-make-inspector')
    // Инжектируемый скрипт должен парситься: ломаный перехват консоли ломал и инспектор.
    const script = withAuth.body.match(/<script data-vc-make-inspector>([\s\S]*?)<\/script>/)![1]!
    expect(() => new Function(script)).not.toThrow()
    expect(script).toContain('vc-make.console')
    // Публикация: ссылка открывается без авторизации и без инспектора; после снятия — 404.
    const published = (await inj({ method: 'POST', url: `/api/make/${conv.id}/publish` })).json() as { published: { url: string } }
    expect(published.published.url).toMatch(/^\/p\//)
    const pub = await app.inject({ method: 'GET', url: `${published.published.url}index.html` })
    expect(pub.statusCode).toBe(200)
    expect(pub.body).not.toContain('data-vc-make-inspector')
    expect(pub.headers['x-robots-tag']).toBe('noindex')
    await inj({ method: 'DELETE', url: `/api/make/${conv.id}/publish` })
    expect((await app.inject({ method: 'GET', url: `${published.published.url}index.html` })).statusCode).toBe(404)
    // Обычный (не make) разговор для маршрутов Make — 404.
    const plain = await db.chat.createConversation(U, 'Чат')
    expect((await inj({ method: 'GET', url: `/api/make/${plain.id}` })).statusCode).toBe(404)
    // Проверка и шаблон.
    const check = (await inj({ method: 'GET', url: `/api/make/${conv.id}/check` })).json() as { issues: unknown[] }
    expect(check.issues).toEqual([])
    const templated = (await inj({ method: 'POST', url: `/api/make/${conv.id}/template`, payload: { templateId: 'landing' } })).json() as { snapshots: Array<{ label: string }> }
    expect(templated.snapshots[0]?.label).toBe('До смены стека')
    // Загрузка бинарника: base64 → байты, отдаётся превью с image/png.
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3])
    const uploaded = (await inj({ method: 'POST', url: `/api/make/${conv.id}/upload`, payload: { path: 'img/logo.png', dataBase64: png.toString('base64') } })).json() as { files: Array<{ path: string }> }
    expect(uploaded.files.map((f) => f.path)).toContain('img/logo.png')
    const img = await inj({ method: 'GET', url: `/api/preview/make/${conv.id}/img/logo.png` })
    expect(img.headers['content-type']).toMatch(/image\/png/)
    expect(img.rawPayload.equals(png)).toBe(true)
    // React: JSX транспилируется при отдаче, импорт без расширения дополняется; страница сториз собирается.
    await inj({ method: 'PUT', url: `/api/make/${conv.id}/notes`, payload: { stack: 'react' } })
    await inj({ method: 'POST', url: `/api/make/${conv.id}/template`, payload: { templateId: 'react' } })
    await inj({ method: 'PUT', url: `/api/make/${conv.id}/file`, payload: { path: 'src/Extra.jsx', content: "import { Button } from './components/Button'\nexport const X = () => <Button>x</Button>" } })
    const jsx = await inj({ method: 'GET', url: `/api/preview/make/${conv.id}/src/Extra.jsx` })
    expect(jsx.headers['content-type']).toMatch(/javascript/)
    expect(jsx.body).toContain('./components/Button.jsx')
    expect(jsx.body).toContain('jsx(')
    expect(jsx.body).not.toContain('<Button>')
    const stories = (await inj({ method: 'GET', url: `/api/make/${conv.id}/stories` })).json() as { files: Array<{ path: string; title: string; stories: string[] }> }
    expect(stories.files.find((f) => f.path === 'src/components/Button.stories.jsx')).toMatchObject({ title: 'Button', stories: ['Primary', 'Secondary', 'Small'] })
    const runner = await inj({ method: 'GET', url: `/api/preview/make/${conv.id}/__stories__?file=src/components/Button.stories.jsx&story=Small` })
    expect(runner.statusCode).toBe(200)
    expect(runner.body).toContain('importmap')
    expect(runner.body).toContain('"Small"')
    // Галерея и сториз: в превью (cookie/Bearer) и на публикации без входа.
    // Auth-мок (roadmap-4 п.32): логин ставит cookie, защищённый мок читает её из запроса.
    await inj({ method: 'PUT', url: `/api/make/${conv.id}/file`, payload: { path: 'mock/api/login.POST.json', content: JSON.stringify({ $auth: { users: [{ username: 'anna', password: '1' }] } }) } })
    await inj({ method: 'PUT', url: `/api/make/${conv.id}/file`, payload: { path: 'mock/api/me.json', content: JSON.stringify({ $auth: { require: true }, $body: { role: 'admin' } }) } })
    const login = await inj({ method: 'POST', url: `/api/preview/make/${conv.id}/api/login`, payload: { username: 'anna', password: '1' } })
    expect(login.statusCode).toBe(200)
    expect(String(login.headers['set-cookie'])).toContain('vc_mock_session=anna')
    expect((await inj({ method: 'GET', url: `/api/preview/make/${conv.id}/api/me` })).statusCode).toBe(401)
    expect((await inj({ method: 'GET', url: `/api/preview/make/${conv.id}/api/me`, headers: { cookie: 'vc_mock_session=anna' } })).json()).toMatchObject({ role: 'admin', user: { username: 'anna' } })
    // Превью снимка (roadmap-4 п.37): index.html версии с <base>, чужой снимок — 404.
    const snapState = (await inj({ method: 'POST', url: `/api/make/${conv.id}/snapshots`, payload: { label: 'v1' } })).json() as { snapshots: Array<{ id: string }> }
    const snapPage = await inj({ method: 'GET', url: `/api/preview/make/${conv.id}/__snapshot__/${snapState.snapshots[0]!.id}/index.html` })
    expect(snapPage.statusCode).toBe(200)
    expect(snapPage.body).toContain(`<base href="/api/preview/make/${conv.id}/__snapshot__/${snapState.snapshots[0]!.id}/">`)
    expect((await inj({ method: 'GET', url: `/api/preview/make/${conv.id}/__snapshot__/nope/index.html` })).statusCode).toBe(404)
    const gallery = await inj({ method: 'GET', url: `/api/preview/make/${conv.id}/__gallery__` })
    expect(gallery.statusCode).toBe(200)
    expect(gallery.body).toContain('Button.stories.jsx')
    const pub2 = (await inj({ method: 'POST', url: `/api/make/${conv.id}/publish` })).json() as { published: { url: string } }
    // Комментарии зрителей (roadmap-4 п.34): выключены → 404; включены → виджет в HTML, POST → pending, GET отдаёт только одобренные.
    expect((await app.inject({ method: 'GET', url: `${pub2.published.url}__comments__` })).statusCode).toBe(404)
    await inj({ method: 'POST', url: `/api/make/${conv.id}/publish`, payload: { allowComments: true } })
    expect((await app.inject({ method: 'GET', url: `${pub2.published.url}index.html` })).body).toContain('data-vc-guest-comments')
    const guest = await app.inject({ method: 'POST', url: `${pub2.published.url}__comments__`, payload: { name: 'Зритель', text: 'Кнопка мелкая' } })
    expect(guest.statusCode).toBe(201)
    expect((await app.inject({ method: 'GET', url: `${pub2.published.url}__comments__` })).json()).toEqual({ comments: [] })
    const mine = (await inj({ method: 'GET', url: `/api/make/${conv.id}/comments` })).json() as { comments: Array<{ id: string; status?: string; guestName?: string; author: string }> }
    const pending = mine.comments.find((c) => c.status === 'pending')!
    expect(pending).toMatchObject({ author: 'guest', guestName: 'Зритель' })
    await inj({ method: 'PATCH', url: `/api/make/${conv.id}/comments/${pending.id}`, payload: { status: 'approved' } })
    expect(((await app.inject({ method: 'GET', url: `${pub2.published.url}__comments__` })).json() as { comments: unknown[] }).comments).toHaveLength(1)
    const pubGallery = await app.inject({ method: 'GET', url: `${pub2.published.url}__gallery__` })
    expect(pubGallery.statusCode).toBe(200)
    expect(pubGallery.body).toContain(`${pub2.published.url}__stories__?file=`)
    const pubStory = await app.inject({ method: 'GET', url: `${pub2.published.url}__stories__?file=src/components/Button.stories.jsx&story=Primary` })
    expect(pubStory.statusCode).toBe(200)
    expect(pubStory.body).toContain('"Primary"')
    await inj({ method: 'DELETE', url: `/api/make/${conv.id}/publish` })
    // Библиотека компонентов: экспорт из проекта, список, вставка в другой проект, удаление.
    const exp = (await inj({ method: 'POST', url: `/api/make/${conv.id}/library`, payload: { name: 'Button', paths: ['src/components/Button.jsx', 'src/components/Button.stories.jsx'] } })).json() as { item: { slug: string } }
    expect(exp.item.slug).toBe('button')
    expect(((await inj({ method: 'GET', url: '/api/make/library' })).json() as { items: unknown[] }).items).toHaveLength(1)
    const other = await db.chat.createConversation(U, 'Другой', 'make')
    const inserted = (await inj({ method: 'POST', url: `/api/make/${other.id}/library/button/insert` })).json() as { state: { files: Array<{ path: string }> } }
    expect(inserted.state.files.map((f) => f.path)).toContain('src/components/Button.stories.jsx')
    expect(((await inj({ method: 'DELETE', url: '/api/make/library/button' })).json() as { items: unknown[] }).items).toHaveLength(0)
    const search = (await inj({ method: 'GET', url: `/api/make/${conv.id}/search?q=btn--secondary` })).json() as { matches: Array<{ path: string; line: number }> }
    expect(search.matches.map((m) => m.path)).toContain('styles.css')
  })

  it('чат задачи в «Готово» уходит из списка, но открывается по ссылке и из карточки', async () => {
    const project = await db.projects.createProject(U, { name: 'P' })
    const board = (await db.tasks.getBoard(U, project.id))!
    const done = board.columns.find((c) => c.semanticType === 'done')!
    const task = (await db.tasks.createTask(U, project.id, { columnId: board.columns[0]!.id, title: 'Скролл' }))!
    const chat = (await db.chat.openOrCreateTaskChat(U, project.id, task.id))!
    const ids = async (url: string): Promise<string[]> =>
      (await inj({ method: 'GET', url })).json().map((c: { id: string }) => c.id)

    const context = `scope=kanban&projectId=${encodeURIComponent(project.id)}`
    expect(await ids(`/api/conversations?${context}`)).toContain(chat.id)
    await db.tasks.moveTask(U, project.id, task.id, { columnId: done.id })
    expect(await ids(`/api/conversations?${context}`)).not.toContain(chat.id)
    expect(await ids(`/api/conversations?${context}&includeCompleted=1`)).toContain(chat.id)
    expect(await ids(`/api/conversations/search?${context}&q=${encodeURIComponent('Скролл')}`)).not.toContain(chat.id)
    expect(await ids(`/api/conversations/search?${context}&q=${encodeURIComponent('Скролл')}&includeCompleted=1`)).toContain(chat.id)

    const cancelled = board.columns.find((c) => c.semanticType === 'cancelled')!
    await db.tasks.moveTask(U, project.id, task.id, { columnId: cancelled.id })
    expect(await ids(`/api/conversations?${context}`)).not.toContain(chat.id)
    expect(await ids(`/api/conversations?${context}&includeCompleted=1`)).not.toContain(chat.id)
    expect(await ids(`/api/conversations/search?${context}&q=${encodeURIComponent('Скролл')}&includeCompleted=1`)).not.toContain(chat.id)

    // Прямая ссылка работает как раньше; кнопку «Открыть чат» на карточке обслуживает канбан.
    expect((await inj({ method: 'GET', url: `/api/conversations/${chat.id}?${context}` })).json().conversation.id).toBe(chat.id)
  })

  it('cc:resume без slug/id → 400', async () => {
    const res = await inj({ method: 'POST', url: '/api/cc/resume', payload: {} })
    expect(res.statusCode).toBe(400)
  })

  it('rename и delete', async () => {
    const c = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Старое' } })).json()
    await inj({ method: 'PATCH', url: `/api/conversations/${c.id}`, payload: { title: 'Новое' } })
    let got = await inj({ method: 'GET', url: `/api/conversations/${c.id}` })
    expect(got.json().conversation.title).toBe('Новое')
    await inj({ method: 'DELETE', url: `/api/conversations/${c.id}` })
    got = await inj({ method: 'GET', url: `/api/conversations/${c.id}` })
    expect(got.statusCode).toBe(404)
  })

})
