import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPairSync, verify as verifySignature } from 'node:crypto'
import type { Sql } from '@sislexa/identity/storage-sql/types'
import { VoiceChatDb } from '../db/database.js'
import { GithubService } from './service.js'
import { GithubCipher, maskGithubSecrets } from './security.js'
import { PG_SCHEMA } from '../db/schemaPg.js'

const token = 'ghp_test_SECRET_1234'
const key = generateKeyPairSync('rsa', { modulusLength: 2048 })
const privateKey = key.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const env = { VC_GITHUB_TOKEN_KEY: 'test-encryption-key', VC_GITHUB_APP_ID: '123', VC_GITHUB_APP_INSTALLATION_ID: '456', VC_GITHUB_APP_KEY_FILE: '/test/key' }
const response = (data: unknown, status = 200, headers?: Record<string, string>) => new Response(JSON.stringify(data), { status, headers })
let db: VoiceChatDb, projectId: string
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>
let service: GithubService
beforeEach(async () => {
  db = new VoiceChatDb(':memory:')
  await db.identity.createUser('alice', '', 'developer')
  await db.identity.createUser('bob', '', 'developer')
  projectId = (await db.projects.createProject('alice', { name: 'Test' })).id
  fetcher = vi.fn<typeof fetch>(async (url, init) => {
    const path = String(url).replace('https://api.github.com', '')
    if (path === '/user') return response({ login: 'alice' }, 200, { 'x-oauth-scopes': 'repo, workflow' })
    if (path.includes('/access_tokens')) return response({ token: 'ghs_installation_secret', expires_at: new Date(Date.now() + 3600000).toISOString() })
    if (path.endsWith('/pages') && init?.method === 'GET') return response({}, 404)
    if (path.endsWith('/pages')) return response({ html_url: 'https://alice.github.io/demo', status: 'built' }, 201)
    if (path.endsWith('/pages/builds/latest')) return response({ status: 'built' })
    if (init?.method === 'GET') return response({}, 404)
    return response({ id: 1 }, 201)
  })
  service = new GithubService(db, undefined, { env, fetch: fetcher, readKey: async () => privateKey })
})
afterEach(async () => { await db.close() })
const create = (owner: 'own' | 'sislexa' = 'own', visibility: 'public' | 'private' = 'public', override?: string) =>
  service.createRepository('alice', { projectRef: projectId, name: 'demo', visibility, owner, token: override })

