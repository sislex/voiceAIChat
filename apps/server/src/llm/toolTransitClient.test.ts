import { afterEach, expect, it, vi } from 'vitest'
import { ToolTransitClient, type TransitClientSocket } from './toolTransitClient.js'
import { RemoteLlmClient, TOOL_TRANSIT_UNAVAILABLE_MESSAGE } from './remoteClient.js'

class FakeSocket implements TransitClientSocket {
  readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>()
  pings = 0
  terminated = false
  /** A dead peer never answers; a live one answers every ping. */
  answers = true
  send(): void { /* frames are not inspected here */ }
  close(): void { this.emit('close') }
  terminate(): void { this.terminated = true }
  ping(): void { this.pings++; if (this.answers) this.emit('pong') }
  on(event: string, listener: (...args: unknown[]) => void): unknown {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener])
    return this
  }
  emit(event: string, ...args: unknown[]): void { for (const listener of this.listeners.get(event) ?? []) listener(...args) }
  ready(id: string): void { this.emit('message', JSON.stringify({ t: 'ready', id })) }
}

function harness(heartbeatMs = 1000) {
  const sockets: FakeSocket[] = []
  const events: string[] = []
  const client = new ToolTransitClient({
    baseUrl: 'http://provider.test/api/model-runner', heartbeatMs, reconnectMs: 5000,
    connect: () => { const socket = new FakeSocket(); sockets.push(socket); return socket },
    log: event => events.push(event)
  })
  return { client, sockets, events }
}

afterEach(() => { vi.useRealTimers() })

it('keeps a connection that answers the liveness probe', async () => {
  vi.useFakeTimers()
  const { client, sockets } = harness()
  client.start()
  sockets[0]!.ready('one')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(client.available()).toBe(true)
  expect(sockets).toHaveLength(1)
  expect(sockets[0]!.pings).toBeGreaterThan(5)
  client.stop()
})

it('drops a connection whose peer went silent and opens a new one', async () => {
  vi.useFakeTimers()
  const { client, sockets, events } = harness()
  client.start()
  const first = sockets[0]!
  first.ready('one')
  first.answers = false
  await vi.advanceTimersByTimeAsync(3000)
  expect(first.terminated).toBe(true)
  expect(client.available()).toBe(false)
  expect(events).toContain('tool_transit_stale')
  await vi.advanceTimersByTimeAsync(5000)
  expect(sockets).toHaveLength(2)
  sockets[1]!.ready('two')
  expect(client.available()).toBe(true)
  // A late event of the dropped socket must not disturb its successor.
  first.emit('close')
  expect(client.available()).toBe(true)
  client.stop()
})

it('reconnects at once when the provider refuses a run of this connection', async () => {
  const { client, sockets, events } = harness()
  client.start()
  sockets[0]!.ready('one')
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: 'tool_transit_unavailable' }), { status: 409 }))
  const llm = new RemoteLlmClient({ kind: 'claude', baseUrl: 'http://provider.test/api/model-runner', fetchImpl: fetchImpl as unknown as typeof fetch, transit: client })
  const failure = await new Promise<string>((resolve) => {
    llm.send({ prompt: 'hi', model: 'm', sessionId: null, kbMcpUrl: 'http://127.0.0.1:1/mcp/kb' } as never, {
      onDelta: () => {}, onDone: () => resolve('done'), onError: resolve
    } as never)
  })
  expect(failure).toBe(TOOL_TRANSIT_UNAVAILABLE_MESSAGE)
  expect(sockets[0]!.terminated).toBe(true)
  expect(events).toContain('tool_transit_refused')
  expect(sockets).toHaveLength(2)
  sockets[1]!.ready('two')
  expect(client.available()).toBe(true)
  client.stop()
})
