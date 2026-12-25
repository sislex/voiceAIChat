import type { ApplicationId, DeploymentManifest, SessionUser } from '@voicechat/shared'
import type { FastifyInstance } from 'fastify'
import { MAKE_PROXY_PREFIXES } from './makeBridge/proxy.js'
import { KANBAN_PROXY_PREFIXES } from './kanbanBridge/proxy.js'
import { readFileSync } from 'node:fs'
import type { DeploymentApplication } from '@voicechat/shared'
import { installationTracker, type InstallationStore } from './applicationInstallations.js'

type Release = Pick<DeploymentApplication, 'version' | 'commit' | 'releasedAt'>

// Owner IDs differ from deployment IDs; never infer them from URLs or workspaces.
export const APPLICATION_RELEASE_SOURCES = {
  chat: { tool: 'chat', package: '@voicechat/chat-app' },
  projects: { tool: 'kanban', package: '@sislexa/kanban' },
  make: { tool: 'make', package: '@sislexa/make' },
  storage: { tool: 'storage', package: '@sislexa/file-storage' },
  'image-studio': { tool: 'image-studio', package: '@sislexa/image-studio' },
  'web-reader': { tool: 'web-reader', package: '@sislexa/web-reader' },
  'playwright-reader': { tool: 'playwright-reader', package: '@sislexa/playwright-reader' },
  identity: { tool: 'identity', package: '@sislexa/identity' },
  billing: { tool: 'billing', package: '@sislexa/billing' },
  analytics: { tool: 'analytics', package: '@sislexa/analytics' },
  voice: { tool: 'stt-runner', package: '@sislexa/voice' },
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
function release(value: unknown): Release {
  const entry = record(value)
  const result: Release = {}
  for (const key of ['version', 'commit', 'releasedAt'] as const) {
    if (typeof entry[key] === 'string' && entry[key].trim()) result[key] = entry[key]
  }
  return result
}

/** Read pins from the deployed Core tree, independently of the process working directory. */
export function readApplicationReleases(root = new URL('../../../', import.meta.url)): Record<string, Release> {
  const read = (path: string): Record<string, unknown> => {
    try { return record(JSON.parse(readFileSync(new URL(path, root), 'utf8'))) }
    catch { return {} }
  }
  const tools = record(read('deploy/tools.lock.json').tools)
  const owners = read('vendor/owner-artifacts.json').packages
  const providers = read('deploy/s3-provider-artifacts.json').providers
  const find = (entries: unknown, name: string) => Array.isArray(entries)
    ? entries.find(entry => record(entry).name === name) : undefined
  return Object.fromEntries(Object.entries(APPLICATION_RELEASE_SOURCES).map(([id, source]) => {
    // Select a whole release so a fallback cannot pair an old commit with a newer version.
    const candidates = [tools[source.tool], find(owners, source.package), find(providers, source.package)]
    return [id, candidates.map(release).find(value => Object.keys(value).length > 0) ?? {}]
  }))
}

/** Owner repository and pinned commit of each application, from the same pins as the releases. */
export function readApplicationRepositories(root = new URL('../../../', import.meta.url)): Record<string, { repository: string; commit?: string }> {
  const read = (path: string): Record<string, unknown> => {
    try { return record(JSON.parse(readFileSync(new URL(path, root), 'utf8'))) }
    catch { return {} }
  }
  const tools = record(read('deploy/tools.lock.json').tools)
  const owners = read('vendor/owner-artifacts.json').packages
  const find = (name: string) => Array.isArray(owners) ? owners.find(entry => record(entry).name === name) : undefined
  const result: Record<string, { repository: string; commit?: string }> = {}
  for (const [id, source] of Object.entries(APPLICATION_RELEASE_SOURCES)) {
    const entry = [tools[source.tool], find(source.package)].map(record).find(value => typeof value.repository === 'string')
    const repository = entry && String(entry.repository).replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '')
    if (repository && /^[\w.-]+\/[\w.-]+$/.test(repository)) result[id] = { repository, ...(typeof entry.commit === 'string' ? { commit: entry.commit } : {}) }
  }
  // Core UI ships the chat interface; the legacy chat-app pin of the same repository is not advanced by its releases.
  const coreUi = record(find('@sislexa/core-ui'))
  const coreUiRepository = typeof coreUi.repository === 'string' ? coreUi.repository.replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '') : ''
  if (/^[\w.-]+\/[\w.-]+$/.test(coreUiRepository) && typeof coreUi.commit === 'string') {
    for (const [id, value] of Object.entries(result)) if (value.repository === coreUiRepository) delete result[id]
    result['core-ui'] = { repository: coreUiRepository, commit: coreUi.commit }
  }
  return result
}

export function withApplicationReleases(manifest: DeploymentManifest, releases: Record<string, Release>): DeploymentManifest {
  return { ...manifest, applications: manifest.applications.map(application => ({
    ...application, ...release(releases[application.id]),
  })) }
}

