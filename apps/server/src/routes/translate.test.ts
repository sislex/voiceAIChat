import { once } from 'node:events'
import Fastify from 'fastify'
import websocket from '@fastify/websocket'
import WebSocket from 'ws'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { setupRestHarness } from './restHarness.js'

const health = '/api/translate/v1/health'
const session = '/api/translate/v1/session'
const prefix = '/api/speech-runner/v1/translate'
const pairs = [{ source: 'th', target: 'ru' }]

describe('session translation without a runner', () => {
  const h = setupRestHarness()
  it('reports missing configuration', async () => {
    const response = await h.inj({ method: 'GET', url: health })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ configured: false, ok: false, pairs: [], reason: 'not_configured' })
  })
})

describe('session translation through another Core', () => {
  const env = { VC_TRANSLATE_RUNNER_URL: '', VC_TRANSLATE_RUNNER_TOKEN: 'private', VC_SPEECH_API_PROXY: 'false' }
  const runner = Fastify()
  const calls: string[] = []
  let available = true
  beforeAll(async () => {
    await runner.register(websocket)
    runner.addHook('onRequest', async req => {
      calls.push([req.url, req.headers.authorization, req.headers.cookie].join('|'))
    })
    runner.get(prefix + '/v1/health', async () => ({ ok: available, pairs, secret: env.VC_TRANSLATE_RUNNER_TOKEN }))
    runner.get(prefix + '/v1/translate', { websocket: true }, socket => {
      socket.on('message', (data, binary) => socket.send(data, { binary }))
    })
    env.VC_TRANSLATE_RUNNER_URL = await runner.listen({ host: '127.0.0.1', port: 0 }) + prefix
  })
  afterAll(async () => { await runner.close() })
  const h = setupRestHarness({ env, now: Date.now })
  const cookie = () => ({ cookie: 'vc_session=' + h.token })
  const listen = async () => (await h.app.listen({ host: '127.0.0.1', port: 0 })).replace(/^http/, 'ws') + session
  async function denied(url: string, headers: Record<string, string>, status: number) {
    const socket = new WebSocket(url, { headers })
    try {
      const [error] = await once(socket, 'error')
      expect(error.message).toContain('Unexpected server response: ' + status)
    } finally { socket.terminate() }
  }

  it('forwards only the runner credential and relays text and PCM in order', async () => {
    const url = await listen()
    calls.length = 0
    const socket = new WebSocket(url, { headers: cookie() })
    try {
      await once(socket, 'open')
      const start = { t: 'start', schemaVersion: 1, runId: 'live', speech: true,
        sourceLanguage: 'th', targetLanguage: 'ru', format: { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 } }
      for (const frame of [JSON.stringify(start), Buffer.from([0, 255, 7, 0])]) {
        const response = once(socket, 'message')
        socket.send(frame)
        expect(await response).toEqual([Buffer.from(frame), Buffer.isBuffer(frame)])
      }
      expect(calls).toEqual([prefix + '/v1/translate|Bearer private|'])
    } finally { socket.terminate() }
  })

  it('rejects foreign origins, anonymous clients and models credentials before dialing', async () => {
    const url = await listen()
    calls.length = 0
    await denied(url, { ...cookie(), origin: 'https://other.invalid' }, 403)
    await denied(url, {}, 401)
    await h.inj({ method: 'GET', url: '/api/me/profile' })
    const access = await h.db.identity.getAccountAccess(h.U)
    const created = await h.inj({ method: 'POST', url: '/api/session/api-tokens',
      payload: { name: 'models', ttlDays: 1, access: 'models', tenantId: access!.tenant.id } })
    expect(created.statusCode, created.body).toBe(200)
    await denied(url + '?token=' + created.json().token, {}, 403)
    expect(calls).toEqual([])
  })

  it('limits the same user across transports and releases on close', async () => {
    const url = await listen()
    const first = new WebSocket(url, { headers: cookie() })
    const second = new WebSocket(url + '?token=' + h.token)
    try {
      await Promise.all([once(first, 'open'), once(second, 'open')])
      await denied(url, cookie(), 429)
      first.close()
      await once(first, 'close')
      const next = new WebSocket(url, { headers: { authorization: 'Bearer ' + h.token } })
      try { await once(next, 'open') } finally { next.terminate() }
    } finally { first.terminate(); second.terminate() }
  })

  it.each(['voice.stt', 'voice.tts'])('requires %s for both routes', async missing => {
    await h.inj({ method: 'GET', url: '/api/me/profile' })
    const access = (await h.db.identity.getAccountAccess(h.U))!
    vi.spyOn(h.db.identity, 'getAccountAccess').mockResolvedValue({
      ...access, capabilities: access.capabilities.filter(value => value !== missing)
    })
    calls.length = 0
    const response = await h.inj({ method: 'GET', url: health })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ configured: true, ok: false, pairs: [], reason: 'tariff_denied' })
    await denied(await listen(), cookie(), 403)
    expect(calls).toEqual([])
  })

  it('exposes only availability and pairs', async () => {
    calls.length = 0
    for (available of [false, true]) {
      const response = await h.app.inject({ url: health, headers: cookie() })
      expect(response.statusCode).toBe(200)
      expect(response.json()).toEqual(available ? { configured: true, ok: true, pairs, voices: [] }
        : { configured: true, ok: false, pairs: [], reason: 'unavailable' })
    }
    expect(calls).toEqual(Array(2).fill(prefix + '/v1/health|Bearer private|'))
  })
})
