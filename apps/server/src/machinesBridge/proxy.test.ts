// Полнота списка прокси машин: каждый путь роутов машин и переноса хранилищ (буквальный или через `REST.*`)
// должен попадать под один из `MACHINES_PROXY_PREFIXES` — иначе в режиме `remote` запрос у ядра получит 404.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { FastifyInstance } from 'fastify'
import type { WebSocket } from 'ws'
import { MACHINES_PROXY_PREFIXES, registerAgentWsProxy } from './proxy.js'

const srcDir = join(__dirname, '..')
const FILES = ['routes/agents.ts', 'storageMigration/routes.ts']

function restPaths(): Map<string, string> {
  const proto = readFileSync(join(srcDir, '..', '..', '..', 'packages', 'shared', 'src', 'protocol.ts'), 'utf8')
  const block = /export const REST = \{([\s\S]*?)\n\}/.exec(proto)![1]!
  const out = new Map<string, string>()
  for (const m of block.matchAll(/^\s+(\w+):\s*(?:\([^)]*\)\s*=>\s*)?\n?\s*[`'"](\/[^`'"$]*)/gm)) out.set(m[1]!, m[2]!)
  return out
}

/** Префикс с параметром (`/api/conversations/:id/storage`) сравнивается по сегментам. */
function covered(path: string): boolean {
  const segs = path.split('/')
  return MACHINES_PROXY_PREFIXES.some((prefix) => {
    const p = prefix.split('/')
    return p.length <= segs.length && p.every((seg, i) => seg.startsWith(':') || seg === segs[i])
  })
}

describe('agent proxy liveness', () => {
  it('keeps both streaming legs alive while pong waits behind data', async () => {
    vi.useFakeTimers()
    const makeSocket = () => Object.assign(new EventEmitter(), {
      OPEN: 1, readyState: 1, close: vi.fn(), send: vi.fn(), ping: vi.fn(), terminate: vi.fn()
    })
    const upstream = makeSocket()
    const downstream = makeSocket()
    const route = vi.fn()
    const app = { register: (setup: (scope: unknown) => void) => setup({ get: route }) }
    try {
      registerAgentWsProxy(app as unknown as FastifyInstance, {
        machinesUrl: 'http://machines', connect: () => upstream as unknown as WebSocket
      })
      route.mock.calls[0]![2](downstream, { headers: {}, socket: {}, log: { warn: vi.fn() } })
      upstream.emit('open')
      await vi.advanceTimersByTimeAsync(15_000)
      for (let i = 0; i < 12; i++) {
        await vi.advanceTimersByTimeAsync(10_000)
        upstream.emit('message', Buffer.from('response'), false)
        downstream.emit('message', Buffer.from('output'), false)
      }
      expect(upstream.terminate).not.toHaveBeenCalled()
      expect(downstream.terminate).not.toHaveBeenCalled()
      upstream.emit('pong', Buffer.from(upstream.ping.mock.calls[0]![0]))
      downstream.emit('pong', Buffer.from(downstream.ping.mock.calls[0]![0]))
      upstream.emit('close', 4009)
      expect(downstream.close).toHaveBeenCalledWith(4009)
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it.each(['upstream', 'downstream'])('terminates both legs when %s stops answering', async silent => {
    vi.useFakeTimers()
    const makeSocket = () => Object.assign(new EventEmitter(), {
      OPEN: 1, readyState: 1, close: vi.fn(), send: vi.fn(), ping: vi.fn(), terminate: vi.fn()
    })
    const upstream = makeSocket()
    const downstream = makeSocket()
    const route = vi.fn()
    const app = { register: (setup: (scope: unknown) => void) => setup({ get: route }) }
    try {
      registerAgentWsProxy(app as unknown as FastifyInstance, {
        machinesUrl: 'http://machines',
        connect: () => upstream as unknown as WebSocket
      })
      route.mock.calls[0]![2](downstream, { headers: {}, socket: {}, log: { warn: vi.fn() } })
      upstream.emit('open')
      await vi.advanceTimersByTimeAsync(15_000)
      const healthy = silent === 'upstream' ? downstream : upstream
      healthy.emit('pong', Buffer.from(healthy.ping.mock.calls[0]![0]))
      await vi.advanceTimersByTimeAsync(45_000)
      expect(upstream.terminate).toHaveBeenCalledTimes(1)
      expect(downstream.terminate).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
})

describe('MACHINES_PROXY_PREFIXES', () => {
  it('покрывает каждый роут машин и переноса хранилищ', () => {
    const rest = restPaths()
    const missing: string[] = []
    for (const file of FILES) {
      const text = readFileSync(join(srcDir, file), 'utf8')
      for (const m of text.matchAll(/\.(?:get|post|put|delete|patch|all)(?:<[^(]*?>)?\(\s*(?:[`'"](\/[^`'"$]*)|REST\.(\w+))/g)) {
        const path = m[1] ?? rest.get(m[2]!)
        if (!path) { missing.push(`${file}: REST.${m[2]} не найден в protocol.ts`); continue }
        if (!path.startsWith('/api/')) continue
        if (!covered(path)) missing.push(`${file}: ${path}`)
      }
    }
    expect(missing).toEqual([])
  })
})
