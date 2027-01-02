// Инструменты БЗ для модели: доступ по секрету, форма выдачи и — главное —
// телеметрия. `deliveredChars` обязан совпадать с длиной текста, который реально
// ушёл модели: это единственное честное число в панели «Использование БЗ».

import type { MakeCore } from '@voicechat/make-contracts'
import { registerInternalRoutes } from '../routes/internal.js'
import { ReleaseBridge } from './releaseMcp.js'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import type { KbDocument, KbSearchResult } from '@voicechat/shared'
import { VoiceChatDb } from '../db/database.js'
import { createKbUsageTracker } from './usage.js'
import { KB_GAPS_FENCE, KB_GAP_RULE } from '@voicechat/shared'
import { registerKbMcp, kbToolBroker, sectionOf, kbToolHint, kbRunDirective, KB_DOCUMENT_CHAR_CAP, KB_MCP_PATH } from './kbMcp.js'
import type { KnowledgeBaseService } from './types.js'

const SECRET = 'test-secret'
const TURN = 'turn-token'
const U = 'admin'

const MCP_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }

const doc: KbDocument = {
  id: 'protocol',
  title: 'Протокол',
  kind: 'protocol',
  scope: 'usage',
  tags: [],
  packages: [],
  freshness: 'current',
  sourcePath: 'docs/kb/protocol.md',
  updated: '2026-07-27',
  body: '# Протокол\n\nВступление.\n\n## WebSocket\n\nКадры JSON.\n\n### Аудио\n\nБинарные кадры.\n\n## REST\n\nЗапрос-ответ.\n',
  symbols: [],
  protocols: [],
  areas: [],
  related: [],
  headings: [
    { title: 'Протокол', anchor: 'protokol', level: 1 },
    { title: 'WebSocket', anchor: 'websocket', level: 2 },
    { title: 'Аудио', anchor: 'audio', level: 3 },
    { title: 'REST', anchor: 'rest', level: 2 }
  ]
}

const hit: KbSearchResult = {
  documentId: 'protocol', chunkId: 'protocol#websocket', title: 'Протокол', heading: 'WebSocket',
  excerpt: 'Кадры JSON.', score: 12, matchTypes: ['symbol'], explanation: 'Точное совпадение символа',
  freshness: 'current', sourcePath: 'docs/kb/protocol.md', anchor: 'websocket', symbols: [], relatedFiles: []
}

function stubKb(over: Partial<KnowledgeBaseService> = {}): KnowledgeBaseService {
  return {
    status: async () => ({ available: true, mode: 'source', searchMode: 'lexical', version: 'v', createdAt: 'now', documents: 1, chunks: 3, staleDocuments: 0 }),
    topics: async () => [{ id: 'protocol', title: 'Протокол', kind: 'protocol', scope: 'usage', tags: [], packages: [], freshness: 'current', sourcePath: 'docs/kb/protocol.md' }],
    document: async (id) => (id === 'protocol' ? doc : null),
    search: async () => [hit],
    context: async () => ({ query: '', confidence: 'low', autoInjectAllowed: false, sections: [], relatedFiles: [], relatedDocuments: [], staleWarnings: [], estimatedTokens: 0 }),
    ...over
  }
}

