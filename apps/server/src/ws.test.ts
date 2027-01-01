// Предохранитель исходящей очереди WS: переполнение рвёт соединение и сообщает, какие кадры его забили.
import { describe, expect, it, vi } from 'vitest'
import type { WebSocket } from 'ws'
import { attachWs } from './ws.js'
import { EventEmitter } from 'node:events'

it('sends heartbeat every 15 seconds per open socket, skips buffered ticks and clears each timer on close', async () => {
  vi.useFakeTimers()
  try {
    const connect = async () => {
      const socket = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, bufferedAmount: 0, send: vi.fn() })
      await attachWs(socket as unknown as WebSocket, {})
      return socket
    }
    const first = await connect()
    vi.advanceTimersByTime(5_000)
    const second = await connect()
    vi.advanceTimersByTime(9_999)
    expect(first.send).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(first.send.mock.calls).toEqual([['{"t":"heartbeat"}']])
    expect(second.send).not.toHaveBeenCalled()

    second.bufferedAmount = 1
    vi.advanceTimersByTime(5_000)
    second.bufferedAmount = 0
    vi.advanceTimersByTime(10_000)
    expect(first.send).toHaveBeenCalledTimes(2)
    expect(second.send).not.toHaveBeenCalled()
    first.emit('close')
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(5_000)
    expect(second.send.mock.calls).toEqual([['{"t":"heartbeat"}']])
    second.readyState = 2
    vi.advanceTimersByTime(15_000)
    expect(second.send).toHaveBeenCalledTimes(1)
    second.emit('close')
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('rechecks delegated output and never delivers unscoped binary output', async () => {
  const socket = fakeSocket()
  const authorizeOutput = vi.fn().mockResolvedValue(true)
  const context = await attachWs(socket, {}, { authorizeOutput })
  context.send({ t: 'claude.token', conversationId: 'allowed', delta: 'first' })
  await vi.waitFor(() => expect(socket.sent).toHaveLength(1))
  authorizeOutput.mockResolvedValue(false)
  context.send({ t: 'claude.token', conversationId: 'allowed', delta: 'after revocation' })
  context.sendBinary(Buffer.from('unscoped audio'))
  await vi.waitFor(() => expect(authorizeOutput).toHaveBeenCalledTimes(2))
  expect(socket.sent).toHaveLength(1)
})

function fakeSocket(): WebSocket & { sent: string[]; bufferedAmount: number; terminate: ReturnType<typeof vi.fn> } {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
  const socket = {
    OPEN: 1,
    readyState: 1,
    bufferedAmount: 0,
    sent: [] as string[],
    send(data: string | Buffer) { socket.sent.push(String(data)); socket.bufferedAmount += Buffer.byteLength(String(data)) },
    terminate: vi.fn(() => { socket.readyState = 3 }),
    on(event: string, cb: (...args: unknown[]) => void) { listeners.set(event, [...(listeners.get(event) ?? []), cb]) }
  }
  return socket as unknown as WebSocket & { sent: string[]; bufferedAmount: number; terminate: ReturnType<typeof vi.fn> }
}

describe('attachWs: очередь исходящих кадров ограничена', () => {
  it('пока клиент вычитывает — кадры уходят; переполнение рвёт сокет один раз и отдаёт счётчики по типам', async () => {
    const socket = fakeSocket()
    const onOverflow = vi.fn()
    const ctx = await attachWs(socket, {}, { maxBufferedBytes: 500, onOverflow })
    ctx.send({ t: 'board.changed', projectId: 'p' })
    socket.bufferedAmount = 0 // клиент прочитал
    ctx.send({ t: 'board.changed', projectId: 'p' })
    expect(socket.terminate).not.toHaveBeenCalled()
    for (let i = 0; i < 10; i++) ctx.send({ t: 'ci.log', runId: 'r', line: { runId: 'r', stepId: 's', seq: i, stream: 'stdout', chunk: 'x'.repeat(40), at: 0 } })
    expect(socket.terminate).toHaveBeenCalledTimes(1)
    expect(onOverflow).toHaveBeenCalledTimes(1)
    const info = onOverflow.mock.calls[0]![0] as { bufferedAmount: number; frames: Array<[string, number]> }
    expect(info.bufferedAmount).toBeGreaterThan(500)
    expect(info.frames[0]![0]).toBe('ci.log')
    const sentBefore = socket.sent.length
    ctx.send({ t: 'board.changed', projectId: 'p' })
    ctx.sendBinary(Buffer.from('a'))
    expect(socket.sent.length).toBe(sentBefore) // после разрыва в мёртвый сокет не пишем
  })
})

it('does not dispatch commands after the external identity check rejects a session',async()=>{
 const {EventEmitter}=await import('node:events')
 const socket=Object.assign(new EventEmitter(),{OPEN:1,readyState:1,bufferedAmount:0,send:vi.fn(),terminate:vi.fn(),close:vi.fn()})
 const onMessage=vi.fn(),authorizeMessage=vi.fn().mockResolvedValue(false)
 await attachWs(socket as unknown as WebSocket,{onMessage},{authorizeMessage})
 socket.emit('message',Buffer.from(JSON.stringify({t:'audio.start',sampleRate:16000})),false)
 await vi.waitFor(()=>expect(socket.close).toHaveBeenCalledWith(4001,'Session expired'))
 expect(onMessage).not.toHaveBeenCalled()
})

it('delivers authenticated early frames and frames received during setup once, in order, after initialization', async () => {
  const { EventEmitter } = await import('node:events')
  const socket = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, bufferedAmount: 0, send: vi.fn(), close: vi.fn() })
  let complete!: () => void
  const setup = new Promise<void>(resolve => { complete = resolve })
  const received: string[] = []
  const authorizeMessage = vi.fn().mockResolvedValue(true)
  const attached = attachWs(socket as unknown as WebSocket, {
    onOpen: async ctx => { ctx.send({ t: 'claude.active', turns: [] }); await setup; received.push('initialized') },
    onMessage: async message => { received.push(message.t) },
    onBinary: data => { received.push(data.toString()) }
  }, { authorizeMessage, initialFrames: [[Buffer.from('{"t":"audio.start","sampleRate":16000}'), false]] })
  socket.emit('message', Buffer.from('pcm'), true)
  socket.emit('message', Buffer.from('{"t":"audio.stop"}'), false)
  await Promise.resolve()
  expect(received).toEqual([])
  expect(authorizeMessage).not.toHaveBeenCalled()
  complete()
  await attached
  await vi.waitFor(() => expect(received).toEqual(['initialized', 'audio.start', 'pcm', 'audio.stop']))
  expect(authorizeMessage).toHaveBeenCalledTimes(2)
})

