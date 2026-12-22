import type { FastifyInstance, FastifyRequest } from 'fastify'
import { SPEECH_RUNNER_API_PREFIX, type SessionUser } from '@voicechat/shared'
import type { AuthenticateFn } from '@sislexa/identity/server/users/auth'

import { MODEL_RUNNER_API_PREFIX as MODEL_API_PREFIX } from '@voicechat/shared'
export { MODEL_API_PREFIX }
export interface ModelToken { access: string; sid: string; tenantId: string }
type Verified = { access?: string; sid?: string; tenantId?: string }

/** Only verified Identity metadata (or its verified legacy session row) grants authority. */
export const SPEECH_SOCKET_BEARER_PREFIX = 'sislexa-bearer.'
/** The models token offered as a WebSocket subprotocol, if any. */
export function speechSocketBearer(header: string | string[] | undefined): string | undefined {
  const value = Array.isArray(header) ? header.join(',') : header ?? ''
  const entry = value.split(',').map(part => part.trim()).find(part => part.startsWith(SPEECH_SOCKET_BEARER_PREFIX))
  const token = entry?.slice(SPEECH_SOCKET_BEARER_PREFIX.length)
  return token && /^[A-Za-z0-9._~+/=-]+$/.test(token) ? token : undefined
}

export function modelTokenAuthority(
  authenticate: AuthenticateFn,
  legacy: (req: Parameters<AuthenticateFn>[0]) => Promise<Verified | undefined>,
  selectTenant?: (user: SessionUser, tenantId: string) => Promise<SessionUser | undefined>
) {
  const tokens = new WeakMap<object, ModelToken>()
  const verdicts = new WeakMap<object, Awaited<ReturnType<AuthenticateFn>>>()
  const verify: AuthenticateFn = async req => {
    const modelPath = [MODEL_API_PREFIX, SPEECH_RUNNER_API_PREFIX].some(prefix => req.url.split('?')[0]!.startsWith(prefix))
    // Delegation authentication intentionally annotates the original headers.
    const headers = modelPath ? { ...req.headers } : req.headers
    if (modelPath) delete headers['x-sislexa-tenant-id']
    if (req.url.split('?')[0]!.startsWith(MODEL_API_PREFIX + 'provider/anthropic/') &&
        !headers.authorization && typeof headers['x-api-key'] === 'string') {
      headers.authorization = 'Bearer ' + headers['x-api-key']
      req.headers.authorization = headers.authorization
    }
    // Browsers cannot set Authorization on a WebSocket: a speech socket may carry the models token as the
    // subprotocol `sislexa-bearer.<token>` (offered after a plain protocol, which the server selects).
    if (req.url.startsWith(SPEECH_RUNNER_API_PREFIX) && !headers.authorization) {
      const bearer = speechSocketBearer(headers['sec-websocket-protocol'])
      if (bearer) { headers.authorization = 'Bearer ' + bearer; req.headers.authorization = headers.authorization }
    }
    // Identity versions that predate speech recognize the models authority only by this prefix.
    // Speech uses that same authority; Core still validates scope, tenant and tariff separately.
    const authorityUrl = req.url.startsWith(SPEECH_RUNNER_API_PREFIX) ? MODEL_API_PREFIX + 'health' : req.url
    const verdict = await authenticate({ method: req.method, url: authorityUrl, headers })
    if (!verdict.ok) return verdict
    const metadata = verdict as typeof verdict & Verified
    const old = metadata.sid ? undefined : await legacy(req)
    const access = metadata.access ?? old?.access ?? 'full'
    if (access === 'models' && !modelPath) return { ok: false, status: 403, error: 'token_scope_denied' }
    if (modelPath) {
      if (!/^Bearer \S+$/i.test(req.headers.authorization ?? '') || !['full', 'models'].includes(access)) {
        return { ok: false, status: 403, error: 'token_scope_denied' }
      }
      const sid = metadata.sid ?? old?.sid
      const tenantId = metadata.tenantId ?? old?.tenantId ?? (access === 'full' ? verdict.user.account?.tenantId : undefined)
      if (access === 'models' && tenantId && verdict.user.account?.tenantId !== tenantId && selectTenant) {
        const selected = await selectTenant(verdict.user, tenantId)
        if (selected) verdict.user = selected
      }
      if (!sid || !tenantId || !verdict.user.account || verdict.user.account.tenantId !== tenantId) {
        return { ok: false, status: 403, error: 'token_scope_denied' }
      }
      tokens.set(req, { access, sid, tenantId })
    }
    return verdict
  }
  const wrapped: AuthenticateFn = async req => {
    const cached = verdicts.get(req)
    if (cached) return cached
    const verdict = await verify(req)
    verdicts.set(req, verdict)
    return verdict
  }
  return {
    authenticate: wrapped,
    token: (req: FastifyRequest) => tokens.get(req),
    register(app: FastifyInstance) {
      // Identity's generic guard skips public endpoints and WebSocket upgrades.
      app.addHook('preHandler', async (req, reply) => {
        if (!req.headers.authorization && !req.headers.cookie && !req.headers['x-api-key']) return
        const verdict = await wrapped(req)
        if (!verdict.ok && verdict.error === 'token_scope_denied') return reply.code(403).send({ error: verdict.error })
      })
    }
  }
}
