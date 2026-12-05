import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { registerAuth } from '@sislexa/identity/server/users/auth'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { VoiceChatDb } from '../db/database.js'
import { GithubService } from './service.js'
import { registerGithubRoutes } from './routes.js'
import { LocalMakeCore } from '../makeBridge/localCore.js'
import { registerInternalRoutes } from '../routes/internal.js'

let app: FastifyInstance, db: VoiceChatDb
const secret = 'test-session-secret'
const token = 'ghp_NEVER_EXPOSE_SECRET'
const headers = (name = 'alice') => ({ authorization: 'Bearer ' + signToken({ name, role: 'developer' }, secret) })
beforeEach(async () => {
  db = new VoiceChatDb(':memory:')
  await db.identity.createUser('alice', '', 'developer')
  await db.identity.createUser('bob', '', 'developer')
  app = Fastify()
  const { authenticate } = await registerAuth(app, db, secret)
  const service = new GithubService(db, undefined, { env: { VC_GITHUB_TOKEN_KEY: 'test-key' },
    fetch: vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ login: 'alice' }), { headers: { 'x-oauth-scopes': 'repo, workflow' } })) })
  registerGithubRoutes(app, service)
  registerInternalRoutes(app, { token: 'internal-test', identityCore: db, makeCore: new LocalMakeCore({ db, github: service }), authenticate })
})
afterEach(async () => { await app.close(); await db.close() })
describe('GitHub REST and Make RPC', () => {
  it('requires authentication on every REST operation and isolates user settings', async () => {
    for (const [method, url] of [
      ['GET', '/api/me/github-access'], ['PUT', '/api/me/github-access'], ['DELETE', '/api/me/github-access'],
      ['POST', '/api/me/github-access/verify'], ['GET', '/api/me/make-project-defaults'], ['PUT', '/api/me/make-project-defaults'],
    ] as const) {
      expect((await app.inject({ method, url })).statusCode).toBe(401)
    }
    const result = await app.inject({ method: 'PUT', url: '/api/me/github-access', headers: headers(), payload: { mode: 'own', token } })
    expect(result.statusCode).toBe(200)
    expect(result.body).not.toContain(token)
    expect(result.headers['cache-control']).toBe('no-store')
    expect((await app.inject({ url: '/api/me/github-access', headers: headers('bob') })).json()).toEqual({ mode: 'sislexa' })
    const removed = await app.inject({ method: 'DELETE', url: '/api/me/github-access', headers: headers() })
    expect(removed.json()).toEqual({ mode: 'sislexa' })
    expect((await db.github.user('alice')).cipher).toBeUndefined()
  })
  it('validates input without echoing credentials and stores defaults', async () => {
    const bad = await app.inject({ method: 'PUT', url: '/api/me/github-access', headers: headers(), payload: { mode: token } })
    expect(bad.statusCode).toBe(400); expect(bad.body).not.toContain(token)
    const defaults = await app.inject({ method: 'PUT', url: '/api/me/make-project-defaults', headers: headers(), payload: { template: 'astro', pages: true } })
    expect(defaults.json()).toEqual({ visibility: 'public', owner: 'sislexa', template: 'astro', pages: true })
  })
  it('dispatches the additive RPC behind service auth and checks project ownership', async () => {
    const url = '/internal/make/core'
    const payload = { method: 'makeProjectDefaults', args: ['alice'] }
    expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(401)
    const auth = { authorization: 'Bearer internal-test' }
    const result = await app.inject({ method: 'POST', url, headers: auth, payload })
    expect(result.statusCode).toBe(200); expect(result.json().result.visibility).toBe('public')
    const denied = await app.inject({ method: 'POST', url, headers: auth, payload: { method: 'githubCredentialFor', args: ['bob', 'foreign'] } })
    expect(denied.statusCode).toBe(404)
    const invalid = await app.inject({ method: 'POST', url, headers: auth, payload: { method: 'githubCreateRepository', args: ['alice', { token }] } })
    expect(invalid.statusCode).toBe(400); expect(invalid.body).not.toContain(token)
  })
})

