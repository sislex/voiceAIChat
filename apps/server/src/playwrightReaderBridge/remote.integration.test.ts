import { loadWebReaderConfig } from '@sislexa/web-reader/config'
// Реальные HTTP-границы: ядро, приложение Playwright Reader и, в одном из режимов, Web Reader.
// Фейком остаётся только Chromium: проверяем именно доставку, авторизацию и сохранность результатов.
import { deferredCoreFetch } from '../test/deferredCoreFetch.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildPlaywrightReaderServer } from '@sislexa/playwright-reader/standalone'
import type { BrowserRunnerClient } from '@sislexa/playwright-reader/browser-runner/client'
import { INTERNAL_PLAYWRIGHT_READER_CORE_PATH, INTERNAL_PLAYWRIGHT_READER_SERVICE_PATH } from '@voicechat/browser-contracts/playwrightReader'
import { AgentRegistry } from '../agents/registry.js'
import { loadConfig } from '../config.js'
import { VoiceChatDb } from '../db/database.js'
import { buildServer } from '../server.js'
import { signToken } from "@sislexa/identity/server/users/accounts"
import { createPreviewTurnTokens } from '@voicechat/web-reader-contracts'
import { buildReaderServer } from '@sislexa/web-reader/standalone'

const SECRET = 'session-secret'
const INTERNAL = 'internal-token'
const MCP = 'mcp-secret'
const auth = { authorization: `Bearer ${signToken({ name: 'ann', role: 'developer' }, SECRET)}` }
const json = { 'content-type': 'application/json' }

