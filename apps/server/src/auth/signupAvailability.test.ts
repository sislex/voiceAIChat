import Fastify from 'fastify'
import { expect, it } from 'vitest'
import { DependencyUnavailable } from '@sislexa/component-runtime'
import { registerRemoteIdentity } from '@sislexa/identity/client/server'
import { buildIdentityServer } from '@sislexa/identity/server/server'
import { IDENTITY_PATHS } from '@sislexa/identity/contracts/index'
import { REST } from '@voicechat/shared'
import { VoiceChatDb } from '../db/database.js'
import { registerSignupAvailability } from './signupAvailability.js'

it('recovers signup before dispatch and never replays an ambiguous POST', async () => {
  const db = new VoiceChatDb(':memory:')
  await db.ready
  await db.settings.setAppConfig('signup.enabled', '1')
  const mail: string[] = []
  const { app: identity } = await buildIdentityServer({
    database: db, secret: 'test', authorize: header => header === 'Bearer grant' ? { ok: true } : { ok: false, status: 401 },
    mailer: { configured: true, async send(message) { mail.push(message.to) } },
  })
  const core = Fastify()
  let calls = 0
  let failure: 'before' | 'after' | 'upstream' | undefined = 'before'
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url).pathname
    if (url === IDENTITY_PATHS.session) {
      calls++
      if (failure === 'before') {
        failure = undefined
        throw new DependencyUnavailable('identity', true)
      }
      if (failure === 'after') throw new DependencyUnavailable('identity')
      if (failure === 'upstream') return Response.json({ status: 503, headers: {}, body: 'private' })
    }
    const result = await identity.inject({ method: request.method as 'POST' | 'GET', url,
      headers: Object.fromEntries(request.headers), ...(init?.body ? { payload: await request.text() } : {}) })
    return new Response(result.body, { status: result.statusCode })
  }
  try {
    registerSignupAvailability(core)
    await registerRemoteIdentity(core, db, { url: 'http://identity.test', token: 'grant', fetchImpl }, 'test')
    const signup = () => core.inject({ method: 'POST', url: REST.sessionSignup,
      payload: { name: 'nina', email: 'nina@example.com', password: 'first-strong-pass-1' } })
    const success = await signup()
    expect(success.statusCode, success.body).toBe(200)
    expect(success.json()).toEqual({ ok: true, mailSent: true })
    expect(calls).toBe(2)
    expect(mail).toEqual(['nina@example.com'])
    for (const mode of ['after', 'upstream'] as const) {
      failure = mode
      calls = 0
      const response = await signup()
      expect(calls).toBe(1)
      expect(response.statusCode).toBe(503)
      expect(response.json()).toEqual({ error: expect.stringMatching(/^Регистрация временно недоступна/) })
      expect(response.headers['cache-control']).toBe('no-store')
    }
    failure = 'before'
    expect((await core.inject(REST.sessionSignup)).json()).toEqual({ enabled: true })
    expect((await core.inject({ method: 'POST', url: REST.sessionSignup, payload: {} })).statusCode).toBe(400)
  } finally {
    await core.close()
    await identity.close()
    await db.close()
  }
})
