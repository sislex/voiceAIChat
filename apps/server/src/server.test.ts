import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { WebSocket } from 'ws'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { FastifyInstance } from 'fastify'
import { buildServer } from './server.js'
import { loadConfig } from './config.js'
import { buildPublicMcpUrl, mcpBaseMisconfigured } from './mcp/publicBase.js'
import { REMOTE_BASH_MCP_PATH } from './mcp/remoteBashMcp.js'
import { KB_MCP_PATH } from './kb/kbMcp.js'
import { HISTORY_MCP_PATH } from './mcp/historyMcp.js'
import { CI_COMMANDS_MCP_PATH } from './kanbanBridge/proxy.js'

import { VoiceChatDb } from './db/database.js'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { FakeTtsClient } from './tts/client/fakeTtsClient.js'
import type { SttClient } from './stt/client.js'

describe('server: speech capabilities', () => {
  let db: VoiceChatDb
  let server: FastifyInstance
  let state: 'offline' | 'online' | 'missing-model' = 'offline'

  beforeAll(async () => {
    // Keep Fastify and SQLite startup outside the timed recovery sequence.
    db = new VoiceChatDb(':memory:')
    await db.ready
    const { whisperModel } = await db.settings.getSettings('admin')
    const stt: SttClient = {
      health: async () => {
        if (state === 'offline') throw Error('offline')
        return {
          ok: true, whisper: { available: true, version: null },
          models: [{ model: whisperModel, present: state === 'online', sizeBytes: 1 }],
          memory: { availableBytes: null }, activeRuns: 0, queuedRuns: 0
        }
      },
      models: async () => [], deleteModel: async () => {}, downloadModel: async () => {},
      start: () => ({ write() {}, end() {}, cancel() {} })
    }
    const tts = Object.assign(new FakeTtsClient(new ArrayBuffer(0), []), { health: async () => ({ ok: state !== 'offline' }) })
    server = await buildServer({
      db,
      config: loadConfig({
        PORT: '0', VC_DATA_DIR: join(dataDir, 'speech'), VC_MIN_MEM_STT: '1', VC_MIN_MEM_TTS: '1'
      }),
      sttClient: stt, ttsClient: tts, sessionSecret: 'speech-test'
    })
    await server.ready()
  })

  afterAll(async () => {
    try { await server?.close() } finally { await db?.close() }
  })

  it('recovers speech capabilities without restart and distinguishes missing models', async () => {
    state = 'offline'
    const headers = { authorization: 'Bearer ' + signToken({ name: 'admin', role: 'admin' }, 'speech-test') }
    const capabilities = async () => {
      const response = await server.inject({ url: '/api/system/capabilities', headers })
      expect(response.statusCode).toBe(200)
      return response.json()
    }

    const offline = await capabilities()
    expect(offline.stt).toMatchObject({ available: false, configured: true, code: 'runner_unavailable', retryable: true, reason: 'Распознавание речи пока недоступно' })
    expect(offline.tts).toMatchObject({ available: false, configured: true, code: 'runner_unavailable', retryable: true, reason: 'Озвучка пока недоступна' })

    state = 'online'
    const recovered = await capabilities()
    expect(recovered.stt.available).toBe(true)
    expect(recovered.tts.available).toBe(true)

    state = 'missing-model'
    const missing = await capabilities()
    expect(missing.stt).toMatchObject({ available: false, code: 'model_unavailable', retryable: false })
    expect(missing.tts.available).toBe(true)
  })
})

let app: FastifyInstance
let port: number
let dataDir: string

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'vc-server-test-'))
  app = await buildServer({
    config: loadConfig({ PORT: '0', VC_DATA_DIR: dataDir }),
    // тестовый обработчик: эхо типа сообщения обратно клиенту
    createWsHandlers: () => ({
      onMessage: async (msg, ctx) => ctx.send({ t: 'stt.error', message: msg.t }),
      onBinary: async (data, ctx) => ctx.send({ t: 'stt.error', message: `binary:${data.length}` })
    })
  })
  await app.listen({ port: 0, host: '127.0.0.1' })
  port = (app.server.address() as AddressInfo).port
})

afterAll(async () => {
  await app?.close()
  if (dataDir) rmSync(dataDir, { recursive: true, force: true })
})

describe('server: HTTP', () => {
  it('accepts a signed-preview-sized route parameter while bounding oversized paths', async () => {
    const token = 'a'.repeat(180)
    const preview = await app.inject({ method: 'GET', url: `/p/${token}/index.html` })
    expect(preview.statusCode).toBe(404)
    const oversized = await app.inject({ method: 'GET', url: `/p/${'a'.repeat(1025)}/index.html` })
    expect(oversized.statusCode).toBe(414)
  })

  it('returns an empty, uncached legacy session probe before login', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/session' })
    expect(res.statusCode).toBe(204)
    expect(res.body).toBe('')
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('GET /api/health → ok', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({
      ok: true,
      version: null,
      commit: null,
      task: null
    })
    expect(new Date(res.json().releasedAt).toISOString()).toBe(res.json().releasedAt)
  })
})