describe.each([
  { playwrightMode: 'remote', webMode: 'embedded' },
  { playwrightMode: 'remote', webMode: 'remote' },
  { playwrightMode: 'embedded', webMode: 'remote' }
] as const)('Playwright $playwrightMode, Web Reader $webMode', ({ playwrightMode, webMode }) => {
  let dataDir: string
  let db: VoiceChatDb
  let core: FastifyInstance
  let playwright: FastifyInstance | undefined
  let webReader: FastifyInstance | undefined
  let coreUrl: string
  let readerUrl: string
  let browserUrl: string
  let conversationId: string
  let foreignId: string
  let ordinaryId: string
  const agentRegistry = new AgentRegistry()
  const runner: BrowserRunnerClient = {
    start: vi.fn(async (input) => ({ id: input.sessionId, conversationId: input.conversationKey, incarnation: 'inc', state: 'ready' as const, activeTabId: 'tab', tabs: [], viewport: { width: 1280, height: 800, deviceScaleFactor: 1 }, currentUrl: 'https://example.com', title: 'Chromium' })),
    command: vi.fn(async () => ({ ok: true, text: 'Текст страницы из отдельного приложения' })),
    screenshot: vi.fn(async () => ({ buffer: Buffer.from('png-bytes'), mimeType: 'image/png' })),
    stop: vi.fn(async () => true)
  }

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'vc-playwright-app-'))
    db = new VoiceChatDb(':memory:')
    await db.ready
    await db.identity.createUser('ann', 'password-1', 'developer')
    await db.identity.createUser('bob', 'password-2', 'developer')
    conversationId = (await db.chat.createConversation('ann', 'Reader', 'playwright-reader')).id
    foreignId = (await db.chat.createConversation('bob', 'Чужой', 'playwright-reader')).id
    ordinaryId = (await db.chat.createConversation('ann', 'Чат')).id
    if (playwrightMode === 'remote') {
      playwright = (await buildPlaywrightReaderServer({
        fetchImpl: deferredCoreFetch(() => coreUrl),
        config: { host: '127.0.0.1', port: 0, coreUrl: 'http://core.test', internalToken: INTERNAL, runnerFacingBase: 'http://core.test', version: 'test' }, runner
      })).app
      browserUrl = await playwright.listen({ host: '127.0.0.1', port: 0 })
    }
    if (webMode === 'remote') {
      webReader = (await buildReaderServer({
        fetchImpl: deferredCoreFetch(() => coreUrl),
        config: loadWebReaderConfig({ PORT: '0', VC_CORE_URL: 'http://core.test', VC_INTERNAL_TOKEN: INTERNAL, VC_MCP_SECRET: MCP,
          VC_PLAYWRIGHT_READER_URL: playwrightMode === 'remote' ? browserUrl : 'http://core.test' })
      })).app
      readerUrl = await webReader.listen({ host: '127.0.0.1', port: 0 })
    }
    core = await buildServer({
      config: loadConfig({ PORT: '0', VC_DATA_DIR: dataDir, VC_MODELS_DIR: join(dataDir, 'models'), VC_PIPER_VOICES_DIR: join(dataDir, 'voices'),
        VC_PLAYWRIGHT_READER_MODE: playwrightMode, VC_PLAYWRIGHT_READER_URL: browserUrl,
        VC_BROWSER_WINDOW_RUNNER_VERSION: '1.0.0', VC_BROWSER_WINDOW_RUNNER_ARCHIVE_URL: 'https://example.test/runner.tgz',
        VC_READER_MODE: webMode, VC_READER_URL: readerUrl, VC_INTERNAL_TOKEN: INTERNAL, VC_MCP_SECRET: MCP }),
      db, sessionSecret: SECRET, browserRunner: runner, agentRegistry
    })
    coreUrl = await core.listen({ host: '127.0.0.1', port: 0 })
    if (playwrightMode === 'embedded') browserUrl = coreUrl
    if (webMode === 'embedded') readerUrl = coreUrl
  }, 60_000)

  afterAll(async () => {
    await webReader?.close()
    await playwright?.close()
    await core?.close()
    await db?.close()
    if (dataDir) rmSync(dataDir, { recursive: true, force: true })
  })

  async function post(base: string, path: string, body: unknown, headers: Record<string, string> = auth): Promise<Response> {
    return fetch(`${base}${path}`, { method: 'POST', headers: { ...json, ...headers }, body: JSON.stringify(body) })
  }

  it('пользовательский REST работает напрямую и через ядро, изоляция разговоров сохраняется', async () => {
    for (const base of new Set([coreUrl, browserUrl])) {
      const path = `/api/browser/${conversationId}/start`
      expect((await post(base, path, {})).status).toBe(200)
      expect((await post(base, path, {}, {})).status).toBe(401)
      expect((await post(base, `/api/browser/${foreignId}/start`, {})).status).toBe(404)
      expect((await post(base, `/api/browser/${ordinaryId}/start`, {})).status).toBe(403)
      const shot = await post(base, `/api/browser/${conversationId}/screenshot`, { incarnation: 'inc' })
      expect(shot.status).toBe(200)
      expect(await shot.json()).toEqual({ dataUrl: `data:image/png;base64,${Buffer.from('png-bytes').toString('base64')}` })
      // DELETE без тела не должен ломаться на JSON-парсере прокси.
      const stop = await fetch(`${base}/api/browser/${conversationId}`, { method: 'DELETE', headers: { ...auth, ...json } })
      expect(stop.status).toBe(200)
      expect(await stop.json()).toEqual({ stopped: true })
    }
    expect(runner.start).toHaveBeenCalledWith(expect.objectContaining({ sessionId: conversationId, userKey: 'ann', conversationKey: conversationId, profileMode: 'persistent' }))
  })

  it('prepares an owned desktop once, reports 202 and opens automatically after ready', async () => {
    const machine = await db.machines.createAgent('ann', 'Window Mac')
    agentRegistry.register(machine.id, 'Window Mac', { send() {}, close() {} }, undefined, '0.26.0')
    const platform = vi.spyOn(agentRegistry, 'platformOf').mockReturnValue('darwin')
    const telemetry = vi.spyOn(agentRegistry, 'telemetryOf').mockReturnValue({ os: { homePath: '/Users/ann' } } as never)
    let ready = false
    const fs = vi.spyOn(agentRegistry, 'fsRead').mockImplementation(async (_id, path) => {
      const record = !ready ? { port: 32793, token: 'dev-stand' }
        : path.endsWith('.installed.json') ? { version: '1.0.0' }
        : { port: 23456, token: 'secret', version: '1.0.0', installationPath: '/Users/ann/.sislexa/browser-runner/1.0.0' }
      return { root: '/', cwd: '', dataBase64: Buffer.from(JSON.stringify(record)).toString('base64') }
    })
    const http = vi.spyOn(agentRegistry, 'http').mockResolvedValue({
      status: 200, headers: {}, bodyBase64: Buffer.from('{"windows":true}').toString('base64'),
    })
    let finish!: (value: { state: 'ready' }) => void
    const ensure = vi.spyOn(agentRegistry, 'ensureBrowserWindow').mockImplementation(() => new Promise(resolve => { finish = resolve }))
    try {
      const starts = vi.mocked(runner.start).mock.calls.length
      const response = await post(coreUrl, `/api/browser/${conversationId}/start`, { window: { url: 'https://example.test', machineId: machine.id } })
      expect(response.status).toBe(202)
      expect(await response.json()).toMatchObject({ status: 'preparing', machineId: machine.id, machineName: 'Window Mac' })
      expect(ensure).toHaveBeenCalledOnce()
      const status = () => fetch(`${coreUrl}/api/browser/window-status?machineId=${machine.id}`, { headers: auth })
      expect(await (await status()).json()).toMatchObject({ status: 'preparing' })
      const foreign = { authorization: `Bearer ${signToken({ name: 'bob', role: 'developer' }, SECRET)}` }
      expect((await fetch(`${coreUrl}/api/browser/window-status?machineId=${machine.id}`, { headers: foreign })).status).toBe(404)
      expect(vi.mocked(runner.start).mock.calls.length).toBe(starts)
      ready = true
      finish({ state: 'ready' })
      await vi.waitFor(() => expect(runner.start).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: conversationId, window: { url: 'https://example.test' },
        upstream: expect.objectContaining({ baseUrl: expect.stringContaining('/internal/browser-window/' + machine.id) }),
      })))
      expect(await (await status()).json()).toMatchObject({ status: 'ready' })
      expect((await post(coreUrl, `/api/browser/${conversationId}/start`, { window: { url: 'https://example.test' } })).status).toBe(200)
      expect(ensure).toHaveBeenCalledOnce()
    } finally {
      platform.mockRestore(); telemetry.mockRestore(); fs.mockRestore(); http.mockRestore(); ensure.mockRestore()
      agentRegistry.unregister(machine.id)
    }
  })

  it('cookie ядра действует в приложении, а мутация требует CSRF при каждом вызове', async () => {
    const login = await post(coreUrl, '/api/session/login', { name: 'ann', password: 'password-1' }, {})
    expect(login.status).toBe(200)
    const cookies = login.headers.getSetCookie().map((c) => c.split(';')[0]!)
    const cookie = cookies.join('; ')
    const csrf = cookies.find((c) => c.startsWith('vc_csrf='))!.slice('vc_csrf='.length)
    const path = `/api/browser/${conversationId}/start`
    expect((await post(browserUrl, path, {}, { cookie, 'x-vc-csrf': csrf })).status).toBe(200)
    const denied = await post(browserUrl, path, {}, { cookie })
    expect(denied.status).toBe(403)
    expect(await denied.json()).toEqual({ error: 'csrf' })
  })

  it('внутренние порты требуют сервисный токен и отвергают неизвестные методы', async () => {
    for (const [base, path] of [[coreUrl, INTERNAL_PLAYWRIGHT_READER_CORE_PATH], [browserUrl, INTERNAL_PLAYWRIGHT_READER_SERVICE_PATH]]) {
      expect((await post(base!, path!, { method: 'execute', args: [] }, {})).status).toBe(401)
      expect((await post(base!, path!, { method: 'constructor', args: [] }, { authorization: `Bearer ${INTERNAL}` })).status).toBe(400)
    }
  })

  it('MCP передаёт модели текст и PNG из приложения, не теряя результат на RPC', async () => {
    const turn = createPreviewTurnTokens(MCP).issue({ userId: 'ann', conversationId })
    const call = async (name: string) => {
      const res = await post(coreUrl, `/mcp/preview?k=${MCP}&turn=${encodeURIComponent(turn)}`, {
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} }
      }, { accept: 'application/json, text/event-stream' })
      expect(res.status).toBe(200)
      return (await res.json()) as { result: { isError?: boolean; content: Array<{ type: string; text?: string; data?: string }> } }
    }
    const read = await call('read')
    expect(read.result.isError).not.toBe(true)
    expect(read.result.content[0]?.text).toContain('Текст страницы из отдельного приложения')
    expect(runner.command).toHaveBeenLastCalledWith(conversationId, expect.objectContaining({ actor: 'assistant', incarnation: 'inc' }))
    const tabs = await call('tabs')
    expect(tabs.result.isError).not.toBe(true)
    expect(runner.command).toHaveBeenLastCalledWith(conversationId, expect.objectContaining({ actor: 'assistant', incarnation: 'inc', command: { type: 'status' } }))
    const shot = await call('screenshot')
    expect(shot.result.isError).not.toBe(true)
    expect(shot.result.content).toContainEqual(expect.objectContaining({ type: 'image', data: Buffer.from('png-bytes').toString('base64') }))
  })

  // U01 of plan make-browser-v1: a Make chat reads through the bound Playwright session
  // over the real Core, Web Reader and Playwright Reader boundaries.
  it('Make-чат работает в привязанной сессии Playwright и видит маршрут и возможности', async () => {
    const make = (await db.chat.createConversation('ann', 'Витрина', 'make')).id
    const get = (path: string) => fetch(`${coreUrl}${path}`, { headers: auth })
    expect((await post(coreUrl, `/api/conversations/${make}/make-browser`, { sessionId: foreignId })).status).toBe(400)
    expect((await post(coreUrl, `/api/conversations/${make}/make-browser`, { sessionId: conversationId })).status).toBe(200)
    const list = await (await get(`/api/conversations/${make}/make-browser`)).json() as { sessionId: string; sessions: Array<{ id: string; engine: string; place: string }> }
    expect(list.sessionId).toBe(conversationId)
    expect(list.sessions).toContainEqual(expect.objectContaining({ id: conversationId, engine: 'chromium', place: 'browser_runner' }))
    expect(list.sessions.map(item => item.id)).not.toContain(foreignId)
    // turns.ts issues the Browser MCP token for the bound reader conversation, not for the Make chat.
    const turn = createPreviewTurnTokens(MCP).issue({ userId: 'ann', conversationId })
    const call = async (name: string) => {
      const res = await post(coreUrl, `/mcp/preview?k=${MCP}&turn=${encodeURIComponent(turn)}`, {
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} }
      }, { accept: 'application/json, text/event-stream' })
      expect(res.status).toBe(200)
      return (await res.json()) as { result: { isError?: boolean; content: Array<{ type: string; text?: string }> } }
    }
    const routeOf = (content: Array<{ type: string; text?: string }>) => content
      .flatMap(item => { try { return item.text ? [JSON.parse(item.text) as { route?: Record<string, unknown> }] : [] } catch { return [] } })
      .find(item => item.route)?.route
    const read = await call('read')
    expect(read.result.isError).not.toBe(true)
    expect(routeOf(read.result.content)).toMatchObject({ engine: 'playwright_chromium', place: 'browser_runner', sessionId: conversationId })
    const capabilities = await call('browser_capabilities')
    const report = capabilities.result.content.flatMap(item => { try { return item.text ? [JSON.parse(item.text)] : [] } catch { return [] } })
      .find((item: { engines?: unknown }) => item.engines) as { sessionId: string; engines: Array<{ engine: string; available: boolean; actions: string[] }> }
    expect(report.sessionId).toBe(conversationId)
    const chromium = report.engines.find(item => item.engine === 'playwright_chromium')!
    expect(chromium.available).toBe(true)
    expect(chromium.actions).toEqual(expect.arrayContaining(['open', 'read', 'screenshot', 'console']))
  })
})