export function localApplication(manifest: DeploymentManifest, id: ApplicationId): boolean {
  return manifest.applications.some(a => a.id === id && a.enabled && a.location === 'local')
}
export function effectiveUser(user: SessionUser, manifest: DeploymentManifest): SessionUser {
  if (!user.account) return user
  return { ...user, account: { ...user.account, capabilities: effectiveCapabilities(user.account.capabilities, manifest) } }
}
export function effectiveCapabilities<T extends string>(capabilities: T[], manifest: DeploymentManifest): T[] {
  return capabilities.filter(capability => {
    const id = capability.startsWith('voice.') ? 'chat' : capability.split('.')[0]
    const application = manifest.applications.find(a => a.id === id)
    return !application || application.enabled
  })
}
const prefixes: Partial<Record<ApplicationId, readonly string[]>> = {
  make: [...MAKE_PROXY_PREFIXES, '/mcp/make', '/make'],
  projects: [...KANBAN_PROXY_PREFIXES, '/projects'],
  'web-reader': ['/api/preview', '/mcp/preview', '/web-recorder'],
  'playwright-reader': ['/api/browser', '/playwright-reader'],
  'image-studio': ['/api/image-studio', '/mcp/image-studio', '/g', '/image-studio'],
}
export interface ApplicationVersionSources {
  demoProjectList?: boolean
  /** Origin of a remote Storage service; its `/healthz` reports the running release. */
  storageUrl?: string
  /** Persists installation dates; without it every update date stays unknown. */
  installations?: InstallationStore
  core?: { version?: string; commit?: string }
  fetch?: typeof fetch
}

/** Reads the running Storage release; pins cannot know it because Storage images are switched separately. */
export function storageRelease(url: string, fetchImpl: typeof fetch = fetch, ttlMs = 60_000) {
  let cached: { at: number; value: { version?: string; commit?: string } } | undefined
  return async (): Promise<{ version?: string; commit?: string }> => {
    if (cached && Date.now() - cached.at < ttlMs) return cached.value
    let value: { version?: string; commit?: string } = {}
    try {
      const response = await fetchImpl(new URL('/healthz', url), { signal: AbortSignal.timeout(2000) })
      if (response.ok) value = release(await response.json())
    } catch { /* unknown until the service answers */ }
    cached = { at: Date.now(), value }
    return value
  }
}

export function registerDeploymentApplications(app: FastifyInstance, manifest: DeploymentManifest, releases = readApplicationReleases(), sources: ApplicationVersionSources = {}): { installedCore: () => Promise<{ updatedAt?: string } | undefined>; snapshot: () => Promise<DeploymentManifest> } {
  const publicManifest = withApplicationReleases(manifest, releases)
  const storageEnabled = manifest.applications.some(a => a.id === 'storage' && a.enabled)
  const readStorage = sources.storageUrl && storageEnabled ? storageRelease(sources.storageUrl, sources.fetch) : undefined
  const tracker = sources.installations ? installationTracker(sources.installations) : undefined
  const pinned = Object.fromEntries(publicManifest.applications.map(a => [a.id, { version: a.version, commit: a.commit }]))
  // Core starts with every deployment, so a changed Core release is installed at process start.
  // Observed lazily: the store may only become usable after registration.
  let startup: ReturnType<NonNullable<typeof tracker>['observe']> | undefined
  const observeStartup = () => tracker ? (startup ??= tracker.observe({ ...pinned, ...(sources.core ? { core: sources.core } : {}) }, ['core'])) : undefined
  // Longest prefix wins: Make previews remain available without Web Reader.
  const routes = Object.entries(prefixes).flatMap(([id, values]) => values.map(prefix => ({ id: id as ApplicationId, prefix })))
    .sort((a, b) => b.prefix.length - a.prefix.length)
  app.addHook('onRequest', async (req, reply) => {
    const path = new URL(req.url, 'http://core').pathname
    const frontend = /^\/applications\/([^/]+)(?:\/|$)/.exec(path)
    const browserEntry = frontend && path === `/applications/${frontend[1]}/open`
    if (frontend && !browserEntry && manifest.applications.some(a => a.id === frontend[1]) && !localApplication(manifest, frontend[1] as ApplicationId)) {
      return reply.code(404).send({ error: 'application_disabled' })
    }
    if (sources.demoProjectList && req.method === 'GET' && path === '/api/projects') return
    const route = routes.find(({ prefix }) => path === prefix || path.startsWith(prefix + '/'))
    if (route && !localApplication(manifest, route.id)) return reply.code(404).send({ error: 'application_disabled' })
  })
  const snapshot = async () => {
    await observeStartup()
    const storage = readStorage ? await readStorage() : undefined
    const current: Record<string, { version?: string; commit?: string }> = storage && (storage.version || storage.commit) ? { storage } : {}
    const installed = tracker ? await tracker.observe(current) : {}
    return { ...publicManifest, applications: publicManifest.applications.map(application => {
      const running = application.id === 'storage' && storage && (storage.version || storage.commit)
        ? { version: storage.version, commit: storage.commit }
        : {}
      const merged = { ...application, ...running }
      const record = installed[application.id]
      const updatedAt = record && record.version === merged.version && record.commit === merged.commit ? record.updatedAt : undefined
      return JSON.parse(JSON.stringify({ ...merged, ...(updatedAt ? { updatedAt } : {}) })) as typeof application
    }) }
  }
  app.get('/api/system/applications', async (_, reply) => {
    reply.header('cache-control', 'no-store')
    return snapshot()
  })
  return { installedCore: async () => (await observeStartup())?.core, snapshot }
}
export function enabledMcp(name: string, manifest: DeploymentManifest): boolean {
  const owners: Record<string, ApplicationId> = {
    make: 'make', kanban: 'projects', 'ci-commands': 'projects', browser: 'web-reader',
    preview: 'web-reader', 'image-studio': 'image-studio', 'playwright-reader': 'playwright-reader',
  }
  const id = owners[name]
  return !id || localApplication(manifest, id)
}
