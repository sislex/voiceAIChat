import { createSign } from 'node:crypto'
import { isValidGitBranchName, type UserStandGitResult } from '@voicechat/shared'
import { readFile } from 'node:fs/promises'
import type { GithubAccess, GithubAccessInput, GithubCreateRepository, GithubCredential, GithubMode, GithubPagesStatus, GithubRepository, GithubVerification, MakeProjectDefaults } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { MachinesService } from '../machines/service.js'
import { GithubCipher, GithubError, maskGithubSecrets } from './security.js'

export interface GithubOptions {
  fetch?: typeof fetch
  env?: NodeJS.ProcessEnv
  now?: () => number
  readKey?: (path: string) => Promise<string>
}
const fail = (statusCode: number, message: string): never => { throw Object.assign(new Error(message), { statusCode }) }
const positive = (value: string | undefined, fallback: number) => value && /^\d+$/.test(value) && Number(value) > 0 ? Number(value) : fallback

export class GithubService {
  private readonly fetcher: typeof fetch
  private readonly env: NodeJS.ProcessEnv
  private readonly now: () => number
  private readonly cipher: GithubCipher
  private readonly installationTokens = new Map<string, { token: string; expiresAt: string; repository?: string; refresh?: () => Promise<{ token: string }> }>()
  constructor(private readonly db: VoiceChatDb, private readonly machines?: Pick<MachinesService, 'gitRun' | 'isOnline'>, private readonly options: GithubOptions = {}) {
    this.fetcher = options.fetch ?? fetch
    this.env = { ...(options.env ?? process.env) }
    this.now = options.now ?? Date.now
    this.cipher = new GithubCipher(this.env.VC_GITHUB_TOKEN_KEY)
  }
  private appConfigured(): void {
    if (!this.env.VC_GITHUB_APP_ID || !this.env.VC_GITHUB_APP_INSTALLATION_ID || !this.env.VC_GITHUB_APP_KEY_FILE)
      throw new GithubError('github_app_unavailable', 503)
  }
  private get organization(): string { return this.env.VC_GITHUB_APP_ORG || 'sislexa-projects' }
  private async request(token: string, path: string, method = 'GET', body?: unknown, allow404 = false, retryAuth = true): Promise<{ data: any; headers: Headers; status: number; token: string }> {
    let response: Response
    try {
      response = await this.fetcher('https://api.github.com' + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json',
          'content-type': 'application/json', 'x-github-api-version': '2022-11-28' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } catch { throw Object.assign(new GithubError('github_unavailable', 502), { retryable: true }) }
    const expiration = response.headers.get('github-authentication-token-expiration')
    if (expiration && Date.parse(expiration) <= this.now()) throw new GithubError('github_token_expired')
    if (response.status === 401) {
      const cached = [...this.installationTokens.entries()].find(([, value]) => value.token === token)
      if (cached) {
        this.installationTokens.delete(cached[0])
        if (retryAuth) {
          const fresh = await (cached[1].refresh?.() ?? this.installationToken(cached[1].repository))
          return this.request(fresh.token, path, method, body, allow404, false)
        }
      }
      throw new GithubError('github_token_invalid')
    }
    if (response.status === 429 || (response.status === 403 && (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after'))))
      throw new GithubError('rate_limited', 429)
    if (response.status === 403 || (response.status === 404 && !allow404 && path.includes('/pulls'))) throw new GithubError('github_insufficient_scope')
    if (method === 'PUT' && path.endsWith('/merge') && [405, 409].includes(response.status))
      throw new Error(response.status === 409 ? 'pull_request_changed' : 'merge_refused')
    if (response.status === 404 && allow404) return { data: null, headers: response.headers, status: 404, token }
    if (response.status === 422 && method === 'POST') {
      if (path.endsWith('/access_tokens')) throw new GithubError('github_token_unavailable', 502, response.status)
      if (path === '/user/repos' || (path.startsWith('/orgs/') && path.endsWith('/repos'))) throw new GithubError('repo_name_taken')
    }
    if (!response.ok) throw Object.assign(new GithubError('github_unavailable', 502), { retryable: response.status >= 500 && response.status < 600 })
    let data: any
    try { data = response.status === 204 ? null : await response.json() }
    catch { throw new GithubError('github_unavailable', 502) }
    return { data, headers: response.headers, status: response.status, token }
  }
  async verify(token: string): Promise<GithubVerification> {
    if (!token || token.length > 4096 || /\s/.test(token)) throw new GithubError('github_token_invalid')
    const { data, headers } = await this.request(token, '/user')
    if (typeof data?.login !== 'string' || !/^[a-zA-Z0-9-]+$/.test(data.login)) throw new GithubError('github_token_invalid')
    const scopes = headers.get('x-oauth-scopes')
    let permissionsOk = false
    if (scopes !== null) {
      const granted = scopes.split(',').map(s => s.trim())
      permissionsOk = granted.includes('repo') && granted.includes('workflow')
      if (!permissionsOk) throw new GithubError('github_insufficient_scope')
    } else {
      // Fine-grained tokens have no introspection endpoint. Probe accessible repositories;
      // read probes cannot certify write permissions, so report that distinction honestly.
      const probe = await this.request(token, '/user/repos?per_page=1&affiliation=owner')
      if (!Array.isArray(probe.data)) throw new GithubError('github_insufficient_scope')
      const repo = probe.data[0]
      if (repo && typeof repo.name === 'string') {
        const root = '/repos/' + encodeURIComponent(data.login) + '/' + encodeURIComponent(repo.name)
        await this.request(token, root + '/contents', 'GET', undefined, true)
        await this.request(token, root + '/actions/workflows')
        await this.request(token, root + '/pages', 'GET', undefined, true)
      }
    }
    const expiration = headers.get('github-authentication-token-expiration')
    return { login: data.login, permissionsOk, ...(expiration && Number.isFinite(Date.parse(expiration)) ? { expiresAt: new Date(expiration).toISOString() } : {}) }
  }
  private appReady(): boolean {
    try { this.appConfigured(); return true } catch { return false }
  }
  async getAccess(userId: string): Promise<GithubAccess> {
    const access = (await this.db.github.user(userId)).access
    // The shared organization mode has no user token; report the organization the App works in.
    return access.mode === 'sislexa' && this.appReady() ? { mode: 'sislexa', login: this.organization, permissionsOk: true } : access
  }
  async setAccess(userId: string, input: GithubAccessInput) {
    if (input.mode === 'sislexa') {
      this.appConfigured()
      const previous = await this.db.github.user(userId)
      await this.db.github.saveAccess(userId, { ...previous.access, mode: 'sislexa' }, previous.cipher)
    } else {
      const previous = await this.db.github.user(userId)
      const token = input.token ?? (previous.cipher ? this.cipher.decrypt(previous.cipher, 'user:' + userId) : '')
      // Fail before contacting GitHub if encrypted persistence is unavailable.
      const encrypted = this.cipher.encrypt(token, 'user:' + userId)
      const verified = await this.verify(token)
      await this.db.github.saveAccess(userId, { mode: 'own', ...verified, tokenLast4: token.slice(-4) }, encrypted)
    }
    await this.db.github.audit(userId, null, 'access_saved')
    return this.getAccess(userId)
  }
  async deleteAccess(userId: string) {
    await this.db.github.saveAccess(userId, { mode: 'sislexa' })
    await this.db.github.audit(userId, null, 'access_deleted')
    return { mode: 'sislexa' as const }
  }
  async verifyAccess(userId: string, token?: string, mode?: GithubMode): Promise<GithubVerification> {
    const stored = await this.db.github.user(userId)
    if (!token && (mode ?? stored.access.mode) === 'sislexa') {
      // Minting an installation token proves the App key, ID and installation are valid.
      await this.installationToken()
      return { login: this.organization, permissionsOk: true }
    }
    return this.verify(token ?? (stored.cipher ? this.cipher.decrypt(stored.cipher, 'user:' + userId) : ''))
  }
  async defaults(userId: string) { return (await this.db.github.user(userId)).defaults }
  async setDefaults(userId: string, input: MakeProjectDefaults) {
    if (input.machineId && !await this.db.machines.canUseAgent(userId, input.machineId)) fail(403, 'machine_forbidden')
    await this.db.github.saveDefaults(userId, input)
    return input
  }
  async installationToken(repository?: string): Promise<{ token: string; expiresAt: string }> {
    this.appConfigured()
    const permissions = repository ? { administration: 'write', contents: 'write', pages: 'write', workflows: 'write', actions: 'write', metadata: 'read' } : { administration: 'write' }
    const cacheKey = JSON.stringify([this.env.VC_GITHUB_APP_INSTALLATION_ID, repository ?? null, permissions])
    const cached = this.installationTokens.get(cacheKey)
    if (cached && Date.parse(cached.expiresAt) - 300_000 > this.now()) return cached
    this.installationTokens.delete(cacheKey)
    let jwt: string
    try {
      const key = await (this.options.readKey ?? (path => readFile(path, 'utf8')))(this.env.VC_GITHUB_APP_KEY_FILE!)
      const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString('base64url')
      const time = Math.floor(this.now() / 1000)
      const unsigned = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({ iat: time - 60, exp: time + 540, iss: this.env.VC_GITHUB_APP_ID })
      jwt = unsigned + '.' + createSign('RSA-SHA256').update(unsigned).sign(key, 'base64url')
    } catch { throw new GithubError('github_app_unavailable', 503) }
    const issue = () => this.request(jwt, '/app/installations/' + encodeURIComponent(this.env.VC_GITHUB_APP_INSTALLATION_ID!) + '/access_tokens', 'POST',
      { permissions, ...(repository ? { repositories: [repository] } : {}) })
    let result
    try { result = await issue() }
    catch (error) {
      if (!(error instanceof GithubError) || !('retryable' in error) || !error.retryable) throw error
      await new Promise(resolve => setTimeout(resolve, 200))
      result = await issue()
    }
    const { data } = result
    if (typeof data?.token !== 'string' || !Number.isFinite(Date.parse(data.expires_at)) || Date.parse(data.expires_at) <= this.now())
      throw new GithubError('github_app_unavailable', 503)
    const value = { token: data.token, expiresAt: new Date(Math.min(Date.parse(data.expires_at), this.now() + 3_600_000)).toISOString(), repository }
    this.installationTokens.set(cacheKey, value)
    return value
  }
  /** Read-only installation token for one repository (`owner/name`), for comparing branches. */
  readToken(repository: string): Promise<{ token: string }> {
    return this.scopedToken(repository, 'read', { contents: 'read', metadata: 'read' })
  }

  /** Token for pull requests in one repository (`owner/name`): create, read and merge. */
  pullRequestToken(repository: string): Promise<{ token: string }> {
    return this.scopedToken(repository, 'pull-requests', { contents: 'write', pull_requests: 'write', metadata: 'read' })
  }

  private async scopedToken(repository: string, scope: string, permissions: Record<string, string>): Promise<{ token: string }> {
    this.appConfigured()
    const name = repository.split('/').pop()!
    const cacheKey = JSON.stringify([this.env.VC_GITHUB_APP_INSTALLATION_ID, scope, name])
    const cached = this.installationTokens.get(cacheKey)
    if (cached && Date.parse(cached.expiresAt) - 300_000 > this.now()) return cached
    let jwt: string
    try {
      const key = await (this.options.readKey ?? (path => readFile(path, 'utf8')))(this.env.VC_GITHUB_APP_KEY_FILE!)
      const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString('base64url')
      const time = Math.floor(this.now() / 1000)
      const unsigned = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({ iat: time - 60, exp: time + 540, iss: this.env.VC_GITHUB_APP_ID })
      jwt = unsigned + '.' + createSign('RSA-SHA256').update(unsigned).sign(key, 'base64url')
    } catch { throw new GithubError('github_app_unavailable', 503) }
    const { data } = await this.request(jwt, '/app/installations/' + encodeURIComponent(this.env.VC_GITHUB_APP_INSTALLATION_ID!) + '/access_tokens', 'POST',
      { permissions, repositories: [name] })
    if (typeof data?.token !== 'string' || !Number.isFinite(Date.parse(data.expires_at))) throw new GithubError('github_app_unavailable', 503)
    const value = { token: data.token, expiresAt: new Date(Math.min(Date.parse(data.expires_at), this.now() + 3_600_000)).toISOString() }
    this.installationTokens.set(cacheKey, { ...value, refresh: () => this.scopedToken(repository, scope, permissions) })
    return value
  }
  private async authorize(userId: string, projectRef: string): Promise<void> {
    // Make uses its conversation ID as projectRef; project-backed callers remain compatible.
    const conversation = await this.db.chat.getConversation(userId, projectRef)
    if (conversation?.assistantKind === 'make' && await this.db.chat.conversationOwner(projectRef) === userId) return
    if (!await this.db.projects.isProjectOwner(userId, projectRef)) fail(404, 'project_not_found')
  }
  async accessFor(userId: string, projectRef?: string, mode?: GithubMode): Promise<{ token: string; owner: string; expiresAt?: string }> {
    if (projectRef) await this.authorize(userId, projectRef)
    const project = projectRef ? await this.db.github.project(userId, projectRef) : null
    if (project?.cipher) {
      const token = this.cipher.decrypt(project.cipher, 'project:' + projectRef)
      const verified = await this.verify(token)
      return { token, owner: project.repository.owner, expiresAt: verified.expiresAt }
    }
    const stored = await this.db.github.user(userId)
    const selected = project?.repository.mode ?? mode ?? stored.access.mode
    if (selected === 'sislexa') return { ...await this.installationToken(project?.repository.name), owner: this.organization }
    if (stored.access.expiresAt && Date.parse(stored.access.expiresAt) <= this.now()) throw new GithubError('github_token_expired')
    if (!stored.cipher) throw new GithubError('github_token_invalid')
    const token = this.cipher.decrypt(stored.cipher, 'user:' + userId)
    return { token, owner: project?.repository.owner ?? stored.access.login!, expiresAt: stored.access.expiresAt }
  }
  async createRepository(userId: string, input: GithubCreateRepository): Promise<GithubRepository> {
    await this.authorize(userId, input.projectRef)
    const existing = await this.db.github.project(userId, input.projectRef)
    if (existing) return existing.repository
    if (!/^[a-zA-Z0-9_.-]{1,100}$/.test(input.name) || input.name === '.' || input.name === '..') fail(400, 'invalid_repository_name')
    const mode = input.token ? 'own' : input.owner ?? (await this.db.github.user(userId)).access.mode
    const encrypted = input.token ? this.cipher.encrypt(input.token, 'project:' + input.projectRef) : undefined
    const access = input.token ? { token: input.token, owner: (await this.verify(input.token)).login } : await this.accessFor(userId, undefined, mode)
    if (!await this.db.github.reserve(userId, input.projectRef, mode === 'sislexa', positive(this.env.VC_GITHUB_CREATE_LIMIT_PER_HOUR, 10), positive(this.env.VC_GITHUB_ORG_USER_QUOTA, 50)))
      throw new GithubError('rate_limited', 429)
    let created = false
    try {
    const root = '/repos/' + encodeURIComponent(access.owner) + '/' + encodeURIComponent(input.name)
    const existingRepo = await this.request(access.token, root, 'GET', undefined, true)
    if (existingRepo.status !== 404) throw new GithubError('repo_name_taken')
    access.token = existingRepo.token
    await this.request(access.token, mode === 'sislexa' ? '/orgs/' + encodeURIComponent(this.organization) + '/repos' : '/user/repos',
      'POST', { name: input.name, description: input.description ?? '', private: input.visibility === 'private', auto_init: false })
    created = true
    const url = 'https://github.com/' + access.owner + '/' + input.name
    const repository: GithubRepository = { projectRef: input.projectRef, owner: access.owner, name: input.name, mode,
      visibility: input.visibility, htmlUrl: url, cloneUrl: url + '.git' }
    await this.db.github.saveProject(userId, repository, encrypted)
    await this.db.github.audit(userId, input.projectRef, 'repository_created')
    return repository
    } finally { await this.db.github.finishReservation(userId, input.projectRef, created) }
  }
  private async project(userId: string, projectRef: string) {
    await this.authorize(userId, projectRef)
    const project = await this.db.github.project(userId, projectRef)
    if (!project) return fail(404, 'github_repository_not_found')
    return project.repository
  }
  /** A stand has no implicit project. Never grant the organization installation
   * access to a repository selected only by a machine's origin URL. */
  async mergeStandDev(user: string, repository: string, branch: string, sha: string, projectRef?: string): Promise<UserStandGitResult> {
    let prNumber: number | undefined
    const refuse = (output: string): UserStandGitResult => ({ op: 'merge_dev', ok: false, output, prNumber })
    if (!/^[\w-]+\/[\w.-]+$/.test(repository) || /\/\.{1,2}$/.test(repository) ||
        !isValidGitBranchName(branch) || /^(main|dev)$/i.test(branch) || !/^[a-f0-9]{40}$/.test(sha)) return refuse('invalid_repository')
    try {
      const bound = projectRef ? await this.project(user, projectRef) : undefined
      if (bound && (bound.owner + '/' + bound.name).toLowerCase() !== repository.toLowerCase()) return refuse('permission_denied')
      const access = bound?.mode === 'sislexa'
        ? await this.scopedToken(repository, 'stand-merge', {
          contents: 'write', pull_requests: 'write', checks: 'read', statuses: 'read', metadata: 'read'
        })
        : await this.accessFor(user, projectRef, 'own')
      const api = async (path: string, method = 'GET', body?: unknown) => {
        const response = await this.request(access.token, '/repos/' + repository + path, method, body)
        access.token = response.token
        return response.data
      }
      const head = repository.split('/')[0] + ':' + branch
      const existing = await api('/pulls?state=open&base=dev&head=' + encodeURIComponent(head))
      const pull = existing[0] ?? await api('/pulls', 'POST', { head: branch, base: 'dev', title: 'Merge ' + branch + ' into dev' })
      if (!Number.isSafeInteger(pull.number) || pull.number < 1) return refuse('invalid_pull_request')
      prNumber = pull.number
      const path = '/pulls/' + prNumber
      const deadline = Date.now() + 180_000
      // Allow checks to register after PR creation, including on repositories without required checks.
      for (let attempt = 0; Date.now() < deadline; attempt++) {
        if (attempt) await new Promise(resolve => setTimeout(resolve, 3000))
        const [runs, status] = await Promise.all([
          api('/commits/' + sha + '/check-runs?per_page=100'),
          api('/commits/' + sha + '/status?per_page=100')
        ])
        if (runs.total_count !== runs.check_runs.length || status.total_count !== status.statuses.length)
          return refuse('checks_incomplete')
        if (runs.check_runs.some((run: { status: string; conclusion: string }) =>
          run.status === 'completed' && !['success', 'neutral', 'skipped'].includes(run.conclusion)) ||
          ['failure', 'error'].includes(status.state)) return refuse('checks_failed')
        if (runs.check_runs.some((run: { status: string }) => run.status !== 'completed') ||
            (status.total_count && status.state !== 'success') || (!attempt && !runs.total_count && !status.total_count)) continue
        const current = await api(path)
        if (current.base.ref !== 'dev' || current.head.ref !== branch || current.head.sha !== sha ||
            current.head.repo.full_name.toLowerCase() !== repository.toLowerCase()) return refuse('pull_request_changed')
        if (current.mergeable === false) return refuse('conflict')
        if (current.mergeable !== true) continue
        const merged = await api(path + '/merge', 'PUT', { sha })
        if (!merged.merged || !/^[a-f0-9]{40}$/.test(merged.sha)) return refuse('merge_refused')
        return { op: 'merge_dev', ok: true, prNumber, mergeSha: merged.sha }
      }
      return refuse('checks_timeout')
    } catch (error) {
      if (error instanceof Error && ['pull_request_changed', 'merge_refused'].includes(error.message)) return refuse(error.message)
      if (error instanceof GithubError) return refuse(error.code === 'github_insufficient_scope' ? 'permission_denied' : error.code)
      return refuse('permission_denied')
    }
  }

  async credentialFor(userId: string, projectRef: string): Promise<GithubCredential> {
    await this.project(userId, projectRef)
    const access = await this.accessFor(userId, projectRef)
    await this.db.github.audit(userId, projectRef, 'credential_issued')
    return { credential: { host: 'github.com', username: 'x-access-token', password: access.token }, owner: access.owner,
      expiresAt: new Date(Math.min(this.now() + 60_000, access.expiresAt ? Date.parse(access.expiresAt) : Infinity)).toISOString() }
  }
  async pages(userId: string, projectRef: string, enable = false): Promise<GithubPagesStatus> {
    const repo = await this.project(userId, projectRef)
    if (enable && repo.mode === 'sislexa' && repo.visibility === 'private') throw new GithubError('pages_requires_public')
    let { token } = await this.accessFor(userId, projectRef)
    const root = '/repos/' + encodeURIComponent(repo.owner) + '/' + encodeURIComponent(repo.name)
    let page = await this.request(token, root + '/pages', 'GET', undefined, true)
    token = page.token
    if (enable && page.status !== 404 && page.data?.build_type === 'workflow') {
      // Re-saving the Pages source does not deploy a workflow-built site; run the Pages workflow again.
      const info = await this.request(token, root)
      const ref = typeof info.data?.default_branch === 'string' ? info.data.default_branch : 'main'
      await this.request(info.token, root + '/actions/workflows/pages.yml/dispatches', 'POST', { ref })
      token = info.token
      await this.db.github.audit(userId, projectRef, 'pages_enabled')
      const url = typeof page.data?.html_url === 'string' ? { url: page.data.html_url } : {}
      return { ...url, status: 'building' }
    }
    if (enable) {
      page = await this.request(token, root + '/pages', page.status === 404 ? 'POST' : 'PUT', { build_type: 'workflow' })
      token = page.token
      if (!page.data) page = await this.request(token, root + '/pages')
      token = page.token
      await this.db.github.audit(userId, projectRef, 'pages_enabled')
    }
    if (page.status === 404) return { status: 'disabled' }
    const url = typeof page.data?.html_url === 'string' ? { url: page.data.html_url } : {}
    if (page.data?.build_type === 'workflow') return { ...url, status: await this.workflowPagesStatus(token, root) }
    const build = await this.request(token, root + '/pages/builds/latest', 'GET', undefined, true)
    const run = build.data
    return { ...url, status: run?.conclusion ?? run?.status ?? page.data?.status ?? 'pending' }
  }
  /** Workflow-built Pages have no legacy build record; the latest Pages workflow run is the status. */
  private async workflowPagesStatus(token: string, root: string): Promise<string> {
    const runs = await this.request(token, root + '/actions/workflows/pages.yml/runs?per_page=1', 'GET', undefined, true)
    const run = Array.isArray(runs.data?.workflow_runs) ? runs.data.workflow_runs[0] : undefined
    if (!run) return 'enabled'
    if (run.status !== 'completed') return 'building'
    return run.conclusion === 'success' ? 'built' : 'errored'
  }
  async gitRun(userId: string, projectRef: string, input: { machineId: string; cwd: string; args: string[]; timeoutMs: number }) {
    await this.project(userId, projectRef)
    const conversation = await this.db.chat.getConversation(userId, projectRef)
    if (!await this.db.machines.canWriteAgent(userId, input.machineId, conversation ? conversation.projectId : projectRef)) fail(403, 'machine_forbidden')
    if (!this.machines?.isOnline(input.machineId)) throw new GithubError('agent_offline')
    const { credential } = await this.credentialFor(userId, projectRef)
    const secrets = [credential.password]
    await this.db.github.audit(userId, projectRef, 'git_run')
    try {
      let result = await this.machines.gitRun(input.machineId, { ...input, credential })
      // Git exposes HTTP authentication failures through stderr, not an HTTP response.
      if (result.exitCode !== 0 && /(?:error: 401\b|HTTP[^\n]*\b401\b|Authentication failed)/i.test(result.stderr)) {
        const cached = [...this.installationTokens.entries()].find(([, value]) => value.token === credential.password)
        if (cached) {
          this.installationTokens.delete(cached[0])
          const fresh = await (cached[1].refresh?.() ?? this.installationToken(cached[1].repository))
          credential.password = fresh.token
          secrets.push(fresh.token)
          result = await this.machines.gitRun(input.machineId, { ...input, credential })
          if (result.exitCode !== 0 && /(?:error: 401\b|HTTP[^\n]*\b401\b|Authentication failed)/i.test(result.stderr))
            this.installationTokens.delete(cached[0])
        }
      }
      return { exitCode: result.exitCode, stdout: maskGithubSecrets(result.stdout, secrets), stderr: maskGithubSecrets(result.stderr, secrets) }
    } catch (error) {
      if (error instanceof GithubError) throw error
      const code = error instanceof Error ? error.message.split(':')[0] : ''
      if (code === 'cwd_forbidden' || code === 'timeout') throw Object.assign(new Error(code), { code, statusCode: 409 })
      throw new GithubError(code === 'agent_git_missing' ? code : code === 'push_rejected' ? code : 'agent_offline')
    }
  }
}
