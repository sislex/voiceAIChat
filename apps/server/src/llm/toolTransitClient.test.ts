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

it('relays the Chat file-only endpoint without adding provider tools', () => {
  const { client, sockets } = harness()
  client.start()
  sockets[0]!.ready('files')
  const prepared = client.prepare({ prompt: 'Read the image', model: 'm', sessionId: null,
    toolOnly: true, executionDisabled: true, historyMcpUrl: 'http://app/mcp/history?turn=secret' })
  expect(prepared?.req.historyMcpUrl).toMatch(/^transit:/)
  expect(prepared?.req).toMatchObject({ toolOnly: true, executionDisabled: true, transit: { id: 'files' } })
  expect(prepared?.req.remote).toBeUndefined()
  expect(prepared?.req.kbMcpUrl).toBeUndefined()
  prepared?.release()
  client.stop()
})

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

function refusedRun(client: ToolTransitClient, fetchImpl: typeof fetch): Promise<string> {
  const llm = new RemoteLlmClient({ kind: 'claude', baseUrl: 'http://provider.test/api/model-runner', fetchImpl, transit: client })
  return new Promise<string>((resolve) => {
    llm.send({ prompt: 'hi', model: 'm', sessionId: null, kbMcpUrl: 'http://127.0.0.1:1/mcp/kb' } as never, {
      onDelta: () => {}, onDone: () => resolve('done'), onError: resolve
    } as never)
  })
}

it('reconnects and sends the refused run once more over the new connection', async () => {
  const { client, sockets, events } = harness()
  client.start()
  sockets[0]!.ready('one')
  const transits: unknown[] = []
  const fetchImpl = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
    transits.push((JSON.parse(String(init?.body)) as { transit?: { id?: string } }).transit?.id)
    if (transits.length === 1) {
      // The provider acknowledges the new connection while the refusal is on its way back.
      queueMicrotask(() => queueMicrotask(() => sockets[1]?.ready('two')))
      setTimeout(() => sockets[1]?.ready('two'), 5)
      return new Response(JSON.stringify({ error: 'tool_transit_unavailable' }), { status: 409 })
    }
    return new Response('boom', { status: 500 })
  })
  const failure = await refusedRun(client, fetchImpl as unknown as typeof fetch)
  expect(transits).toEqual(['one', 'two'])
  expect(failure).not.toBe(TOOL_TRANSIT_UNAVAILABLE_MESSAGE)
  expect(sockets[0]!.terminated).toBe(true)
  expect(events).toContain('tool_transit_refused')
  expect(client.available()).toBe(true)
  client.stop()
})

it('reports the unavailable transit when the provider refuses the resent run too', async () => {
  const { client, sockets } = harness()
  client.start()
  sockets[0]!.ready('one')
  const fetchImpl = vi.fn(async () => {
    setTimeout(() => sockets.at(-1)?.ready('next'), 5)
    return new Response(JSON.stringify({ error: 'tool_transit_unavailable' }), { status: 409 })
  })
  const failure = await refusedRun(client, fetchImpl as unknown as typeof fetch)
  expect(failure).toBe(TOOL_TRANSIT_UNAVAILABLE_MESSAGE)
  expect(fetchImpl).toHaveBeenCalledTimes(2)
  client.stop()
})

it('omits only masks for absent servers in lean parallel requests', () => {
  const { client, sockets } = harness()
  client.start()
  sockets[0]!.ready('lean')
  const disallowedTools = ['mcp__history__*', 'mcp__make_design_*__*', 'Bash', 'mcp__kb__search']
  const req = { prompt: 'Check', model: 'm', sessionId: null, makeMcpUrl: 'http://app/make?ro=1', disallowedTools }
  for (const previewMcpUrl of [undefined, 'http://app/browser']) {
    const run = client.prepare({ ...req, previewMcpUrl })
    expect(run?.req.disallowedTools).toEqual(['Bash', 'mcp__kb__search'])
    expect(run?.req.makeMcpUrl).toMatch(/^transit:/)
    expect(run?.req.historyMcpUrl).toBeUndefined()
    expect(run?.req.makeSources).toBeUndefined()
    run?.release()
  }
  const connected = client.prepare({ ...req, historyMcpUrl: 'http://app/history' })
  expect(connected?.req.disallowedTools).toEqual(['mcp__history__*', 'Bash', 'mcp__kb__search'])
  expect(req.disallowedTools).toHaveLength(4)
  connected?.release()
  client.stop()
})
