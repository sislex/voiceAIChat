import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, request } from 'node:http'
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib'
import { connect, type Socket } from 'node:net'
import { once } from 'node:events'
import { WebSocket, WebSocketServer } from 'ws'
import Fastify from 'fastify'
import { AgentRegistry } from './agents/registry.js'
import { AGENT_VERSION } from '@sislexa/agent-contracts'
import { ACCESS_CACHE_MS, IDLE_MS, StandProxy, proxyPorts, registerStandProxy, standCookies, standHeaders, standFrameHeaders } from './standProxy.js'

const ports = (process.env.DELIVERY_PORTS?.match(/\d+/g) ?? ['24016', '24017', '24018', '24019']).map(Number)
const cleanup: Array<() => Promise<unknown> | unknown> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
function deps() {
  return { secret: 'stand-proxy-test-secret', ports: [ports[0]!], member: vi.fn(async () => true), stand: vi.fn(async () => ({ machineId: 'm', gatewayPort: ports[3]! })),
    session: vi.fn(async (cookie: string) => cookie.includes('vc_session=alice') ? 'alice' : cookie.includes('vc_session=bob') ? 'bob' : null),
    connect: vi.fn(() => { throw new Error('No tunnel') }) }
}
describe('stand proxy policy', () => {
  it('preserves cookie keys across restarts and isolates every lease identity field and secret', async () => {
    const gateway = createServer((req, res) => {
      res.setHeader('set-cookie', 'vc_session=stand; Path=/; HttpOnly')
      res.end(req.headers.cookie ?? '')
    })
    await new Promise<void>((resolve, reject) => { gateway.once('error', reject); gateway.listen(ports[3], '127.0.0.1', resolve) })
    cleanup.push(() => { gateway.closeAllConnections(); return new Promise<void>(resolve => gateway.close(() => resolve())) })
    const open = async (overrides: {
      secret?: string; user?: string; project?: string; stand?: string; host?: string;
      port?: number; inject?: 'make-inspector'; listener?: number; cookie?: string
    } = {}) => {
      const user = overrides.user ?? 'alice'
      const proxy = new StandProxy({
        ...deps(), secret: overrides.secret ?? deps().secret, ports: [overrides.listener ?? ports[0]!],
        connect: () => connect(ports[3]!, '127.0.0.1')
      })
      try {
        const lease = await proxy.access(user, overrides.project ?? 'p', overrides.stand ?? 's',
          overrides.host ?? '127.0.0.1:25273', overrides.port, { inject: overrides.inject })
        // Connect locally even when testing a different parent hostname.
        const url = new URL(lease.url); url.hostname = '127.0.0.1'
        const response = await fetch(url, { headers: {
          cookie: 'vc_session=' + user + (overrides.cookie ? '; ' + overrides.cookie : ''), connection: 'close'
        } })
        expect(response.status).toBe(200)
        const cookie = response.headers.get('set-cookie')!.split(';')[0]!
        const key = /^sxs_([a-f0-9]{32})_vc_session=stand$/.exec(cookie)?.[1]
        expect(key).toBeDefined()
        return { cookie, key, body: await response.text() }
      } finally { await proxy.close() }
    }
    const first = await open()
    const restarted = await open({ cookie: first.cookie, listener: ports[1] })
    expect(restarted.key).toBe(first.key)
    expect(restarted.cookie).toBe(first.cookie)
    expect(restarted.body).toBe('vc_session=stand')
    // Core and proxy listener ports do not affect host-scoped cookie identity.
    expect((await open({ host: '127.0.0.1:25274' })).key).toBe(first.key)
    for (const variant of [
      { user: 'bob' }, { project: 'other-project' }, { stand: 'other-stand' },
      { host: 'localhost:25273' }, { port: ports[3] }, { inject: 'make-inspector' as const },
      { secret: 'different-secret' }
    ]) {
      const isolated = await open({ ...variant, cookie: first.cookie })
      expect(isolated.key).not.toBe(first.key)
      expect(isolated.body).toBe('')
    }
  })

  it('rewrites every CSP policy while preserving explicit denial and unrelated headers', () => {
    const parent = 'http://127.0.0.1:25273', lease = 'http://127.0.0.1:28810'
    const allowed = "frame-ancestors 'self' " + parent + ' ' + lease
    const headers = {
      'content-security-policy': ["default-src 'self'; frame-ancestors 'self'", "frame-ancestors 'none', frame-ancestors 'self'; img-src *"],
      'x-frame-options': 'SAMEORIGIN',
      'content-security-policy-report-only': "frame-ancestors 'none'",
    }
    expect(standFrameHeaders(headers, parent, lease)).toEqual({
      'content-security-policy': ["default-src 'self'; " + allowed, "frame-ancestors 'none', " + allowed + '; img-src *'],
      'content-security-policy-report-only': "frame-ancestors 'none'",
    })
    expect(headers['x-frame-options']).toBe('SAMEORIGIN')
    expect(standFrameHeaders({ 'content-security-policy': allowed }, parent, lease)['content-security-policy']).toBe(allowed)
    expect(standFrameHeaders({ 'x-frame-options': 'DENY' }, parent, lease)).toEqual({ 'x-frame-options': 'DENY' })
    expect(standFrameHeaders({ 'content-security-policy': "default-src 'self'" }, parent, lease)).toEqual({ 'content-security-policy': "default-src 'self'" })
  })

  it.each([1023, 65536, 6006.5, '6006', null])('rejects invalid target port %s at the route', async port => {
    const d = deps(); const proxy = new StandProxy(d)
    const app = Fastify(); registerStandProxy(app, proxy, d.session); cleanup.push(() => app.close())
    const response = await app.inject({ method: 'POST', url: '/api/dev-stand-access', headers: { cookie: 'vc_session=alice' }, payload: { projectId: 'p', standId: 's', port } })
    expect(response.statusCode).toBe(400)
    expect(d.stand).not.toHaveBeenCalled()
  })
  it('parses disabled and bounded ranges', () => {
    expect(proxyPorts('')).toEqual([]); expect(proxyPorts('8790-8794')).toEqual([8790, 8791, 8792, 8793, 8794])
    for (const input of ['0', '65536', '5-4', 'x', '1-65535']) expect(() => proxyPorts(input)).toThrow()
  })
  it('isolates cookies, credentials and host/origin in both directions', () => {
    const headers = standHeaders({ host: 'core:8790', origin: 'http://core:8790', cookie: 'vc_session=secret; sxs_other_session=bad; sxs_key_vc_session=stand; sxs_key_theme=dark', authorization: 'Bearer secret', 'x-vc-csrf': 'secret' }, 'key', 'http://core:8790', 9000)
    expect(headers).toEqual({ host: '127.0.0.1:9000', origin: 'http://127.0.0.1:9000', cookie: 'vc_session=stand; theme=dark' })
    expect(standHeaders({ origin: 'http://foreign' }, 'key', 'http://core', 9000).origin).toBe('http://foreign')
    const swapped = standHeaders({ cookie: 'vc_csrf=core-token; sxs_key_vc_csrf=stand-token; sxs_key_vc_session=s', 'x-vc-csrf': 'core-token' }, 'key', 'http://core', 9000)
    expect(swapped['x-vc-csrf']).toBe('stand-token')
    expect(swapped.cookie).toBe('vc_csrf=stand-token; vc_session=s')
    expect(standHeaders({ cookie: 'vc_csrf=core-token', 'x-vc-csrf': 'core-token' }, 'key', 'http://core', 9000)['x-vc-csrf']).toBeUndefined()
    expect(standCookies(['vc_session=x; Domain=core; Path=/; HttpOnly; SameSite=Lax', '__Secure-vc_session=y; Secure'], 'key')).toEqual(['sxs_key_vc_session=x; Path=/; HttpOnly; SameSite=Lax', 'sxs_key___Secure-vc_session=y; Secure'])
  })
  it('rewrites only the exact HTTPS lease Origin to the HTTP gateway', () => {
    expect(standHeaders({ origin: 'https://core:8790' }, 'key', 'https://core:8790', 9000).origin).toBe('http://127.0.0.1:9000')
    for (const origin of ['http://core:8790', 'https://core:8791', 'https://foreign']) {
      expect(standHeaders({ origin }, 'key', 'https://core:8790', 9000).origin).toBe(origin)
    }
  })
  it('tells which stand is behind a proxied page of its user', async () => {
    const proxy = new StandProxy(deps()); cleanup.push(() => proxy.close())
    const { url } = await proxy.access('alice', 'p', 's', '127.0.0.1:25273')
    expect(proxy.standOf('alice', url + '#/chat')).toBe('http://localhost:' + ports[3])
    expect(proxy.standOf('bob', url)).toBeUndefined()
    expect(proxy.standOf('alice', 'http://127.0.0.1:25273/')).toBeUndefined()
    expect(proxy.standOf('alice', 'not a page')).toBeUndefined()
  })
  it('checks membership before Kanban, fails disabled, registers outside projects', async () => {
    const d = deps(); d.ports = []; const proxy = new StandProxy(d); cleanup.push(() => proxy.close())
    d.member.mockResolvedValue(false)
    await expect(proxy.access('alice', 'p', 's', 'core')).rejects.toMatchObject({ statusCode: 403 })
    expect(d.stand).not.toHaveBeenCalled()
    d.member.mockResolvedValue(true)
    await expect(proxy.access('alice', 'p', 's', 'core')).rejects.toMatchObject({ statusCode: 503, message: 'stand_proxy_unavailable' })
    const app = Fastify(); registerStandProxy(app, proxy, d.session); cleanup.push(() => app.close())
    expect((await app.inject({ method: 'POST', url: '/api/dev-stand-access', payload: { projectId: 'p', standId: 's' } })).statusCode).toBe(401)
    expect((await app.inject({ method: 'POST', url: '/api/dev-stand-access', headers: { cookie: 'vc_session=alice' }, payload: { projectId: 'p', standId: 's' } })).statusCode).toBe(503)
  })
})
describe('stand proxy listeners', () => {
  it('authenticates Bearer leases and upgrades without leaking Core credentials to the stand', async () => {
    const seen: Array<{ url?: string; authorization?: string; cookie?: string }> = []
    const gateway = createServer((req, res) => {
      seen.push({ url: req.url, authorization: req.headers.authorization, cookie: req.headers.cookie })
      res.setHeader('set-cookie', 'vc_session=stand; Path=/; HttpOnly')
      res.end('stand')
    })
    await new Promise<void>(resolve => gateway.listen(ports[3], '127.0.0.1', resolve))
    cleanup.push(() => { gateway.closeAllConnections(); return new Promise<void>(resolve => gateway.close(() => resolve())) })
    const wss = new WebSocketServer({ noServer: true })
    cleanup.push(() => wss.close())
    gateway.on('upgrade', (req, socket, head) => {
      seen.push({ url: req.url, authorization: req.headers.authorization, cookie: req.headers.cookie })
      wss.handleUpgrade(req, socket, head, ws => ws.on('message', data => ws.send(data)))
    })
    const d = deps()
    const session = vi.fn(async (cookie: string, authorization?: string) =>
      authorization ? authorization === 'Bearer alice-token' ? 'alice' : authorization === 'Bearer bob-token' ? 'bob' : null : d.session(cookie))
    const inspectorScript = vi.fn(async () => ({ statusCode: 200, headers: {}, body: Buffer.from('inspector') }))
    let now = Date.now()
    const proxy = new StandProxy({ ...d, session, inspectorScript, now: () => now, connect: () => connect(ports[3]!, '127.0.0.1') })
    cleanup.push(() => proxy.close())
    const app = Fastify()
    registerStandProxy(app, proxy, session)
    cleanup.push(() => app.close())
    const access = await app.inject({ method: 'POST', url: '/api/dev-stand-access',
      headers: { authorization: 'Bearer alice-token' }, payload: { projectId: 'p', standId: 's' } })
    expect(access.statusCode).toBe(200)
    const lease = access.json<{ url: string }>()
    // Warm the cookie cache: an explicit Bearer must still be checked independently.
    expect((await fetch(lease.url, { headers: { cookie: 'vc_session=alice', connection: 'close' } })).status).toBe(200)
    for (const authorization of ['Bearer bob-token', 'Bearer invalid']) {
      // Another user's Bearer wins over the cookie; an unknown one is denied on its own.
      const headers: Record<string, string> = { authorization, connection: 'close' }
      if (authorization === 'Bearer bob-token') headers.cookie = 'vc_session=alice'
      const denied = await fetch(lease.url, { headers })
      expect(denied.status).toBe(401)
      const ws = new WebSocket(lease.url.replace('http:', 'ws:'), { headers: { authorization } })
      const status = await new Promise<number>(resolve => {
        ws.on('error', () => {})
        ws.on('unexpected-response', (_req, res) => { res.resume(); resolve(res.statusCode!); ws.terminate() })
      })
      expect(status).toBe(401)
    }
    const response = await fetch(lease.url, { headers: { authorization: 'Bearer alice-token', connection: 'close' } })
    expect(response.status).toBe(200)
    const cookie = response.headers.get('set-cookie')!.split(';')[0]!
    expect(seen.at(-1)).toMatchObject({ authorization: undefined, cookie: undefined })
    const checks = session.mock.calls.length
    expect((await fetch(lease.url, { headers: { authorization: 'Bearer alice-token', connection: 'close' } })).status).toBe(200)
    expect(session).toHaveBeenCalledTimes(checks)
    expect((await fetch(lease.url, { headers: { authorization: 'Bearer bob-token', connection: 'close' } })).status).toBe(401)
    expect((await fetch(lease.url, { headers: { connection: 'close' } })).status).toBe(401)
    const ws = new WebSocket(lease.url.replace('http:', 'ws:') + 'socket', { headers: { authorization: 'Bearer alice-token', cookie } })
    await once(ws, 'open')
    expect(seen.at(-1)).toEqual({ url: '/socket', authorization: undefined, cookie: 'vc_session=stand' })
    const echoed = once(ws, 'message'); ws.send('hello')
    expect((await echoed)[0].toString()).toBe('hello')
    ws.close(); await once(ws, 'close')
    await proxy.release('alice', 's')
    const withInspector = await proxy.access('alice', 'p', 's', '127.0.0.1', undefined, { inject: 'make-inspector' })
    expect((await fetch(withInspector.url + 'api/make/inspector.js', { headers: { authorization: 'Bearer alice-token', connection: 'close' } })).status).toBe(200)
    expect(inspectorScript).toHaveBeenCalledWith('', 'Bearer alice-token')
    d.member.mockResolvedValue(false)
    now += ACCESS_CACHE_MS
    expect((await fetch(withInspector.url, { headers: { authorization: 'Bearer alice-token', connection: 'close' } })).status).toBe(401)
  })

  it.each(['http', 'https'] as const)('allows the Core ancestor through %s leases without weakening explicit denial', async publicScheme => {
    const gateway = createServer((req, res) => {
      if (req.url === '/self') res.setHeader('content-security-policy', "default-src 'self'; frame-ancestors 'self'")
      if (req.url === '/none') {
        res.setHeader('content-security-policy', "frame-ancestors 'none'")
        res.setHeader('x-frame-options', 'SAMEORIGIN')
      }
      if (req.url === '/multiple') res.setHeader('content-security-policy', ["frame-ancestors 'self'", "img-src *; FRAME-ANCESTORS https://trusted.example, frame-ancestors 'self'"])
      if (req.url === '/xfo' || req.url === '/xfo-csp') res.setHeader('x-frame-options', 'sameorigin')
      if (req.url === '/xfo-csp') res.setHeader('content-security-policy', "default-src 'self'")
      res.end('preview')
    })
    await new Promise<void>((resolve, reject) => { gateway.once('error', reject); gateway.listen(ports[3], '127.0.0.1', resolve) })
    cleanup.push(() => { gateway.closeAllConnections(); return new Promise<void>(resolve => gateway.close(() => resolve())) })
    const proxy = new StandProxy({ ...deps(), publicScheme, connect: () => connect(ports[3]!, '127.0.0.1') })
    cleanup.push(() => proxy.close())
    const lease = await proxy.access('alice', 'p', 's', '127.0.0.1:25273')
    const origins = publicScheme + '://127.0.0.1:25273 ' + new URL(lease.url).origin
    const allowed = "frame-ancestors 'self' " + origins
    for (const [path, expected] of [
      ['/self', "default-src 'self'; " + allowed],
      ['/none', "frame-ancestors 'none'"],
      ['/multiple', allowed + ', img-src *; FRAME-ANCESTORS https://trusted.example ' + origins + ', ' + allowed],
      ['/xfo', allowed],
      ['/xfo-csp', "default-src 'self', " + allowed],
      ['/plain', null],
    ] as const) {
      // HTTPS leases are terminated outside this HTTP listener; request Host is not the parent.
      const result = await fetch(lease.url.replace(/^https:/, 'http:') + path.slice(1), { headers: { cookie: 'vc_session=alice', host: 'unrelated.example', connection: 'close' } })
      expect(result.headers.get('content-security-policy'), path).toBe(expected)
      expect(result.headers.get('x-frame-options'), path).toBeNull()
      expect(await result.text()).toBe('preview')
    }
  })

  it('admits a request whose Bearer is the stand\'s own login when the Core cookie is valid', async () => {
    const gateway = createServer((req, res) => res.end(String(req.headers.authorization)))
    await new Promise<void>((resolve, reject) => { gateway.once('error', reject); gateway.listen(ports[3], '127.0.0.1', resolve) })
    cleanup.push(() => { gateway.closeAllConnections(); return new Promise<void>(resolve => gateway.close(() => resolve())) })
    const session = vi.fn(async (cookie: string, authorization?: string) => authorization ? null : cookie.includes('vc_session=alice') ? 'alice' : null)
    const proxy = new StandProxy({ ...deps(), session, connect: () => connect(ports[3]!, '127.0.0.1') })
    cleanup.push(() => proxy.close())
    const lease = await proxy.access('alice', 'p', 's', '127.0.0.1:25273')
    const get = (headers: Record<string, string>) => fetch(lease.url, { headers: { ...headers, connection: 'close' } })
    const admitted = await get({ cookie: 'vc_session=alice', authorization: 'Bearer stand-login' })
    expect(admitted.status).toBe(200)
    // The stand never receives a credential through the proxy, its own included.
    expect(await admitted.text()).toBe('undefined')
    expect((await get({ cookie: 'vc_session=mallory', authorization: 'Bearer stand-login' })).status).toBe(401)
    expect((await get({ authorization: 'Bearer stand-login' })).status).toBe(401)
  })
  it('serves public application artifacts without credentials only on live leases', async () => {
    const seen: Array<{ method?: string; url?: string; cookie?: string }> = []
    const gateway = createServer((req, res) => {
      seen.push({ method: req.method, url: req.url, cookie: req.headers.cookie })
      res.setHeader('set-cookie', 'vc_session=stand; Path=/')
      res.end('artifact')
    })
    await new Promise<void>((resolve, reject) => { gateway.once('error', reject); gateway.listen(ports[3], '127.0.0.1', resolve) })
    cleanup.push(() => { gateway.closeAllConnections(); return new Promise<void>(resolve => gateway.close(() => resolve())) })
    const d = deps()
    const tunnel = vi.fn(() => connect(ports[3]!, '127.0.0.1'))
    let now = 1000
    const proxy = new StandProxy({ ...d, connect: tunnel, now: () => now })
    cleanup.push(() => proxy.close())
    const lease = await proxy.access('alice', 'p', 's', '127.0.0.1')
    d.member.mockClear()
    // Use raw request paths so dot segments are not normalized by fetch/URL.
    const send = (method: string, path: string, cookie?: string) => new Promise<{ status: number; cookie?: string }>((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port: ports[0], method, path,
        headers: { connection: 'close', ...(cookie ? { cookie } : {}) } }, res => {
        res.resume()
        res.on('end', () => resolve({ status: res.statusCode!, cookie: res.headers['set-cookie']?.[0]?.split(';')[0] }))
      })
      req.on('error', reject)
      req.end()
    })
    const first = await send('GET', '/applications/make-ui/manifest.json')
    expect(first.status).toBe(200)
    expect(first.cookie).toMatch(/^sxs_[a-f0-9]+_vc_session=stand$/)
    expect((await send('HEAD', '/applications/make-ui/assets/app.js?v=1')).status).toBe(200)
    expect((await send('GET', '/applications/make-ui/app.css', 'vc_session=alice; ' + first.cookie)).status).toBe(200)
    expect(seen).toEqual([
      { method: 'GET', url: '/applications/make-ui/manifest.json', cookie: undefined },
      { method: 'HEAD', url: '/applications/make-ui/assets/app.js?v=1', cookie: undefined },
      { method: 'GET', url: '/applications/make-ui/app.css', cookie: undefined }
    ])
    expect(d.session).not.toHaveBeenCalled()
    expect(d.member).not.toHaveBeenCalled()
    for (const [method, path] of [
      ['GET', '/api/settings'],
      ['POST', '/applications/make-ui/manifest.json'],
      ['GET', '/applications/x/../api'],
      ['GET', '/applications/make-ui/../api'],
      ['GET', '/applications/make-ui/assets/./app.js'],
      ['GET', '/applications/make-ui/%2e%2e/api'],
      ['GET', '/applications/make-ui/assets%2fapp.js'],
      ['GET', '/applications/Make-ui/manifest.json']
    ]) expect((await send(method!, path!)).status).toBe(401)
    // Kept-alive tunnels are reused: never more than one per served request, none for refused ones.
    const opened = tunnel.mock.calls.length
    expect(opened).toBeLessThanOrEqual(3)
    now = lease.expiresAt
    expect((await send('GET', '/applications/make-ui/manifest.json')).status).toBe(401)
    expect(tunnel).toHaveBeenCalledTimes(opened)
  })

  it.each([undefined, 'make-inspector'] as const)('keeps working leases for each request hostname with injection %s', async inject => {
    const gateway = createServer((_req, res) => res.end('stand preview'))
    await new Promise<void>((resolve, reject) => { gateway.once('error', reject); gateway.listen(ports[3], '127.0.0.1', resolve) })
    cleanup.push(() => { gateway.closeAllConnections(); return new Promise<void>(resolve => gateway.close(() => resolve())) })
    const tunnel = vi.fn((_machine: string, port: number) => connect({ host: '127.0.0.1', port }))
    const d = deps()
    const proxy = new StandProxy({ ...d, ports: ports.slice(0, 2), connect: tunnel })
    cleanup.push(() => proxy.close())
    const local = await proxy.access('alice', 'p', 's', 'localhost:25273', undefined, { inject })
    const ip = await proxy.access('alice', 'p', 's', '127.0.0.1:25273', undefined, { inject })
    expect(new URL(local.url).hostname).toBe('localhost')
    expect(new URL(ip.url).hostname).toBe('127.0.0.1')
    expect(new URL(local.url).port).not.toBe(new URL(ip.url).port)
    expect((await proxy.access('alice', 'p', 's', 'LOCALHOST:25274', undefined, { inject })).url).toBe(local.url)
    for (const url of [local.url, ip.url]) {
      const result = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
        // Force IPv4 because proxy listeners bind 0.0.0.0 and localhost may resolve to ::1.
        const req = request(url, { family: 4, agent: false, headers: { cookie: 'vc_session=alice' } }, res => {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', chunk => { body += chunk }); res.on('error', reject)
          res.on('end', () => resolve({ status: res.statusCode, body }))
        })
        req.on('error', reject); req.end()
      })
      expect(result).toEqual({ status: 200, body: 'stand preview' })
    }
    expect(tunnel).toHaveBeenCalledTimes(2)
    expect(tunnel).toHaveBeenCalledWith('m', ports[3])
    const app = Fastify(); registerStandProxy(app, proxy, d.session); cleanup.push(() => app.close())
    const exhausted = await app.inject({ method: 'POST', url: '/api/dev-stand-access', headers: { host: 'third.example:25273', cookie: 'vc_session=alice' }, payload: { projectId: 'p', standId: 's' } })
    expect(exhausted.statusCode).toBe(503)
    expect(exhausted.json()).toEqual({ error: 'stand_proxy_unavailable' })
  })
  it('reuses the configured public hostname across request hosts with a single port', async () => {
    const proxy = new StandProxy({ ...deps(), publicHost: 'preview.example', publicScheme: 'https' })
    cleanup.push(() => proxy.close())
    const local = await proxy.access('alice', 'p', 's', 'localhost:25273')
    const ip = await proxy.access('alice', 'p', 's', '127.0.0.1:25273')
    expect(local.url).toBe('https://preview.example:' + ports[0] + '/')
    expect(ip.url).toBe(local.url)
  })
  it.each(['http', 'https'] as const)('injects the %s lease origin behind TLS termination and preserves other responses', async publicScheme => {
    const html = '<html><head></head><body>Привет</body></html>'
    const gateway = createServer((req, res) => {
      const path = req.url!
      const raw = Buffer.from(path === '/json' ? '{"ok":true}' : path === '/body' ? '<body class="app">hello</body>' : html)
      const encode = path === '/gzip' || path === '/csp' ? gzipSync : path === '/br' ? brotliCompressSync : path === '/deflate' ? deflateSync : (b: Buffer) => b
      const body = encode(raw)
      res.setHeader('content-type', path === '/json' ? 'application/json' : 'text/html; charset=utf-8')
      if (path !== '/chunked') res.setHeader('content-length', body.length)
      res.setHeader('etag', '"upstream"')
      if (path === '/gzip' || path === '/csp') res.setHeader('content-encoding', 'gzip')
      if (path === '/br' || path === '/deflate') res.setHeader('content-encoding', path.slice(1))
      if (path === '/csp') res.setHeader('content-security-policy', "script-src 'none'")
      if (path === '/chunked') { res.write(body); res.end() } else res.end(body)
    })
    await new Promise<void>((resolve, reject) => { gateway.once('error', reject); gateway.listen(ports[3], '127.0.0.1', resolve) })
    cleanup.push(() => { gateway.closeAllConnections(); return new Promise<void>(resolve => gateway.close(() => resolve())) })
    const inspectorScript = vi.fn(async (cookie: string) => ({ statusCode: 200, headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=300' }, body: Buffer.from('window.__inspector=' + JSON.stringify(cookie)) }))
    const previewInspectorScript = vi.fn(async (parentOrigin: string) => ({ statusCode: 200, headers: { 'content-type': 'text/javascript', 'cache-control': 'public, max-age=300' }, body: Buffer.from('window.parentOrigin=' + JSON.stringify(parentOrigin)) }))
    const proxy = new StandProxy({ ...deps(), publicScheme, ports: ports.slice(0, 2), connect: (_machine, port) => connect({ host: '127.0.0.1', port }), inspectorScript, previewInspectorScript })
    cleanup.push(() => proxy.close())
    const ordinary = await proxy.access('alice', 'p', 's', '127.0.0.1')
    const opted = await proxy.access('alice', 'p', 's', '127.0.0.1:25273', undefined, { inject: 'make-inspector' })
    expect(opted.url).not.toBe(ordinary.url)
    expect(opted.url).toBe(publicScheme + '://127.0.0.1:' + ports[1] + '/')
    expect((await proxy.access('alice', 'p', 's', '127.0.0.1:25273', undefined, { inject: 'make-inspector' })).url).toBe(opted.url)
    const read = (base: string, path: string) => new Promise<{ body: Buffer; headers: import('node:http').IncomingHttpHeaders; status: number | undefined }>((resolve, reject) => {
      // Caddy terminates TLS; the Core listener receives HTTP with an unrelated Host.
      const req = request(new URL(path, base.replace(/^https:/, 'http:')), { agent: false, headers: { cookie: 'vc_session=alice', host: 'incoming.example:24016' } }, res => {
        const chunks: Buffer[] = []
        res.on('data', chunk => chunks.push(chunk)); res.on('error', reject)
        res.on('end', () => resolve({ body: Buffer.concat(chunks), headers: res.headers, status: res.statusCode }))
      })
      req.on('error', reject); req.end()
    })
    for (const path of ['/', '/gzip', '/br', '/deflate', '/body', '/chunked']) {
      const result = await read(opted.url, path)
      expect(result.headers['transfer-encoding']).toBeUndefined()
      const script = '<script src="' + opted.url + 'api/make/inspector.js" data-vc-make-inspector></script>' +
        '<script src="' + opted.url + '__sislexa/preview-inspector.js"></script>'
      expect(result.body.toString()).toBe(path === '/body' ? '<body class="app">' + script + 'hello</body>' : html.replace('</head>', script + '</head>'))
      expect(result.status).toBe(200)
      expect(result.headers['content-length']).toBe(String(result.body.length))
      expect(result.headers['content-encoding']).toBeUndefined()
      expect(result.headers.etag).toBeUndefined()
    }
    for (const [base, path, expected] of [[ordinary.url, '/gzip', gzipSync(Buffer.from(html))], [opted.url, '/csp', gzipSync(Buffer.from(html))], [opted.url, '/json', Buffer.from('{"ok":true}')]] as const) {
      const result = await read(base, path)
      expect(result.body).toEqual(expected)
      expect(result.headers.etag).toBe('"upstream"')
      expect(result.headers['content-length']).toBe(String(expected.length))
      expect(result.headers['content-encoding']).toBe(path === '/json' ? undefined : 'gzip')
    }
    const served = await read(opted.url, '/api/make/inspector.js?v=1')
    expect(served.status).toBe(200)
    expect(served.body.toString()).toBe('window.__inspector="vc_session=alice"')
    expect(served.headers['content-type']).toBe('application/javascript; charset=utf-8')
    expect(served.headers['cache-control']).toBe('public, max-age=300')
    expect(served.headers['content-length']).toBe(String(served.body.length))
    expect(inspectorScript).toHaveBeenCalledTimes(1)
    const executor = await read(opted.url, '/__sislexa/preview-inspector.js?parentOrigin=https://forged.example')
    expect(executor.status).toBe(200)
    expect(executor.body.toString()).toBe('window.parentOrigin=' + JSON.stringify(publicScheme + '://127.0.0.1:25273'))
    expect(executor.headers['cache-control']).toBe('no-store')
    expect(executor.headers['content-type']).toBe('text/javascript')
    expect(previewInspectorScript).toHaveBeenCalledWith(publicScheme + '://127.0.0.1:25273', 'vc_session=alice', undefined)
    expect((await read(ordinary.url, '/__sislexa/preview-inspector.js')).body.toString()).toBe(html)
    expect(previewInspectorScript).toHaveBeenCalledTimes(1)
    const plain = await read(ordinary.url, '/api/make/inspector.js')
    expect(plain.body.toString()).toBe(html)
    expect(inspectorScript).toHaveBeenCalledTimes(1)
  })
  it.each([302, 401, 500])('returns 502 instead of serving a failed preview inspector response (%s)', async statusCode => {
    const previewInspectorScript = vi.fn(async () => ({ statusCode, headers: { 'content-type': 'text/javascript' }, body: Buffer.from('{"error":"unauthorized"}') }))
    const d = deps()
    const proxy = new StandProxy({ ...d, previewInspectorScript })
    cleanup.push(() => proxy.close())
    const lease = await proxy.access('alice', 'p', 's', '127.0.0.1:25273', undefined, { inject: 'make-inspector' })
    const response = await fetch(lease.url + '__sislexa/preview-inspector.js', { headers: { cookie: 'vc_session=alice' } })
    expect(response.status).toBe(502)
    expect(await response.text()).toBe('')
    expect(response.headers.get('content-type')).toBeNull()
    expect(d.connect).not.toHaveBeenCalled()
  })

  it('forwards the longest same-origin path route to another machine port and can strip its prefix', async () => {
    const main = createServer((req, res) => res.end('main:' + req.url))
    const api = createServer((req, res) => {
      res.setHeader('access-control-allow-origin', 'http://localhost:4200')
      res.end(JSON.stringify({ url: req.url, host: req.headers.host, origin: req.headers.origin }))
    })
    for (const [server, port] of [[main, ports[2]!], [api, ports[3]!]] as const)
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve) })
    cleanup.push(() => { main.closeAllConnections(); api.closeAllConnections(); return Promise.all([
      new Promise<void>(resolve => main.close(() => resolve())),
      new Promise<void>(resolve => api.close(() => resolve())),
    ]) })
    const proxy = new StandProxy({
      ...deps(),
      userStand: async () => ({
        machineId: 'm', gatewayPort: ports[2]!,
        routes: [{ path: '/api', target: { machineId: 'm', gatewayPort: ports[3]! }, targetHost: 'localhost:' + ports[3], origin: 'http://localhost:4200', stripPrefix: true }],
      }),
      connect: (_machine, port) => connect(port, '127.0.0.1'),
    })
    cleanup.push(() => proxy.close())
    const lease = await proxy.access('alice', '', 'us-m-4200', '127.0.0.1:25273')
    expect(await (await fetch(lease.url + 'page', { headers: { cookie: 'vc_session=alice' } })).text()).toBe('main:/page')
    const response = await fetch(lease.url + 'api/users?active=1', { headers: { cookie: 'vc_session=alice', origin: lease.url.slice(0, -1) } })
    expect(await response.json()).toEqual({ url: '/users?active=1', host: 'localhost:' + ports[3], origin: 'http://localhost:4200' })
    expect(response.headers.get('access-control-allow-origin')).toBe(lease.url.slice(0, -1))
  })

  it('sends the stand URL host to the root and keeps its absolute redirects inside the lease', async () => {
    const site = createServer((req, res) => {
      if (req.url === '/go') { res.writeHead(302, { location: 'http://' + req.headers.host + '/login?next=%2F' }); res.end(); return }
      res.end(JSON.stringify({ host: req.headers.host, origin: req.headers.origin ?? null }))
    })
    await new Promise<void>((resolve, reject) => { site.once('error', reject); site.listen(ports[2]!, '127.0.0.1', resolve) })
    cleanup.push(() => { site.closeAllConnections(); return new Promise<void>(resolve => site.close(() => resolve())) })
    const proxy = new StandProxy({
      ...deps(),
      userStand: async () => ({ machineId: 'm', gatewayPort: ports[2]!, host: 'localhost:' + ports[2] }),
      connect: (_machine, port) => connect(port, '127.0.0.1'),
    })
    cleanup.push(() => proxy.close())
    const lease = await proxy.access('alice', '', 'us-m-' + ports[2], '127.0.0.1:25273')
    const leaseOrigin = lease.url.slice(0, -1)
    // Plain requests without connection pooling: earlier tests closed proxies on the same port.
    const get = (path: string, headers: Record<string, string>) => new Promise<{ status: number; location?: string; body: string }>((resolve, reject) => {
      const req = request(lease.url + path, { headers, agent: false }, res => {
        let body = ''; res.setEncoding('utf8'); res.on('data', chunk => { body += chunk })
        res.on('end', () => resolve({ status: res.statusCode!, location: res.headers.location, body }))
      })
      req.on('error', reject); req.end()
    })
    expect(JSON.parse((await get('', { cookie: 'vc_session=alice', origin: leaseOrigin })).body))
      .toEqual({ host: 'localhost:' + ports[2], origin: 'http://localhost:' + ports[2] })
    expect((await get('go', { cookie: 'vc_session=alice' })).location).toBe(leaseOrigin + '/login?next=%2F')
  })

  it('keys leases by requested port and forwards to that port', async () => {
    const d = deps(); d.ports = ports.slice(0, 3)
    const proxy = new StandProxy(d); cleanup.push(() => proxy.close())
    const gateway = await proxy.access('alice', 'p', 's', '127.0.0.1')
    const story = await proxy.access('alice', 'p', 's', '127.0.0.1', 6008)
    expect(story.url).not.toBe(gateway.url)
    expect((await proxy.access('alice', 'p', 's', '127.0.0.1', 6008)).url).toBe(story.url)
    expect((await fetch(story.url, { headers: { cookie: 'vc_session=alice' } })).status).toBe(502)
    expect(d.connect).toHaveBeenCalledWith('m', 6008)
    const other = await proxy.access('alice', 'p', 's', '127.0.0.1', 6009)
    expect(other.url).not.toBe(story.url)
  })
  it('serializes reuse, expires idle leases, exhausts and reclaims ports', async () => {
    let now = 100; const d = deps(); const proxy = new StandProxy({ ...d, now: () => now }); cleanup.push(() => proxy.close())
    const [first, same] = await Promise.all([proxy.access('alice', 'p', 's', '127.0.0.1:8787'), proxy.access('alice', 'p', 's', '127.0.0.1')])
    expect(same).toEqual(first)
    await expect(proxy.access('bob', 'p', 's', '127.0.0.1')).rejects.toMatchObject({ statusCode: 503 })
    now += IDLE_MS + 1
    const next = await proxy.access('bob', 'p', 's', '127.0.0.1')
    expect(next.url).toBe(first.url); expect(next.expiresAt).toBe(now + IDLE_MS)
  })
  it.each([undefined, 'make-inspector'] as const)('streams SSE and WebSocket through agent frames with injection %s; rejects other users before connecting', async inject => {
    const seen: Array<{ cookie?: string; host?: string; origin?: string }> = []
    const gateway = createServer((req, res) => {
      seen.push(req.headers)
      res.writeHead(200, { 'content-type': 'text/event-stream', 'set-cookie': 'vc_session=stand; Domain=core; Path=/; HttpOnly' })
      res.write('data: first\n\n')
      const timer = setTimeout(() => res.end('data: last\n\n'), 100)
      res.on('close', () => clearTimeout(timer))
    })
    const wsServer = new WebSocketServer({ server: gateway })
    wsServer.on('error', () => {})
    wsServer.on('connection', (ws, req) => { seen.push(req.headers); ws.on('message', data => ws.send(data)) })
    await new Promise<void>((resolve, reject) => { gateway.once('error', reject); gateway.listen(ports[3], '127.0.0.1', resolve) })
    cleanup.push(() => { for (const ws of wsServer.clients) ws.terminate(); gateway.closeAllConnections(); return new Promise<void>(resolve => gateway.close(() => resolve())) })
    const registry = new AgentRegistry()
    const sockets = new Map<string, Socket>()
    registry.register('m', 'fake', {
      close() {},
      send(raw) {
        const msg = JSON.parse(raw)
        const frame = (t: string, extra = {}) => { void registry.handleMessage('m', { t, tunnelId: msg.tunnelId, connectionId: msg.connectionId, ...extra } as never) }
        if (msg.t === 'tunnel.connect') {
          const socket = connect({ host: '127.0.0.1', port: msg.port }); sockets.set(msg.connectionId, socket)
          socket.on('connect', () => frame('tunnel.connected'))
          socket.on('data', data => frame('tunnel.data', { data: data.toString('base64') }))
          socket.on('end', () => frame('tunnel.end')); socket.on('error', () => frame('tunnel.connectionError'))
        } else {
          const socket = sockets.get(msg.connectionId)
          if (msg.t === 'tunnel.data') socket?.write(Buffer.from(msg.data, 'base64'))
          if (msg.t === 'tunnel.pause') socket?.pause()
          if (msg.t === 'tunnel.resume') socket?.resume()
          if (msg.t === 'tunnel.end') socket?.end()
        }
      }
    }, undefined, AGENT_VERSION)
    cleanup.push(() => { registry.unregister('m'); for (const s of sockets.values()) s.destroy() })
    const d = deps(); const tunnel = vi.fn((machine: string, port: number) => registry.connectCoreTunnel(machine, port))
    const proxy = new StandProxy({ ...d, connect: tunnel }); cleanup.push(() => proxy.close())
    const lease = await proxy.access('alice', 'p', 's', '127.0.0.1', undefined, { inject })
    for (const cookie of ['', 'vc_session=bob']) {
      const response = await fetch(lease.url, { headers: { cookie, connection: 'close' } }); expect(response.status).toBe(401)
    }
    expect(tunnel).not.toHaveBeenCalled()
    const deniedWs = new WebSocket(lease.url.replace('http:', 'ws:'))
    deniedWs.on('error', () => {})
    const denied = await new Promise<number>(resolve => deniedWs.on('unexpected-response', (_req, res) => { res.resume(); resolve(res.statusCode!); deniedWs.terminate() }))
    expect(denied).toBe(401)
    expect(tunnel).not.toHaveBeenCalled()
    const response = await fetch(lease.url, { headers: { cookie: 'vc_session=alice', origin: lease.url.slice(0, -1), connection: 'close' } })
    const reader = response.body!.getReader()
    const first = await reader.read(); expect(new TextDecoder().decode(first.value)).toContain('data: first')
    expect(first.done).toBe(false)
    while (!(await reader.read()).done) {}
    const cookie = response.headers.get('set-cookie')!.split(';')[0]!
    expect(cookie).toMatch(/^sxs_[a-f0-9]+_vc_session=stand$/)
    expect(seen[0]).toMatchObject({ host: '127.0.0.1:' + ports[3], origin: 'http://127.0.0.1:' + ports[3] })
    expect(seen[0]!.cookie).toBeUndefined()
    const ws = new WebSocket(lease.url.replace('http:', 'ws:'), { headers: { cookie: 'vc_session=alice; ' + cookie, origin: lease.url.slice(0, -1) } })
    cleanup.push(() => ws.terminate())
    await once(ws, 'open')
    const message = once(ws, 'message'); ws.send('echo'); expect((await message)[0].toString()).toBe('echo')
    expect(seen[1]).toMatchObject({ cookie: 'vc_session=stand', origin: 'http://127.0.0.1:' + ports[3] })
    ws.close()
    await once(ws, 'close')
    d.member.mockResolvedValue(false)
    expect((await fetch(lease.url, { headers: { cookie: 'vc_session=alice', connection: 'close' } })).status).toBe(401)
  })
})