describe('server: VC_MCP_PUBLIC_BASE', () => {
  it('строит remote/kb/ci URL от публичной базы и сохраняет ?k=секрет', () => {
    const config = loadConfig({ PORT: '8787', VC_MCP_PUBLIC_BASE: 'http://voicechat:8787/' })
    expect(buildPublicMcpUrl(config, REMOTE_BASH_MCP_PATH, 'secret')).toBe('http://voicechat:8787/mcp/remote-bash?k=secret')
    expect(buildPublicMcpUrl(config, KB_MCP_PATH, 'secret')).toBe('http://voicechat:8787/mcp/kb?k=secret')
    expect(buildPublicMcpUrl(config, HISTORY_MCP_PATH, 'secret')).toBe('http://voicechat:8787/mcp/history?k=secret')
    expect(buildPublicMcpUrl(config, CI_COMMANDS_MCP_PATH, 'secret')).toBe('http://voicechat:8787/mcp/ci-commands?k=secret')
  })

  it('исполнитель настроен, а база MCP — нет: конфигурация помечается битой', () => {
    // Ровно этот случай молча отбирал у модели mcp__remote__*/mcp__kb__* в проде:
    // CLI в контейнере исполнителя ходил на СВОЙ 127.0.0.1:8787, где никого нет.
    const broken = loadConfig({ PORT: '8787', VC_LLM_RUNNER_URL: 'http://runner-work:8790' })
    expect(mcpBaseMisconfigured(broken)).toBe(true)
    expect(buildPublicMcpUrl(broken, KB_MCP_PATH, 'secret')).toBe('http://127.0.0.1:8787/mcp/kb?k=secret')

    const fixed = loadConfig({
      PORT: '8787',
      VC_LLM_RUNNER_URL: 'http://runner-work:8790',
      VC_MCP_PUBLIC_BASE: 'http://voicechat:8787'
    })
    expect(mcpBaseMisconfigured(fixed)).toBe(false)

    // Локальный запуск без исполнителя: loopback штатен, ругаться не на что.
    expect(mcpBaseMisconfigured(loadConfig({ PORT: '8787' }))).toBe(false)
  })
})

describe('docker-compose: runtime-метаданные и адрес исполнителя', () => {
  const compose = readFileSync(new URL('../../../docker-compose.yml', import.meta.url), 'utf8')

  it('у сервиса voicechat задан VC_MCP_PUBLIC_BASE с дефолтом на имя сервиса', () => {
    // Дефолт живёт в compose, а не в коде: имя сервиса известно только ему.
    expect(compose).toContain('VC_MCP_PUBLIC_BASE: ${VC_MCP_PUBLIC_BASE:-http://voicechat:8787}')
  })

  it('не подменяет отсутствующую версию релиза техническим номером', () => {
    expect(compose).toContain('VC_RELEASE_VERSION: ${VC_RELEASE_VERSION:-}')
    expect(compose).not.toContain('VC_RELEASE_VERSION: ${VC_RELEASE_VERSION:-0.1.0}')
  })

  it('prod-скрипты сохраняют версию защищённой публикации и используют Git-тег как fallback', () => {
    for (const script of ['deploy.sh', 'rebuild-when-idle.sh']) {
      const source = readFileSync(new URL(`../../../scripts/prod/${script}`, import.meta.url), 'utf8')
      expect(source).toContain('export VC_RELEASE_VERSION=${release_tag:+${release_tag#v}}')
      expect(source).toContain('release_version_source=${VC_RELEASE_VERSION_SOURCE:-explicit}')
      expect(source).not.toContain('export VC_RELEASE_VERSION=${VC_RELEASE_VERSION:-0.1.0}')
    }
  })

  it('launcher и detached-процесс явно переносят checkout и release metadata', () => {
    const install = readFileSync(new URL('../../../scripts/prod/install.sh', import.meta.url), 'utf8')
    const deploy = readFileSync(new URL('../../../scripts/prod/deploy.sh', import.meta.url), 'utf8')
    expect(install).toContain("printf 'VC_REPO_DIR=%q\\n' \"$REPO\" >/etc/voicechat/production.env")
    expect(install).toContain('EnvironmentFile=/etc/voicechat/production.env')
    expect(install).toContain('exec env VC_REPO_DIR="$REPO" VC_RELEASE_VERSION="${VC_RELEASE_VERSION-}" VC_RELEASE_VERSION_SOURCE="${VC_RELEASE_VERSION_SOURCE-}" "$runtime" "$@"')
    expect(deploy).toContain(': "${VC_REPO_DIR:?VC_REPO_DIR не задан; переустановите scripts/prod/install.sh}"')
    for (const script of ['deploy.sh', 'watchdog.sh', 'rebuild-when-idle.sh']) {
      const source = readFileSync(new URL(`../../../scripts/prod/${script}`, import.meta.url), 'utf8')
      expect(source).toContain('source /etc/voicechat/production.env')
      expect(source).not.toContain('VC_REPO_DIR:-/root/voiceAIChat')
    }
    expect(deploy).toContain('--release-version "$release_version"')
    expect(deploy).toContain('--release-version-source "$release_version_source"')
    expect(deploy).toContain('export VC_RELEASE_VERSION=$2')
    expect(deploy).toContain('source=$release_version_source')
  })
})

