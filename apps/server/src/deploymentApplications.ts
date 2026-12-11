import type { ApplicationId, DeploymentManifest, SessionUser } from '@voicechat/shared'
import type { FastifyInstance } from 'fastify'
import { MAKE_PROXY_PREFIXES } from './makeBridge/proxy.js'
import { KANBAN_PROXY_PREFIXES } from './kanbanBridge/proxy.js'
import { readFileSync } from 'node:fs'
import type { DeploymentApplication } from '@voicechat/shared'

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
export function registerDeploymentApplications(app: FastifyInstance, manifest: DeploymentManifest, releases = readApplicationReleases()): void {
  const publicManifest = withApplicationReleases(manifest, releases)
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
    const route = routes.find(({ prefix }) => path === prefix || path.startsWith(prefix + '/'))
    if (route && !localApplication(manifest, route.id)) return reply.code(404).send({ error: 'application_disabled' })
  })
  app.get('/api/system/applications', async (_, reply) => {
    reply.header('cache-control', 'no-store')
    return publicManifest
  })
}
export function enabledMcp(name: string, manifest: DeploymentManifest): boolean {
  const owners: Record<string, ApplicationId> = {
    make: 'make', kanban: 'projects', 'ci-commands': 'projects', browser: 'web-reader',
    preview: 'web-reader', 'image-studio': 'image-studio', 'playwright-reader': 'playwright-reader',
  }
  const id = owners[name]
  return !id || localApplication(manifest, id)
}
