import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import type { QueueAction, QueueContext, QueueRequest } from '@sislexa/agent-contracts'
import { AgentRegistry } from '../agents/registry.js'
import { registerRemoteBashMcp } from './remoteBashMcp.js'
import { cancelRunJobs, queueClient, queueKind, runContext } from './commandQueue.js'

it('classifies scripts and direct binaries without queuing ordinary shell work', () => {
  for (const command of ['npm run gate:fast', 'npm test', 'yarn workspace web run build', 'npm run "test:unit"', 'CI="a b" npx tsc', 'npx vitest run', 'pnpm exec tsc', 'npm run -w web build', 'cd dir && ./node_modules/.bin/vitest'])
    expect(queueKind(command)).toBe('heavy')
  for (const command of ['npm run perf', 'pnpm bench', 'npm run test:performance', 'vitest bench', 'npm run gate && npm run bench'])
    expect(queueKind(command)).toBe('exclusive')
  for (const command of ['git status', 'echo test', 'ls build', 'test -f package.json']) expect(queueKind(command)).toBeUndefined()
})

it('correlates responses by machine, rejects disconnects and never replays requests', async () => {
  const registry = new AgentRegistry()
  const sent: QueueRequest[] = []
  registry.register('a', 'A', { send: data => sent.push(JSON.parse(data)), close() {} },
    undefined, '0.38.0', undefined, undefined, { commandQueue: true })
  const result = registry.queue('a', runContext('r'), { action: 'list' })
  const requestId = sent[0].requestId
  expect(sent[0]).toMatchObject({ t: 'queue.request', action: 'list', context: runContext('r') })
  await registry.handleMessage('b', { t: 'queue.result', requestId, result: 'wrong' })
  await registry.handleMessage('a', { t: 'queue.result', requestId, result: 'correct' })
  expect(await result).toBe('correct')
  const lost = registry.queue('a', runContext('r'), { action: 'list' })
  registry.unregister('a')
  await expect(lost).rejects.toThrow('Unknown')
  expect(sent).toHaveLength(2)
})

const active = { jobId: 'job', state: 'queued', position: 3, revision: 1 }

it('uses the agent job across MCP servers, with a separate wait budget and no exec retry', async () => {
  const registry = new AgentRegistry()
  vi.spyOn(registry, 'capabilitiesOf').mockReturnValue({ commandQueue: true })
  const exec = vi.spyOn(registry, 'exec')
  let current = active
  const queue = vi.spyOn(registry, 'queue').mockImplementation(async (_id: string, _context: QueueContext, action: QueueAction) => {
    if (action.action === 'run') return { jobId: 'job' }
    if (action.action === 'output') return { data: 'log', position: 2, next: 5, truncated: false, done: true }
    return current
  })
  async function call(name: string, args: object) {
    const app = Fastify()
    registerRemoteBashMcp(app, registry, 'secret')
    try {
      const res = await app.inject({
        method: 'POST', url: '/mcp/remote-bash?k=secret&agent=m5&run=r&cwd=/repo',
        headers: { accept: 'application/json, text/event-stream' },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }
      })
      expect(res.statusCode).toBe(200)
      return res.json().result
    } finally { await app.close() }
  }
  const command = 'npm run test:performance'
  const result = await call('bash', { command, priority: 8, exclusive: false, timeout_ms: 300000 })
  expect(result.isError).toBe(false)
  expect(result.content[0].text).toContain('"position":3')
  expect(result.content[0].text).toContain('queue_status')
  expect(queue).toHaveBeenCalledWith('m5', runContext('r'), {
    action: 'run', job: { command, priority: 8, exclusive: true, cwd: '/repo', timeoutMs: 300000 }
  })
  expect(queue.mock.calls[2][2]).toMatchObject({ action: 'wait', jobId: 'job', revision: 1 })
  const args = { jobId: 'job' }
  current = { ...active, state: 'completed' }
  expect((await call('queue_status', args)).isError).toBe(true)
  current = { ...active, state: 'unknown' }
  expect((await call('queue_status', args)).isError).toBe(true)
  current = Object.assign({}, active, { state: 'completed', exitCode: 0, outputTail: 'passed' })
  expect((await call('queue_status', args)).isError).toBe(false)
  expect((await call('queue_output', { ...args, position: 2 })).content[0].text).toContain('log')
  await call('queue_cancel', args)
  expect(queue).toHaveBeenCalledWith('m5', runContext('r'), { action: 'cancel', jobId: 'job' })
  expect(queue.mock.calls.filter(c => c[2].action === 'run')).toHaveLength(1)
  await call('queue_run', { command: 'echo ok', exclusive: true })
  expect(queue).toHaveBeenCalledWith('m5', runContext('r'), expect.objectContaining({ action: 'run', job: expect.objectContaining({ exclusive: true }) }))
  expect(exec).not.toHaveBeenCalled()
})

