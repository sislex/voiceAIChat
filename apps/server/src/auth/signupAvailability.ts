import type { FastifyInstance } from 'fastify'
import { DependencyUnavailable } from '@sislexa/component-runtime'
import { REST } from '@voicechat/shared'

export function registerSignupAvailability(app: FastifyInstance) {
  // Managed Identity mounts one proxy for all session endpoints.
  app.addHook('onRoute', route => {
    if (route.url !== '/api/session/*') return
    const proxy = route.handler
    route.handler = async function (request, reply) {
      try {
        return await proxy.call(this, request, reply)
      } catch (error) {
        // A lost POST response may already have triggered a verification email.
        if (request.url.split('?')[0] !== REST.sessionSignup || reply.sent ||
            !(error instanceof DependencyUnavailable) || error.applicationId !== 'identity' ||
            !(request.method === 'GET' || (request.method === 'POST' && error.beforeDispatch))) throw error
        return proxy.call(this, request, reply)
      }
    }
  })

  // Both a thrown transport error and a forwarded Identity response can be 503.
  app.addHook('onSend', async (request, reply, payload) => {
    if (reply.statusCode !== 503 || request.url.split('?')[0] !== REST.sessionSignup) return payload
    reply.type('application/json; charset=utf-8').header('cache-control', 'no-store')
    return JSON.stringify({ error: 'Регистрация временно недоступна. Попробуйте ещё раз через несколько минут.' })
  })
}
