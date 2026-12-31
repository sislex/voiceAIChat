import { IDENTITY_PATHS } from '@sislexa/identity/contracts/index'
import type { FastifyInstance } from 'fastify'
import { DependencyUnavailable } from '@sislexa/component-runtime'
import { REST } from '@voicechat/shared'

// The Identity RPC client supplies a 15s timeout, but signup awaits SMTP for up to 20s.
// Replace only that internally generated signal, leaving other session calls untouched.
export function signupFetch(transport: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    if (input instanceof URL && input.pathname === IDENTITY_PATHS.session && typeof init?.body === 'string') {
      const session = JSON.parse(init.body)
      if (session.method === 'POST' && session.url.split('?')[0] === REST.sessionSignup) {
        return transport(input, { ...init, signal: AbortSignal.timeout(30_000) })
      }
    }
    return transport(input, init)
  }
}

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
