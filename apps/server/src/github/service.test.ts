import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPairSync, verify as verifySignature } from 'node:crypto'
import type { Sql } from '@sislexa/identity/storage-sql/types'
import { VoiceChatDb } from '../db/database.js'
import { GithubService } from './service.js'
import { LocalMakeCore } from '../makeBridge/localCore.js'
import { createMakeCoreDispatcher } from '../makeBridge/coreRpc.js'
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
  it('limits stand App permissions to the bound repository', async () => {
    const repo = await create('sislexa')
    fetcher.mockClear()
    const args = ['stand/test', 'a'.repeat(40), projectId] as const
    expect(await service.mergeStandDev('alice', 'other/demo', ...args)).toMatchObject({ output: 'permission_denied' })
    expect(fetcher).not.toHaveBeenCalled()
    const result = await service.mergeStandDev('alice', repo.owner + '/demo', ...args)
    expect(result).toMatchObject({ ok: false, output: 'permission_denied' })
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({
      repositories: ['demo'], permissions: { contents: 'write', pull_requests: 'write', checks: 'read', statuses: 'read', metadata: 'read' }
    })
  })

  it.each(['failure', 'success'])('merges only the checked stand commit on %s', async conclusion => {
    await service.setAccess('alice', { mode: 'own', token })
    const sha = 'a'.repeat(40)
    const branch = 'stand/test'
    fetcher.mockImplementation(async (url, init) => {
      if (String(url).includes('/pulls?')) return response([])
      if (init?.method === 'POST') return response({ number: 7 })
      if (String(url).includes('/check-runs')) return response({ total_count: 1, check_runs: [{ status: 'completed', conclusion }] })
      if (String(url).includes('/status')) return response({ total_count: 0, statuses: [], state: 'pending' })
      if (init?.method === 'PUT') return response({ merged: true, sha: 'b'.repeat(40) })
      return response({ base: { ref: 'dev' }, head: { ref: branch, sha, repo: { full_name: 'alice/demo' } }, mergeable: true })
    })
    const result = await service.mergeStandDev('alice', 'alice/demo', branch, sha)
    expect(JSON.stringify(result)).not.toContain(token)
    expect(result).toMatchObject(conclusion === 'failure' ? { ok: false, prNumber: 7, output: 'checks_failed' } :
      { ok: true, prNumber: 7, mergeSha: 'b'.repeat(40) })
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(conclusion === 'failure' ? 0 : 1)
  })

  const installationRequests = () => fetcher.mock.calls.filter(([url]) => String(url).endsWith('/access_tokens'))
  const gitInput = { machineId: 'm1', cwd: '/project', args: ['status'], timeoutMs: 1000 }
  const relay = (gitRun = vi.fn(async () => ({ exitCode: 0, stdout: '', stderr: '' }))) => {
    vi.spyOn(db.machines, 'canWriteAgent').mockResolvedValue(true)
    return new GithubService(db, { gitRun, isOnline: () => true }, { env, fetch: fetcher, readKey: async () => privateKey })
  }
  it('reuses one repository token for two git commands', async () => {
    await create('sislexa')
    fetcher.mockClear()
    const runner = relay()
    await runner.gitRun('alice', projectId, gitInput)
    await runner.gitRun('alice', projectId, gitInput)
    expect(installationRequests()).toHaveLength(1)
  })
  it('issues a read-only token for one repository by its short name and caches it', async () => {
    const service = new GithubService(db, undefined, { env, fetch: fetcher, readKey: async () => privateKey })
    fetcher.mockClear()
    await service.readToken('sislex/voiceAIChat')
    await service.readToken('sislex/voiceAIChat')
    expect(installationRequests()).toHaveLength(1)
    const body = JSON.parse(String((installationRequests()[0]![1] as RequestInit).body))
    expect(body).toEqual({ permissions: { contents: 'read', metadata: 'read' }, repositories: ['voiceAIChat'] })
  })
  it('refreshes at the five-minute margin and isolates repository and permission scopes', async () => {
    let now = Date.now()
    const cached = new GithubService(db, undefined, { env, fetch: fetcher, readKey: async () => privateKey, now: () => now })
    await cached.installationToken('demo')
    now += 3_300_000 - 1
    await cached.installationToken('demo')
    expect(installationRequests()).toHaveLength(1)
    now += 1
    await cached.installationToken('demo')
    expect(installationRequests()).toHaveLength(2)
    await cached.installationToken('other')
    await cached.installationToken()
    expect(installationRequests()).toHaveLength(4)
    now += 3_600_000
    fetcher.mockResolvedValueOnce(response({ token: 'ghs_new', expires_at: new Date(now + 3_600_000).toISOString() }, 201))
    expect((await cached.installationToken('demo')).token).toBe('ghs_new')
    expect(installationRequests()).toHaveLength(5)
  })
  it.each(['network', 'server'])('retries one transient %s issuance failure', async kind => {
    if (kind === 'network') fetcher.mockRejectedValueOnce(new TypeError('fetch failed'))
    else fetcher.mockResolvedValueOnce(response({}, 503))
    fetcher.mockResolvedValueOnce(response({ token: 'ghs_retry', expires_at: new Date(Date.now() + 3_600_000).toISOString() }, 201))
    expect((await service.installationToken('demo')).token).toBe('ghs_retry')
    expect(installationRequests()).toHaveLength(2)
  })
  it.each([400, 401, 403, 404, 422, 429])('does not retry issuance HTTP %s', async status => {
    fetcher.mockResolvedValueOnce(response({}, status))
    await expect(service.installationToken('demo')).rejects.toThrow()
    expect(installationRequests()).toHaveLength(1)
  })
  it.each(['installationToken', 'readToken', 'pullRequestToken'] as const)('reports GitHub HTTP 422 for %s', async method => {
    fetcher.mockResolvedValueOnce(response({}, 422))
    await expect(service[method](method === 'installationToken' ? 'demo' : 'sislex/demo')).rejects.toMatchObject({
      code: 'github_token_unavailable', message: expect.stringContaining('HTTP 422')
    })
  })
  it('keeps the name conflict when repository creation returns 422 after a successful availability check', async () => {
    fetcher.mockResolvedValueOnce(response({ token: 'ghs_test', expires_at: new Date(Date.now() + 3600000).toISOString() }))
      .mockResolvedValueOnce(response({}, 404))
      .mockResolvedValueOnce(response({}, 422))
    await expect(create('sislexa')).rejects.toMatchObject({ code: 'repo_name_taken', statusCode: 409 })
  })
  it('stops after the second issuance 5xx', async () => {
    fetcher.mockResolvedValue(response({}, 503))
    await expect(service.installationToken('demo')).rejects.toThrow('github_unavailable')
    expect(installationRequests()).toHaveLength(2)
  })
  it.each([false, true])('refreshes REST 401 once; repeated rejection: %s', async repeated => {
    await create('sislexa')
    fetcher.mockResolvedValueOnce(response({ token: 'ghs_original_repo', expires_at: new Date(Date.now() + 3_600_000).toISOString() }, 201))
    await service.installationToken('demo')
    fetcher.mockClear()
    fetcher.mockResolvedValueOnce(response({}, 401))
      .mockResolvedValueOnce(response({ token: 'ghs_refreshed', expires_at: new Date(Date.now() + 3_600_000).toISOString() }, 201))
      .mockResolvedValueOnce(response({}, repeated ? 401 : 404))
    if (repeated) await expect(service.pages('alice', projectId)).rejects.toThrow('github_token_invalid')
    else expect(await service.pages('alice', projectId)).toEqual({ status: 'disabled' })
    expect(installationRequests()).toHaveLength(1)
    expect(fetcher).toHaveBeenCalledTimes(3)
    if (repeated) {
      await service.installationToken('demo')
      expect(installationRequests()).toHaveLength(2)
    }
  })
  it.each([false, true])('refreshes git authentication once; repeated rejection: %s', async repeated => {
    await create('sislexa')
    fetcher.mockClear()
    const gitRun = vi.fn(async () => ({ exitCode: repeated ? 128 : 0, stdout: '', stderr: repeated ? 'fatal: HTTP 401' : '' }))
    gitRun.mockResolvedValueOnce({ exitCode: 128, stdout: '', stderr: 'fatal: Authentication failed' })
    const runner = relay(gitRun)
    const result = await runner.gitRun('alice', projectId, gitInput)
    expect(result.exitCode).toBe(repeated ? 128 : 0)
    expect(gitRun).toHaveBeenCalledTimes(2)
    expect(installationRequests()).toHaveLength(2)
  })
  it('keeps the refreshed REST token through the remaining Pages operations', async () => {
    await create('sislexa')
    fetcher.mockResolvedValueOnce(response({ token: 'ghs_original_repo', expires_at: new Date(Date.now() + 3_600_000).toISOString() }, 201))
    await service.installationToken('demo')
    fetcher.mockClear()
    fetcher.mockResolvedValueOnce(response({}, 401))
      .mockResolvedValueOnce(response({ token: 'ghs_refreshed', expires_at: new Date(Date.now() + 3_600_000).toISOString() }, 201))
      .mockResolvedValueOnce(response({}, 404))
    expect(await service.pages('alice', projectId, true)).toMatchObject({ status: 'built' })
    for (const [, init] of fetcher.mock.calls.slice(2))
      expect((init!.headers as Record<string, string>).authorization).toBe('Bearer ghs_refreshed')
    expect(installationRequests()).toHaveLength(1)
  })
  it('starts with an empty cache in a new App service', async () => {
    await service.installationToken('demo')
    const restarted = new GithubService(db, undefined, { env: { ...env, VC_GITHUB_APP_ID: '789' }, fetch: fetcher, readKey: async () => privateKey })
    await restarted.installationToken('demo')
    expect(installationRequests()).toHaveLength(2)
  })
  it('reports and verifies the shared organization mode through the App, not a user token', async () => {
    expect(await service.getAccess('alice')).toEqual({ mode: 'sislexa', login: 'sislexa-projects', permissionsOk: true })
    expect(await service.verifyAccess('alice')).toEqual({ login: 'sislexa-projects', permissionsOk: true })
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual(['https://api.github.com/app/installations/456/access_tokens'])
    await service.setAccess('alice', { mode: 'own', token })
    expect(await service.verifyAccess('alice', undefined, 'sislexa')).toEqual({ login: 'sislexa-projects', permissionsOk: true })
    expect((await service.verifyAccess('alice')).login).toBe('alice')
    const unconfigured = new GithubService(db, undefined, { env: { VC_GITHUB_TOKEN_KEY: 'k' }, fetch: fetcher })
    expect(await unconfigured.getAccess('bob')).toEqual({ mode: 'sislexa' })
    await expect(unconfigured.verifyAccess('bob')).rejects.toThrow()
  })
  it('allocates an idempotent Make conversation through RPC without creating a Core project', async () => {
    const core = new LocalMakeCore({ db, github: service })
    const dispatch = createMakeCoreDispatcher(core)
    const request = { method: 'makeRepositoryConversation', args: ['alice', 'a'.repeat(64), 'demo'] }
    const first = await dispatch(request) as { conversationId: string }
    expect(await dispatch(request)).toEqual(first)
    const conversation = await db.chat.getConversation('alice', first.conversationId)
    expect(conversation).toMatchObject({ assistantKind: 'make', projectId: null, title: 'demo' })
    expect(await db.chat.listMessages('alice', first.conversationId)).toEqual([])
    const sql = (db as unknown as { sql: Sql }).sql
    expect(await sql.get('SELECT COUNT(*) AS n FROM projects')).toEqual({ n: 1 })
    expect(await dispatch({ ...request, args: ['bob', 'a'.repeat(64), 'demo'] })).not.toEqual(first)
    const repository = await dispatch({ method: 'githubCreateRepository', args: ['alice', {
      projectRef: first.conversationId, name: 'demo', visibility: 'public', owner: 'own', token,
    }] })
    expect(repository).toMatchObject({ projectRef: first.conversationId, owner: 'alice' })
    expect(await db.github.project('alice', first.conversationId)).toMatchObject({ repository })
    await expect(dispatch({ method: 'githubPagesStatus', args: ['bob', first.conversationId] })).rejects.toThrow('project_not_found')
    await expect(dispatch({ ...request, args: ['alice', '../invalid', 'demo'] })).rejects.toThrow('invalid_github_request')
  })
  it('supports Make conversation credentials, replay, Pages and cascading deletion with retained audit quotas', async () => {
    const conversation = await db.chat.createConversation('alice', 'Make', 'make')
    const input = { projectRef: conversation.id, name: 'demo', visibility: 'public' as const, owner: 'own' as const, token }
    const repository = await service.createRepository('alice', input)
    const calls = fetcher.mock.calls.length
    expect(await service.createRepository('alice', input)).toEqual(repository)
    expect(fetcher.mock.calls).toHaveLength(calls)
    expect((await service.credentialFor('alice', conversation.id)).credential.password).toBe(token)
    expect(await service.pages('alice', conversation.id, true)).toMatchObject({ status: 'built' })
    const plain = await db.chat.createConversation('alice', 'Ordinary chat')
    await expect(service.createRepository('alice', { ...input, projectRef: plain.id })).rejects.toThrow('project_not_found')
    const sql = (db as unknown as { sql: Sql }).sql
    const stored = JSON.stringify(await sql.all('SELECT * FROM github_make_projects'))
    expect(stored).not.toContain(token)
    expect(JSON.stringify(await sql.all('SELECT * FROM github_make_audit'))).not.toContain(token)
    await sql.run('DELETE FROM conversations WHERE id = ?', [conversation.id])
    expect(await sql.all('SELECT * FROM github_make_projects')).toEqual([])
    expect(await sql.get('SELECT COUNT(*) AS n FROM github_make_audit WHERE project_id IS NULL')).toMatchObject({ n: expect.any(Number) })
    expect(await db.github.reserve('alice', projectId, false, 1, 100)).toBe(false)
    expect(PG_SCHEMA.sql).toContain('CREATE TABLE IF NOT EXISTS github_make_projects')
    expect(PG_SCHEMA.foreignKeys.join('\n')).toContain('REFERENCES conversations (id) ON DELETE CASCADE')
  })
  it('shares organization quotas between conversation and project repositories', async () => {
    const conversation = await db.chat.createConversation('alice', 'Make', 'make')
    await service.createRepository('alice', { projectRef: conversation.id, name: 'demo', visibility: 'public', owner: 'sislexa' })
    expect(await db.github.reserve('alice', projectId, true, 100, 1)).toBe(false)
  })
  it.each(['cwd_forbidden', 'timeout'])('preserves %s from the agent for a conversation repository', async code => {
    const conversation = await db.chat.createConversation('alice', 'Make', 'make')
    await service.createRepository('alice', { projectRef: conversation.id, name: 'demo', visibility: 'public', token })
    const canWrite = vi.spyOn(db.machines, 'canWriteAgent').mockResolvedValue(true)
    const relay = new GithubService(db, { gitRun: vi.fn(async () => { throw new Error(code) }), isOnline: () => true }, { env, fetch: fetcher })
    await expect(relay.gitRun('alice', conversation.id, { machineId: 'm1', cwd: '.', args: ['status'], timeoutMs: 1000 })).rejects.toThrow(code)
    expect(canWrite).toHaveBeenCalledWith('alice', 'm1', null)
  })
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
  it('reports workflow-built Pages from the latest Pages workflow run', async () => {
    await create('sislexa')
    let runs: unknown[] = []
    const base = fetcher.getMockImplementation()!
    fetcher.mockImplementation(async (url, init) => {
      const path = String(url).replace('https://api.github.com', '')
      if (path.endsWith('/pages') && (init?.method ?? 'GET') === 'GET') return response({ html_url: 'https://o.github.io/demo/', build_type: 'workflow', status: null })
      if (path.includes('/actions/workflows/pages.yml/runs')) return response({ workflow_runs: runs })
      if (path.endsWith('/pages/builds/latest')) return response({ message: 'Not Found' }, 404)
      return base(url, init)
    })
    expect(await service.pages('alice', projectId)).toEqual({ url: 'https://o.github.io/demo/', status: 'enabled' })
    runs = [{ status: 'in_progress', conclusion: null }]
    expect((await service.pages('alice', projectId)).status).toBe('building')
    runs = [{ status: 'completed', conclusion: 'success' }]
    expect((await service.pages('alice', projectId)).status).toBe('built')
    runs = [{ status: 'completed', conclusion: 'failure' }]
    expect((await service.pages('alice', projectId)).status).toBe('errored')
    const tokenRequest = fetcher.mock.calls.filter(([url]) => String(url).includes('/access_tokens')).at(-1)!
    expect(JSON.parse(String(tokenRequest[1]!.body)).permissions).toMatchObject({ actions: 'write', pages: 'write' })
  })
  it('publishes an existing workflow-built site by dispatching the Pages workflow', async () => {
    await create('sislexa')
    const base = fetcher.getMockImplementation()!
    fetcher.mockImplementation(async (url, init) => {
      const path = String(url).replace('https://api.github.com', '')
      if (path.endsWith('/pages') && (init?.method ?? 'GET') === 'GET') return response({ html_url: 'https://o.github.io/demo/', build_type: 'workflow', status: null })
      if (path.endsWith('/dispatches')) return new Response(null, { status: 204 })
      if (/\/repos\/[^/]+\/[^/]+$/.test(path) && (init?.method ?? 'GET') === 'GET') return response({ default_branch: 'main' })
      return base(url, init)
    })
    expect(await service.pages('alice', projectId, true)).toEqual({ url: 'https://o.github.io/demo/', status: 'building' })
    const dispatch = fetcher.mock.calls.find(([url]) => String(url).endsWith('/actions/workflows/pages.yml/dispatches'))!
    expect(dispatch[1]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(String(dispatch[1]!.body))).toEqual({ ref: 'main' })
    expect(fetcher.mock.calls.some(([url, init]) => String(url).endsWith('/pages') && init?.method === 'PUT')).toBe(false)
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

