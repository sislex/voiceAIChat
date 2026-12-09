import { Readable } from 'node:stream'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { VoiceChatDb } from '../db/database.js'
import { MODEL_API_PREFIX, type ModelToken } from '../auth/modelTokens.js'
import type { ChatAccounting } from '../billing/chatAccounting.js'
import type { BillingSessions } from '../billing/sessions.js'
import { ProviderUsage } from './providerUsage.js'

interface Options {
  db: VoiceChatDb
  token(req: FastifyRequest): ModelToken | undefined
  accounting?: ChatAccounting
  sessions: BillingSessions
  enabled?: boolean
  concurrency?: number
  baseUrl?: string
  runnerToken?: string
}
const providerNames = ['anthropic', 'openai'] as const
/** Providers a runner health capability names: `true` (all), an array, `{ providers }` or a map of flags. */
export function providerProxyProviders(capability: unknown): string[] {
  if (capability === true) return [...providerNames]
  const list = Array.isArray(capability) ? capability
    : capability && typeof capability === 'object' && Array.isArray((capability as { providers?: unknown }).providers)
      ? (capability as { providers: unknown[] }).providers
      : capability && typeof capability === 'object'
        ? Object.entries(capability as Record<string, unknown>).filter(([, value]) => value === true).map(([key]) => key) : []
  return providerNames.filter(name => list.includes(name))
}
/** Providers the runner can proxy right now; an unreachable runner or a missing capability gives none. */
export async function runnerProviderProxy(baseUrl: string, runnerToken: string, signal?: AbortSignal): Promise<string[]> {
  const health = await fetch(baseUrl.replace(/\/$/, '') + '/v1/health', { headers: { authorization: 'Bearer ' + runnerToken },
    signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(10_000)]), redirect: 'error' })
  if (!health.ok) return []
  return providerProxyProviders((await health.json() as { capabilities?: { providerProxy?: unknown } }).capabilities?.providerProxy)
}
const excluded = new Set(['authorization', 'x-api-key', 'cookie', 'host', 'connection', 'transfer-encoding',
  'content-length', 'content-encoding', 'keep-alive', 'te', 'trailer', 'upgrade', 'proxy-authorization', 'proxy-authenticate'])
export function registerModelProvider(app: FastifyInstance, opts: Options) {
  const active = new Map<string, number>()
  app.register(async scope => {
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser('*', (_req, payload, done) => done(null, payload))
    for (const provider of providerNames) {
      scope.all(MODEL_API_PREFIX + 'provider/' + provider + '/*', async (req, reply) => {
        const token = opts.token(req), user = req.user
        if (!token || !user) return reply.code(403).send({ error: 'token_scope_denied' })
        if (!opts.enabled) return reply.code(503).send({ error: 'provider_proxy_unavailable' })
        if (!user.account?.capabilities.includes('chat.use') || user.role === 'observer') return reply.code(403).send({ error: 'tariff_denied' })
        if (!opts.baseUrl || !opts.runnerToken) return reply.code(503).send({ error: 'provider_proxy_unavailable' })
        const limit = Number.isSafeInteger(opts.concurrency) && opts.concurrency! > 0 ? opts.concurrency! : 8
        if ((active.get(token.sid) ?? 0) >= limit) return reply.code(429).send({ error: 'concurrency_limit_exceeded' })
        active.set(token.sid, (active.get(token.sid) ?? 0) + 1)
        const controller = new AbortController()
        const cancel = () => { if (!reply.raw.writableFinished) controller.abort() }
        reply.raw.on('close', cancel)
        req.raw.on('aborted', cancel)
        let finish: Awaited<ReturnType<ChatAccounting['provider']>> | undefined
        let usage: ProviderUsage | undefined
        let streaming = false
        const release = async () => {
          try { await finish?.(usage?.finish()) } finally {
            const count = (active.get(token.sid) ?? 1) - 1
            if (count) active.set(token.sid, count); else active.delete(token.sid)
            reply.raw.off('close', cancel); req.raw.off('aborted', cancel)
          }
        }
        try {
          const base = opts.baseUrl.replace(/\/$/, '')
          const suffix = req.raw.url!.slice(MODEL_API_PREFIX.length)
          const target = new URL(base + '/v1/' + suffix)
          // URL normalization must never turn a provider suffix into a private runner route.
          if (!target.pathname.startsWith(new URL(base + '/v1/provider/' + provider + '/').pathname))
            return reply.code(400).send({ error: 'invalid_request' })
          if (!(await runnerProviderProxy(base, opts.runnerToken, controller.signal)).includes(provider))
            return reply.code(503).send({ error: 'provider_proxy_unavailable' })
          const account = await opts.db.identity.getUser(user.name)
          if (!account || account.blocked) return reply.code(403).send({ error: 'account_unavailable' })
          if (account.llmLimitUsd !== null && account.llmLimitUsd >= 0) return reply.code(402).send({ error: 'insufficient_balance' })
          if (!opts.accounting) return reply.code(503).send({ error: 'accounting_unavailable' })
          const session = opts.sessions.register(user, token.sid, req.headers.authorization!.slice(7))
          if (!session) return reply.code(403).send({ error: 'token_scope_denied' })
          finish = await opts.accounting.provider({ login: user.name, session, originModuleId: 'chat',
            application: { version: 1, originApplicationId: 'core', executorApplicationId: 'core', tokenId: token.sid, delegationId: null } },
            { kind: provider === 'anthropic' ? 'claude' : 'codex', baseUrl: base })
          controller.signal.throwIfAborted()
          const headers = new Headers()
          const connection = String(req.headers.connection ?? '').toLowerCase().split(',').map(s => s.trim())
          for (const [key, value] of Object.entries(req.headers)) {
            if (value !== undefined && (!excluded.has(key) || key === 'content-encoding') && !connection.includes(key) && !key.startsWith('x-sislexa-'))
              headers.set(key, Array.isArray(value) ? value.join(', ') : value)
          }
          headers.set('authorization', 'Bearer ' + opts.runnerToken)
          headers.set('accept-encoding', 'identity')
          const upstream = await fetch(target, { method: req.method, headers, redirect: 'manual',
            signal: controller.signal, ...(!['GET', 'HEAD'].includes(req.method)
              ? { body: req.body as NonNullable<Parameters<typeof fetch>[1]>['body'], duplex: 'half' } : {}) })
          reply.code(upstream.status)
          upstream.headers.forEach((value, key) => {
            if (!excluded.has(key) && key !== 'set-cookie' && key !== 'location') reply.header(key, value)
          })
          usage = new ProviderUsage(provider, upstream.headers.get('content-type')?.includes('text/event-stream') ?? false)
          const stream = Readable.from((async function* () {
            try {
              if (upstream.body) for await (const chunk of upstream.body) {
                const bytes = Buffer.from(chunk)
                usage!.push(bytes)
                yield bytes
              }
            } finally { controller.abort(); await release() }
          })())
          streaming = true
          return reply.send(stream)
        } catch (error) {
          const failure = error as { status?: number; reason?: string }
          const balance = ['budget_exhausted', 'daily_user_budget_exhausted', 'execution_cost_not_bounded', 'insufficient_balance'].includes(failure.reason ?? '')
          return reply.code(balance ? 402 : failure.status ?? 503).send({ error: balance ? 'insufficient_balance' : 'provider_proxy_unavailable' })
        } finally { if (!streaming) await release() }
      })
    }
  })
}
