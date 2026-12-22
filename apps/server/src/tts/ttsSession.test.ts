import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { WebSocket } from 'ws'
import type { AddressInfo } from 'node:net'
import type { FastifyInstance } from 'fastify'
import { buildServer } from '../server.js'
import { loadConfig } from '../config.js'
import { VoiceChatDb } from '../db/database.js'
import { signToken } from "@sislexa/identity/server/users/accounts"
import { FakeTtsClient } from './client/fakeTtsClient.js'

import { vi } from 'vitest'
import { RemoteTtsClient } from './client/remoteTtsClient.js'
import { createTtsSession } from './ttsSession.js'

it('reports connection and polling outages as retryable user errors', async () => {
 const client = new RemoteTtsClient({ baseUrl: 'http://runner', token: '', fetch: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) })
 await expect(client.wait('run')).rejects.toMatchObject({ message: 'Озвучка пока недоступна', code: 'runner_unavailable', retryable: true })
 const send = vi.fn()
 createTtsSession({ client, send }).speak('Hello', '')
 await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ t: 'tts.error', message: 'Озвучка пока недоступна', code: 'runner_unavailable', retryable: true }))
})
it('bounds stalled HTTP and recovers on the next health probe', async () => {
 let online = false
 const fetchImpl: typeof fetch = async (_url, init) => {
  if (online) return Response.json({ ok: true })
  return new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)))
 }
 const client = new RemoteTtsClient({ baseUrl: 'http://runner', token: '', timeoutMs: 25, fetch: fetchImpl })
 await expect(client.health()).rejects.toMatchObject({ code: 'runner_unavailable' })
 online = true
 await expect(client.health()).resolves.toEqual({ ok: true })
})
it('long-polls run status and asks for compressed audio when requested', async () => {
 const urls: string[] = []
 const run = { version: 1, runId: 'r', status: 'succeeded', engine: 'piper', voice: 'v', createdAt: '', startedAt: null, finishedAt: null, error: null, audioReady: true }
 const client = new RemoteTtsClient({ baseUrl: 'http://runner', token: 't', fetch: async (url) => { urls.push(String(url)); return String(url).includes('/audio') ? new Response('AAC') : Response.json(run) } })
 expect(Buffer.from(await client.audio('r', { compressed: true })).toString()).toBe('AAC')
 expect(urls).toEqual(['http://runner/v1/runs/r?waitMs=1500', 'http://runner/v1/runs/r/audio?format=m4a'])
 urls.length = 0
 await client.audio('r')
 expect(urls.at(-1)).toBe('http://runner/v1/runs/r/audio')
})

it('keeps missing voices distinct from outages', async () => {
 const client = new RemoteTtsClient({ baseUrl: 'http://runner', token: '', fetch: async () => Response.json({
  version: 1, runId: 'run', status: 'failed', engine: 'piper', voice: null, audioReady: false,
  error: { code: 'voice_not_found', message: 'Voice is not installed' }
 }) })
 await expect(client.wait('run')).rejects.toThrow('Voice is not installed')
})

const SECRET = 'test-secret'
const TOKEN = signToken({ name: 'admin', role: 'admin' }, SECRET)

const header = Buffer.alloc(44)
header.write('RIFF', 0)
header.write('WAVE', 8)
const body = Buffer.concat([header, Buffer.from('Привет')])
const mockTts = new FakeTtsClient(
  body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
  [{ id: 'ru_RU-irina-medium', label: 'Irina' }]
)

let app: FastifyInstance
let db: VoiceChatDb
let port: number

beforeEach(async () => {
  db = new VoiceChatDb(':memory:')
  app = await buildServer({
    config: loadConfig({ PORT: '0' }),
    db,
    ttsClient: mockTts,
    sessionSecret: SECRET
  })
  await app.listen({ port: 0, host: '127.0.0.1' })
  port = (app.server.address() as AddressInfo).port
})
afterEach(async () => {
  await app.close()
  db.close()
})

describe('WS: TTS-синтез + REST голоса', () => {
  it('tts.speak → tts.audio (base64 WAV)', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${TOKEN}`)
    await new Promise((r) => ws.on('open', r))
    const audio = new Promise<{ audio: string }>((resolve) => {
      ws.on('message', (d) => {
        const m = JSON.parse(d.toString())
        if (m.t === 'tts.audio') resolve(m)
      })
    })
    ws.send(JSON.stringify({ t: 'tts.speak', text: 'Привет', voice: 'ru_RU-irina-medium' }))
    const msg = await audio
    const buf = Buffer.from(msg.audio, 'base64')
    expect(buf.toString('ascii', 0, 4)).toBe('RIFF')
    expect(buf.toString('utf8', 44)).toBe('Привет')
    ws.close()
  })

  it('GET /api/tts/voices отдаёт голоса движка', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/tts/voices',
      headers: { authorization: `Bearer ${TOKEN}` }
    })
    expect(res.json()).toEqual([{ id: 'ru_RU-irina-medium', label: 'Irina' }])
  })
})
