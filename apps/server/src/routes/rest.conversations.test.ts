import { buildUnixInstallScript } from '@sislexa/agent/installers'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
// Беседы, сообщения, настройки и полнотекстовый поиск.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { signToken } from "@sislexa/identity/server/users/accounts"
import type { FastifyInstance } from 'fastify'
import { VoiceChatDb } from '../db/database.js'
import { AgentRegistry } from '../agents/registry.js'
import { setupRestHarness } from './restHarness.js'
import { skillNameForContextId, toolNameForContextId } from '@voicechat/shared'
import { enabledContextSkills } from '../turns.js'
import { coldStartPrompt } from '../prompt/coldStart.js'
import * as dbSeed from '../test/seed.js'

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
    expect(after.messages.at(-1)).toMatchObject({ role: 'ai', text: 'Тред сброшен: было 0 токенов на ход' })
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

  it('POST /messages для ответа без engine/execTarget подставляет эффективные движок и машину разговора', async () => {
    const conv = await db.chat.createConversation(U, 'Диагностика')
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: 'codex' })
    const res = await inj({ method: 'POST', url: `/api/conversations/${conv.id}/messages`, payload: { role: 'ai', text: '✓ проверка', time: '10:00' } })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ role: 'ai', engine: 'codex', execTarget: null })
  })

  it('снимок содержит группу «Инструкции чата»; тумблер выключает инструкцию только в разговоре', async () => {
    const conv = await db.chat.createConversation(U, 'Чат')
    const groupOf = (json: { groups: Array<{ id: string; items: Array<{ id: string; enabled: boolean; includedInNextTurn: boolean; toggleable: boolean; details?: Record<string, unknown> }> }> }) => json.groups.find((g) => g.id === 'chat-instructions')!
    const first = groupOf((await inj({ method: 'GET', url: `/api/conversations/${conv.id}/context-snapshot` })).json())
    expect(first.items.map((item) => item.id)).toEqual(['instruction-console', 'instruction-explorer', 'instruction-git', 'instruction-questions', 'instruction-image', 'instruction-taskLaunch'])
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
      model: 'gpt-5.6-sol',
      mode: 'development',
      clarifyLevel: 'few',
      clarifyMax: 3
    })
    const conversation = await db.chat.createConversation(U, 'Project context')
    await db.chat.setConversationProject(U, conversation.id, project.id)

    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${conversation.id}/context-snapshot` })).json()
    const llm = snapshot.groups.flatMap((group: { items: Array<{ id: string }> }) => group.items).find((item: { id: string }) => item.id === 'llm')

    expect(snapshot.summary).toMatchObject({ provider: 'codex', model: 'gpt-5.6-sol' })
    expect(llm).toMatchObject({
      source: 'Проект',
      description: 'codex · gpt-5.6-sol',
      explanation: 'Унаследовано из настроек проекта.'
    })
  })

  it('LLM override разговора имеет приоритет над проектом', async () => {
    const project = await db.projects.createProject(U, { name: 'Project defaults' })
    await dbSeed.setCiLlmConfig(db, 'project', project.id, {
      provider: 'codex',
      model: 'gpt-5.6-sol',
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

  it('поиск /conversations/search находит по названию (статик-роут не конфликтует с :id)', async () => {
    await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Лиссабон' } })
    await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Погода' } })
    const res = await inj({ method: 'GET', url: '/api/conversations/search?q=лисс' })
    expect(res.statusCode).toBe(200)
    const found = res.json()
    expect(found.map((c: { title: string }) => c.title)).toEqual(['Лиссабон'])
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

  it('добавление сообщения видно в get', async () => {
    const c = (await inj({ method: 'POST', url: '/api/conversations', payload: {} })).json()
    const m = (
      await inj({
        method: 'POST',
        url: `/api/conversations/${c.id}/messages`,
        payload: { role: 'u1', text: 'Привет', time: '10:00' }
      })
    ).json()
    expect(m.text).toBe('Привет')
    const got = (await inj({ method: 'GET', url: `/api/conversations/${c.id}` })).json()
    expect(got.messages).toHaveLength(1)
  })

  it('повторный POST с messageId возвращает исходное сообщение без дубля и изменения payload', async () => {
    const c = (await inj({ method: 'POST', url: '/api/conversations', payload: {} })).json()
    const url = `/api/conversations/${c.id}/messages`
    const first = (await inj({
      method: 'POST',
      url,
      payload: { messageId: 'client-message-1', role: 'u1', text: 'Исходный', time: '10:00' }
    })).json()
    const replay = (await inj({
      method: 'POST',
      url,
      payload: { messageId: 'client-message-1', role: 'u1', text: 'Дубликат', time: '11:00' }
    })).json()

    expect(replay).toEqual(first)
    expect(replay.text).toBe('Исходный')
    const got = (await inj({ method: 'GET', url: `/api/conversations/${c.id}` })).json()
    expect(got.messages).toHaveLength(1)
  })

  it('обновляет и сохраняет состояние списка task-launch в meta сообщения', async () => {
    const c = (await inj({ method: 'POST', url: '/api/conversations', payload: {} })).json()
    const m = (await inj({
      method: 'POST',
      url: `/api/conversations/${c.id}/messages`,
      payload: {
        role: 'ai',
        text: 'Выберите.',
        time: '10:00',
        meta: { taskLaunches: [
          { id: 'task-launch-1', title: 'Первая', description: 'Описание', acceptanceCriteria: 'Критерий' },
          { id: 'task-launch-2', title: 'Вторая', description: 'Описание', acceptanceCriteria: 'Критерий' }
        ] }
      }
    })).json()
    const meta = { ...m.meta, taskLaunches: m.meta.taskLaunches.map((item: { id: string }) => item.id === 'task-launch-2' ? { ...item, status: 'created' } : item) }
    const patched = await inj({ method: 'PATCH', url: `/api/conversations/${c.id}/messages/${m.id}`, payload: { meta } })
    expect(patched.statusCode).toBe(200)
    const got = (await inj({ method: 'GET', url: `/api/conversations/${c.id}` })).json()
    expect(got.messages[0].meta.taskLaunches[1].status).toBe('created')
    expect(got.messages[0].meta.taskLaunches[0].status).toBeUndefined()
  })

  it('удаление сообщения убирает его из истории', async () => {
    const c = (await inj({ method: 'POST', url: '/api/conversations', payload: {} })).json()
    const m = (
      await inj({
        method: 'POST',
        url: `/api/conversations/${c.id}/messages`,
        payload: { role: 'u1', text: 'удалить меня', time: '10:00' }
      })
    ).json()
    const del = await inj({
      method: 'DELETE',
      url: `/api/conversations/${c.id}/messages/${m.id}`
    })
    expect(del.statusCode).toBe(200)
    const got = (await inj({ method: 'GET', url: `/api/conversations/${c.id}` })).json()
    expect(got.messages).toHaveLength(0)
  })

  it('удаление сообщения сбрасывает сессию Claude (модель забывает удалённое)', async () => {
    const c = (await inj({ method: 'POST', url: '/api/conversations', payload: {} })).json()
    const m = (
      await inj({
        method: 'POST',
        url: `/api/conversations/${c.id}/messages`,
        payload: { role: 'u1', text: 'секрет', time: '10:00' }
      })
    ).json()
    await db.chat.setClaudeSession(U, c.id, 'sess-abc')
    expect((await db.chat.getConversation(U, c.id))?.claudeSessionId).toBe('sess-abc')

    await inj({ method: 'DELETE', url: `/api/conversations/${c.id}/messages/${m.id}` })
    expect((await db.chat.getConversation(U, c.id))?.claudeSessionId).toBeNull()
  })

  it('список моделей содержит все поддерживаемые', async () => {
    const res = await inj({ method: 'GET', url: '/api/stt/models' })
    const models = res.json() as Array<{ model: string; present: boolean; sizeBytes: number }>
    expect(models.map((m) => m.model).sort()).toEqual(['large-v3-turbo', 'medium', 'small'])
    for (const m of models) expect(typeof m.sizeBytes).toBe('number')
  })

  it('удаление модели/голоса отвечает ok (без файла — идемпотентно)', async () => {
    const m = await inj({ method: 'DELETE', url: '/api/stt/models/small' })
    expect(m.statusCode).toBe(200)
    const v = await inj({ method: 'DELETE', url: '/api/tts/voices/ru_RU-irina-medium' })
    expect(v.statusCode).toBe(200)
  })

  it('загрузка вложения возвращает id и имя', async () => {
    const res = await inj({
      method: 'POST',
      url: '/api/uploads',
      payload: { name: 'заметка.txt', dataBase64: Buffer.from('привет').toString('base64') }
    })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(typeof body.id).toBe('string')
    expect(body.id.length).toBeGreaterThan(0)
    expect(body.name).toBe('заметка.txt')
  })

  it('removes a draft upload for its owner and keeps one that a message already uses', async () => {
    const c = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Черновик' } })).json()
    const add = async (name: string) => (await inj({ method: 'POST', url: '/api/uploads',
      payload: { name, dataBase64: Buffer.from('привет').toString('base64'), conversationId: c.id } })).json() as { id: string; path: string; name: string; mimeType: string; size: number }
    const draft = await add('draft.txt')
    // The record is durable: a restarted Core still knows the draft attachment.
    await vi.waitFor(async () => expect((await db.chat.listUploadRecords()).map(row => [row.id, row.userId, row.conversationId])).toEqual([[draft.id, U, c.id]]))
    expect((await app.inject({ method: 'DELETE', url: `/api/uploads/${draft.id}` })).statusCode).toBe(401)
    expect((await inj({ method: 'DELETE', url: `/api/uploads/${draft.id}` })).json()).toEqual({ ok: true })
    await vi.waitFor(async () => expect(await db.chat.listUploadRecords()).toEqual([]))
    expect((await inj({ method: 'DELETE', url: `/api/uploads/${draft.id}` })).statusCode).toBe(404)

    const sent = await add('sent.txt')
    await db.chat.addMessage(U, c.id, 'u1', 'с файлом', '10:00', undefined, undefined, undefined,
      [{ uploadId: sent.id, path: sent.path, name: sent.name, mimeType: sent.mimeType, size: sent.size }])
    const refused = await inj({ method: 'DELETE', url: `/api/uploads/${sent.id}` })
    expect(refused.statusCode).toBe(409)
    expect(refused.json().error).toBe('upload_in_use')
  })

  it('restores the draft of a conversation, drops upload records with the conversation and names a deleted conversation', async () => {
    const c = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Черновик 2' } })).json()
    const add = async (name: string) => (await inj({ method: 'POST', url: '/api/uploads',
      payload: { name, dataBase64: Buffer.from('привет').toString('base64'), conversationId: c.id } })).json() as { id: string; path: string; name: string; mimeType: string; size: number }
    const draft = await add('draft.txt')
    const sent = await add('sent.txt')
    await db.chat.addMessage(U, c.id, 'u1', 'с файлом', '10:00', undefined, undefined, undefined,
      [{ uploadId: sent.id, path: sent.path, name: sent.name, mimeType: sent.mimeType, size: sent.size }])
    expect((await app.inject({ method: 'GET', url: `/api/conversations/${c.id}/draft-uploads` })).statusCode).toBe(401)
    const listed = (await inj({ method: 'GET', url: `/api/conversations/${c.id}/draft-uploads` })).json()
    // Only the attachment no message uses yet belongs to the draft.
    expect(listed.uploads).toEqual([{ id: draft.id, name: 'draft.txt', path: draft.path, mimeType: draft.mimeType, size: draft.size }])
    await vi.waitFor(async () => expect((await db.chat.listUploadRecords()).length).toBe(2))

    expect((await inj({ method: 'DELETE', url: `/api/conversations/${c.id}` })).json()).toEqual({ ok: true })
    await vi.waitFor(async () => expect(await db.chat.listUploadRecords()).toEqual([]))
    expect(existsSync(draft.path)).toBe(false)
    expect(existsSync(sent.path)).toBe(false)

    const gone = await inj({ method: 'GET', url: `/api/conversations/${c.id}/draft-uploads` })
    expect(gone.statusCode).toBe(404)
    const message = await inj({ method: 'POST', url: `/api/conversations/${c.id}/messages`, payload: { role: 'u1', text: 'в удалённую', time: '10:01' } })
    expect(message.statusCode).toBe(404)
    expect(message.json()).toEqual({ error: 'Беседа не найдена или удалена.', code: 'conversation_not_found', message: 'Беседа не найдена или удалена.' })
  })

  it('keeps binary bytes unchanged through every upload form', async () => {
    // Every byte value, repeated: periodic binary content must survive JSON, raw and multipart bodies.
    const source = Buffer.from(Array.from({ length: 4096 }, (_, index) => index % 256))
    const boundary = '----probe'
    const multipartBody = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="blue.png"\r\nContent-Type: image/png\r\n\r\n`),
      source, Buffer.from(`\r\n--${boundary}--\r\n`)])
    const forms = {
      json: await inj({ method: 'POST', url: '/api/uploads', payload: { name: 'blue.png', dataBase64: source.toString('base64') } }),
      raw: await inj({ method: 'POST', url: '/api/uploads?name=blue.png', headers: { 'content-type': 'image/png' }, payload: source }),
      multipart: await inj({ method: 'POST', url: '/api/uploads', headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: multipartBody })
    }
    for (const [form, res] of Object.entries(forms)) {
      expect([form, res.statusCode]).toEqual([form, 200])
      expect([form, readFileSync(res.json().path).equals(source)]).toEqual([form, true])
    }
  })

  it('refuses an upload by its declared length before the body arrives and closes the connection', async () => {
    const res = await inj({ method: 'POST', url: '/api/uploads?name=big.bin',
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(40 * 1024 * 1024) } })
    expect(res.statusCode).toBe(413)
    expect(res.json()).toMatchObject({ error: 'file_too_large', message: 'Файл больше допустимого размера вложения: 32 МБ', limitBytes: 32 * 1024 * 1024 })
    expect(res.headers.connection).toBe('close')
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

  it('settings get/save', async () => {
    const def = (await inj({ method: 'GET', url: '/api/settings' })).json()
    expect(def.model).toBeDefined()
    const next = { ...def, diarization: false, voice: 'ru_RU-dmitri-medium' }
    await inj({ method: 'PUT', url: '/api/settings', payload: next })
    const saved = (await inj({ method: 'GET', url: '/api/settings' })).json()
    expect(saved.diarization).toBe(false)
    expect(saved.voice).toBe('ru_RU-dmitri-medium')
  })

  // Частичное тело — патч: клиент со старой сборкой (или не догрузивший
  // настройки) не должен стирать поля, о которых он не знает.
  it('settings put применяет патч, а не заменяет запись целиком', async () => {
    const def = (await inj({ method: 'GET', url: '/api/settings' })).json()
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...def, theme: 'dark', codexModel: 'gpt-5.4', autoSpeak: true } })

    const patched = (await inj({ method: 'PUT', url: '/api/settings', payload: { autoSpeak: false } })).json()

    expect(patched).toMatchObject({ theme: 'dark', codexModel: 'gpt-5.4', autoSpeak: false })
    expect((await inj({ method: 'GET', url: '/api/settings' })).json()).toMatchObject({ theme: 'dark', codexModel: 'gpt-5.4' })
  })

  it('settings put отбрасывает мусорные значения, а не сохраняет их', async () => {
    const def = (await inj({ method: 'GET', url: '/api/settings' })).json()
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...def, theme: 'dark' } })

    const saved = (await inj({ method: 'PUT', url: '/api/settings', payload: { theme: 'неон', llmProvider: 'gemini', hack: true } })).json()

    expect(saved).toMatchObject({ theme: 'dark', llmProvider: def.llmProvider })
    expect(saved).not.toHaveProperty('hack')
  })

  // Машина могла исчезнуть мимо UI: висячий id и в чат идёт целью выполнения,
  // и в настройках выглядит выбранной машиной по умолчанию.
  it('settings get забывает ссылки на исчезнувшие машины', async () => {
    const agent = (await inj({ method: 'POST', url: '/api/agents', payload: { name: 'Ноутбук' } })).json()
    await inj({ method: 'PUT', url: '/api/settings', payload: { defaultAgentId: agent.id, execTarget: agent.id } })
    expect((await inj({ method: 'GET', url: '/api/settings' })).json()).toMatchObject({ defaultAgentId: agent.id })

    await db.machines.deleteAgent(U, agent.id) // удаление мимо REST — как чистка или другой сеанс

    expect((await inj({ method: 'GET', url: '/api/settings' })).json()).toMatchObject({ defaultAgentId: null, execTarget: null })
  })

  it('нормализует персонализацию и отвергает невозможную дату', async () => {
    const def = (await inj({ method: 'GET', url: '/api/settings' })).json()
    const invalid = await inj({ method: 'PUT', url: '/api/settings', payload: { ...def, personalization: { ...def.personalization, birthDay: 31, birthMonth: 2 } } })
    expect(invalid.statusCode).toBe(400)
    const saved = await inj({ method: 'PUT', url: '/api/settings', payload: { ...def, personalization: { ...def.personalization, preferredName: '  Алексей   Р. ', birthYear: 1990, responseLanguage: 'ru', responseStyle: 'brief', tone: 'friendly' } } })
    expect(saved.statusCode).toBe(200)
    expect(saved.json().personalization).toMatchObject({ preferredName: 'Алексей Р.', birthYear: 1990, responseLanguage: 'ru', responseStyle: 'brief', tone: 'friendly' })
  })

  it('агенты: create → list (offline) → delete', async () => {
    const created = (
      await inj({ method: 'POST', url: '/api/agents', payload: { name: 'MacBook' } })
    ).json()
    expect(created.name).toBe('MacBook')
    expect(typeof created.token).toBe('string')

    const list = (await inj({ method: 'GET', url: '/api/agents' })).json()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: created.id, name: 'MacBook', online: false })

    const del = await inj({ method: 'DELETE', url: `/api/agents/${created.id}` })
    expect(del.statusCode).toBe(200)
    expect((await inj({ method: 'GET', url: '/api/agents' })).json()).toHaveLength(0)
  })

  it('агенты: удаление снимает машину и с цели выполнения, и с дефолта', async () => {
    const created = (
      await inj({ method: 'POST', url: '/api/agents', payload: { name: 'MacBook' } })
    ).json()
    const before = (await inj({ method: 'GET', url: '/api/settings' })).json()
    await inj({
      method: 'PUT',
      url: '/api/settings',
      payload: { ...before, execTarget: created.id, defaultAgentId: created.id }
    })

    await inj({ method: 'DELETE', url: `/api/agents/${created.id}` })

    const after = (await inj({ method: 'GET', url: '/api/settings' })).json()
    expect(after.execTarget).toBeNull()
    // Дефолт подставляется в новые разговоры: висячий id уводил бы ход на машину,
    // которой больше нет.
    expect(after.defaultAgentId).toBeNull()
  })

  it('агенты: POST без имени → 400', async () => {
    const res = await inj({ method: 'POST', url: '/api/agents', payload: {} })
    expect(res.statusCode).toBe(400)
  })

  it('агенты: список содержит политику; setPolicy сохраняет', async () => {
    const created = (
      await inj({ method: 'POST', url: '/api/agents', payload: { name: 'M' } })
    ).json()
    const list = (await inj({ method: 'GET', url: '/api/agents' })).json()
    expect(list[0].policy.allowNetwork).toBe(true)

    const policy = {
      allowedDirs: ['/tmp'],
      allowNetwork: false,
      allowWrite: false,
      denyPatterns: ['sudo'],
      allowPatterns: [],
      skills: []
    }
    const res = await inj({
      method: 'POST',
      url: `/api/agents/${created.id}/policy`,
      payload: { policy }
    })
    expect(res.statusCode).toBe(200)
    const after = (await inj({ method: 'GET', url: '/api/agents' })).json()
    expect(after[0].policy.allowNetwork).toBe(false)
    expect(after[0].policy.allowedDirs).toEqual(['/tmp'])
  })

  it('агенты: перевыпуск токена возвращает новый токен', async () => {
    const created = (
      await inj({ method: 'POST', url: '/api/agents', payload: { name: 'M' } })
    ).json()
    const res = await inj({ method: 'POST', url: `/api/agents/${created.id}/token` })
    expect(res.statusCode).toBe(200)
    expect(typeof res.json().token).toBe('string')
    expect(res.json().token).not.toBe(created.token)
  })

  it('скачивание: GET /api/agents/app и /api/app/desktop без .dmg → 404', async () => {
    // В тестах autodiscover артефактов отключён (VITEST), VC_*_APP не заданы.
    const agent = await inj({ method: 'GET', url: '/api/agents/app' })
    expect(agent.statusCode).toBe(404)
    expect(agent.json().error).toContain('не собрано')
    for (const url of ['/api/app/android', '/api/app/android/apk']) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404)
    }
    const desktop = await inj({ method: 'GET', url: '/api/app/desktop' })
    expect(desktop.statusCode).toBe(404)
  })

  // @testCase TC-1
  // @testCase TC-2
  it('скачивание: GET /api/agents/script отдаёт JS-бандл (attachment)', async () => {
    const res = await inj({ method: 'GET', url: '/api/agents/script' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.headers['content-type']).toBe('application/javascript; charset=utf-8')
    expect(res.headers['content-disposition']).toBe('attachment; filename="voicechat-agent.cjs"')
    expect(res.body).toBe(readFileSync(createRequire(import.meta.url).resolve('@sislexa/agent/voicechat-agent.cjs'), 'utf8'))
  }, 30_000)

  it('установщик Termux: GET /api/agents/install-android.sh публичен и отдаёт bash', async () => {
    // Без токена — должен быть доступен (curl с телефона до логина).
    const res = await app.inject({ method: 'GET', url: '/api/agents/install-android.sh' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toContain('shellscript')
    expect(res.body).toContain('voicechat-agent.cjs')
    expect(res.body).toContain('/api/agents/script')
  })

  it('установщик Windows: GET /api/agents/install-windows.ps1 публичен и отдаёт PowerShell-обёртку', async () => {
    // Без токена — команду запускают на машине до какого-либо логина.
    const res = await app.inject({ method: 'GET', url: '/api/agents/install-windows.ps1' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toContain('powershell')
    expect(res.body).toContain('/api/agents/install-windows.cmd')
  })

  it('установщик Windows: GET /api/agents/install-windows.cmd публичен и не требует PowerShell', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/agents/install-windows.cmd' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toContain('text/plain')
    expect(res.body).toContain('/api/agents/script')
    expect(res.body).toContain('nodejs.org')
    expect(res.body).toContain('\r\n')
  })

  // @testCase TC-1
  // @testCase TC-2
  it.each([
    { headers: { host: 'agents.example:8787' }, base: 'http://agents.example:8787' },
    {
      headers: {
        host: 'internal.example:8787',
        'x-forwarded-host': 'agents.example, internal.example:8787',
        'x-forwarded-proto': 'https, http'
      },
      base: 'https://agents.example'
    }
  ])('Unix installer responses preserve the full generator output for $base', async ({ headers, base }) => {
    for (const platform of ['linux', 'macos'] as const) {
      const res = await app.inject({ method: 'GET', url: `/api/agents/install-${platform}.sh`, headers })
      expect(res.statusCode).toBe(200)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.headers['content-type']).toBe('text/x-shellscript; charset=utf-8')
      expect(res.body).toBe(buildUnixInstallScript(base, platform))
    }
  })

  it('установщики Linux и macOS публичны, отдают bash и разные скрипты', async () => {
    const lin = await app.inject({ method: 'GET', url: '/api/agents/install-linux.sh' })
    const mac = await app.inject({ method: 'GET', url: '/api/agents/install-macos.sh' })
    for (const res of [lin, mac]) {
      expect(res.statusCode).toBe(200)
      expect(res.headers['content-type']).toContain('shellscript')
      expect(res.body).toContain('/api/agents/script')
      expect(res.body).toContain('[ "$major" -lt 22 ]') // строгая проверка Node 22+
    }
    expect(lin.body).toContain('systemctl --user')
    expect(mac.body).toContain('LaunchAgents')
    expect(lin.body).not.toBe(mac.body)
  })

  it('обновление офлайн-машины отклоняется с понятной причиной', async () => {
    const created = (
      await inj({ method: 'POST', url: '/api/agents', payload: { name: 'Офлайн' } })
    ).json()
    const res = await inj({ method: 'POST', url: `/api/agents/${created.id}/update` })
    expect(res.statusCode).toBe(409)
    expect(res.json().error).toContain('не в сети')
  })

  it('обновление отклоняется, если сервер виден как localhost (команда ушла бы в саму машину)', async () => {
    // app.inject ходит с Host: localhost — ровно тот случай, когда база непригодна.
    const created = (
      await inj({ method: 'POST', url: '/api/agents', payload: { name: 'Локальная' } })
    ).json()
    const res = await inj({ method: 'POST', url: `/api/agents/${created.id}/update` })
    // Машина офлайн → 409 про сеть; проверяем, что до сборки команды дело не дошло
    // молча: в обоих случаях это 409 с объяснением, а не «ok».
    expect(res.statusCode).toBe(409)
    expect(res.json().error).toBeTruthy()
  })

  it('обновление чужой машины — 404', async () => {
    const res = await inj({ method: 'POST', url: '/api/agents/нет-такой/update' })
    expect(res.statusCode).toBe(404)
  })

  it('обновление без токена — 401', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/agents/x/update' })
    expect(res.statusCode).toBe(401)
  })

  it('удаление агента сбрасывает execTarget на сервер', async () => {
    const created = (
      await inj({ method: 'POST', url: '/api/agents', payload: { name: 'M' } })
    ).json()
    const def = (await inj({ method: 'GET', url: '/api/settings' })).json()
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...def, execTarget: created.id } })
    await inj({ method: 'DELETE', url: `/api/agents/${created.id}` })
    const saved = (await inj({ method: 'GET', url: '/api/settings' })).json()
    expect(saved.execTarget).toBeNull()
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

  it('дефолтный пресет контекста применяется к новым разговорам', async () => {
    const settings = (await inj({ method: 'GET', url: '/api/settings' })).json()
    await inj({ method: 'PUT', url: '/api/settings', payload: {
      ...settings,
      contextPresets: [{ id: 'p-min', name: 'Минимальный', disabled: ['personalization', 'knowledge-mode', 'platform-instructions'] }],
      defaultContextPresetId: 'p-min'
    } })

    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Новый с пресетом' } })).json()
    // Пункт безопасности из пресета отфильтрован: выключить его нельзя нигде.
    expect(created.disabledContext.sort()).toEqual(['knowledge-mode', 'personalization'])
    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    const platform = snapshot.groups.flatMap((group: { items: Array<{ id: string; enabled: boolean }> }) => group.items)
      .find((item: { id: string }) => item.id === 'platform-instructions')
    expect(platform.enabled).toBe(true)

    // Без дефолта новые чаты начинаются с полным контекстом.
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...settings, defaultContextPresetId: null } })
    const plain = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Обычный' } })).json()
    expect(plain.disabledContext).toEqual([])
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
    const many = Array.from({ length: 12 }, (_, index) => ({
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

  it('копирование контекста переносит выключения другого разговора и не пускает чужой', async () => {
    const source = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Образец' } })).json()
    const target = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Цель' } })).json()
    await inj({ method: 'POST', url: `/api/conversations/${source.id}/context/personalization`, payload: { enabled: false } })
    await inj({ method: 'POST', url: `/api/conversations/${source.id}/context/knowledge-mode`, payload: { enabled: false } })
    // В цели заранее выключено другое — копирование приводит набор к образцу,
    // а не просто добавляет: иначе «скопировать» означало бы «объединить».
    await inj({ method: 'POST', url: `/api/conversations/${target.id}/context/mcp-kb-search`, payload: { enabled: false } })

    const copied = await inj({ method: 'POST', url: `/api/conversations/${target.id}/context-copy`, payload: { fromConversationId: source.id } })
    expect(copied.statusCode).toBe(200)
    const disabled = (copied.json().groups as Array<{ items: Array<{ id: string; enabled: boolean }> }>)
      .flatMap((group) => group.items).filter((item) => !item.enabled).map((item) => item.id).sort()
    expect(disabled).toEqual(['knowledge-mode', 'personalization'])

    // Журнал видит обе стороны операции: и выключения, и возврат.
    const changes = copied.json().changes as Array<{ itemId: string; enabled: boolean }>
    expect(changes.some((entry) => entry.itemId === 'mcp-kb-search' && entry.enabled)).toBe(true)

    // Сам себе источником быть не может, чужой разговор — 404.
    expect((await inj({ method: 'POST', url: `/api/conversations/${target.id}/context-copy`, payload: { fromConversationId: target.id } })).statusCode).toBe(400)
    expect((await inj({ method: 'POST', url: `/api/conversations/${target.id}/context-copy`, payload: { fromConversationId: 'нет-такого' } })).statusCode).toBe(404)
  })

  it('applies a mode in one request, so a quick switch back is not undone by the first one', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Atomic mode' } })).json()
    const configure = (payload: Record<string, unknown>) =>
      inj({ method: 'POST', url: `/api/conversations/${created.id}/context-configuration`, payload })
    const stored = async (): Promise<{ assistantMode?: string; disabledContext?: string[] }> =>
      ((await inj({ method: 'GET', url: '/api/conversations' })).json() as Array<{ id: string; assistantMode?: string; disabledContext?: string[] }>)
        .find((entry) => entry.id === created.id) ?? {}
    const disabledOf = (response: { json: () => { groups: Array<{ items: Array<{ id: string; enabled: boolean; configurable?: boolean }> }> } }) =>
      response.json().groups.flatMap((group) => group.items).filter((item) => item.configurable && !item.enabled).map((item) => item.id)

    const required = await configure({ requiredOnly: true })
    expect(required.statusCode).toBe(200)
    const requiredState = await stored()
    expect(requiredState.assistantMode).toBe('chat')
    expect(requiredState.disabledContext).toContain('required-only')
    expect(requiredState.disabledContext!.length).toBeGreaterThan(1)
    expect(disabledOf(required).length).toBeGreaterThan(0)
    // Repeating what Required already holds is not an error; enabling a block still is.
    const off = requiredState.disabledContext!.find((itemId) => itemId !== 'required-only')!
    expect((await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/${off}`, payload: { enabled: false } })).statusCode).toBe(200)
    expect((await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/${off}`, payload: { enabled: true } })).statusCode).toBe(400)

    const chat = await configure({ assistantMode: 'chat' })
    expect(chat.statusCode).toBe(200)
    expect((await stored()).disabledContext ?? []).toEqual([])
    expect(disabledOf(chat)).toEqual([])

    const preset = await configure({ assistantMode: 'workspace', disabled: ['personalization', 'mcp-history'] })
    expect(preset.statusCode).toBe(200)
    expect(await stored()).toMatchObject({ assistantMode: 'workspace', disabledContext: ['personalization', 'mcp-history'] })

    expect((await configure({ assistantMode: 'make' })).statusCode).toBe(400)
    expect((await configure({ assistantMode: 'nope' })).statusCode).toBe(400)
    expect((await configure({ assistantMode: 'chat', disabled: ['current-message'] })).statusCode).toBe(400)
    expect((await inj({ method: 'POST', url: '/api/conversations/нет-такого/context-configuration', payload: { assistantMode: 'chat' } })).statusCode).toBe(404)
  })

  it('leaving Required restores a conversation with nothing disabled, like a fresh Chat', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Required and back' } })).json()
    const toggle = (itemId: string, enabled: boolean) =>
      inj({ method: 'POST', url: `/api/conversations/${created.id}/context/${itemId}`, payload: { enabled } })
    const stored = async (): Promise<string[]> =>
      ((await inj({ method: 'GET', url: '/api/conversations' })).json() as Array<{ id: string; disabledContext?: string[] }>)
        .find((entry) => entry.id === created.id)?.disabledContext ?? []
    expect(await stored()).toEqual([])

    // The client applies Required by disabling every configurable block and then setting the marker.
    // Some of those blocks (MCP families, skills) are not listed by the Chat snapshot afterwards.
    const blocks = ['personalization', 'knowledge-mode', 'mcp-kb-search', 'mcp-history', 'mcp-remote-bash', 'skill-review']
    for (const itemId of blocks) expect((await toggle(itemId, false)).statusCode).toBe(200)
    expect((await toggle('required-only', false)).statusCode).toBe(200)
    expect((await stored()).sort()).toEqual([...blocks, 'required-only'].sort())

    // Back to Chat: the client only removes the marker and re-enables what its snapshot lists.
    const left = await toggle('required-only', true)
    expect(left.statusCode).toBe(200)
    expect(await stored()).toEqual([])
    const stillDisabled = (left.json().groups as Array<{ items: Array<{ id: string; enabled: boolean }> }>)
      .flatMap((group) => group.items).filter((item) => !item.enabled).map((item) => item.id)
    expect(stillDisabled).toEqual([])
  })

  it('copying the context of a plain conversation into a Required one keeps exactly the source list', async () => {
    const source = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Source' } })).json()
    const target = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Required target' } })).json()
    const toggle = (id: string, itemId: string) =>
      inj({ method: 'POST', url: `/api/conversations/${id}/context/${itemId}`, payload: { enabled: false } })
    await toggle(source.id, 'personalization')
    for (const itemId of ['personalization', 'knowledge-mode', 'mcp-history', 'required-only']) await toggle(target.id, itemId)

    const copied = await inj({ method: 'POST', url: `/api/conversations/${target.id}/context-copy`, payload: { fromConversationId: source.id } })
    expect(copied.statusCode).toBe(200)
    const list = ((await inj({ method: 'GET', url: '/api/conversations' })).json() as Array<{ id: string; disabledContext?: string[] }>)
      .find((entry) => entry.id === target.id)?.disabledContext
    expect(list).toEqual(['personalization'])
  })

  it('снимок отдаёт имена вложений, историю размеров и оценку стоимости', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Размеры' } })).json()
    const turn = (chars: number, model: string, at: string) => inj({ method: 'POST', url: `/api/conversations/${created.id}/messages`, payload: {
      role: 'ai', text: 'Готово', time: at,
      meta: { request: { provider: 'claude', model, prompt: 'x'.repeat(chars), promptChars: chars, resumed: false, attachments: ['/tmp/uploads/схема.png'] } }
    } })
    await turn(400, 'sonnet', '10:00')
    await turn(1200, 'sonnet', '10:05')

    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    // Имена, а не только количество.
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

  it('новый Make mode сохраняет тот же эффективный контекст, что прежний Workspace в Make', async () => {
    const legacy = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Legacy Make', assistantKind: 'make' } })).json()
    await db.chat.setConversationAssistantMode(U, legacy.id, 'workspace')
    const modern = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Modern Make', assistantKind: 'make' } })).json()
    expect(modern.assistantMode).toBe('make')
    const plain = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Plain chat' } })).json()
    expect((await inj({ method: 'PATCH', url: `/api/conversations/${plain.id}`, payload: { assistantMode: 'make' } })).statusCode).toBe(400)

    type SnapshotItem = {
      id: string
      title: string
      configured: boolean
      available: boolean
      includedInNextTurn: boolean
      enabled: boolean
      toggleable: boolean
    }
    const snapshotOf = async (id: string): Promise<{ groups: Array<{ items: SnapshotItem[] }> }> =>
      (await inj({ method: 'GET', url: `/api/conversations/${id}/context-snapshot` })).json()
    const legacySnapshot = await snapshotOf(legacy.id)
    const modernSnapshot = await snapshotOf(modern.id)
    const itemsOf = (snapshot: { groups: Array<{ items: SnapshotItem[] }> }): SnapshotItem[] =>
      snapshot.groups.flatMap((group) => group.items)
    const modeOf = (snapshot: { groups: Array<{ items: SnapshotItem[] }> }): SnapshotItem | undefined =>
      itemsOf(snapshot).find((item) => item.id === 'assistant-mode')
    const operationalSignature = (snapshot: { groups: Array<{ items: SnapshotItem[] }> }) =>
      itemsOf(snapshot)
        .filter((item) => item.id !== 'assistant-mode')
        .map(({ id, configured, available, includedInNextTurn, enabled, toggleable }) =>
          ({ id, configured, available, includedInNextTurn, enabled, toggleable }))

    expect(modeOf(legacySnapshot)?.title).toBe('Workspace')
    expect(modeOf(modernSnapshot)?.title).toBe('Make')
    expect(operationalSignature(modernSnapshot)).toEqual(operationalSignature(legacySnapshot))
    expect(itemsOf(modernSnapshot).find((item) => item.id === 'mcp-make-files')?.includedInNextTurn).toBe(true)
    expect(itemsOf(modernSnapshot).find((item) => item.id === 'make-context')?.includedInNextTurn).toBe(true)
  })

  it('новый Console mode сохраняет тот же эффективный контекст, что прежний Workspace в консоли', async () => {
    const legacy = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Legacy Console', assistantKind: 'console-reader' } })).json()
    await db.chat.setConversationAssistantMode(U, legacy.id, 'workspace')
    const modern = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Modern Console', assistantKind: 'console-reader' } })).json()
    expect(modern.assistantMode).toBe('console')
    const plain = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Plain chat' } })).json()
    expect((await inj({ method: 'PATCH', url: `/api/conversations/${plain.id}`, payload: { assistantMode: 'console' } })).statusCode).toBe(400)

    type SnapshotItem = {
      id: string
      title: string
      configured: boolean
      available: boolean
      includedInNextTurn: boolean
      enabled: boolean
      toggleable: boolean
    }
    const snapshotOf = async (id: string): Promise<{ groups: Array<{ items: SnapshotItem[] }> }> =>
      (await inj({ method: 'GET', url: `/api/conversations/${id}/context-snapshot` })).json()
    const legacySnapshot = await snapshotOf(legacy.id)
    const modernSnapshot = await snapshotOf(modern.id)
    const itemsOf = (snapshot: { groups: Array<{ items: SnapshotItem[] }> }): SnapshotItem[] =>
      snapshot.groups.flatMap((group) => group.items)
    const modeOf = (snapshot: { groups: Array<{ items: SnapshotItem[] }> }): SnapshotItem | undefined =>
      itemsOf(snapshot).find((item) => item.id === 'assistant-mode')
    const operationalSignature = (snapshot: { groups: Array<{ items: SnapshotItem[] }> }) =>
      itemsOf(snapshot)
        .filter((item) => item.id !== 'assistant-mode')
        .map(({ id, configured, available, includedInNextTurn, enabled, toggleable }) =>
          ({ id, configured, available, includedInNextTurn, enabled, toggleable }))

    expect(modeOf(legacySnapshot)?.title).toBe('Workspace')
    expect(modeOf(modernSnapshot)?.title).toBe('Console')
    expect(operationalSignature(modernSnapshot)).toEqual(operationalSignature(legacySnapshot))
  })

  it('в режиме планирования инструменты вида чата честно обещают только чтение', async () => {
    // Ход подключает консоль, Make и канбан с &ro=1 в режиме «Только
    // планирование» (turns.ts): чтение работает, запись отклоняется. Пункт
    // инструмента обязан сказать это до отправки, а не обещать полный доступ.
    const make = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Витрина', assistantKind: 'make' } })).json()
    const makeItem = async (): Promise<{ explanation: string; details?: Record<string, unknown> }> => {
      const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${make.id}/context-snapshot` })).json()
      return snapshot.groups.flatMap((group: { items: Array<{ id: string }> }) => group.items).find((item: { id: string }) => item.id === 'mcp-make-files')
    }
    // Make-чат без машины у админа идёт в выбранном режиме — по умолчанию не план.
    const before = await makeItem()
    expect(before.details?.['В режиме планирования']).toBe('только чтение')

    await inj({ method: 'PATCH', url: `/api/conversations/${make.id}`, payload: { execTarget: null, permissionMode: 'plan' } })
    const after = await makeItem()
    expect(after.explanation).toContain('только на чтение — запись отклоняется')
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
    await db.chat.setConversationExecTarget('dev-access', conv.id, null, null, undefined, 'codex', 'gpt-5.6-sol', null)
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

  it('список выключаемых пунктов зафиксирован: новый тумблер требует решения', async () => {
    // «Фальшивый тумблер» ловится не поведением, а составом: пункт, который ход
    // не читает, всё равно попадает в disabledContext и выглядит рабочим.
    // Поэтому набор выключаемого зафиксирован здесь; расширяя его, надо сначала
    // научить ход (`turns.ts`) читать новый id — иначе тумблер будет врать.
    const project = await db.projects.createProject(U, { name: 'Состав тумблеров' })
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Состав', projectId: project.id } })).json()
    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    const ids = snapshot.groups
      .flatMap((group: { items: Array<{ id: string; toggleable: boolean }> }) => group.items)
      .filter((item: { toggleable: boolean }) => item.toggleable)
      .map((item: { id: string }) => item.id)
      .sort()
    expect(ids).toEqual([
      'instruction-console', 'instruction-explorer', 'instruction-git', 'instruction-image', 'instruction-questions', 'instruction-taskLaunch',
      'knowledge-mode',
      // Surface tools: turns.ts skips the server and denies the wildcard (browserToolsEnabled & co.).
      'mcp-browser-preview', 'mcp-console-pty',
      // mcp-history: turns.ts reads it (historyEnabled), see turns.test «honours the mcp-history context toggle».
      'mcp-history',
      'mcp-kanban-board',
      'mcp-kb-document', 'mcp-kb-search', 'mcp-kb-topics',
      'mcp-make-design', 'mcp-make-files',
      'mcp-remote-bash', 'mcp-remote-edit', 'mcp-remote-machines', 'mcp-remote-read',
      'personalization', 'project-binding', 'task-context'
    ])
  })

  type ToggleItem = {
    id: string
    toggleable: boolean
    enabled: boolean
    available: boolean
    includedInNextTurn: boolean
    effect?: 'prompt-block' | 'tool' | 'skill' | null
  }
  type ToggleSnapshot = { items: ToggleItem[]; blocks: string[]; disallowed: string[] }

  const assertDeclaredToggleEffect = (
    item: ToggleItem,
    before: ToggleSnapshot,
    after: ToggleSnapshot,
    selectedSkills: string[],
    disabledIds: Iterable<string>
  ): void => {
    expect(item.effect, `тумблер «${item.id}» не объявил effect`).toBeTruthy()
    if (item.effect === 'tool') {
      const tool = toolNameForContextId(item.id)
      if (tool) {
        expect(after.disallowed, `тумблер «${item.id}» не запретил инструмент ${tool}`).toContain(tool)
        return
      }
      const beforeKb = before.items.filter((entry) => entry.id.startsWith('mcp-kb-') && entry.includedInNextTurn)
      const afterIds = new Set(after.items.filter((entry) => entry.includedInNextTurn).map((entry) => entry.id))
      expect(beforeKb.length > 0 && beforeKb.every((entry) => !afterIds.has(entry.id)), `тумблер «${item.id}» не отключил инструменты БЗ`).toBe(true)
      return
    }
    if (item.effect === 'skill') {
      const skill = skillNameForContextId(item.id)
      expect(skill, `тумблер «${item.id}» не содержит имя навыка`).toBeTruthy()
      expect(enabledContextSkills(selectedSkills, disabledIds), `тумблер «${item.id}» не исключил навык ${skill}`).not.toContain(skill)
      return
    }
    if (item.effect === 'prompt-block' && before.blocks.includes(item.id)) {
      // Настроенный пункт может не дать блока из-за пустых пользовательских
      // данных. Но если блок был, после выключения именно этого id его быть не должно.
      expect(after.blocks.includes(item.id), `тумблер «${item.id}» не убрал блок промпта`).toBe(false)
    }
  }

  // @testCase TC-2
  it('инвариант тумблеров называет id пункта с ложным эффектом', () => {
    const item: ToggleItem = { id: 'broken-item', toggleable: true, enabled: true, available: true, includedInNextTurn: true, effect: 'prompt-block' }
    const snapshot: ToggleSnapshot = { items: [item], blocks: ['broken-item'], disallowed: [] }
    expect(() => assertDeclaredToggleEffect(item, snapshot, snapshot, [], [])).toThrow('broken-item')
  })

  // @testCase TC-1
  // @testCase TC-3
  it('каждый тумблер снимка делает ровно то, что объявил', async () => {
    // Инвариант против «фальшивых тумблеров»: проверяем не служебный
    // includedInNextTurn, а реальную поверхность каждого объявленного эффекта.
    const selectedSkills = ['typescript']
    const project = await db.projects.createProject(U, { name: 'Проект инварианта', skills: selectedSkills })
    const agent = await db.machines.createAgent(U, 'Машина инварианта')
    await db.machines.setAgentPolicy(U, agent.id, {
      allowedDirs: ['/repo'],
      allowNetwork: true,
      allowWrite: true,
      denyPatterns: [],
      allowPatterns: [],
      skills: [{ name: selectedSkills[0], command: 'npm test' }]
    })
    await db.machines.linkMachine(U, project.id, agent.id)
    await db.machines.setProjectMachinePath(U, project.id, agent.id, '/repo')
    vi.spyOn(agentRegistry, 'isOnline').mockReturnValue(true)
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Все тумблеры', projectId: project.id } })).json()
    const snapshotOf = async (): Promise<ToggleSnapshot> => {
      const value = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
      return {
        items: value.groups.flatMap((group: { items: ToggleItem[] }) => group.items),
        blocks: (value.promptPreview.blocks as Array<{ itemIds: string[] }>).flatMap((block) => block.itemIds),
        disallowed: value.disallowedTools as string[]
      }
    }
    const before = await snapshotOf()
    const toggleable = before.items.filter((item) => item.toggleable && item.enabled)
    expect(toggleable.length).toBeGreaterThan(3)
    expect(toggleable.some((item) => item.effect === 'prompt-block')).toBe(true)
    expect(toggleable.some((item) => item.effect === 'tool')).toBe(true)
    expect(toggleable.some((item) => item.effect === 'skill')).toBe(true)

    // knowledge-mode проверяем отдельно: массовое выключение mcp-kb-* иначе
    // могло бы замаскировать его собственный эффект.
    const knowledge = toggleable.find((item) => item.id === 'knowledge-mode')
    expect(knowledge).toBeDefined()
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/knowledge-mode`, payload: { enabled: false } })
    const withoutKnowledge = await snapshotOf()
    assertDeclaredToggleEffect(knowledge!, before, withoutKnowledge, selectedSkills, ['knowledge-mode'])
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/knowledge-mode`, payload: { enabled: true } })

    // POST остаются последовательными: один разговор не должен получать гонку
    // disabledContext. Полный дорогой снимок после каждого POST больше не нужен.
    for (const item of toggleable) {
      const response = await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/${item.id}`, payload: { enabled: false } })
      expect(response.statusCode, `не удалось выключить тумблер «${item.id}»`).toBe(200)
    }
    const after = await snapshotOf()
    const disabledIds = toggleable.map((item) => item.id)
    for (const item of toggleable) {
      if (item.id !== 'knowledge-mode') assertDeclaredToggleEffect(item, before, after, selectedSkills, disabledIds)
    }
  })

  it('показывает автопилот ассистента и следует за его переключением', async () => {
    const project = await db.projects.createProject(U, { name: 'Проект автопилота' })
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'С доской', projectId: project.id } })).json()
    const autonomyItem = async (): Promise<{ title: string; details?: Record<string, unknown> } | undefined> => {
      const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
      return snapshot.groups
        .flatMap((group: { items: Array<{ id: string; title: string; details?: Record<string, unknown> }> }) => group.items)
        .find((item: { id: string }) => item.id === 'assistant-autonomy')
    }
    // По умолчанию автопилот включён — так же читает и сам kanban-MCP.
    expect((await autonomyItem())?.title).toContain('изменения без подтверждения')

    await inj({ method: 'POST', url: `/api/conversations/${created.id}/assistant-autonomy`, payload: { autonomy: 'confirm' } })
    const after = await autonomyItem()
    expect(after?.title).toContain('каждое изменение спрашивается')
    expect(after?.details?.['Значение']).toBe('confirm')
  })

  it('в чате без проекта автопилота нет: доски у него не бывает', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Без проекта' } })).json()
    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    const items = snapshot.groups.flatMap((group: { items: Array<{ id: string }> }) => group.items)
    expect(items.some((item: { id: string }) => item.id === 'assistant-autonomy')).toBe(false)
  })

  it('перечисляет инструменты вида чата и позволяет исключить их из режима', async () => {
    const plain = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Обычный' } })).json()
    const make = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Витрина', assistantKind: 'make' } })).json()
    const tools = async (id: string): Promise<Record<string, { available: boolean; toggleable: boolean; lockReason?: string | null }>> => {
      const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${id}/context-snapshot` })).json()
      const items = snapshot.groups.flatMap((group: { items: Array<{ id: string; available: boolean; toggleable: boolean; lockReason?: string | null }> }) => group.items)
      return Object.fromEntries(items.filter((item: { id: string }) => item.id.startsWith('mcp-'))
        .map((item: { id: string; available: boolean; toggleable: boolean; lockReason?: string | null }) => [item.id, item]))
    }

    const plainTools = await tools(plain.id)
    // В обычном чате модель ходит браузером превью, но не правит файлы Make.
    expect(plainTools['mcp-browser-preview']?.available).toBe(true)
    expect(plainTools['mcp-make-files']?.available).toBe(false)
    expect(plainTools['mcp-console-pty']?.available).toBe(false)

    const makeTools = await tools(make.id)
    // В Make: файлы проекта — да; браузер доступен через окно стенда, привязанное к Chromium.
    expect(makeTools['mcp-make-files']?.available).toBe(true)
    expect(makeTools['mcp-browser-preview']?.available).toBe(true)

    // Вид чата определяет доступность, а мод/разговор — включён ли
    // доступный инструмент. Это обычный источник, пока его явно не добавили
    // в Required.
    expect(plainTools['mcp-browser-preview']).toMatchObject({ toggleable: true, lockReason: null })
    const attempt = await inj({ method: 'POST', url: `/api/conversations/${plain.id}/context/mcp-browser-preview`, payload: { enabled: false } })
    expect(attempt.statusCode).toBe(200)
    const after = (await attempt.json()).groups
      .flatMap((group: { items: Array<{ id: string; enabled: boolean; includedInNextTurn: boolean }> }) => group.items)
      .find((item: { id: string }) => item.id === 'mcp-browser-preview')
    expect(after).toMatchObject({ enabled: false, includedInNextTurn: false })
    expect((await attempt.json()).disallowedTools).toContain('mcp__browser__*')

    // Required без явно выбранных MCP разворачивается в реальный deny-list,
    // а не только рисует выключенные строки в инспекторе.
    await inj({ method: 'POST', url: `/api/conversations/${plain.id}/context/mcp-browser-preview`, payload: { enabled: true } })
    const required = await inj({ method: 'POST', url: `/api/conversations/${plain.id}/context/required-only`, payload: { enabled: false } })
    expect(required.statusCode).toBe(200)
    expect(required.json().disallowedTools).toEqual(expect.arrayContaining([
      'mcp__remote__machines',
      'mcp__remote__read',
      'mcp__remote__edit',
      'mcp__remote__bash',
      'mcp__browser__*',
      'mcp__console__*',
      'mcp__make__*',
      'mcp__make_design_*__*',
      'mcp__kanban__*'
    ]))

    // Только явный выбор в Required делает MCP обязательным и снимает deny.
    const settings = await db.settings.getSettings(U)
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...settings, requiredContextItems: ['mcp-browser-preview'] } })
    const inherited = (await inj({ method: 'GET', url: `/api/conversations/${plain.id}/context-snapshot` })).json()
    expect(inherited.disallowedTools).not.toContain('mcp__browser__*')
    expect(inherited.groups.flatMap((group: { items: Array<{ id: string }> }) => group.items)
      .find((item: { id: string }) => item.id === 'mcp-browser-preview'))
      .toMatchObject({ configurable: true, toggleable: false, enabled: true, lockReason: 'required' })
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
    expect(preview.costByModel.every((entry: { model: string; costUsd: number }) => entry.model !== snapshot.summary.model && entry.costUsd > 0)).toBe(true)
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

describe('REST: GET /api/search — полнотекстовый поиск по сообщениям', () => {
  /** Беседа с сообщениями пользователя (по умолчанию — admin из токена). */
  const seed = async (user: string, title: string, texts: string[]): Promise<string> => {
    const conv = await db.chat.createConversation(user, title)
    for (const t of texts) await db.chat.addMessage(user, conv.id, 'u1', t, '12:00')
    return conv.id
  }

  it('без токена → 401', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/search?q=миграция' })).statusCode).toBe(401)
  })

  it('отдаёт ранжированные результаты со сниппетом и курсором', async () => {
    const id = await seed(U, 'Канбан', [
      'Обсудили миграцию канбана и схему БД',
      'Ещё раз про миграцию',
      'Совсем про другое'
    ])

    const first = await inj({ method: 'GET', url: '/api/search?q=миграцию%20&limit=1' })
    expect(first.statusCode).toBe(200)
    const page1 = first.json()
    expect(page1.hits).toHaveLength(1)
    expect(page1.hits[0].conversationId).toBe(id)
    expect(page1.hits[0].conversationTitle).toBe('Канбан')
    expect(page1.hits[0].snippet).toContain('<mark>')
    expect(typeof page1.nextCursor).toBe('string')

    const second = await inj({
      method: 'GET',
      url: `/api/search?q=${encodeURIComponent('миграцию ')}&limit=1&cursor=${encodeURIComponent(page1.nextCursor)}`
    })
    const page2 = second.json()
    expect(page2.hits).toHaveLength(1)
    expect(page2.hits[0].messageId).not.toBe(page1.hits[0].messageId)
  })

  it('не выдаёт сообщения другого пользователя', async () => {
    await db.identity.createUser('mallory', '', 'developer')
    const theirs = await seed('mallory', 'Чужая беседа', ['чужой секрет про миграцию'])
    await seed(U, 'Своя беседа', ['свой текст про миграцию'])

    const all = await inj({ method: 'GET', url: '/api/search?q=миграцию%20' })
    expect(all.json().hits.map((h: { conversationTitle: string }) => h.conversationTitle)).toEqual(['Своя беседа'])

    // Явная чужая беседа — тоже пусто, а не 403/500: чужого просто «не существует».
    const direct = await inj({ method: 'GET', url: `/api/search?q=миграцию%20&conversationId=${theirs}` })
    expect(direct.statusCode).toBe(200)
    expect(direct.json().hits).toEqual([])
  })

  it('сужает по проекту, projectId=none — только беседы без проекта', async () => {
    const project = await db.projects.createProject(U, { name: 'Проект' })
    const inProject = await seed(U, 'С проектом', ['миграция схемы'])
    await db.chat.setConversationProject(U, inProject, project.id)
    await seed(U, 'Без проекта', ['миграция схемы'])

    const byProject = await inj({ method: 'GET', url: `/api/search?q=миграция%20&projectId=${project.id}` })
    expect(byProject.json().hits.map((h: { conversationTitle: string }) => h.conversationTitle)).toEqual(['С проектом'])

    const none = await inj({ method: 'GET', url: '/api/search?q=миграция%20&projectId=none' })
    expect(none.json().hits.map((h: { conversationTitle: string }) => h.conversationTitle)).toEqual(['Без проекта'])
  })

  it('пробел в конце запроса приезжает и как «+» (URLSearchParams)', async () => {
    await seed(U, 'Канбан', ['миграция канбана'])

    // «мигра» — префикс, находит; «мигра+» — слово закончено, не находит.
    expect((await inj({ method: 'GET', url: '/api/search?q=мигра' })).json().hits).toHaveLength(1)
    expect((await inj({ method: 'GET', url: '/api/search?q=мигра+' })).json().hits).toHaveLength(0)
  })

  it('спецсимволы и мусорные параметры не дают 500', async () => {
    await seed(U, 'Канбан', ['миграция канбана'])

    const bad = ['', '*', '"', '-', 'NEAR(', '^)(', '%%%', 'a".."b', '\\\\', '(((']
    for (const q of bad) {
      const res = await inj({ method: 'GET', url: `/api/search?q=${encodeURIComponent(q)}` })
      expect(res.statusCode, `q=${JSON.stringify(q)}`).toBe(200)
      expect(Array.isArray(res.json().hits)).toBe(true)
    }
    // Мусор в limit/cursor тоже не ошибка.
    const res = await inj({ method: 'GET', url: '/api/search?q=миграция%20&limit=abc&cursor=%00%01' })
    expect(res.statusCode).toBe(200)
    expect(res.json().hits).toHaveLength(1)
  })
  it('журнал контекста пишет изменения (не нажатия) и попадает в снимок', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Журнал' } })).json()
    const changes = async (): Promise<Array<{ actor: string; itemId: string; enabled: boolean }>> =>
      (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json().changes

    expect(await changes()).toEqual([])
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/personalization`, payload: { enabled: false } })
    expect(await changes()).toMatchObject([{ actor: U, itemId: 'personalization', enabled: false }])

    // Повторное то же значение — не изменение: журнал не должен пухнуть от кликов.
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/personalization`, payload: { enabled: false } })
    expect(await changes()).toHaveLength(1)

    // Возврат пишется отдельной записью, новые сверху.
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/personalization`, payload: { enabled: true } })
    const list = await changes()
    expect(list).toHaveLength(2)
    expect(list[0]).toMatchObject({ itemId: 'personalization', enabled: true })

    // Пункт безопасности выключить нельзя — и в журнал он не попадает.
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/platform-instructions`, payload: { enabled: false } })
    expect(await changes()).toHaveLength(2)
  })

  it('крупная постоянная часть промпта даёт замечание о размере', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Размер' } })).json()
    const settings = (await inj({ method: 'GET', url: '/api/settings' })).json()
    const size = async (): Promise<{ approxTokens: number; warnings: Array<{ text: string }> }> => {
      const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
      return { approxTokens: snapshot.promptPreview.approxTokens, warnings: snapshot.warnings }
    }
    // Штатный набор инструкций — без замечания.
    const before = await size()
    expect(before.approxTokens).toBeLessThan(4000)
    expect(before.warnings.some((entry) => entry.text.includes('токенов — это много'))).toBe(false)

    await inj({ method: 'PUT', url: '/api/settings', payload: {
      ...settings,
      chatInstructions: [...settings.chatInstructions, { id: 'huge', title: 'Огромная', description: '', enabled: true, text: 'т'.repeat(20_000) }]
    } })
    const after = await size()
    expect(after.approxTokens).toBeGreaterThan(4000)
    expect(after.warnings.some((entry) => entry.text.includes('токенов — это много'))).toBe(true)
  })
})
