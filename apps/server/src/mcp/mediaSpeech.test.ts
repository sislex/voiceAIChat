import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { expect, it, vi } from 'vitest'
import { recognize } from './mediaSpeech.js'

it('takes only timed source text from the configured runner before STT', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  try {
    await once(server, 'listening')
    const address = server.address()
    if (typeof address !== 'object' || !address) throw Error('missing address')
    let auth, bytes = 0
    server.on('connection', (ws, request) => {
      auth = request.headers.authorization
      ws.on('message', (data, binary) => {
        if (binary) { bytes += (data as Buffer).length; return }
        const { runId, t } = JSON.parse(data.toString())
        if (t === 'start') ws.send(JSON.stringify({ runId, t: 'ready' }))
        if (t === 'end') {
          ws.send(JSON.stringify({ runId, t: 'source', startMs: 20, endMs: 500, text: 'original' }))
          ws.send(JSON.stringify({ runId, t: 'translation', text: 'ignored' }))
          ws.send(JSON.stringify({ runId, t: 'completed' }))
        }
      })
    })
    const stt = vi.fn()
    const translate = { url: 'http://127.0.0.1:' + address.port, token: 'test' }
    expect(await recognize({ stt, translate }, Buffer.alloc(64000), 'en', false, new AbortController().signal))
      .toEqual([{ startMs: 20, endMs: 500, text: 'original' }])
    expect(auth).toBe('Bearer test')
    expect(bytes).toBe(64000)
    expect(stt).not.toHaveBeenCalled()
  } finally { server.close() }
})