it('cleans up a connection closed during initialization without dispatching its queued commands', async () => {
  const { EventEmitter } = await import('node:events')
  const socket = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, bufferedAmount: 0, send: vi.fn(), close: vi.fn() })
  let complete!: () => void
  const setup = new Promise<void>(resolve => { complete = resolve })
  const onMessage = vi.fn(), onClose = vi.fn()
  const attached = attachWs(socket as unknown as WebSocket, { onOpen: () => setup, onMessage, onClose })
  socket.emit('message', Buffer.from('{"t":"audio.stop"}'), false)
  socket.readyState = 3; socket.emit('close')
  expect(onClose).not.toHaveBeenCalled()
  complete(); await attached
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  expect(onMessage).not.toHaveBeenCalled()
})

it('rejects failed initialization without running buffered commands', async () => {
  const { EventEmitter } = await import('node:events')
  const socket = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, bufferedAmount: 0, send: vi.fn(), close: vi.fn() })
  const onMessage = vi.fn()
  await expect(attachWs(socket as unknown as WebSocket, {
    onOpen: async () => { throw Error('setup failed') }, onMessage
  }, { initialFrames: [[Buffer.from('{"t":"audio.stop"}'), false]] })).rejects.toThrow('setup failed')
  await Promise.resolve()
  expect(socket.close).toHaveBeenCalledTimes(1)
  expect(onMessage).not.toHaveBeenCalled()
})