describe('server: раздача web-статики (VC_WEB_DIR)', () => {
  let webApp: FastifyInstance
  let webDir: string
  let webRecorderDir: string
  let webDataDir: string

  beforeAll(async () => {
    webDataDir = mkdtempSync(join(tmpdir(), 'vc-web-data-'))
    webDir = mkdtempSync(join(tmpdir(), 'vc-web-'))
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>voiceAIChat</title>')
    mkdirSync(join(webDir, 'assets'), { recursive: true })
    writeFileSync(join(webDir, 'assets', 'app.js'), 'console.log(1)')
    webRecorderDir = mkdtempSync(join(tmpdir(), 'vc-web-recorder-'))
    writeFileSync(join(webRecorderDir, 'index.html'), '<!doctype html><title>Web Recorder</title>')
    mkdirSync(join(webRecorderDir, 'assets'), { recursive: true })
    writeFileSync(join(webRecorderDir, 'assets', 'recorder.js'), 'console.log(\'recorder\')')
    writeFileSync(join(webRecorderDir, 'assets', 'recorder.css'), '.webpreview{display:grid}')
    webApp = await buildServer({
      config: { ...loadConfig({ PORT: '0', VC_DATA_DIR: webDataDir }), webDir, webRecorderDir },
      createWsHandlers: () => ({ onMessage: async () => {}, onBinary: async () => {} })
    })
  })

  afterAll(async () => {
    await webApp?.close()
    if (webDataDir) rmSync(webDataDir, { recursive: true, force: true })
    rmSync(webDir, { recursive: true, force: true })
    rmSync(webRecorderDir, { recursive: true, force: true })
  })

  it('GET / отдаёт index.html', async () => {
    const res = await webApp.inject({ method: 'GET', url: '/' })
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('voiceAIChat')
  })

  it('GET /assets/app.js отдаёт ассет', async () => {
    const res = await webApp.inject({ method: 'GET', url: '/assets/app.js' })
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('console.log')
  })

  it('GET /web-recorder/ отдаёт index.html Recorder, а не ChatAI', async () => {
    const res = await webApp.inject({ method: 'GET', url: '/web-recorder/' })
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('Web Recorder')
    expect(res.body).not.toContain('voiceAIChat')
  })

  it('отдаёт JS и CSS Recorder из /web-recorder/assets/', async () => {
    const js = await webApp.inject({ method: 'GET', url: '/web-recorder/assets/recorder.js' })
    const css = await webApp.inject({ method: 'GET', url: '/web-recorder/assets/recorder.css' })
    expect(js.statusCode).toBe(200)
    expect(js.body).toContain('recorder')
    expect(css.statusCode).toBe(200)
    expect(css.headers['content-type']).toContain('text/css')
  })

  it('не подменяет отсутствующий Recorder asset fallback-страницей ChatAI', async () => {
    const res = await webApp.inject({ method: 'GET', url: '/web-recorder/assets/missing.js' })
    expect(res.statusCode).toBe(404)
    expect(res.body).not.toContain('voiceAIChat')
  })

  it('SPA-fallback: неизвестный GET → index.html', async () => {
    const res = await webApp.inject({ method: 'GET', url: '/conversations/xyz' })
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('voiceAIChat')
  })

  it('неизвестный /api не отдаёт index.html (401 от auth-хука либо 404)', async () => {
    const res = await webApp.inject({ method: 'GET', url: '/api/does-not-exist' })
    expect([401, 404]).toContain(res.statusCode)
    expect(res.body).not.toContain('voiceAIChat')
  })

  it('API и здоровье продолжают работать при включённой статике', async () => {
    const res = await webApp.inject({ method: 'GET', url: '/api/health' })
    expect(res.statusCode).toBe(200)
  })
})

describe('server: WebSocket', () => {
  function connect(): Promise<WebSocket> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    return new Promise((resolve, reject) => {
      ws.on('open', () => resolve(ws))
      ws.on('error', reject)
    })
  }

  it('принимает JSON-кадр и отвечает (round-trip)', async () => {
    const ws = await connect()
    const reply = new Promise<string>((resolve) => ws.on('message', (d) => resolve(d.toString())))
    ws.send(JSON.stringify({ t: 'audio.start', sampleRate: 16000 }))
    const msg = JSON.parse(await reply)
    expect(msg).toEqual({ t: 'stt.error', message: 'audio.start' })
    ws.close()
  })

  it('принимает бинарный кадр', async () => {
    const ws = await connect()
    const reply = new Promise<string>((resolve) => ws.on('message', (d) => resolve(d.toString())))
    ws.send(Buffer.from([1, 2, 3, 4]))
    const msg = JSON.parse(await reply)
    expect(msg.message).toBe('binary:4')
    ws.close()
  })
})
