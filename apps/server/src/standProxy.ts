import { createHmac } from 'node:crypto'
import { request as httpsRequest } from 'node:https'
import { Agent, createServer, request, type ClientRequest, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { isIP, type LookupFunction } from 'node:net'
import type { Duplex } from 'node:stream'
import { canInjectInspector, injectInspectorHtml } from './htmlInject.js'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { REST, type DevStandAccessResponse } from '@voicechat/shared'
import type { ExternalStandTarget } from './standExternal.js'
import { canRewriteOrigin, rewritableAcceptEncoding, rewriteOriginBody, rewriteOriginHeaders, rewrittenBodyHeaders, REWRITE_MAX_BYTES } from './standRewrite.js'

export const IDLE_MS = 60 * 60 * 1000
/** Kept-alive tunnels per lease and machine port: a page with hundreds of modules reuses them instead of opening one per request. */
export const TUNNEL_POOL_SIZE = 16
/** How long a positive session and access check of a lease is reused before it is asked again. */
export const ACCESS_CACHE_MS = 15_000
/** Idle pooled tunnels are dropped before the stand closes them (Node and Vite close idle keep-alive after 5 s). */
export const TUNNEL_IDLE_MS = 3_000
/** A pooled GET/HEAD without response headers by then is retried once on a fresh tunnel. */
export const POOLED_RESPONSE_TIMEOUT_MS = 20_000
export function proxyPorts(value = ''): number[] {
  if (!value.trim()) return []
  const match = /^(\d+)(?:-(\d+))?$/.exec(value.trim())
  if (!match) throw new Error('Invalid VC_STAND_PROXY_PORTS')
  const start = Number(match[1]), end = Number(match[2] ?? match[1])
  if (start < 1 || end > 65535 || end < start || end - start > 1000) throw new Error('Invalid VC_STAND_PROXY_PORTS')
  return Array.from({ length: end - start + 1 }, (_, i) => start + i)
}
export function standHeaders(headers: IncomingHttpHeaders, key: string, origin: string, port: number, upstream?: { host: string; origin: string }): IncomingHttpHeaders {
  const result: IncomingHttpHeaders = { ...headers, host: upstream?.host ?? '127.0.0.1:' + port }
  delete result.authorization
  for (const name of Object.keys(result)) if (name.startsWith('x-vc-') || name.startsWith('x-sislexa-') || name.startsWith('x-forwarded-')) delete result[name]
  delete result.cookie
  const prefix = 'sxs_' + key + '_'
  const cookies = (headers.cookie ?? '').split(';').map(s => s.trim()).filter(s => s.startsWith(prefix) && s.includes('=')).map(s => s.slice(prefix.length))
  if (cookies.length) result.cookie = cookies.join('; ')
  // The stand UI reads `vc_csrf` from document.cookie and finds Core's own token there
  // (cookies are per host); the stand validates header === cookie, so echo its renamed one.
  if (headers['x-vc-csrf'] !== undefined) {
    const csrf = ['__Secure-vc_csrf=', 'vc_csrf='].map(name => cookies.find(c => c.startsWith(name))).find(Boolean)
    if (csrf) result['x-vc-csrf'] = csrf.slice(csrf.indexOf('=') + 1)
  }
  if (result.origin === origin) result.origin = upstream?.origin ?? 'http://127.0.0.1:' + port
  const referer = result.referer
  if (upstream && typeof referer === 'string' && (referer === origin || referer.startsWith(origin + '/'))) result.referer = upstream.origin + referer.slice(origin.length)
  return result
}
export function standCookies(cookies: string[] | undefined, key: string): string[] | undefined {
  return cookies?.map(cookie => 'sxs_' + key + '_' + cookie.split(';').filter((part, i) => i === 0 || !/^\s*domain\s*=/i.test(part)).join(';'))
}
// CSP applies to the entire ancestor chain, including the Core page outside the lease.
export function standFrameHeaders(headers: IncomingHttpHeaders, parentOrigin: string, origin: string): IncomingHttpHeaders {
  const result = { ...headers }
  let hasFrameAncestors = false
  const rewrite = (value: string) => value.replace(/(^|[;,])(\s*frame-ancestors)(?=\s|;|,|$)([^;,]*)/gi, (directive, separator: string, name: string, sources: string) => {
    hasFrameAncestors = true
    const tokens = sources.trim().split(/\s+/)
    if (tokens.some(token => token.toLowerCase() === "'none'")) return directive
    const additions = [...new Set([parentOrigin, origin])].filter(source => !tokens.includes(source))
    return separator + name + sources.trimEnd() + (additions.length ? ' ' + additions.join(' ') : '')
  })
  const csp = result['content-security-policy']
  if (Array.isArray(csp)) result['content-security-policy'] = csp.map(rewrite)
  else if (csp !== undefined) result['content-security-policy'] = rewrite(csp)
  const xfo = result['x-frame-options']
  if (typeof xfo === 'string' && xfo.trim().toUpperCase() === 'SAMEORIGIN') {
    delete result['x-frame-options']
    if (!hasFrameAncestors) {
      const policy = "frame-ancestors 'self' " + [...new Set([parentOrigin, origin])].join(' ')
      result['content-security-policy'] = csp === undefined ? policy : [...(Array.isArray(csp) ? csp : [csp]), policy]
    }
  }
  return result
}
/** Request headers for an external upstream: lease-scoped cookies only, Host/Origin/Referer of the upstream origin. */
export function externalStandHeaders(headers: IncomingHttpHeaders, key: string, origin: string, upstream: string): IncomingHttpHeaders {
  const result = standHeaders(headers, key, origin, 0)
  result.host = new URL(upstream).host
  if (headers.origin === origin) result.origin = upstream
  const referer = headers.referer
  if (typeof referer === 'string' && (referer === origin || referer.startsWith(origin + '/'))) result.referer = upstream + referer.slice(origin.length)
  // Textual responses are rewritten to the lease origin, so only ask for codings the proxy can decode.
  const encoding = rewritableAcceptEncoding(headers['accept-encoding'])
  if (encoding) result['accept-encoding'] = encoding
  else delete result['accept-encoding']
  return result
}
/**
 * Response headers of an external upstream: Location moved to the lease origin, cookies host-only and
 * `SameSite=Lax` (Secure dropped on an http lease), framing allowed for the Core page, HSTS removed so
 * it never sticks to Core's hostname.
 */
export function externalStandResponseHeaders(headers: IncomingHttpHeaders, key: string, parentOrigin: string, origin: string, upstream: string): IncomingHttpHeaders {
  const result: IncomingHttpHeaders = { ...headers }
  delete result['x-frame-options']; delete result['strict-transport-security']; delete result['alt-svc']
  const strip = (value: string) => value.split(/[;]/).filter(part => !/^\s*frame-ancestors(\s|$)/i.test(part)).join(';')
  const csp = result['content-security-policy']
  const policies = (csp === undefined ? [] : Array.isArray(csp) ? csp : [csp]).map(strip).filter(value => value.trim())
  result['content-security-policy'] = [...policies, "frame-ancestors 'self' " + [...new Set([parentOrigin, origin])].join(' ')]
  const location = result.location
  if (typeof location === 'string') {
    try {
      const target = new URL(location, upstream + '/')
      if (target.origin === upstream && /^(https?:)?\/\//i.test(location)) result.location = origin + target.pathname + target.search + target.hash
    } catch {}
  }
  const secure = origin.startsWith('https:')
  const cookies = result['set-cookie']?.map(cookie => {
    const [pair, ...attrs] = cookie.split(';')
    const kept = attrs.filter(part => !/^\s*(samesite|partitioned)\s*(=|$)/i.test(part) && (secure || !/^\s*secure\s*$/i.test(part)))
    return [pair, ...kept, ' SameSite=Lax'].join(';')
  })
  if (cookies) result['set-cookie'] = standCookies(cookies, key)
  return rewriteOriginHeaders(result, upstream, origin)
}
type MachineEndpoint = { machineId: string; gatewayPort: number }
export type MachineProxyRoute = { path: string; target: MachineEndpoint; targetHost: string; origin: string; stripPrefix: boolean }
/** `host`: the stand URL host (`localhost:<port>`) sent upstream instead of `127.0.0.1:<port>`. */
type MachineTarget = MachineEndpoint & { routes?: MachineProxyRoute[]; host?: string }
type Target = MachineTarget | ExternalStandTarget
function isExternal(target: Target): target is ExternalStandTarget { return 'kind' in target && target.kind === 'external' }
function sameTarget(a: Target, b: Target): boolean {
  return isExternal(a) || isExternal(b) ? isExternal(a) && isExternal(b) && a.origin === b.origin
    : a.machineId === b.machineId && a.gatewayPort === b.gatewayPort && a.host === b.host && JSON.stringify(a.routes ?? []) === JSON.stringify(b.routes ?? [])
}
function routeMatches(path: string, route: MachineProxyRoute): boolean { return path === route.path || path.startsWith(route.path + '/') }
function proxyRoute(target: MachineTarget, path: string): MachineProxyRoute | undefined {
  return target.routes?.filter(route => routeMatches(path, route)).sort((a, b) => b.path.length - a.path.length)[0]
}
function proxyRoutePath(url: string | undefined, route: MachineProxyRoute): string | undefined {
  if (!url || !route.stripPrefix) return url
  const query = url.indexOf('?')
  const pathname = query < 0 ? url : url.slice(0, query)
  const suffix = query < 0 ? '' : url.slice(query)
  const rest = pathname.slice(route.path.length)
  return (rest || '/') + suffix
}
function proxyRouteResponseHeaders(headers: IncomingHttpHeaders, route: MachineProxyRoute, leaseOrigin: string): IncomingHttpHeaders {
  const result = { ...headers }
  const targetOrigin = 'http://' + route.targetHost
  if (result['access-control-allow-origin'] === route.origin) result['access-control-allow-origin'] = leaseOrigin
  if (typeof result.location === 'string') {
    try {
      const location = new URL(result.location, targetOrigin + '/')
      if (location.origin === targetOrigin && /^(https?:)?\/\//i.test(result.location)) result.location = leaseOrigin + (route.stripPrefix ? route.path : '') + location.pathname + location.search + location.hash
    } catch {}
  }
  return result
}
export type StandProxyAccessOptions = { inject?: 'make-inspector' }
type Lease = StandProxyAccessOptions & { target: Target; user: string; projectId: string; standId: string; key: string; port: number; expiresAt: number; origin: string; parentOrigin: string; server: Server; sockets: Set<Duplex>; pools?: Map<string, Agent>; access?: { cookie: string; authorization?: string; target: Target; until: number } }
export interface StandProxyDeps {
  /** Persistent Core signing secret; keeps stand cookie names stable across restarts. */
  secret: string
  ports: number[]
  publicHost?: string
  publicScheme?: 'http' | 'https'
  member(user: string, project: string): Promise<boolean>
  stand(user: string, project: string, stand: string): Promise<MachineTarget>
  /**
   * Resolver for user-scoped stands (`us-<machineId>-<port>` machine stands and `ue-<hash>` external
   * URLs, Make stands library): no project, it must reject when the user may no longer use the machine
   * or the URL no longer passes the SSRF guard. Called on every proxied request; an external target's
   * resolved address is the one the request connects to.
   */
  userStand?(user: string, stand: string): Promise<Target>
  session(cookie: string, authorization?: string): Promise<string | null>
  connect(machine: string, port: number): Duplex
  /** Serves the Make inspector script on injected leases so the stand itself never has to know the route. */
  inspectorScript?(cookie: string, authorization?: string): Promise<{ statusCode: number; headers: Record<string, string>; body: Buffer }>
  previewInspectorScript?(parentOrigin: string, cookie: string, authorization?: string): Promise<{ statusCode: number; headers: Record<string, string>; body: Buffer }>
  now?: () => number
}
const INSPECTOR_SCRIPT_PATH = '/api/make/inspector.js'
const PREVIEW_INSPECTOR_SCRIPT_PATH = '/__sislexa/preview-inspector.js'
function fail(statusCode: number, message: string): never { throw Object.assign(new Error(message), { statusCode }) }

/** User-scoped stand ids carry no project; their lease is authorized by machine usability (or the URL guard) alone. */
export function isUserStandId(standId: string): boolean { return standId.startsWith('us-') || standId.startsWith('ue-') }

export class StandProxy {
  private leases = new Map<string, Lease>()
  private queue: Promise<unknown> = Promise.resolve()
  private timer: NodeJS.Timeout
  private now: () => number
  private closed = false
  constructor(private deps: StandProxyDeps) {
    this.now = deps.now ?? Date.now
    this.timer = setInterval(() => { void this.serial(() => this.expire()) }, 30_000)
    this.timer.unref()
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn); this.queue = next.catch(() => {}); return next
  }
  async access(user: string, projectId: string, standId: string, host: string, port?: number, options: StandProxyAccessOptions = {}): Promise<DevStandAccessResponse> {
    if (port !== undefined && (!Number.isInteger(port) || port < 1024 || port > 65535)) fail(400, 'invalid_stand_access')
    const userStand = isUserStandId(standId)
    if (userStand) { if (!this.deps.userStand) fail(404, 'stand_not_found'); if (port !== undefined) fail(400, 'invalid_stand_access'); projectId = '' }
    else if (!await this.deps.member(user, projectId)) fail(403, 'project_access_denied')
    if (!this.deps.ports.length || this.closed) fail(503, 'stand_proxy_unavailable')
    const stand = userStand ? await this.deps.userStand!(user, standId) : await this.deps.stand(user, projectId, standId)
    const target: Target = isExternal(stand) ? stand : { ...stand, gatewayPort: port ?? stand.gatewayPort }
    return this.serial(async () => {
      if (this.closed) fail(503, 'stand_proxy_unavailable')
      await this.expire()
      const hostname = new URL('http://' + (this.deps.publicHost || host)).hostname
      // Core session cookies are host-scoped, so each page hostname needs its own origin.
      const id = JSON.stringify([user, projectId, standId, port ?? null, options.inject ?? null, hostname])
      let lease = this.leases.get(id)
      if (lease && !sameTarget(lease.target, target)) { await this.remove(id, lease); lease = undefined }
      if (!lease) {
        for (const port of this.deps.ports) {
          if ([...this.leases.values()].some(l => l.port === port)) continue
          const server = createServer()
          const candidate: Lease = { target, parentOrigin: new URL((this.deps.publicScheme ?? 'http') + '://' + host).origin, inject: options.inject, user, projectId, standId, port, key: createHmac('sha256', this.deps.secret).update(id).digest('hex').slice(0, 32), expiresAt: 0, origin: (this.deps.publicScheme ?? 'http') + '://' + hostname + ':' + port, server, sockets: new Set() }
          server.on('connection', socket => { candidate.sockets.add(socket); socket.on('close', () => candidate.sockets.delete(socket)) })
          server.on('request', (req, res) => { void this.forward(candidate, req, res).catch(() => res.destroy()) })
          server.on('upgrade', (req, socket, head) => {
            socket.on('error', () => socket.destroy())
            void this.forward(candidate, req, undefined, socket, head).catch(() => socket.destroy())
          })
          try {
            await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '0.0.0.0', () => { server.removeListener('error', reject); resolve() }) })
          } catch { continue }
          lease = candidate; this.leases.set(id, lease); break
        }
      }
      if (!lease) fail(503, 'stand_proxy_unavailable')
      lease.expiresAt = this.now() + IDLE_MS
      return { url: lease.origin + '/', expiresAt: lease.expiresAt }
    })
  }
  /** The address of the stand behind a proxied page of this user, so that nobody takes the lease port for another site. */
  standOf(user: string, page: string): string | undefined {
    let url: URL
    try { url = new URL(page) } catch { return }
    const lease = [...this.leases.values()].find(item => item.user === user && item.origin === url.origin && item.expiresAt > this.now())
    if (!lease) return
    return isExternal(lease.target) ? lease.target.origin : 'http://localhost:' + lease.target.gatewayPort
  }
  private async forward(lease: Lease, req: IncomingMessage, res?: ServerResponse, socket?: Duplex, head?: Buffer): Promise<void> {
    const deny = (code: number) => { if (res) { res.writeHead(code); res.end() } else socket?.end('HTTP/1.1 ' + code + ' Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n') }
    const path = (req.url ?? '').split('?')[0]!
    // External leases always re-resolve and pin the upstream address, so nothing bypasses the session check.
    const publicArtifact = !!res && !isExternal(lease.target) && !proxyRoute(lease.target, path) && (req.method === 'GET' || req.method === 'HEAD') &&
      /^\/applications\/[a-z][a-z0-9-]+\/[a-zA-Z0-9_-][a-zA-Z0-9_./-]*$/.test(path) &&
      !path.split('/').some(part => part === '.' || part === '..')
    if (this.closed || lease.expiresAt <= this.now()) return deny(401)
    let target: Target = lease.target
    if (!publicArtifact) {
      const current = await this.admitted(lease, req.headers.cookie, req.headers.authorization)
      if (!current) return deny(401)
      target = current
    }
    if (this.closed || lease.expiresAt <= this.now()) return deny(401)
    if (res?.destroyed || socket?.destroyed) return
    lease.expiresAt = this.now() + IDLE_MS
    if (res && lease.inject === 'make-inspector' && this.deps.inspectorScript && (req.method === 'GET' || req.method === 'HEAD') && (req.url ?? '').split('?')[0] === INSPECTOR_SCRIPT_PATH) {
      // The injected tag points at the lease origin; answer it here instead of asking the stand, whose Core may predate the route.
      let script: { statusCode: number; headers: Record<string, string>; body: Buffer }
      try { script = await this.deps.inspectorScript(req.headers.cookie ?? '', req.headers.authorization) } catch { return deny(502) }
      if (res.destroyed) return
      res.writeHead(script.statusCode, { ...script.headers, 'content-length': String(script.body.length) })
      res.end(req.method === 'HEAD' ? undefined : script.body)
      return
    }
    if (res && lease.inject === 'make-inspector' && path === PREVIEW_INSPECTOR_SCRIPT_PATH && (req.method === 'GET' || req.method === 'HEAD')) {
      if (!this.deps.previewInspectorScript) return deny(502)
      let script: { statusCode: number; headers: Record<string, string>; body: Buffer }
      try { script = await this.deps.previewInspectorScript(lease.parentOrigin, req.headers.cookie ?? '', req.headers.authorization) } catch { return deny(502) }
      if (script.statusCode < 200 || script.statusCode >= 300) return deny(502)
      if (res.destroyed) return
      res.writeHead(script.statusCode, { ...script.headers, 'cache-control': 'no-store', 'content-length': String(script.body.length) })
      res.end(req.method === 'HEAD' ? undefined : script.body)
      return
    }
    const route = !isExternal(target) ? proxyRoute(target, path) : undefined
    if (route) target = route.target
    const upstreamPath = route ? proxyRoutePath(req.url, route) : req.url
    const touch = () => { lease.expiresAt = this.now() + IDLE_MS }
    let upstream: ClientRequest
    let retry: (() => ClientRequest) | undefined
    let tunnel: Duplex | undefined
    let responseHeaders: (headers: IncomingHttpHeaders) => IncomingHttpHeaders
    if (isExternal(target)) {
      const external = target
      const url = new URL(external.origin)
      const options = {
        hostname: url.hostname.replace(/^\[|\]$/g, ''), port: url.port || undefined, method: req.method, path: req.url, agent: false as const,
        headers: externalStandHeaders(req.headers, lease.key, lease.origin, external.origin),
        // Connect only to the address the SSRF guard validated for this request (no DNS rebinding).
        lookup: ((_host: string, opts: { all?: boolean }, cb: (...args: unknown[]) => void) => opts?.all
          ? cb(null, [{ address: external.address, family: external.family }]) : cb(null, external.address, external.family)) as unknown as LookupFunction
      }
      upstream = url.protocol === 'https:' ? httpsRequest({ ...options, ...(isIP(options.hostname) ? {} : { servername: options.hostname }) }) : request(options)
      upstream.once('socket', s => { tunnel = s; lease.sockets.add(s); s.once('close', () => lease.sockets.delete(s)); s.on('data', touch) })
      responseHeaders = headers => externalStandResponseHeaders(headers, lease.key, lease.parentOrigin, lease.origin, external.origin)
    } else {
      const machine = target
      // The stand URL host (`localhost:<port>`) keeps host-routed servers on the right site and their absolute redirects inside the lease.
      const rootHost = route ? undefined : (machine as MachineTarget).host
      const requestHeaders = publicArtifact ? { ...req.headers, cookie: undefined } : req.headers
      const headers = standHeaders(requestHeaders, lease.key, lease.origin, machine.gatewayPort, route ? { host: route.targetHost, origin: route.origin } : rootHost ? { host: rootHost, origin: 'http://' + rootHost } : undefined)
      if (socket) {
        // WebSocket upgrades hold their tunnel for the whole session: one tunnel each, never pooled.
        try { tunnel = this.deps.connect(machine.machineId, machine.gatewayPort) } catch { return deny(502) }
        const pipe = tunnel
        lease.sockets.add(pipe); pipe.once('close', () => lease.sockets.delete(pipe))
        upstream = request({ hostname: '127.0.0.1', port: machine.gatewayPort, method: req.method, path: upstreamPath, headers, createConnection: () => pipe })
        pipe.on('data', touch)
      } else {
        delete headers.connection
        const pooled = () => request({ hostname: '127.0.0.1', port: machine.gatewayPort, method: req.method, path: upstreamPath, headers, agent: this.pool(lease, machine.machineId, machine.gatewayPort) })
        upstream = pooled()
        // A body-less request is safe to repeat when its pooled tunnel fails before a response.
        if (req.method === 'GET' || req.method === 'HEAD') retry = pooled
      }
      responseHeaders = headers => {
        let result = standFrameHeaders(headers, lease.parentOrigin, lease.origin)
        if (route) result = proxyRouteResponseHeaders(result, route, lease.origin)
        else if (rootHost) result = proxyRouteResponseHeaders(result, { path: '', target: machine, targetHost: rootHost, origin: 'http://' + rootHost, stripPrefix: false }, lease.origin)
        if (result['set-cookie']) result['set-cookie'] = standCookies(result['set-cookie'], lease.key)
        // Keep-alive of the pooled tunnel is ours, not the browser connection's.
        if (!socket) { delete result.connection; delete result['keep-alive'] }
        return result
      }
    }
    const wire = (current: ClientRequest): void => {
      upstream = current
      const destroyTunnel = () => { tunnel?.destroy(); upstream.destroy() }
      req.on('data', touch)
      let responded = false
      const timer = retry ? setTimeout(() => { if (!responded) upstream.destroy(new Error('stand response timeout')) }, POOLED_RESPONSE_TIMEOUT_MS) : undefined
      timer?.unref()
      upstream.on('error', () => {
        clearTimeout(timer)
        if (!responded && retry && res && !res.headersSent && !res.destroyed) {
          const next = retry(); retry = undefined
          wire(next); next.end(); return
        }
        destroyTunnel(); if (res && !res.headersSent) deny(502); else { res?.destroy(); socket?.destroy() }
      })
      upstream.on('response', response => {
        responded = true; clearTimeout(timer)
        const tunnel = { destroy: destroyTunnel }
        response.on('error', () => { res?.destroy(); socket?.destroy(); tunnel.destroy() })
        const headers = responseHeaders(response.headers)
        if (res) {
          response.on('data', touch)
          // A finished response leaves a pooled tunnel for the next request; only an interrupted one is torn down.
          res.on('close', () => { if (!res.writableFinished || !response.complete) { response.destroy(); tunnel.destroy() } })
          const scriptUrl = lease.origin + INSPECTOR_SCRIPT_PATH
          const hasBody = req.method !== 'HEAD' && response.statusCode !== 204 && response.statusCode !== 304
          const inject = lease.inject === 'make-inspector' && hasBody && canInjectInspector(headers, scriptUrl)
          // External upstreams embed their own absolute origin (config.json API URLs, bundles); point it at the lease.
          const upstreamOrigin = isExternal(target) ? target.origin : undefined
          const rewrite = upstreamOrigin !== undefined && hasBody && canRewriteOrigin(headers)
          if (inject || rewrite) {
            void (async () => {
              const chunks: Buffer[] = []
              let size = 0
              for await (const chunk of response) {
                chunks.push(Buffer.from(chunk)); size += chunk.length
                if (size > REWRITE_MAX_BYTES) {
                  // Too large to buffer: stream the original bytes and headers as they are.
                  if (res.destroyed) return
                  res.writeHead(response.statusCode ?? 502, headers)
                  for (const buffered of chunks) res.write(buffered)
                  response.pipe(res)
                  return
                }
              }
              let body: Buffer = Buffer.concat(chunks)
              if (rewrite && upstreamOrigin) {
                const rewritten = await rewriteOriginBody(body, headers, upstreamOrigin, lease.origin)
                if (rewritten) { body = rewritten; rewrittenBodyHeaders(headers, body.length) }
              }
              if (inject) {
                const injected = await injectInspectorHtml(body, headers, scriptUrl, [lease.origin + PREVIEW_INSPECTOR_SCRIPT_PATH])
                if (injected) { body = injected; rewrittenBodyHeaders(headers, body.length); delete headers.etag }
              }
              if (res.destroyed) return
              res.writeHead(response.statusCode ?? 502, headers)
              res.end(body)
            })().catch(() => { res.destroy(); tunnel.destroy() })
          } else { res.writeHead(response.statusCode ?? 502, headers); response.pipe(res) }
        }
        else { response.destroy(); socket?.destroy(); tunnel.destroy() }
      })
      upstream.on('upgrade', (response, remote, remoteHead) => {
        if (!socket) { remote.destroy(); return }
        const headers = responseHeaders(response.headers)
        socket.write('HTTP/1.1 101 Switching Protocols\r\n' + Object.entries(headers).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).filter(v => v !== undefined).map(v => k + ': ' + v + '\r\n')).join('') + '\r\n')
        if (remoteHead.length) socket.write(remoteHead)
        if (head?.length) remote.write(head)
        socket.on('data', touch)
        socket.on('error', () => remote.destroy()); remote.on('error', () => socket.destroy())
        socket.on('close', () => remote.destroy()); remote.on('close', () => socket.destroy())
        remote.pipe(socket).pipe(remote)
      })
      req.on('aborted', () => upstream.destroy())
      socket?.once('close', () => upstream.destroy())
    }
    wire(upstream)
    if (socket) upstream.end()
    else req.pipe(upstream)
  }
  /**
   * Keep-alive pool of tunnels to one machine port of a lease. A tunnel is set up through the agent
   * (several round trips to a remote machine), so reusing it is what keeps pages with many requests
   * (Vite dev servers) from timing out; extra requests wait for a free tunnel instead of opening more.
   */
  private pool(lease: Lease, machineId: string, port: number): Agent {
    const key = machineId + ':' + port
    lease.pools ??= new Map()
    let agent = lease.pools.get(key)
    if (!agent) {
      agent = new Agent({ keepAlive: true, maxSockets: TUNNEL_POOL_SIZE, maxFreeSockets: TUNNEL_POOL_SIZE, scheduling: 'lifo', timeout: TUNNEL_IDLE_MS })
      ;(agent as unknown as { createConnection: (options: unknown, callback: (error: Error | null, socket?: Duplex) => void) => Duplex | undefined }).createConnection = (_options, callback) => {
        let tunnel: Duplex
        try { tunnel = this.deps.connect(machineId, port) } catch (error) { callback(error as Error); return undefined }
        // http.Agent treats pooled connections as sockets; a tunnel has no TCP options to set.
        const socketLike = tunnel as Duplex & Record<string, unknown>
        for (const name of ['setKeepAlive', 'setNoDelay', 'ref', 'unref']) if (typeof socketLike[name] !== 'function') socketLike[name] = () => tunnel
        // The agent arms this on free tunnels only (its 'timeout' handler destroys free sockets, ignores busy ones).
        let idle: NodeJS.Timeout | undefined
        socketLike.setTimeout = (ms: number, callback?: () => void) => {
          clearTimeout(idle)
          if (callback) tunnel.once('timeout', callback)
          if (ms > 0) { idle = setTimeout(() => tunnel.emit('timeout'), ms); idle.unref() }
          return tunnel
        }
        tunnel.once('close', () => clearTimeout(idle))
        lease.sockets.add(tunnel); tunnel.once('close', () => lease.sockets.delete(tunnel))
        // Like a TCP socket without half-open: when the stand closes an idle keep-alive connection the tunnel
        // goes away and leaves the pool instead of failing the next request written into it.
        tunnel.once('end', () => tunnel.destroy())
        return tunnel
      }
      lease.pools.set(key, agent)
    }
    return agent
  }
  /** Session and access of a lease request; a positive answer for the same credentials is reused for ACCESS_CACHE_MS. */
  private async admitted(lease: Lease, cookie = '', authorization?: string): Promise<Target | null> {
    if (!cookie && !authorization) return null
    const cached = lease.access
    if (cached && cached.cookie === cookie && cached.authorization === authorization && cached.until > this.now()) return cached.target
    let user: string | null = null
    try { user = await this.deps.session(cookie, authorization) } catch {}
    // The stand's own page keeps the Bearer of its login in memory and sends it to this origin. That token
    // belongs to the stand, so a Bearer Core does not recognise leaves the decision to the Core cookie.
    if (user === null && authorization && cookie) try { user = await this.deps.session(cookie) } catch {}
    const current = user === lease.user ? await this.authorized(lease) : null
    lease.access = current ? { cookie, authorization, target: current, until: this.now() + ACCESS_CACHE_MS } : undefined
    return current
  }
  /** Current target of the lease for this request, or null when access was revoked or the target moved. */
  private async authorized(lease: Lease): Promise<Target | null> {
    if (!isUserStandId(lease.standId)) return await this.deps.member(lease.user, lease.projectId) ? lease.target : null
    try {
      const target = await this.deps.userStand!(lease.user, lease.standId)
      return sameTarget(target, lease.target) ? target : null
    } catch { return null }
  }
  private async remove(id: string, lease: Lease): Promise<void> {
    this.leases.delete(id)
    for (const agent of lease.pools?.values() ?? []) agent.destroy()
    for (const socket of lease.sockets) socket.destroy()
    await new Promise<void>(resolve => lease.server.close(() => resolve()))
  }
  async expire(): Promise<void> { for (const [id, lease] of this.leases) if (lease.expiresAt <= this.now()) await this.remove(id, lease) }
  /** Close every lease of this user for one stand id now instead of after the idle timeout; returns how many closed. */
  release(user: string, standId: string): Promise<number> {
    return this.serial(async () => {
      let closed = 0
      for (const [id, lease] of this.leases) if (lease.user === user && lease.standId === standId) { await this.remove(id, lease); closed++ }
      return closed
    })
  }
  async close(): Promise<void> {
    this.closed = true; clearInterval(this.timer)
    await this.serial(async () => { for (const [id, lease] of this.leases) await this.remove(id, lease) })
  }
}
export function registerStandProxy(app: FastifyInstance, proxy: StandProxy, session: StandProxyDeps['session']): void {
  app.post(REST.devStandAccess, async (req, reply) => {
    const body = z.object({ projectId: z.string().min(1), standId: z.string().min(1), port: z.number().int().min(1024).max(65535).optional() }).safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: 'invalid_stand_access' })
    const user = await session(req.headers.cookie ?? '', req.headers.authorization)
    if (!user) return reply.code(401).send({ error: 'unauthorized' })
    try { return await proxy.access(user, body.data.projectId, body.data.standId, req.headers.host ?? '', body.data.port) }
    catch (error) { const e = error as Error & { statusCode?: number }; return reply.code(e.statusCode ?? 502).send({ error: e.message }) }
  })
  app.addHook('onClose', () => proxy.close())
}
