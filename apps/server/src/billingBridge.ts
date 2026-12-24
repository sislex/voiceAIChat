import { uid } from '@sislexa/identity/server/users/auth'
import { periodBalances, localBalances, type LocalSpend } from './billing/periodLimits.js'
import type { FastifyInstance } from 'fastify'
import { REST } from '@voicechat/shared'
import { readCookie, SESSION_COOKIE } from "@sislexa/identity/server/users/auth"

export interface BillingPublicTransport { url: string; publicFetchImpl: typeof fetch }

/** Core authenticates and checks cookie CSRF before forwarding the user's authority. */
export function registerBillingProxy(app: FastifyInstance, transport: BillingPublicTransport | undefined, localSpend?: LocalSpend, testLimit?: (login:string,tenantId:string)=>Promise<number|undefined>): void {
  for (const [method, url] of [['GET', REST.billingAccount], ['PUT', REST.billingPolicy]] as const) {
    app.route({ method, url, bodyLimit: 16384, handler: async (req, reply) => {
      reply.header('cache-control', 'no-store')
      if (!transport) return reply.code(503).send({ error: 'billing_not_configured' })
      const token = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization :
        readCookie(req, SESSION_COOKIE) ? 'Bearer '+readCookie(req, SESSION_COOKIE) : undefined
      if (!token) return reply.code(401).send({ error: 'user_session_required' })
      try {
        const headers: Record<string, string> = { authorization: token, 'x-request-id': req.id }
        if (typeof req.headers['x-sislexa-tenant-id'] === 'string') headers['x-sislexa-tenant-id'] = req.headers['x-sislexa-tenant-id']
        if (method === 'PUT') headers['content-type'] = 'application/json'
        const response = await transport.publicFetchImpl(transport.url+url, { method, headers,
          ...(method === 'PUT' ? { body: JSON.stringify(req.body) } : {}), redirect: 'error', signal: AbortSignal.timeout(10_000) })
        if (response.status >= 300 && response.status < 400) return reply.code(503).send({ error: 'billing_unavailable' })
        const content = await response.json() as {dailyUser?: Parameters<typeof periodBalances>[2]}
        if (method === 'GET' && response.ok && content?.dailyUser) {
          const tenant=req.user?.account?.tenantId
          const limit=tenant && testLimit ? await testLimit(uid(req),tenant) : undefined
          if (limit!==undefined) content.dailyUser.limitMicroUsd=limit
          const periods = localSpend ? await localBalances(content.dailyUser,uid(req),localSpend)
            : await periodBalances(transport, headers, content.dailyUser)
          return reply.code(response.status).send({...content,dailyUser:{...content.dailyUser,...periods}})
        }
        return reply.code(response.status).send(content)
      } catch { return reply.code(503).send({ error: 'billing_unavailable' }) }
    } })
  }
}