describe('kbMcp — инструменты базы знаний', () => {
  let app: FastifyInstance
  let db: VoiceChatDb
  let convId: string
  const triggerDeploy = vi.fn<() => Promise<{ status: 'accepted' | 'running'; message: string }>>()

  async function makeApp(kb: KnowledgeBaseService = stubKb(), deployTrigger: { trigger: typeof triggerDeploy } | undefined = { trigger: triggerDeploy }, releaseBridge?: ReleaseBridge): Promise<void> {
    app = Fastify({ logger: false })
    registerKbMcp(app, { kb, secret: SECRET, usage: createKbUsageTracker({ db }), db, deployTrigger, releaseBridge })
    if (releaseBridge) registerInternalRoutes(app, {
      token: 'test-internal', makeCore: {} as MakeCore, releaseBridge,
      authenticate: async () => ({ ok: false, status: 401, error: 'unauthorized' })
    })
    await app.ready()
  }

  async function rpc(body: unknown, query = `?k=${SECRET}&turn=${TURN}`): Promise<{ statusCode: number; json: () => unknown }> {
    const res = await app.inject({ method: 'POST', url: `${KB_MCP_PATH}${query}`, headers: MCP_HEADERS, payload: body as object })
    return { statusCode: res.statusCode, json: () => res.json() }
  }

  async function call(name: string, args: Record<string, unknown> = {}, query?: string): Promise<{ text: string; isError?: boolean }> {
    const res = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, query)
    const body = res.json() as { result: { content: Array<{ text: string }>; isError?: boolean } }
    return { text: body.result.content.map((c) => c.text).join('\n'), isError: body.result.isError }
  }

  beforeEach(async () => {
    let id = 0
    let clock = 1_000
    db = new VoiceChatDb(':memory:', { newId: () => `id-${++id}`, now: () => (clock += 10) })
    await db.identity.createUser(U, '', 'admin')
    triggerDeploy.mockReset()
    triggerDeploy.mockResolvedValue({ status: 'accepted', message: 'deployment started' })
    convId = (await db.chat.createConversation(U, 'Чат')).id
    kbToolBroker.register(TURN, { userId: U, conversationId: convId, projectId: null, turnId: 't1' })
  })
  afterEach(async () => {
    kbToolBroker.unregister(TURN)
    await app.close()
    db.close()
  })

  it('неверный секрет k → 403', async () => {
    await makeApp()
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize' }, `?k=wrong&turn=${TURN}`)).statusCode).toBe(403)
  })

  it('tools/list показывает search, document и topics', async () => {
    await makeApp()
    const list = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const body = list.json() as { result: { tools: Array<{ name: string }> } }
    expect(body.result.tools.map((t) => t.name).sort()).toEqual(['deploy_prod', 'document', 'machines', 'projects', 'release_create', 'release_deploy', 'release_status', 'runtime_context', 'search', 'topics', 'usage', 'user_settings', 'variables_list'])
  })

  it('offers page_check only while the turn has a checker', async () => {
    const check = vi.fn(async (input: { task?: string; id?: string }) => input.id
      ? { status: 'error', text: 'no such check' } : { status: 'done', text: '1 — да' })
    kbToolBroker.register(TURN, { userId: U, conversationId: convId, projectId: null, turnId: 't1', pageCheck: () => check })
    await makeApp()
    const list = (await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).json() as { result: { tools: Array<{ name: string }> } }
    expect(list.result.tools.map(tool => tool.name)).toContain('page_check')
    const done = await call('page_check', { task: 'Проверь' })
    expect(done.isError).not.toBe(true)
    expect(JSON.parse(done.text)).toEqual({ status: 'done', text: '1 — да' })
    expect((await call('page_check', { id: 'x' })).isError).toBe(true)
  })

  it('lists projects briefly and gives one of them in full by id', async () => {
    const { id } = await db.projects.createProject(U, { name: 'Alpha' })
    await makeApp()
    const list = JSON.parse((await call('projects', {})).text) as Array<Record<string, unknown>>
    expect(Object.keys(list.find(item => item.id === id)!).sort()).toEqual(['gitUrl', 'id', 'machines', 'members', 'name'].filter(key => key in list.find(item => item.id === id)!))
    expect(JSON.parse((await call('projects', { projectId: id })).text)).toMatchObject({ id, name: 'Alpha', members: expect.any(Array) })
    expect((await call('projects', { projectId: 'missing' })).isError).toBe(true)
  })

  it('gives a read-only stage neither releases nor stages of its own', async () => {
    const run = async () => ({ status: 'done', text: 'ok' })
    kbToolBroker.register(TURN, { userId: U, conversationId: convId, projectId: null, turnId: 't1', pageCheck: () => run, research: () => run })
    await makeApp()
    const names = async (query?: string) => ((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, query)).json() as { result: { tools: Array<{ name: string }> } }).result.tools.map(tool => tool.name)
    expect(await names()).toEqual(expect.arrayContaining(['research', 'page_check', 'deploy_prod']))
    const stage = await names(`?k=${SECRET}&turn=${TURN}&ro=1`)
    expect(stage).toEqual(expect.arrayContaining(['search', 'document', 'topics', 'usage']))
    for (const name of ['deploy_prod', 'release_create', 'release_deploy', 'research', 'page_check']) expect(stage).not.toContain(name)
  })

  it('отклоняет отдельный KB-инструмент, выключенный конфигурацией разговора', async () => {
    kbToolBroker.register(TURN, {
      userId: U,
      conversationId: convId,
      projectId: null,
      turnId: 't1',
      disabledTools: ['topics']
    })
    await makeApp()

    const disabled = await call('topics')
    expect(disabled.isError).toBe(true)
    expect(disabled.text).toContain('kb:topics отключён конфигурацией')

    const enabled = await call('search', { query: 'WebSocket' })
    expect(enabled.isError).not.toBe(true)
    expect(enabled.text).toContain('protocol#websocket')
  })

  it('release_create binds main and the project to the turn, consumes a single grant and hides logs', async () => {
    const { id: projectId } = await db.projects.createProject(U, { name: 'Release' })
    kbToolBroker.register(TURN, { userId: U, conversationId: convId, projectId, turnId: 't1' })
    const path = '/api/projects/' + projectId + '/releases/branches'
    const send = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(url).toBe('http://kanban' + path)
      expect(JSON.parse(String(init?.body))).toEqual({ branch: 'release/1.2.3', baseBranch: 'main', agentId: 'pc' })
      const req = { method: 'POST', url: path, headers: init!.headers as Record<string,string> }
      const redeem = (service: string) => app.inject({
        method: 'POST', url: '/internal/whoami', headers: { authorization: 'Bearer ' + service }, payload: req
      })
      expect((await redeem('wrong')).statusCode).toBe(401)
      expect((await redeem('test-internal')).json()).toMatchObject({ ok: true, user: { name: U } })
      expect((await redeem('test-internal')).json()).toMatchObject({ ok: false })
      return Response.json({ id: 'r1', projectId, version: '1.2.3', branch: 'release/1.2.3', sha: '', status: 'preparing', steps: ['secret'] }, { status: 202 })
    })
    const bridge = new ReleaseBridge(db, 'http://kanban', send)
    await makeApp(stubKb(), undefined, bridge)
    const result = await call('release_create', { version: '1.2.3', agentId: 'pc' })
    expect(JSON.parse(result.text)).toMatchObject({ id: 'r1', status: 'preparing' })
    expect(result.text).not.toContain('secret')
    await db.identity.setUserBlocked(U, true)
    expect((await call('release_create', { version: '1.2.3' })).isError).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    expect(triggerDeploy).not.toHaveBeenCalled()
  })

  it('rejects a changed path and hides upstream diagnostics', async () => {
    const { id: projectId } = await db.projects.createProject(U, { name: 'Release' })
    kbToolBroker.register(TURN, { userId: U, conversationId: convId, projectId, turnId: 't1' })
    const bridge = new ReleaseBridge(db, 'http://kanban', async (_url, init): Promise<Response> => {
      const headers = init!.headers as Record<string, string>
      const url = '/api/projects/' + projectId + '/releases/deploy'
      expect(await bridge.whoami({ method: 'POST', url, headers })).toMatchObject({ ok: false })
      return new Response('private diagnostics', { status: 403 })
    })
    await makeApp(stubKb(), undefined, bridge)
    const result = await call('release_create', { version: '1.2.3' })
    expect(JSON.parse(result.text)).toEqual({ error: 'release_rejected', status: 403 })
  })

  it('release_deploy uses only a ready record and returns a distinct attempt ID', async () => {
    const { id: projectId } = await db.projects.createProject(U, { name: 'Release' })
    kbToolBroker.register(TURN, { userId: U, conversationId: convId, projectId, turnId: 't1' })
    const row = { id: 'r1', projectId, version: '1.2.3', branch: 'release/1.2.3', sha: 'a'.repeat(40),
      agentId: 'pc', status: 'ready' as const, attempt: 1, triggeredBy: U, previousReleaseId: null,
      createdAt: 1, releasedAt: null, checkoutPath: null, steps: [], deletedAt: null, archivedAt: null }
    vi.spyOn(db.releases, 'getProjectRelease').mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...row, status: 'checking' }).mockResolvedValue(row)
    const send = vi.fn(async () => Response.json({ ...row, id: 'deploy1', status: 'queued' }, { status: 202 }))
    await makeApp(stubKb(), undefined, new ReleaseBridge(db, 'http://kanban', send))
    for (const releaseId of ['foreign', 'r1']) expect((await call('release_deploy', { releaseId })).isError).toBe(true)
    expect(send).not.toHaveBeenCalled()
    expect(JSON.parse((await call('release_status', { releaseId: 'r1' })).text).status).toBe('ready')
    expect(JSON.parse((await call('release_deploy', { releaseId: 'r1' })).text).id).toBe('deploy1')
    expect(send).toHaveBeenCalledWith('http://kanban/api/projects/' + projectId + '/releases/deploy',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ branch: row.branch, agentId: 'pc' }) }))
    expect(triggerDeploy).not.toHaveBeenCalled()
  })

  it.each(['released', 'failed'] as const)('retries a %s deployment via the same preparation after a settings rejection', async status => {
    const { id: projectId } = await db.projects.createProject(U, { name: 'Release' })
    kbToolBroker.register(TURN, { userId: U, conversationId: convId, projectId, turnId: 't1' })
    const ready = { id: 'ready', projectId, version: '1.2.3', branch: 'release/1.2.3', sha: 'a'.repeat(40),
      agentId: 'ci', status: 'ready' as const, attempt: 1, triggeredBy: U, previousReleaseId: null,
      createdAt: 1, releasedAt: null, checkoutPath: null, steps: [], deletedAt: null, archivedAt: null }
    const previous = { ...ready, id: 'old', agentId: 'old-prod', status, previousReleaseId: ready.id }
    vi.spyOn(db.releases, 'getProjectRelease').mockImplementation(async (_, __, id) =>
      id === previous.id ? previous : id === ready.id ? ready : null)
    const send = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: 'Production missing', logs: ['private'] }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ ok: false, checks: {
        marker: { ok: true, message: 'private' },
        write: { ok: false, message: 'Permission denied token=private\nprivate output' }
      } }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ ...previous, id: 'new', status: 'queued' }, { status: 202 }))
    await makeApp(stubKb(), undefined, new ReleaseBridge(db, 'http://kanban', send))
    const retry = () => call('release_deploy', { releaseId: previous.id })
    for (const reason of ['Production missing', 'Permission denied token=<hidden>']) {
      const result = await retry()
      expect(result.isError).toBe(true)
      expect(JSON.parse(result.text)).toEqual({ error: 'release_rejected', status: 400, reason })
    }
    expect(JSON.parse((await retry()).text)).toMatchObject({ id: 'new', status: 'queued' })
    for (const [url, init] of send.mock.calls) {
      expect(url).toBe('http://kanban/api/projects/' + projectId + '/releases/deploy')
      expect(JSON.parse(init.body)).toEqual({ branch: ready.branch, agentId: 'ci' })
    }
    ready.sha = 'b'.repeat(40)
    expect(JSON.parse((await retry()).text).error).toBe('release_not_ready')
    await db.identity.setUserBlocked(U, true)
    expect(JSON.parse((await retry()).text).error).toBe('forbidden')
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('fails closed outside the project, without ownership and on invalid versions', async () => {
    const send = vi.fn()
    await makeApp(stubKb(), undefined, new ReleaseBridge(db, 'http://kanban', send))
    expect((await call('release_create', { version: '1.2.3' })).isError).toBe(true)
    kbToolBroker.register(TURN, { userId: U, conversationId: convId, projectId: 'other', turnId: 't1' })
    expect((await call('release_create', { version: '1.2.3' })).isError).toBe(true)
    expect((await call('release_create', { version: '../main' })).isError).toBe(true)
    expect(send).not.toHaveBeenCalled()
  })

  it('redirects deploy_prod without looking up a release or triggering either deployment', async () => {
    const { id: projectId } = await db.projects.createProject(U, { name: 'Release' })
    kbToolBroker.register(TURN, { userId: U, conversationId: convId, projectId, turnId: 't1' })
    const send = vi.fn()
    await makeApp(stubKb(), undefined, new ReleaseBridge(db, 'http://kanban', send))
    const result = await call('deploy_prod')
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.text)).toMatchObject({
      error: { code: 'release_deploy_required', message: expect.stringContaining('release_deploy') }
    })
    expect(triggerDeploy).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it.each(['no project', 'not owner', 'password change'])('keeps the admin fallback with a bridge but %s', async reason => {
    const { id } = await db.projects.createProject(U, { name: 'Release' })
    const projectId = reason === 'no project' ? null : reason === 'not owner' ? 'other' : id
    kbToolBroker.register(TURN, { userId: U, conversationId: convId, projectId, turnId: 't1' })
    if (reason === 'password change') {
      const user = await db.identity.getUser(U)
      vi.spyOn(db.identity, 'getUser').mockResolvedValue({ ...user!, mustChangePassword: true })
    }
    await makeApp(stubKb(), undefined, new ReleaseBridge(db, 'http://kanban', vi.fn()))
    expect((await call('release_deploy', { releaseId: 'r1' })).isError).toBe(true)
    expect(JSON.parse((await call('deploy_prod')).text)).toMatchObject({ status: 'accepted' })
    expect(triggerDeploy).toHaveBeenCalledOnce()
  })

  it('deploy_prod запускает host-side DeployTrigger для актуального admin и возвращает accepted', async () => {
    await makeApp()
    const result = await call('deploy_prod')
    expect(JSON.parse(result.text)).toEqual({ status: 'accepted', message: 'deployment started' })
    expect(result.isError).not.toBe(true)
    expect(triggerDeploy).toHaveBeenCalledOnce()
  })

  it('deploy_prod отказывает обычному пользователю без запуска', async () => {
    await db.identity.createUser('user', '', 'developer')
    kbToolBroker.register(TURN, { userId: 'user', conversationId: convId, projectId: null, turnId: 't1' })
    await makeApp()
    const result = await call('deploy_prod')
    expect(JSON.parse(result.text)).toMatchObject({ error: { code: 'forbidden' } })
    expect(result.isError).toBe(true)
    expect(triggerDeploy).not.toHaveBeenCalled()
  })

  it('deploy_prod перечитывает блокировку admin и отказывает без запуска', async () => {
    await db.identity.setUserBlocked(U, true)
    await makeApp()
    const result = await call('deploy_prod')
    expect(JSON.parse(result.text)).toMatchObject({ error: { code: 'forbidden' } })
    expect(result.isError).toBe(true)
    expect(triggerDeploy).not.toHaveBeenCalled()
  })

  it('deploy_prod возвращает running как штатный результат', async () => {
    triggerDeploy.mockResolvedValueOnce({ status: 'running', message: 'deployment already running' })
    await makeApp()
    const result = await call('deploy_prod')
    expect(JSON.parse(result.text)).toEqual({ status: 'running', message: 'deployment already running' })
    expect(result.isError).not.toBe(true)
  })

  it('deploy_prod возвращает структурированную ошибку недоступного host API', async () => {
    triggerDeploy.mockRejectedValueOnce(new Error('socket unavailable'))
    await makeApp()
    const result = await call('deploy_prod')
    expect(JSON.parse(result.text)).toEqual({
      error: { code: 'deploy_unavailable', message: 'Host-side deploy API недоступен.', detail: 'socket unavailable' }
    })
    expect(result.isError).toBe(true)
  })

  it('search пишет обращение с deliveredChars === длине отданного текста', async () => {
    await makeApp()
    const { text } = await call('search', { query: 'websocket' })
    const report = (await db.kb.kbUsageReport(U, convId))!
    expect(report.recent).toHaveLength(1)
    expect(report.recent[0]).toMatchObject({ source: 'tool_search', status: 'delivered', chars: text.length, turnId: 't1' })
    expect(report.recent[0].sections[0]).toMatchObject({ documentId: 'protocol', anchor: 'websocket' })
  })

  it('passes the module filter to search and resolves module-qualified document IDs', async () => {
    const search = vi.fn(async () => [])
    const document = vi.fn(async () => ({ ...doc, id: 'make:protocol.md', module: 'make' }))
    await makeApp(stubKb({ search, document }))
    await call('search', { query: 'websocket', module: 'make' })
    expect(search).toHaveBeenCalledWith(expect.objectContaining({ module: 'make' }), expect.any(Object))
    expect((await call('document', { documentId: 'protocol.md', module: 'make' })).isError).not.toBe(true)
    expect(document).toHaveBeenCalledWith('make:protocol.md', expect.any(Object))
    expect((await call('document', { documentId: 'make:protocol.md', module: 'core' })).isError).toBe(true)
  })

  it('document отдаёт раздел и пишет его точную длину', async () => {
    await makeApp()
    const { text } = await call('document', { documentId: 'protocol', anchor: 'websocket' })
    expect(text).toContain('Кадры JSON.')
    expect(text).toContain('Бинарные кадры.') // вложенный ### входит в раздел
    expect(text).not.toContain('Запрос-ответ.') // следующий ## — уже другой раздел
    const q = (await db.kb.kbUsageReport(U, convId))!.recent[0]
    expect(q).toMatchObject({ source: 'tool_document', chars: text.length })
    expect(q.estimatedTokens).toBe(Math.ceil(text.length / 4))
  })

  it('раздел длиннее капа обрезается с пометкой', async () => {
    const long = { ...doc, body: `# Протокол\n\n## WebSocket\n\n${'я'.repeat(KB_DOCUMENT_CHAR_CAP + 500)}\n` }
    await makeApp(stubKb({ document: async () => long }))
    const { text } = await call('document', { documentId: 'protocol', anchor: 'websocket' })
    expect(text).toContain('раздел обрезан')
    expect(text.length).toBeLessThan(KB_DOCUMENT_CHAR_CAP + 300)
  })

  it('document дочитывает длинный раздел по offset из предыдущего ответа', async () => {
    const long = { ...doc, body: `# Протокол\n\n## WebSocket\n\n${'я'.repeat(KB_DOCUMENT_CHAR_CAP)}ХВОСТ\n` }
    await makeApp(stubKb({ document: async () => long }))
    const first = await call('document', { documentId: 'protocol', anchor: 'websocket' })
    expect(first.text).toContain(`offset ${KB_DOCUMENT_CHAR_CAP}`)
    const second = await call('document', {
      documentId: 'protocol',
      anchor: 'websocket',
      offset: KB_DOCUMENT_CHAR_CAP
    })
    expect(second.text).toContain('ХВОСТ')
    expect(second.text).not.toContain('раздел обрезан')
  })

  it('неизвестный раздел → isError и обращение со статусом empty', async () => {
    await makeApp()
    const { isError } = await call('document', { documentId: 'protocol', anchor: 'нет-такого' })
    expect(isError).toBe(true)
    expect((await db.kb.kbUsageReport(U, convId))!.recent[0].status).toBe('empty')
  })

  it('topics отдаёт оглавление и считается отдельным источником', async () => {
    await makeApp()
    expect((await call('topics')).text).toContain('- без модуля: 1')
    const { text } = await call('topics', { module: 'без модуля' })
    expect(text).toContain('protocol · Протокол')
    expect((await db.kb.kbUsageReport(U, convId))!.recent[0]).toMatchObject({ source: 'tool_topics', chars: text.length })
  })

  it('просроченный ?turn= → isError без записи обращения', async () => {
    await makeApp()
    const { isError, text } = await call('search', { query: 'x' }, `?k=${SECRET}&turn=устаревший`)
    expect(isError).toBe(true)
    expect(text).toContain('Контекст хода недоступен')
    expect((await db.kb.kbUsageReport(U, convId))!.totals.queries).toBe(0)
  })

  it('после ответа не остаётся отложенных исключений (тело читает транспорт, не Fastify)', async () => {
    // Если тело запроса вычитает Fastify, hono/node-server внутри MCP-SDK через
    // 500 мс «дренирует» соединение и дёргает socket.destroySoon() — на сокете
    // от app.inject такого метода нет, и таймер валит весь прогон необработанным
    // исключением уже после того, как все тесты позеленели (см. тот же тест в
    // remoteBashMcp.test.ts — там эта грабля была вычищена раньше).
    await makeApp()
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).statusCode).toBe(200)

    const caught: Error[] = []
    const onUncaught = (err: Error): void => { caught.push(err) }
    process.on('uncaughtException', onUncaught)
    try {
      await new Promise((r) => setTimeout(r, 800))
    } finally {
      process.off('uncaughtException', onUncaught)
    }
    expect(caught.map((e) => e.message)).toEqual([])
  })

  it('падение поиска в БЗ → isError и обращение со статусом error', async () => {
    await makeApp(stubKb({ search: async () => { throw new Error('индекс сломан') } }))
    const { isError } = await call('search', { query: 'x' })
    expect(isError).toBe(true)
    expect((await db.kb.kbUsageReport(U, convId))!.recent[0]).toMatchObject({ status: 'error', error: 'индекс сломан' })
  })
})