it('does not submit after cancellation and closes the cancellation race during submission', async () => {
  const registry = new AgentRegistry()
  const queue = vi.spyOn(registry, 'queue').mockResolvedValue({ ...active, state: 'cancelled' })
  const client = queueClient(registry, 'm5', runContext('r'), 100, s => s)
  const job = { command: 'npm test', cwd: '/repo', timeoutMs: 1000 }
  const cancelled = vi.fn(async () => true)
  expect((await client.run(job, 0, cancelled)).isError).toBe(true)
  expect(queue).not.toHaveBeenCalled()
  cancelled.mockResolvedValueOnce(false)
  await client.run(job, 0, cancelled)
  expect(queue.mock.calls.map(call => call[2])).toEqual([
    { action: 'run', job }, { action: 'cancel', jobId: 'job' }
  ])
})

it('keeps the byte cursor usable when Core limits a completed Unicode log', async () => {
  const registry = new AgentRegistry()
  vi.spyOn(registry, 'queue').mockResolvedValueOnce({
    data: 'я🚀ok', position: 0, next: 8, truncated: false, done: true
  }).mockResolvedValueOnce({ data: 'ok', position: 6, next: 8, truncated: false, done: true })
  const client = queueClient(registry, 'm5', runContext('r'), 2, s => s)
  const page = async (position: number) => JSON.parse((await client.inspect('output', 'job', position)).content[0].text)
  const first = await page(0)
  expect(first).toMatchObject({ data: 'я🚀', next: 6, done: false })
  expect(await page(first.next)).toMatchObject({ data: 'ok', next: 8, done: true })
})

it('cancels only active jobs in the cancelled run on capable agents', async () => {
  const registry = new AgentRegistry()
  vi.spyOn(registry, 'onlineIds').mockReturnValue(new Set(['old', 'm5']))
  vi.spyOn(registry, 'capabilitiesOf').mockImplementation(id => ({ commandQueue: id === 'm5' }))
  const queue = vi.spyOn(registry, 'queue').mockResolvedValue({ jobs: [active, { jobId: 'done', state: 'completed' }] })
  await cancelRunJobs(registry, 'r')
  expect(queue.mock.calls).toEqual([
    ['m5', runContext('r'), { action: 'list' }],
    ['m5', runContext('r'), { action: 'cancel', jobId: 'job' }]
  ])
})

it('holds the call through an unchanged wait and answers only when the job ends', async () => {
  vi.useFakeTimers()
  try {
    const registry = new AgentRegistry()
    let waits = 0
    const queue = vi.spyOn(registry, 'queue').mockImplementation(async (_id, _context, action) => {
      if (action.action === 'run') return { jobId: 'job' }
      if (action.action !== 'wait') return active
      await new Promise(resolve => setTimeout(resolve, action.waitMs))
      return ++waits < 3 ? active : { ...active, state: 'completed', exitCode: 0, revision: 2 }
    })
    const result = queueClient(registry, 'm5', runContext('r'), 100, s => s).run({ command: 'npm test', cwd: '/r', timeoutMs: 300_000 }, 300_000)
    await vi.advanceTimersByTimeAsync(60_000)
    expect((await result).content[0].text).toContain('completed')
    expect(queue.mock.calls.filter(call => call[2].action === 'wait')).toHaveLength(3)
  } finally { vi.useRealTimers() }
})

it('cancels the job when the waiting caller goes away', async () => {
  const registry = new AgentRegistry()
  const abort = new AbortController()
  const queue = vi.spyOn(registry, 'queue').mockImplementation(async (_id, _context, action) => {
    if (action.action === 'run') return { jobId: 'job' }
    if (action.action === 'wait') abort.abort()
    return active
  })
  await queueClient(registry, 'm5', runContext('r'), 100, s => s).run({ command: 'npm test', cwd: '/r', timeoutMs: 1000 }, 1000, undefined, abort.signal)
  expect(queue).toHaveBeenCalledWith('m5', runContext('r'), { action: 'cancel', jobId: 'job' })
})
