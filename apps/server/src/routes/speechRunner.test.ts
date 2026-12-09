import Fastify from 'fastify'
import websocket from '@fastify/websocket'
import WebSocket from 'ws'
import { once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@voicechat/shared'
import { modelTokenAuthority } from '../auth/modelTokens.js'
import { RemoteSttClient } from '../stt/remoteClient.js'
import { RemoteTtsClient } from '../tts/client/remoteTtsClient.js'
import { registerSpeechRunner, speechProxyCapabilities, speechRunnerBase } from './speechRunner.js'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); vi.restoreAllMocks() })
const user = { name: 'owner', role: 'developer', account: { tenantId: 'tenant', capabilities: ['voice.stt', 'voice.tts'] } } as SessionUser
async function fixture(options: { enabled?: boolean; denied?: boolean; url?: string; rate?: number; concurrency?: number; bodyBytes?: number } = {}) {
  const calls: Array<{ url: string; auth?: string; body: string }> = []
  const runner = Fastify()
  await runner.register(websocket)
  runner.get('/v1/health', async req => { calls.push({ url: req.url, auth: req.headers.authorization, body: '' }); return { ok: true, whisper: { available: true } } })
  runner.get('/v1/voices', async () => [{ id: 'voice', label: 'Voice' }])
  const synthesis = { version: 1, runId: 'synthesis', status: 'succeeded', engine: 'piper', voice: 'voice',
    audioReady: true, createdAt: '', startedAt: '', finishedAt: '', error: null }
  runner.post('/v1/runs', async req => { calls.push({ url: req.url, auth: req.headers.authorization, body: JSON.stringify(req.body) }); return synthesis })
  runner.get('/v1/runs/synthesis', async () => synthesis)
  runner.get('/v1/runs/synthesis/audio', async (_req, reply) => reply.type('audio/wav').send(Buffer.from('RIFF-audio')))

  runner.post('/v1/echo', async (req, reply) => {
    calls.push({ url: req.url, auth: req.headers.authorization, body: String(req.body) })
    return reply.code(201).header('x-runner', 'yes').type('text/plain').send(req.body)
  })
  runner.get('/v1/transcribe', { websocket: true }, (socket, req) => {
    calls.push({ url: req.url, auth: req.headers.authorization, body: '' })
    socket.on('message', (data, binary) => {
      if (!binary && data.toString().includes('"t":"end"')) {
        socket.send(JSON.stringify({ t: 'final', runId: 'run', text: 'recognized speech', segments: [] }))
      } else socket.send(data, { binary })
    })
  })
  const runnerUrl = await runner.listen({ host: '127.0.0.1', port: 0 })
  cleanup.push(() => runner.close())
  const app = Fastify()
  await app.register(websocket)
  const authority = modelTokenAuthority(async req => {
    const value = req.headers.authorization
    if (!value) return { ok: false, status: 401, error: 'unauthorized' }
    if (value === 'Bearer model-secret' && !req.url.startsWith('/api/model-runner/v1/'))
      return { ok: false, status: 403, error: 'token_scope_denied' }
    return { ok: true, user: options.denied ? { ...user, account: { ...user.account!, capabilities: [] } } : user,
      access: value === 'Bearer wrong-secret' ? 'read' : value === 'Bearer full-secret' ? 'full' : 'models', sid: 'token-id', tenantId: 'tenant' }
  }, async () => undefined)
  authority.register(app)
  const config = { enabled: options.enabled ?? true, runners: {
    stt: { url: options.url ?? runnerUrl, token: 'runner-secret' }, tts: { url: options.url ?? runnerUrl, token: 'runner-secret' }
  } }
  registerSpeechRunner(app, { ...config, authenticate: authority.authenticate, token: authority.token,
    requestsPerMinute: options.rate, concurrency: options.concurrency, bodyBytes: options.bodyBytes })
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  cleanup.push(() => app.close())
  return { app, url, calls, config }
}
const auth = { authorization: 'Bearer model-secret' }
const path = '/api/speech-runner/v1/stt/v1/health'
describe('speech runner API', () => {
  it('authenticates models/full tokens and rejects missing, other scope and tariff denial', async () => {
    const { app } = await fixture()
    expect((await app.inject({ url: path })).statusCode).toBe(401)
    expect((await app.inject({ url: path, headers: { authorization: 'Bearer wrong-secret' } })).statusCode).toBe(403)
    expect((await app.inject({ url: path, headers: auth })).statusCode).toBe(200)
    expect((await app.inject({ url: path, headers: { authorization: 'Bearer full-secret' } })).statusCode).toBe(200)
    const denied = await fixture({ denied: true })
    expect((await denied.app.inject({ url: path, headers: auth })).json()).toEqual({ error: 'tariff_denied' })
  })
  it('passes health and HTTP bytes without leaking client credentials in calls or logs', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { app, calls, config } = await fixture()
    expect(await speechProxyCapabilities(config)).toEqual(['stt', 'tts'])
    const response = await app.inject({ method: 'POST', url: '/api/speech-runner/v1/tts/v1/echo?mode=1',
      headers: { ...auth, 'content-type': 'text/plain', cookie: 'private', 'x-api-key': 'private' }, payload: 'speech-content' })
    expect(response.statusCode).toBe(201)
    expect(response.body).toBe('speech-content')
    expect(response.headers['x-runner']).toBe('yes')
    expect(calls.at(-1)).toEqual({ url: '/v1/echo?mode=1', auth: 'Bearer runner-secret', body: 'speech-content' })
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret|speech-content|private/)
    expect(JSON.stringify(response.headers)).not.toMatch(/secret|private/)
  })
  it('relays text/binary WebSocket frames and enforces connection slots', async () => {
    const { url, app, calls } = await fixture({ concurrency: 1 })
    const socket = new WebSocket(url.replace('http:', 'ws:') + '/api/speech-runner/v1/stt/v1/transcribe', { headers: auth })
    await once(socket, 'open')
    try {
      expect((await app.inject({ url: path, headers: auth })).json()).toEqual({ error: 'concurrency_limit_exceeded' })
      for (const value of ['hello', Buffer.from([0, 1, 255])]) {
        const reply = once(socket, 'message')
        socket.send(value)
        const [data, binary] = await reply
        expect(binary).toBe(Buffer.isBuffer(value))
        expect(data).toEqual(Buffer.from(value))
      }
      expect(calls.at(-1)?.auth).toBe('Bearer runner-secret')
    } finally { socket.close(); await once(socket, 'close') }
  })
  it('supports the real clients through a prefixed runner address', async () => {
    const { url } = await fixture()
    const stt = new RemoteSttClient({ baseUrl: url + '/api/speech-runner/v1/stt', token: 'model-secret' })
    const tts = new RemoteTtsClient({ baseUrl: url + '/api/speech-runner/v1/tts', token: 'model-secret' })
    expect((await stt.health()).ok).toBe(true)
    expect(await tts.health()).toEqual({ ok: true })
    expect(await tts.listVoices()).toEqual([{ id: 'voice', label: 'Voice' }])
    const synthesized = await tts.create({ version: 1, text: 'hello', voice: 'voice', format: 'wav' })
    expect(Buffer.from(await tts.audio(synthesized.runId)).toString()).toBe('RIFF-audio')
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('STT timeout')), 3500)
      const run = stt.start({ runId: 'run', model: 'small', language: 'en', diarization: false }, event => {
        if ((event as { t: string }).t === 'start') { run.write(new Int16Array([1, 2])); run.end() }
        if (event.t === 'final') { expect(event.text).toBe('recognized speech'); clearTimeout(timer); run.cancel(); resolve() }
        if (event.t === 'error') { clearTimeout(timer); reject(new Error(event.message)) }
      })
    })
  })
  it('returns sanitized 503 when disabled or unavailable including WebSocket handshake', async () => {
    const disabled = await fixture({ enabled: false })
    expect((await disabled.app.inject({ url: path, headers: auth })).json()).toEqual({ error: 'speech_proxy_unavailable' })
    expect(await speechProxyCapabilities(disabled.config)).toEqual([])
    const offline = await fixture({ url: 'http://127.0.0.1:1' })
    const response = await offline.app.inject({ url: path, headers: auth })
    expect(response.statusCode).toBe(503)
    expect(response.json()).toEqual({ error: 'runner_unavailable' })
    expect(await speechProxyCapabilities(offline.config)).toEqual([])
    const socket = new WebSocket(offline.url.replace('http:', 'ws:') + '/api/speech-runner/v1/stt/v1/transcribe', { headers: auth })
    socket.on('error', () => {})
    await new Promise<void>(resolve => socket.once('unexpected-response', (_req, reply) => {
      expect(reply.statusCode).toBe(503); socket.terminate(); resolve()
    }))
  })
  it('limits request rate and declared/streamed body size', async () => {
    const limited = await fixture({ rate: 1 })
    await limited.app.inject({ url: path, headers: auth })
    expect((await limited.app.inject({ url: path, headers: auth })).statusCode).toBe(429)
    const small = await fixture({ bodyBytes: 4 })
    expect((await small.app.inject({ method: 'POST', url: '/api/speech-runner/v1/tts/v1/echo', headers: { ...auth, 'content-type': 'text/plain' }, payload: '12345' })).statusCode).toBe(413)
  })
  it('requires HTTPS outside loopback and complete credentials', () => {
    // A private-network runner over plain HTTP is a valid operator configuration (production: Tailscale address).
    expect(speechRunnerBase({ url: 'http://100.64.0.1:28791', token: 'x' })?.href).toBe('http://100.64.0.1:28791/')
    expect(speechRunnerBase({ url: 'ftp://example.com', token: 'x' })).toBeUndefined()
    expect(speechRunnerBase({ url: 'http://user:pw@example.com', token: 'x' })).toBeUndefined()
    expect(speechRunnerBase({ url: 'https://example.com' })).toBeUndefined()
    expect(speechRunnerBase({ url: 'https://example.com', token: 'x' })?.href).toBe('https://example.com/')
  })
})