describe('GitHub access', () => {
  it('encrypts with randomized authenticated encryption bound to user/project and masks opaque tokens', () => {
    const cipher = new GithubCipher('secret')
    const a = cipher.encrypt(token, 'user:a'), b = cipher.encrypt(token, 'user:a')
    expect(a).not.toContain(token); expect(a).not.toBe(b)
    expect(cipher.decrypt(a, 'user:a')).toBe(token)
    expect(() => cipher.decrypt(a, 'user:b')).toThrow('github_token_invalid')
    expect(() => new GithubCipher('other').decrypt(a, 'user:a')).toThrow('github_token_invalid')
    expect(() => new GithubCipher().encrypt(token, 'a')).toThrow('github_own_unavailable')
    expect(maskGithubSecrets(token + ' https://user:password@github.com ' + encodeURIComponent('opaque:/secret'), ['opaque:/secret']))
      .toBe('[REDACTED] https://[REDACTED]@github.com [REDACTED]')
  })
  it('stores ciphertext only, returns metadata, and creates own repositories', async () => {
    const access = await service.setAccess('alice', { mode: 'own', token })
    expect(access).toEqual({ mode: 'own', login: 'alice', permissionsOk: true, tokenLast4: '1234' })
    const stored = await db.github.user('alice')
    expect(stored.cipher).not.toContain(token)
    const repo = await create()
    expect(repo.cloneUrl).toBe('https://github.com/alice/demo.git')
    expect(fetcher.mock.calls.some(([url, init]) => String(url).endsWith('/user/repos') && init?.method === 'POST')).toBe(true)
    expect((await service.credentialFor('alice', projectId)).credential.password).toBe(token)
    await expect(service.credentialFor('bob', projectId)).rejects.toThrow('project_not_found')
    const sql = (db as unknown as { sql: Sql }).sql
    expect(JSON.stringify(await sql.all('SELECT * FROM github_audit'))).not.toContain(token)
  })
  it('signs App JWTs and scopes operation tokens to exactly one repository', async () => {
    await create('sislexa')
    await service.setAccess('alice', { mode: 'own', token })
    expect((await service.accessFor('alice', projectId)).token).toBe('ghs_installation_secret')
    const requests = fetcher.mock.calls.filter(([url]) => String(url).includes('/access_tokens'))
    const init = requests.at(-1)![1]!
    expect(JSON.parse(String(init.body)).repositories).toEqual(['demo'])
    const jwt = (init.headers as Record<string, string>).authorization.slice(7)
    const parts = jwt.split('.')
    expect(verifySignature('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), key.publicKey, Buffer.from(parts[2], 'base64url'))).toBe(true)
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString())
    expect(claims.iss).toBe('123'); expect(claims.exp - claims.iat).toBe(600)
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/orgs/sislexa-projects/repos'))).toBe(true)
  })
  it('prefers project overrides and keeps the original project mode after settings change', async () => {
    await create('sislexa', 'public', token)
    await service.setAccess('alice', { mode: 'sislexa' })
    expect((await service.accessFor('alice', projectId)).token).toBe(token)
    expect((await db.github.project('alice', projectId))?.cipher).not.toContain(token)
    expect((await service.accessFor('alice')).token).toBe('ghs_installation_secret')
  })
  it('fails closed without configuration and maps token expiry, scope and rate errors without upstream text', async () => {
    const unavailable = new GithubService(db, undefined, { env: {}, fetch: fetcher })
    await expect(unavailable.setAccess('alice', { mode: 'own', token })).rejects.toThrow('github_own_unavailable')
    await expect(unavailable.installationToken('demo')).rejects.toThrow('github_app_unavailable')
    fetcher.mockResolvedValueOnce(response({ message: token }, 401))
    await expect(service.verify(token)).rejects.toThrow('github_token_invalid')
    fetcher.mockResolvedValueOnce(response({ login: 'alice' }, 200, { 'github-authentication-token-expiration': '2020-01-01' }))
    await expect(service.verify(token)).rejects.toThrow('github_token_expired')
    fetcher.mockResolvedValueOnce(response({ login: 'alice' }, 200, { 'x-oauth-scopes': 'public_repo' }))
    await expect(service.verify(token)).rejects.toThrow('github_insufficient_scope')
    fetcher.mockResolvedValueOnce(response({ message: token }, 403, { 'x-ratelimit-remaining': '0' }))
    await expect(service.verify(token)).rejects.toThrow('rate_limited')
  })
  it('probes fine-grained tokens without claiming read probes prove write permissions', async () => {
    fetcher.mockResolvedValueOnce(response({ login: 'alice' }))
    fetcher.mockResolvedValueOnce(response([]))
    expect(await service.verify(token)).toEqual({ login: 'alice', permissionsOk: false })
  })
  it('enables Actions Pages, returns build status and refuses private organization repositories', async () => {
    await create('sislexa')
    expect(await service.pages('alice', projectId, true)).toEqual({ url: 'https://alice.github.io/demo', status: 'built' })
    const request = fetcher.mock.calls.find(([url, init]) => String(url).endsWith('/pages') && init?.method === 'POST')!
    expect(JSON.parse(String(request[1]!.body))).toEqual({ build_type: 'workflow' })
    projectId = (await db.projects.createProject('alice', { name: 'Private' })).id
    await create('sislexa', 'private')
    const before = fetcher.mock.calls.length
    await expect(service.pages('alice', projectId, true)).rejects.toThrow('pages_requires_public')
    expect(fetcher.mock.calls).toHaveLength(before)
  })
  it('rejects taken names and atomically enforces hourly and organization quotas', async () => {
    await service.setAccess('alice', { mode: 'own', token })
    fetcher.mockResolvedValueOnce(response({ id: 1 }))
    await expect(create()).rejects.toThrow('repo_name_taken')
    const results = await Promise.all(Array.from({ length: 5 }, () => db.github.reserve('bob', projectId, true, 2, 1)))
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(await db.github.reserve('alice', projectId, false, 1, 100)).toBe(false)
  })
  it('includes the GitHub tables in PostgreSQL DDL and cascades user/project secrets', async () => {
    expect(PG_SCHEMA.sql).toContain('CREATE TABLE IF NOT EXISTS github_users')
    expect(PG_SCHEMA.foreignKeys.join('\n')).toContain('REFERENCES users (name) ON DELETE CASCADE')
    await create('own', 'public', token)
    const sql = (db as unknown as { sql: Sql }).sql
    await sql.run('DELETE FROM projects WHERE id = ?', [projectId])
    expect(await db.github.project('alice', projectId)).toBeNull()
    await service.setAccess('alice', { mode: 'own', token })
    await sql.run('DELETE FROM users WHERE name = ?', ['alice'])
    expect((await db.github.user('alice')).cipher).toBeUndefined()
  })
  it('checks machine access and online state before issuing or transmitting credentials', async () => {
    await create('own', 'public', token)
    const gitRun = vi.fn()
    const relay = new GithubService(db, { gitRun, isOnline: () => false }, { env, fetch: fetcher })
    await expect(relay.gitRun('alice', projectId, { machineId: 'foreign', cwd: '/project', args: ['status'], timeoutMs: 1000 })).rejects.toThrow('machine_forbidden')
    expect(gitRun).not.toHaveBeenCalled()
  })
})

