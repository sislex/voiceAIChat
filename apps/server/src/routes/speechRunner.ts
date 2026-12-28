import { request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { Readable, Transform } from 'node:stream'
import WebSocket from 'ws'
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from 'fastify'
import { SPEECH_RUNNER_API_PREFIX, SPEECH_PROXY_LIMITS, type SpeechProxyKind } from '@voicechat/shared'
import type { AuthenticateFn } from '@sislexa/identity/server/users/auth'
import { STT_RUNNER } from '@voicechat/voice-contracts/stt'
import { TTS_RUNNER, ttsRunPath, ttsRunAudioPath } from '@voicechat/voice-contracts/tts'
import type { ModelToken } from '../auth/modelTokens.js'
import { RemoteTtsClient } from '../tts/client/remoteTtsClient.js'

interface Runner { url?: string; token?: string }
interface Options {
  enabled?: boolean
  runners: Record<SpeechProxyKind, Runner>
  authenticate: AuthenticateFn
  token(req: FastifyRequest): ModelToken | undefined
  concurrency?: number
  requestsPerMinute?: number
  bodyBytes?: number
}
const kinds: SpeechProxyKind[] = ['stt', 'tts', 'translate']
const SPEECH_TEXT_LIMIT = 2000
/** One phrase sounds while the next ones are prepared. */
const SPEECH_CONCURRENCY = 3
const TRANSLATE_RUNNER = { health: '/v1/health', voices: '/v1/voices', translate: '/v1/translate' } as const
const requiredCapabilities = {
  stt: ['voice.stt'], tts: ['voice.tts'], translate: ['voice.stt', 'voice.tts']
} as const
function tariffAllows(kind: SpeechProxyKind, capabilities: readonly string[]) {
  return requiredCapabilities[kind].every(value => capabilities.includes(value))
}
const positive = (n: number | undefined, fallback: number) => Number.isSafeInteger(n) && n! > 0 ? n! : fallback
const excluded = new Set(['authorization', 'sec-websocket-protocol', 'cookie', 'set-cookie', 'x-api-key', 'host', 'connection',
  'keep-alive', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'proxy-authorization', 'proxy-authenticate', 'location'])
function headers(input: IncomingHttpHeaders) {
  const connection = String(input.connection ?? '').toLowerCase().split(',').map(s => s.trim())
  return Object.fromEntries(Object.entries(input).filter(([key, value]) => value !== undefined &&
    !excluded.has(key) && !connection.includes(key) && !key.startsWith('x-sislexa-')))
}
export function speechRunnerBase(runner: Runner): URL | undefined {
  try {
    if (!runner.url || !runner.token) return
    const url = new URL(runner.url.replace(/\/+$/, '') + '/')
    if (url.username || url.password || url.search || url.hash) return
    // The runner address is the operator's own configuration, the same one Core's speech clients use:
    // production reaches its runners over plain HTTP inside a private network.
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return
    return url
  } catch { return }
}
async function runnerHealth(base: URL, runner: Runner) {
  try {
    const response = await fetch(new URL('v1/health', base), { headers: { authorization: 'Bearer ' + runner.token },
      signal: AbortSignal.timeout(2500), redirect: 'error' })
    const health = await response.json() as { ok?: boolean; whisper?: { available?: boolean }; pairs?: unknown }
    if (response.ok && health.ok === true) return health
  } catch { return }
}
export async function speechProxyCapabilities(opts: Pick<Options, 'enabled' | 'runners'>, capabilities: readonly string[]): Promise<SpeechProxyKind[]> {
  if (!opts.enabled) return []
  const available = await Promise.all(kinds.map(async kind => {
    if (!tariffAllows(kind, capabilities)) return false
    const base = speechRunnerBase(opts.runners[kind])
    if (!base) return false
    const health = await runnerHealth(base, opts.runners[kind])
    return !!health && (kind !== 'stt' || health.whisper?.available !== false)
  }))
  return kinds.filter((_, i) => available[i])
}

/** Default-deny by method, contract path and transport, before URL normalization. */
function allowedOperation(kind: SpeechProxyKind, method: string, path: string, websocket: boolean): boolean {
  if (kind === 'translate') return method === 'GET' && (websocket
    ? path === TRANSLATE_RUNNER.translate
    : path === TRANSLATE_RUNNER.health || path === TRANSLATE_RUNNER.voices)
  if (websocket) return kind === 'stt' && method === 'GET' && path === STT_RUNNER.transcribe
  if (kind === 'stt') return method === 'GET' && (path === STT_RUNNER.health || path === STT_RUNNER.models)
  if (method === 'GET' && (path === TTS_RUNNER.health || path === TTS_RUNNER.voices)) return true
  if (method === 'POST' && path === TTS_RUNNER.runs) return true
  if (!path.startsWith(TTS_RUNNER.runs + '/')) return false
  try {
    const id = decodeURIComponent(path.slice(TTS_RUNNER.runs.length + 1).split('/')[0]!)
    // A resource ID must remain one segment after decoding and URL normalization.
    if (!id || id === '.' || id === '..' || /[/%\\\\?#]/.test(id)) return false
    return ((method === 'GET' || method === 'DELETE') && path === ttsRunPath(id)) ||
      (method === 'GET' && path === ttsRunAudioPath(id))
  } catch { return false }
}

type Contexts = WeakMap<FastifyRequest, { target: URL; release(): void; upstream?: WebSocket }>

function socketProxy(kind: SpeechProxyKind, runner: Runner, contexts: Contexts, sockets: Set<WebSocket>, limit: number):
  Pick<RouteOptions, 'preValidation' | 'wsHandler'> {
  return {
    preValidation: async (req, reply) => {
      if (req.headers.upgrade?.toLowerCase() !== 'websocket') return
      const context = contexts.get(req)!
      try {
        const target = new URL(context.target)
        target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:'
        const upstream = new WebSocket(target, { headers: { authorization: 'Bearer ' + runner.token },
          handshakeTimeout: 2500, maxPayload: limit, followRedirects: false })
        context.upstream = upstream
        sockets.add(upstream)
        upstream.on('error', () => {})
        upstream.once('close', () => { sockets.delete(upstream); context.release() })
        await new Promise<void>((resolve, reject) => {
          upstream.once('open', () => { upstream.pause(); resolve() })
          upstream.once('error', reject)
        })
      } catch {
        context.upstream?.terminate()
        context.release()
        return reply.code(503).send({ error: 'runner_unavailable' })
      }
    },
    wsHandler: (socket, req) => {
      const { upstream, release } = contexts.get(req)!
      if (!upstream || upstream.readyState !== WebSocket.OPEN) { socket.close(1011); release(); return }
      sockets.add(socket)
      const stop = () => { socket.terminate(); upstream.terminate(); sockets.delete(socket); release() }
      const relay = (from: WebSocket, to: WebSocket) => {
        from.on('message', (data, binary) => {
          const size = Array.isArray(data) ? data.reduce((n, b) => n + b.length, 0) : data instanceof ArrayBuffer ? data.byteLength : data.length
          if (size > limit || to.bufferedAmount > limit || to.readyState !== WebSocket.OPEN) { stop(); return }
          to.send(data, { binary }, error => { if (error) stop() })
        })
        from.once('error', stop)
        from.once('close', stop)
      }
      relay(socket, upstream); relay(upstream, socket)
      if (kind === 'translate') {
        for (const peer of [socket, upstream]) {
          let alive = true
          peer.on('pong', () => { alive = true })
          const heartbeat = setInterval(() => {
            if (peer.readyState !== WebSocket.OPEN) return
            if (!alive) return stop()
            alive = false
            peer.ping()
          }, 30_000)
          peer.once('close', () => clearInterval(heartbeat))
        }
      }
      upstream.resume()
    },
  }
}

function registerTranslate(app: FastifyInstance, opts: Options, sockets: Set<WebSocket>, limit: number) {
  const runner = opts.runners.translate
  const base = speechRunnerBase(runner)
  const active = new Map<string, number>()
  const contexts: Contexts = new WeakMap()
  const { url, token } = opts.runners.tts
  const speech = speechRunnerBase({ url, token }) && new RemoteTtsClient({ baseUrl: url!, token: token! })
  const allowed = (req: FastifyRequest) => tariffAllows('translate', req.user?.account?.capabilities ?? [])

  const authenticate = async (req: FastifyRequest, reply: FastifyReply) => {
    const verdict = await opts.authenticate(req)
    if (!verdict.ok) return reply.code(verdict.status).send({ error: verdict.error })
    req.user = verdict.user
  }

  app.get('/api/translate/v1/health', { onRequest: authenticate }, async req => {
    const offline = { configured: !!base, ok: false, pairs: [] }
    if (!base) return { ...offline, reason: 'not_configured' }
    if (!allowed(req)) return { ...offline, reason: 'tariff_denied' }
    // Voices are optional: without the speech runner translations are still shown as text.
    const [health, voices] = await Promise.all([runnerHealth(base, runner), speech?.listVoices().catch(() => []) ?? []])
    if (!health) return { ...offline, reason: 'unavailable' }
    const pairs = Array.isArray(health.pairs) ? health.pairs.flatMap(pair =>
      typeof pair?.source === 'string' && typeof pair?.target === 'string'
        ? [{ source: pair.source, target: pair.target }] : []) : []
    return { configured: true, ok: true, pairs, voices: voices.map(({ id, label }) => ({ id, label })) }
  })

  const speaking = new Map<string, number>()
  /** Reads a finished translation aloud. Nothing is stored: the audio goes straight to the browser. */
  app.post('/api/translate/v1/speech', { onRequest: authenticate, bodyLimit: 16_384 }, async (req, reply) => {
    if (!allowed(req)) return reply.code(403).send({ error: 'tariff_denied' })
    if (!speech) return reply.code(503).send({ error: 'not_configured' })
    const { text, voice, language } = (req.body ?? {}) as Record<string, unknown>
    if (typeof text !== 'string' || !text.trim() || text.length > SPEECH_TEXT_LIMIT || typeof voice !== 'string' || !voice || voice.length > 160 ||
        typeof language !== 'string' || !/^[a-z]{2}$/.test(language)) return reply.code(400).send({ error: 'invalid_request' })
    const key = req.user!.name
    const count = speaking.get(key) ?? 0
    if (count >= SPEECH_CONCURRENCY) return reply.code(429).send({ error: 'limit_exceeded' })
    speaking.set(key, count + 1)
    let runId: string | undefined
    let left = false
    const cancel = () => { if (!reply.raw.writableEnded) { left = true; if (runId) void speech.cancel(runId) } }
    reply.raw.once('close', cancel)
    try {
      runId = (await speech.create({ version: 1, text: text.trim(), voice, language, format: 'wav' })).runId
      if (left) { cancel(); return }
      const audio = Buffer.from(await speech.audio(runId, { compressed: true }))
      return await reply.header('cache-control', 'no-store')
        .type(audio.subarray(0, 4).toString('latin1') === 'RIFF' ? 'audio/wav' : 'audio/mp4').send(audio)
    } catch {
      if (!left) return reply.code(503).send({ error: 'speech_unavailable' })
    } finally {
      const rest = speaking.get(key)! - 1
      if (rest) speaking.set(key, rest); else speaking.delete(key)
    }
  })

  app.route({
    method: 'GET', url: '/api/translate/v1/session', exposeHeadRoute: false,
    onRequest: async (req, reply) => {
      if (req.headers.upgrade?.toLowerCase() !== 'websocket') return reply.code(426).send({ error: 'upgrade_required' })
      const { token, tenantId } = req.query as { token?: string; tenantId?: string }
      if (typeof token === 'string' && !req.headers.authorization) req.headers.authorization = 'Bearer ' + token
      if (typeof tenantId === 'string') req.headers['x-sislexa-tenant-id'] = tenantId
      await authenticate(req, reply)
      if (reply.sent || req.raw.socket.destroyed) return reply
      if (!allowed(req)) return reply.code(403).send({ error: 'tariff_denied' })
      if (!base) return reply.code(503).send({ error: 'not_configured' })
      const key = req.user!.name
      const count = active.get(key) ?? 0
      if (count >= 2) return reply.code(429).send({ error: 'limit_exceeded' })
      active.set(key, count + 1)
      let released = false
      const release = () => {
        if (released) return
        released = true
        const remaining = active.get(key)! - 1
        if (remaining) active.set(key, remaining)
        else active.delete(key)
      }
      contexts.set(req, { target: new URL(TRANSLATE_RUNNER.translate.slice(1), base), release })
      req.raw.socket.once('close', () => { contexts.get(req)?.upstream?.terminate(); release() })
    },
    ...socketProxy('translate', runner, contexts, sockets, limit),
    handler: async (_req, reply) => reply.code(426).send()
  })
}

/** Streams runner bytes; audit records contain identity and transport outcome only. */
export function registerSpeechRunner(app: FastifyInstance, opts: Options) {
  const active = new Map<string, number>(), windows = new Map<string, { start: number; count: number }>()
  const sockets = new Set<WebSocket>()
  const limit = positive(opts.bodyBytes, SPEECH_PROXY_LIMITS.bodyBytes)
  app.addHook('onClose', async () => { for (const socket of sockets) socket.terminate() })
  registerTranslate(app, opts, sockets, limit)
  app.register(async scope => {
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser('*', (_req, payload, done) => done(null, payload))
    for (const kind of kinds) {
      const prefix = SPEECH_RUNNER_API_PREFIX + kind + '/'
      const contexts: Contexts = new WeakMap()
      const route: RouteOptions = {
        method: 'GET',
        exposeHeadRoute: false,
        url: prefix + '*',
        onRequest: async (req, reply) => {
          const verdict = await opts.authenticate(req)
          if (!verdict.ok) return reply.code(verdict.status).send({ error: verdict.error })
          req.user = verdict.user
          const token = opts.token(req)
          if (!token) return reply.code(403).send({ error: 'token_scope_denied' })
          if (!opts.enabled) return reply.code(503).send({ error: 'speech_proxy_unavailable' })
          if (!tariffAllows(kind, req.user.account?.capabilities ?? []))
            return reply.code(403).send({ error: 'tariff_denied' })
          const runnerPath = '/' + req.raw.url!.slice(prefix.length).split('?')[0]
          if (!allowedOperation(kind, req.method, runnerPath, req.headers.upgrade?.toLowerCase() === 'websocket'))
            return reply.code(403).send({ error: 'speech_proxy_forbidden' })
          const base = speechRunnerBase(opts.runners[kind])
          if (!base) return reply.code(503).send({ error: 'runner_unavailable' })
          const target = new URL(base.href + req.raw.url!.slice(prefix.length))
          if (!target.href.startsWith(base.href) || !target.pathname.startsWith(base.pathname + 'v1/'))
            return reply.code(400).send({ error: 'invalid_request' })
          if (Number(req.headers['content-length'] ?? 0) > limit) return reply.code(413).send({ error: 'body_too_large' })
          const now = Date.now()
          for (const [sid, value] of windows) if (now - value.start >= 60_000) windows.delete(sid)
          const window = windows.get(token.sid) ?? { start: now, count: 0 }
          windows.set(token.sid, window)
          if (++window.count > positive(opts.requestsPerMinute, SPEECH_PROXY_LIMITS.requestsPerMinute))
            return reply.code(429).send({ error: 'rate_limit_exceeded' })
          if ((active.get(token.sid) ?? 0) >= positive(opts.concurrency, SPEECH_PROXY_LIMITS.concurrency))
            return reply.code(429).send({ error: 'concurrency_limit_exceeded' })
          active.set(token.sid, (active.get(token.sid) ?? 0) + 1)
          let released = false
          const release = () => {
            if (released) return
            released = true
            const count = (active.get(token.sid) ?? 1) - 1
            if (count) active.set(token.sid, count); else active.delete(token.sid)
            console.info('[speech-api]', { speechProxy: kind, owner: req.user!.name, tokenId: token.sid, status: reply.statusCode })
          }
          contexts.set(req, { target, release })
          reply.raw.once('close', release)
        },
        ...socketProxy(kind, opts.runners[kind], contexts, sockets, limit),
        handler: async (req, reply) => {
          const { target, release } = contexts.get(req)!
          return new Promise<void>(resolve => {
            let finished = false
            const finish = () => { if (!finished) { finished = true; release(); resolve() } }
            const upstream = (target.protocol === 'https:' ? httpsRequest : httpRequest)(target, {
              method: req.method, headers: { ...headers(req.headers), authorization: 'Bearer ' + opts.runners[kind].token }
            })
            const timer = setTimeout(() => upstream.destroy(), 2500)
            const fail = (status = 503, error = 'runner_unavailable') => {
              clearTimeout(timer)
              if (!reply.raw.headersSent && !reply.sent) reply.code(status).send({ error })
              else reply.raw.destroy()
              upstream.destroy(); finish()
            }
            upstream.once('error', () => { if (!finished) fail() })
            reply.raw.once('close', () => { clearTimeout(timer); upstream.destroy(); finish() })
            upstream.once('response', response => {
              clearTimeout(timer)
              reply.code(response.statusCode ?? 503)
              for (const [key, value] of Object.entries(headers(response.headers))) reply.header(key, value!)
              response.once('error', () => fail())
              response.once('end', finish)
              reply.send(response)
            })
            let bytes = 0
            const body = req.body as Readable | undefined
            if (body && !['GET', 'HEAD'].includes(req.method)) {
              const bounded = new Transform({ transform(chunk, _encoding, callback) {
                bytes += chunk.length
                if (bytes > limit) { fail(413, 'body_too_large'); callback(new Error('body_too_large')) }
                else callback(null, chunk)
              } })
              bounded.on('error', () => {})
              body.once('error', () => fail())
              body.pipe(bounded).pipe(upstream)
            } else upstream.end()
          })
        }
      }
      scope.route(route)
      const { wsHandler: _wsHandler, ...httpRoute } = route
      scope.route({ ...httpRoute, method: ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'] })
    }
  })
}
