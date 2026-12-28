import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@voicechat/shared'
import { registerSpeechRunner } from './speechRunner.js'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
const wav = Buffer.from('RIFF-audio')
async function fixture(options: { audio?: Buffer; fails?: boolean; denied?: boolean; noSpeech?: boolean } = {}) {
  const requests: unknown[] = []
  const calls: string[] = []
  const runner = Fastify()
  let finished = true
  const run = () => ({ version: 1, runId: 'one', status: options.fails ? 'failed' : finished ? 'succeeded' : 'running', engine: 'piper', voice: 'voxcpm2-female',
    audioReady: finished, createdAt: '', startedAt: '', finishedAt: '', error: null })
  runner.addHook('onRequest', async req => { calls.push([req.method, req.url, req.headers.authorization].join(' ')) })
  runner.get('/v1/health', async () => ({ ok: true, pairs: [{ source: 'th', target: 'ru' }] }))
  runner.get('/v1/voices', async () => [{ id: 'voxcpm2-female', label: 'Женский', path: '/secret' }])
  runner.post('/v1/runs', async req => { requests.push(req.body); return run() })
  runner.get('/v1/runs/one', async () => run())
  runner.delete('/v1/runs/one', async (_req, reply) => { finished = true; return reply.code(204).send() })
  runner.get('/v1/runs/one/audio', async (_req, reply) => reply.send(options.audio ?? wav))
  const url = await runner.listen({ host: '127.0.0.1', port: 0 })
  cleanup.push(() => runner.close())
  const app = Fastify()
  const user = { name: 'owner', role: 'developer', account: { tenantId: 't', capabilities: options.denied ? ['voice.stt'] : ['voice.stt', 'voice.tts'] } } as SessionUser
  registerSpeechRunner(app, { runners: { stt: {}, tts: options.noSpeech ? {} : { url, token: 'tts-secret' }, translate: { url, token: 'translate-secret' } },
    authenticate: async req => req.headers.cookie ? { ok: true, user, access: 'full', sid: 's', tenantId: 't' } as never : { ok: false, status: 401, error: 'unauthorized' },
    token: () => undefined })
  cleanup.push(() => app.close())
  const speak = (body: unknown, cookie = 'session') => app.inject({ method: 'POST', url: '/api/translate/v1/speech', headers: cookie ? { cookie } : {}, payload: body as object })
  return { app, speak, requests, calls, hold: () => { finished = false } }
}
const phrase = { text: ' Добрый вечер! ', voice: 'voxcpm2-female', language: 'ru' }

describe('spoken translations', () => {
  it('lists voices without runner internals and leaves them out when speech is not configured', async () => {
    const health = async (f: Awaited<ReturnType<typeof fixture>>) => (await f.app.inject({ url: '/api/translate/v1/health', headers: { cookie: 'session' } })).json()
    expect(await health(await fixture())).toEqual({ configured: true, ok: true, pairs: [{ source: 'th', target: 'ru' }], voices: [{ id: 'voxcpm2-female', label: 'Женский' }] })
    const silent = await fixture({ noSpeech: true })
    expect(await health(silent)).toMatchObject({ ok: true, voices: [] })
    expect((await silent.speak(phrase)).statusCode).toBe(503)
  })
  it('returns the audio of a phrase with the runner credential only', async () => {
    const f = await fixture()
    const response = await f.speak(phrase)
    expect(response.statusCode).toBe(200)
    expect(response.headers).toMatchObject({ 'content-type': 'audio/wav', 'cache-control': 'no-store' })
    expect(response.rawPayload).toEqual(wav)
    expect(f.requests).toEqual([{ version: 1, text: 'Добрый вечер!', voice: 'voxcpm2-female', language: 'ru', format: 'wav' }])
    expect(f.calls.every(call => call.endsWith(' Bearer tts-secret'))).toBe(true)
    expect((await (await fixture({ audio: Buffer.from('\0\0\0 ftypM4A') })).speak(phrase)).headers['content-type']).toBe('audio/mp4')
  })
  it('refuses strangers, a tariff without speech and malformed phrases before calling the runner', async () => {
    const f = await fixture()
    expect((await f.speak(phrase, '')).statusCode).toBe(401)
    for (const body of [{ ...phrase, text: ' ' }, { ...phrase, text: 'a'.repeat(2001) }, { ...phrase, voice: 1 }, { ...phrase, language: 'russian' }, {}])
      expect((await f.speak(body)).statusCode).toBe(400)
    expect((await (await fixture({ denied: true })).speak(phrase)).statusCode).toBe(403)
    expect(f.calls).toEqual([])
  })
  it('answers 503 for a failed run and frees the slot', async () => {
    const f = await fixture({ fails: true })
    for (let i = 0; i < 4; i++) expect((await f.speak(phrase)).statusCode).toBe(503)
  })
  it('cancels the run when the listener leaves', async () => {
    const f = await fixture()
    f.hold()
    const url = await f.app.listen({ host: '127.0.0.1', port: 0 })
    const abort = new AbortController()
    const pending = fetch(url + '/api/translate/v1/speech', { method: 'POST', headers: { cookie: 'session', 'content-type': 'application/json' }, body: JSON.stringify(phrase), signal: abort.signal }).catch(() => 'left')
    await expect.poll(() => f.requests.length).toBe(1)
    await expect.poll(() => f.calls.some(call => call.includes('/v1/runs/one'))).toBe(true)
    abort.abort()
    expect(await pending).toBe('left')
    await expect.poll(() => f.calls.some(call => call.startsWith('DELETE'))).toBe(true)
  })
})
