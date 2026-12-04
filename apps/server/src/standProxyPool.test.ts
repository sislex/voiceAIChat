import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, request } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { StandProxy, TUNNEL_POOL_SIZE } from './standProxy.js'

const cleanup: Array<() => unknown> = []
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn() })

async function freePort(): Promise<number> {
  const server = createServer(); server.listen(0, '127.0.0.1')
  await new Promise(r => server.once('listening', r))
  const port = (server.address() as AddressInfo).port
  await new Promise(r => server.close(r)); return port
}

describe('stand proxy tunnel pool', () => {
  it('reuses kept-alive tunnels, bounds parallel tunnels and caches the access check', async () => {
    let inFlight = 0, peak = 0
    const gateway = createServer((req, res) => {
      inFlight++; peak = Math.max(peak, inFlight)
      setTimeout(() => { inFlight--; res.end(req.url) }, 20)
    })
    gateway.listen(0, '127.0.0.1'); await new Promise(r => gateway.once('listening', r))
    const gatewayPort = (gateway.address() as AddressInfo).port
    cleanup.push(() => { gateway.closeAllConnections(); return new Promise(r => gateway.close(r)) })
    const leasePort = await freePort()
    const tunnel = vi.fn(() => connect(gatewayPort, '127.0.0.1'))
    const session = vi.fn(async () => 'alice')
    const member = vi.fn(async () => true)
    const proxy = new StandProxy({ secret: 's', ports: [leasePort], member, session, stand: async () => ({ machineId: 'm', gatewayPort }) as never, connect: tunnel })
    cleanup.push(() => proxy.close())
    await proxy.access('alice', 'p', 's', '127.0.0.1')
    member.mockClear()
    const get = (path: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port: leasePort, path, headers: { cookie: 'vc_session=alice' } }, res => {
        let body = ''; res.on('data', c => { body += c }); res.on('end', () => resolve({ status: res.statusCode!, body }))
      })
      req.on('error', reject); req.end()
    })
    expect(await get('/one')).toEqual({ status: 200, body: '/one' })
    await new Promise(r => setTimeout(r, 10))
    expect(await get('/two')).toEqual({ status: 200, body: '/two' })
    expect(tunnel).toHaveBeenCalledTimes(1)
    const results = await Promise.all(Array.from({ length: 60 }, (_, i) => get('/m' + i)))
    expect(results.every((r, i) => r.status === 200 && r.body === '/m' + i)).toBe(true)
    expect(tunnel.mock.calls.length).toBeLessThanOrEqual(TUNNEL_POOL_SIZE)
    expect(peak).toBeLessThanOrEqual(TUNNEL_POOL_SIZE)
    // A stand closing idle keep-alive connections (Vite: after 5 s) does not break the next request.
    gateway.closeIdleConnections()
    await new Promise(r => setTimeout(r, 30))
    expect(await get('/after-idle-close')).toEqual({ status: 200, body: '/after-idle-close' })
    // One positive session/access check serves the burst.
    expect(session).toHaveBeenCalledTimes(1)
    expect(member).toHaveBeenCalledTimes(1)
  })

  it('retries a GET once when its pooled tunnel fails before a response', async () => {
    let first = true
    const gateway = createServer((req, res) => {
      if (req.url === '/flaky' && first) { first = false; req.socket.destroy(); return }
      res.end(req.url)
    })
    gateway.listen(0, '127.0.0.1'); await new Promise(r => gateway.once('listening', r))
    const gatewayPort = (gateway.address() as AddressInfo).port
    cleanup.push(() => { gateway.closeAllConnections(); return new Promise(r => gateway.close(r)) })
    const leasePort = await freePort()
    const proxy = new StandProxy({ secret: 's', ports: [leasePort], member: async () => true, session: async () => 'alice', stand: async () => ({ machineId: 'm', gatewayPort }) as never, connect: () => connect(gatewayPort, '127.0.0.1') })
    cleanup.push(() => proxy.close())
    await proxy.access('alice', 'p', 's', '127.0.0.1')
    const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port: leasePort, path: '/flaky', headers: { cookie: 'vc_session=alice' } }, res => {
        let body = ''; res.on('data', c => { body += c }); res.on('end', () => resolve({ status: res.statusCode!, body }))
      })
      req.on('error', reject); req.end()
    })
    expect(result).toEqual({ status: 200, body: '/flaky' })
  })
})