describe('sectionOf', () => {
  it('без anchor отдаёт документ целиком', () => {
    const slice = sectionOf(doc)
    expect(slice?.text).toContain('Вступление.')
    expect(slice?.text).toContain('Запрос-ответ.')
    expect(slice?.truncated).toBe(false)
  })

  it('режет по заголовку того же уровня и включает вложенные', () => {
    const slice = sectionOf(doc, 'websocket')
    expect(slice?.heading).toBe('WebSocket')
    expect(slice?.text).toContain('Аудио')
    expect(slice?.text).not.toContain('REST')
  })

  it('неизвестный anchor → null', () => {
    expect(sectionOf(doc, 'нет')).toBeNull()
  })

  it('кап обрезает текст и отдаёт offset продолжения', () => {
    const long = { ...doc, body: '# T\n\n## A\n\n' + '0123456789abcdefghij' }
    const first = sectionOf(long, 'a', 10)
    expect(first).toMatchObject({ truncated: true, offset: 0, nextOffset: 10 })
    expect(first?.text).toContain('offset 10')
    const second = sectionOf(long, 'a', 10, first?.nextOffset)
    expect(second).toMatchObject({ truncated: false, offset: 10 })
    expect(second?.text).toBe('abcdefghij')
  })

  it('использует уникальные anchors и не считает fenced code разделом', () => {
    const repeated = {
      ...doc,
      body: '# T\n\n```md\n## Fake\n```\n\n## Same\n\none\n\n## Same\n\ntwo'
    }
    expect(sectionOf(repeated, 'fake')).toBeNull()
    expect(sectionOf(repeated, 'same')?.text).toBe('one')
    expect(sectionOf(repeated, 'same-2')?.text).toBe('two')
  })
})

describe('kbToolHint', () => {
  it('оба варианта требуют искать в БЗ до чтения кода', () => {
    for (const mode of ['auto', 'manual'] as const) {
      expect(kbToolHint(mode)).toContain('mcp__kb__search')
      expect(kbToolHint(mode)).toContain('в первую очередь')
    }
  })

  it('manual объясняет, что инструмент — единственный путь к базе', () => {
    expect(kbToolHint('manual')).toContain('единственный путь')
    expect(kbToolHint('auto')).toContain('добавлен автоматически')
  })
})

describe('kbRunDirective', () => {
  it('оба режима начинают с базы знаний и требуют закрыть её пробелы', () => {
    for (const mode of ['auto', 'manual'] as const) {
      const directive = kbRunDirective(mode)
      expect(directive).toContain('Начни работу с базы знаний проекта, а не с кода')
      expect(directive).toContain(KB_GAP_RULE)
      // В ране пишет не модель, а шаг воркфлоу — поэтому нужен формат блока.
      expect(directive).toContain('```' + KB_GAPS_FENCE)
      expect(directive).toContain('Актуализировать базу знаний')
    }
  })
})
