import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { buildGitWorkspaceId, DEV_COMPONENT_IDS, DEV_COMPONENT_REGISTRY, GIT_TEXT_MAX_BYTES, isSafeRepoRelativePath, searchHref, type EnvironmentDefinition, type ProjectDetail, type StandConversationWorktree } from '@voicechat/shared'
import { hasProjectPermission } from '@sislexa/identity/server/users/auth'
import { makeStandOperationSchema, MAKE_STAND_ERROR_CODES, MAKE_STAND_MAX_FILE_BYTES, type MakeStandResult as PublishedStandResult, type CreateTransferTaskArgs, type StandPreviewOperation, type StandPreviewResult } from '@voicechat/make-contracts'
import { componentClone, conversationWorktree, workspaceCommand, type StandMachines } from './standWorkspace.js'
import { runProjectGit } from './localCore.js'
import type { VoiceChatDb } from '../db/database.js'
import { GitError, type GitWorkspaceService } from '../git/workspaceService.js'
import type { MakeRequestAuthority } from './requestAuthority.js'
import { ProjectPreviews } from './projectPreview.js'

// Compatibility until Core consumes the Make owner release containing compare.
export const compareOperationSchema = z.object({
  op: z.literal('compare'), base: z.string().min(1).max(200), head: z.string().min(1).max(200), fetch: z.boolean().optional()
}).strict()
export const compareResultSchema = z.object({
  op: z.literal('compare'), ahead: z.number().int().nonnegative(), behind: z.number().int().nonnegative(),
  mergeBase: z.string().regex(/^[a-f0-9]{40,64}$/).nullable(), contained: z.boolean()
}).strict().refine(value => value.contained === (value.ahead === 0), 'Inconsistent containment')
const localComponentSchema = z.enum(['core', 'core-ui', 'make'])
export const extendedStandOperationSchema = z.union([
  z.object({ op: z.literal('git'), component: localComponentSchema.optional(), operation: compareOperationSchema }).strict()
    .transform(value => value as unknown as z.infer<typeof makeStandOperationSchema> & { component?: z.infer<typeof localComponentSchema> }),
  z.object({ op: z.literal('component'), standId: z.string().min(1).optional(), hostProjectId: z.string().min(1).optional(), action: z.enum(['attach', 'detach']), component: localComponentSchema }).strict(),
  z.object({ component: localComponentSchema.optional() }).passthrough().transform((value, ctx) => {
    const { component, ...rest } = value
    const parsed = makeStandOperationSchema.safeParse(rest)
    if (!parsed.success || (component && !['files', 'git'].includes(String(rest.op)))) {
      ctx.addIssue({ code: 'custom', message: 'Invalid stand operation' })
      return z.NEVER
    }
    return { ...parsed.data, ...(component ? { component } : {}) }
  })
])
type MakeStandOperation = z.infer<typeof extendedStandOperationSchema>
type MakeStandResult = PublishedStandResult & { components?: Array<{ component: string; branch: string | null; workingCopyPath: string; phase: PublishedStandResult['phase'] }> }

export type PreviewOperation = StandPreviewOperation | {
  op: 'live_on' | 'live_off'; subprojectPath: string; component: typeof DEV_COMPONENT_IDS[number]; standId: string
}
export function projectModeError(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode })
}
const STAND_STATUS: Record<string, 'stopped' | 'starting' | 'running' | 'failed' | undefined> = {
  stopped: 'stopped', starting: 'starting', recovering: 'starting', running: 'running', ready: 'running', degraded: 'running', failed: 'failed'
}
const standSchema = z.object({
  standId: z.string().min(1), machineId: z.string().min(1), baseEnvironmentId: z.string().optional(),
  // Kanban details report ready/recovering/degraded; Make speaks the stand preview statuses.
  status: z.string().transform(value => STAND_STATUS[value]).optional(),
  gateway: z.object({ urls: z.array(z.string().url()) }).optional(), error: z.string().optional(),
  components: z.record(z.string(), z.object({ repository: z.string(), sha: z.string(), source: z.enum(['base', 'dev', 'live']) })).optional(),
  live: z.array(z.object({ component: z.string(), workingCopyPath: z.string(), branch: z.string().nullable().optional(), head: z.string().nullable().optional(), status: z.string().optional(), state: z.string().optional(), error: z.string().optional() })).optional(),
  operation: z.object({ status: z.string(), phase: z.string().optional(), error: z.string().nullable().optional() }).nullable().optional()
})
type Stand = z.infer<typeof standSchema>
function standDetail(value: unknown): Stand {
  const result = standSchema.safeParse(value)
  if (!result.success) projectModeError(502, 'invalid_stand_response')
  return result.data
}
function repositoryWebUrl(repository: string): string {
  const normalized = repository.replace(/^git@([^:]+):/, 'https://$1/')
  const url = new URL(normalized.includes('://') ? normalized : 'https://github.com/' + normalized)
  url.username = ''; url.password = ''; url.search = ''; url.hash = ''
  url.pathname = url.pathname.replace(/(?:\.git)?\/$|\.git$/, '')
  if (url.protocol === 'ssh:') return 'https://' + url.hostname + url.pathname
  return url.toString().replace(/\/$/, '')
}
interface Deps {
  db: VoiceChatDb
  git: GitWorkspaceService
  kanbanUrl?: string
  authority: MakeRequestAuthority
  fetchImpl?: typeof fetch
  machines?: StandMachines
  previewAccess?: (user: string, project: string, stand: string) => Promise<{ url: string }>
  /** Owner-configured preview stands of ordinary web projects; bypass Kanban dev-stands. */
  previews?: ProjectPreviews
  readDesignFile(userId: string, conversationId: string, path: string): Promise<string>
  boardChanged(projectId: string): void
}

export function readyStandEnvironment(environments: EnvironmentDefinition[], machine: string) {
  return environments.find(e => (e.mode === 'managed' || e.mode === 'thin-client' || e.mode === 'local-stand') && e.state === 'ready' && e.machines[0] === machine)
}

export function repositoryId(repository: string | null | undefined): string | null {
  if (!repository) return null
  try {
    const url = new URL(repositoryWebUrl(repository))
    return url.hostname.toLowerCase() === 'github.com' ? url.pathname.slice(1).toLowerCase() : null
  } catch { return null }
}

function makeStandErrorCode(code: string, status?: number): string {
  return code.startsWith('branch_checked_out: /') || code.startsWith('preview_') ? code
    : (MAKE_STAND_ERROR_CODES as readonly string[]).includes(code) ? code
    : /machine|offline|stand_preview_unavailable/.test(code) ? 'machine_unavailable'
    : /base_environment/.test(code) ? 'base_environment_missing'
    : /ref_not_found|unknown_branch/.test(code) ? 'branch_not_found'
    : /unknown_component|repository_not_found/.test(code) ? 'component_not_in_stand'
    : status === 404 ? 'stand_not_found' : 'operation_conflict'
}

export class MakeProjectAdapters {
  private transfers = new Set<string>()
  private standMutations = new Set<string>()
  private standProgress = new Map<string, MakeStandResult>()
  /** Make conversation → machine of its bound project preview stand. */
  private previewBindings = new Map<string, string>()
  constructor(private readonly deps: Deps) {}

  private async project(userId: string, projectId: string, write: boolean) {
    const project = await this.deps.db.projects.getProject(userId, projectId)
    if (!project) projectModeError(404, 'project_not_found')
    const user = await this.deps.db.identity.getUser(userId)
    if (!user || user.blocked || (write && !hasProjectPermission(user.role, 'repository:write')))
      projectModeError(403, 'project_write_forbidden')
    return project
  }

  async getStand(user: string, project: string, stand: string): Promise<Stand> {
    return standDetail(await this.request(user, '/api/projects/' + encodeURIComponent(project) + '/dev-stands/' + encodeURIComponent(stand)))
  }

  private async request<T>(user: string, path: string, method = 'GET', body?: unknown, accepted?: () => void): Promise<T> {
    if (!this.deps.kanbanUrl) projectModeError(503, 'stand_preview_unavailable')
    return this.deps.authority.run(user, method, path, async authorization => {
      let response: Response
      try {
        response = await (this.deps.fetchImpl ?? fetch)(this.deps.kanbanUrl!.replace(/\/$/, '') + path, {
          // A JSON content-type without a body makes Fastify answer 400 (DELETE live, reset).
          method, headers: { authorization, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          redirect: 'error', signal: AbortSignal.timeout(25_000)
        })
      } catch { projectModeError(503, 'stand_preview_unavailable') }
      if (!response.ok) {
        const error = await response.json().catch(() => ({})) as { error?: string }
        const unavailable = [502, 503, 504].includes(response.status)
        projectModeError(unavailable ? 503 : response.status, unavailable ? 'stand_preview_unavailable' : error.error ?? 'stand_preview_failed')
      }
      if (response.status === 202) accepted?.()
      if (response.status === 204) return undefined as T
      try { return await response.json() as T } catch { projectModeError(502, 'invalid_stand_response') }
    })
  }

  async standPreview(user: string, projectId: string, op: PreviewOperation): Promise<StandPreviewResult> {
    const project = await this.project(user, projectId, !['status', 'url'].includes(op.op))
    const base = '/api/projects/' + encodeURIComponent(projectId) + '/dev-stands'
    const machines = project.machines.filter(m => m.canUse && (m.directories?.projectWorkdir.path || m.path))
    const agentId = op.op === 'start' ? op.agentId : undefined
    const machine = machines.find(m => m.agentId === (agentId ?? project.defaultAgentId)) ?? (!agentId ? machines[0] : undefined)
    if (!machine) projectModeError(409, 'project_working_copy_unavailable')
    if (this.deps.previews && op.op !== 'live_on' && op.op !== 'live_off' && await this.deps.previews.config(projectId))
      return this.previewStandStatus(user, projectId, machine.agentId, op.op === 'start')
    let stand: Stand | undefined
    let pending = false
    if (op.op === 'live_on' || op.op === 'live_off') {
      stand = standDetail(await this.request(user, base + '/' + encodeURIComponent(op.standId!)))
      if (stand.standId !== op.standId) projectModeError(502, 'invalid_stand_response')
      const standMachine = machines.find(m => m.agentId === stand!.machineId)
      if (!standMachine) projectModeError(403, 'stand_machine_forbidden')
      if (!(DEV_COMPONENT_IDS as readonly string[]).includes(op.component)) projectModeError(400, 'invalid_component')
      const path = base + '/' + encodeURIComponent(stand.standId) + '/components/' + op.component + '/live'
      await this.request(user, path, op.op === 'live_on' ? 'POST' : 'DELETE',
        op.op === 'live_on' ? { workingCopyPath: standMachine.directories?.projectWorkdir.path || standMachine.path } : undefined,
        () => { pending = true })
    } else {
      const stands = await this.request<unknown>(user, base)
      if (!Array.isArray(stands)) projectModeError(502, 'invalid_stand_response')
      stand = stands.map(standDetail).find(s => s.machineId === machine.agentId)
      if (!stand && op.op === 'start') {
        const environments = await this.deps.db.environments.listEnvironments(user, projectId)
        const environment = readyStandEnvironment(environments, machine.agentId)
        if (!environment) projectModeError(409, 'base_environment_unavailable')
        // Async creation may return only the allocated stand id and an operation id.
        const created = await this.request<{ standId?: string }>(user, base, 'POST', { machineId: machine.agentId, baseEnvironmentId: environment.id }, () => { pending = true })
        if (!created || typeof created.standId !== 'string' || !created.standId) projectModeError(502, 'invalid_stand_response')
        stand = { standId: created.standId, machineId: machine.agentId }
      }
    }
    if (!stand) return { standId: null, status: 'stopped', url: null }
    const detail = standDetail(await this.request(user, base + '/' + encodeURIComponent(stand.standId)))
    if (detail.standId !== stand.standId || detail.machineId !== stand.machineId) projectModeError(502, 'invalid_stand_response')
    const directUrl = detail.gateway?.urls.find(url => /^https?:\/\//.test(url)) ?? null
    const interactive = Boolean(directUrl && this.deps.previewAccess)
    const url = interactive
      ? (await this.deps.previewAccess!(user, projectId, stand.standId)).url
      : directUrl
    return { standId: stand.standId, status: detail.error ? 'failed' : pending ? 'starting' : detail.status ?? (url ? 'running' : 'starting'), url, interactive, ...(detail.error ? { error: detail.error } : {}) }
  }

  private async previewStandStatus(user: string, projectId: string, agentId: string, start: boolean): Promise<StandPreviewResult> {
    const previews = this.deps.previews!
    const standId = previews.previewStandId(agentId)
    let status: StandPreviewResult['status']
    try {
      status = (await (start ? previews.start(user, projectId, agentId) : previews.status(user, projectId, agentId))).status
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode) throw error
      return { standId, status: 'failed', url: null, error: error instanceof Error ? error.message : 'operation_conflict' }
    }
    if (status !== 'running') return { standId, status, url: null }
    if (!this.deps.previewAccess) return { standId, status: 'failed', url: null, error: 'stand_proxy_unavailable' }
    return { standId, status, url: (await this.deps.previewAccess(user, projectId, standId)).url, interactive: true }
  }

  /** Make stand operations for a project without a Sislexa component that has a preview command. */
  private async previewMakeStand(user: string, conversationId: string, projectId: string, project: ProjectDetail, op: MakeStandOperation, state: MakeStandResult, write: boolean): Promise<MakeStandResult> {
    const previews = this.deps.previews!
    const machines = this.deps.machines
    const key = user + ':' + conversationId
    const rootOf = (m: typeof project.machines[number]) => m.directories?.projectWorkdir.path || m.path || null
    const usable = project.machines.filter(m => m.canUse)
    const ready = async (agentId: string, status: string, root: string): Promise<MakeStandResult> => {
      const next: MakeStandResult = { ...state, standId: previews.previewStandId(agentId), hostProjectId: projectId, machineId: agentId, workingCopyPath: root }
      if (status === 'starting') return { ...next, phase: 'creating' }
      if (status !== 'running') return { ...next, phase: 'failed', error: 'preview_not_running' }
      if (!this.deps.previewAccess) return { ...next, phase: 'failed', error: 'stand_proxy_unavailable' }
      return { ...next, phase: 'ready', previewUrl: (await this.deps.previewAccess(user, projectId, next.standId!)).url }
    }
    if (op.op === 'options') {
      state.options = { component: null, repository: repositoryId(project.gitUrl), stands: [], machines: usable.map(m => {
        const online = machines?.isOnline(m.agentId) ?? false
        const root = rootOf(m)
        return { agentId: m.agentId, name: machines?.nameOf(m.agentId) ?? m.name ?? m.agentId, online, canCreate: online && !!root,
          ...(!root ? { reason: 'project_working_copy_unavailable' } : !online ? { reason: 'machine_unavailable' } : {}) }
      }) }
      for (const m of usable) {
        if (!machines?.isOnline(m.agentId) || !rootOf(m)) continue
        const current = await previews.status(user, projectId, m.agentId).catch(() => undefined)
        if (!current || current.status === 'stopped') continue
        state.options.stands.push({ standId: current.standId, hostProjectId: projectId, hostProjectName: project.name, machineId: m.agentId,
          machineName: machines.nameOf(m.agentId) ?? m.name ?? m.agentId, online: true, status: current.status, componentSource: 'live', branch: null, sha: null })
      }
      return state
    }
    if (op.op === 'create') {
      if (!machines?.isOnline(op.agentId) || !usable.some(m => m.agentId === op.agentId)) throw new Error('machine_unavailable')
      const started = await previews.start(user, projectId, op.agentId)
      this.previewBindings.set(key, op.agentId)
      return { ...state, standId: started.standId, hostProjectId: projectId, machineId: op.agentId, workingCopyPath: started.root, operationId: randomUUID(), phase: 'creating' }
    }
    if (op.op === 'status' || op.op === 'attach' || op.op === 'detach') {
      const agentId = ProjectPreviews.agentOf(op.standId)
      if (!agentId || op.hostProjectId !== projectId) throw new Error('stand_not_found')
      if (op.op === 'detach') { this.previewBindings.delete(key); return { ...state, phase: 'idle' } }
      // A bound preview whose dev server exited (manual stop, crash, reboot) restarts on the next status poll.
      let current = op.op === 'attach' ? await previews.start(user, projectId, agentId) : await previews.status(user, projectId, agentId)
      if (op.op === 'status' && write && current.status !== 'stopped') current = await previews.stop(user, projectId, agentId)
      if (current.status === 'stopped') current = await previews.start(user, projectId, agentId)
      this.previewBindings.set(key, agentId)
      return ready(agentId, current.status, current.root)
    }
    if (op.op !== 'files' && op.op !== 'git') throw new Error('component_not_in_stand')
    const agentId = this.previewBindings.get(key) ?? (usable.find(m => m.agentId === project.defaultAgentId && rootOf(m)) ?? usable.find(m => rootOf(m)))?.agentId
    if (!agentId || !machines?.isOnline(agentId)) throw new Error('machine_unavailable')
    const { root } = await previews.machine(user, projectId, agentId)
    Object.assign(state, { standId: previews.previewStandId(agentId), hostProjectId: projectId, machineId: agentId, workingCopyPath: root, phase: 'ready' })
    const workspace = buildGitWorkspaceId({ kind: 'project-machine', agentId })
    await this.deps.git.resolve(user, projectId, workspace, { write })
    await this.workingCopyOperation(user, projectId, op, state, machines, agentId, workspace, root, async (relative, allowMissing = false) => {
      if (relative !== '.' && (!isSafeRepoRelativePath(relative) || relative.split('/').some(p => p.toLowerCase() === '.git'))) throw new Error('path_outside_working_copy')
      return previews.check(user, agentId, root, relative, allowMissing)
    })
    return state
  }

  /** Files and Git operations on a checked working copy; `check` enforces root containment. */
  private async workingCopyOperation(user: string, projectId: string, op: MakeStandOperation, state: MakeStandResult, machines: StandMachines, agentId: string, workspace: string, root: string,
    check: (relative: string, allowMissing?: boolean) => Promise<{ target: string; directory: boolean }>): Promise<void> {
    if (op.op === 'git') {
      await check('.')
      if (op.operation.op === 'commit') for (const file of op.operation.files) await check(file, true)
      state.git = await runProjectGit(this.deps.git.atWorkingCopy(user, projectId, workspace, root), user, projectId, workspace, op.operation)
    } else if (op.op !== 'files') {
      return
    } else if (op.action === 'list') {
      const target = await check(op.dir)
      const entries = (await machines.fsList(agentId, target.target)).entries ?? []
      state.files = { action: 'list', entries: [] }
      for (const entry of entries) {
        if (!['file', 'dir'].includes(entry.kind) || entry.name === '.git' || /[/\\]/.test(entry.name)) continue
        const relative = op.dir === '.' ? entry.name : op.dir + '/' + entry.name
        try { await check(relative) } catch (error) {
          if (error instanceof Error && ['path_outside_working_copy', 'file_too_large'].includes(error.message)) continue
          throw error
        }
        state.files.entries.push({ path: relative, kind: entry.kind === 'dir' ? 'directory' : 'file' })
      }
    } else if (op.action === 'rename') {
      const from = await check(op.from), to = await check(op.to, true)
      if (from.directory || to.directory || op.from === '.' || op.to === '.') throw new Error('path_outside_working_copy')
      await machines.fsRename(agentId, from.target, to.target)
      state.files = { action: 'rename' }
    } else {
      const target = await check(op.path, op.action === 'write')
      if (target.directory || op.path === '.') throw new Error('path_outside_working_copy')
      if (op.action === 'read') {
        const file = await machines.fsRead(agentId, target.target)
        const content = Buffer.from(file.dataBase64 ?? '', 'base64')
        if (file.truncated || content.length > MAKE_STAND_MAX_FILE_BYTES) projectModeError(413, 'file_too_large')
        state.files = { action: 'read', content: content.toString('utf8') }
      } else if (op.action === 'write') {
        if (Buffer.byteLength(op.content) > MAKE_STAND_MAX_FILE_BYTES) projectModeError(413, 'file_too_large')
        await machines.fsWrite(agentId, target.target, Buffer.from(op.content).toString('base64'))
        state.files = { action: 'write' }
      } else {
        await machines.fsDeleteFileSafe(agentId, target.target)
        state.files = { action: 'delete' }
      }
    }
  }

  private async standHosts(user: string, projectId: string, component: string | null) {
    const projects = await this.deps.db.projects.listProjects(user)
    const hosts = []
    for (const item of projects) {
      const project = await this.project(user, item.id, false)
      const raw = await this.request<unknown>(user, '/api/projects/' + encodeURIComponent(item.id) + '/dev-stands')
      if (!Array.isArray(raw)) projectModeError(502, 'invalid_stand_response')
      const stands = raw.map(standDetail).filter(s => item.id === projectId || (component && s.components?.[component]))
      if (item.id === projectId || stands.length) hosts.push({ project, stands })
    }
    return hosts.sort((a, b) => Number(b.project.id === projectId) - Number(a.project.id === projectId) || a.project.id.localeCompare(b.project.id))
  }

  async makeStand(user: string, conversationId: string, operation: MakeStandOperation, restart = false): Promise<MakeStandResult> {
    // Owner access is deliberately stricter than the project-viewer path in Make.
    if (await this.deps.db.chat.conversationOwner(conversationId) !== user) projectModeError(403, 'conversation_access_denied')
    const conversation = await this.deps.db.chat.getConversation(user, conversationId)
    if (!conversation || conversation.assistantKind !== 'make') projectModeError(403, 'conversation_access_denied')
    if (operation.op === 'files' && operation.action === 'write' && typeof operation.content === 'string' && Buffer.byteLength(operation.content) > MAKE_STAND_MAX_FILE_BYTES)
      projectModeError(413, 'file_too_large')
    const parsed = extendedStandOperationSchema.safeParse(operation)
    if (!parsed.success) projectModeError(400, operation.op === 'files' ? 'path_outside_working_copy' : 'invalid_make_stand_operation')
    const op = parsed.data
    const projectId = await this.deps.db.chat.makeConversationProject(conversationId)
    if (!projectId) projectModeError(404, 'project_not_found')
    if (restart && op.op !== 'status') projectModeError(400, 'invalid_make_stand_operation')
    const write = restart || (!['options', 'status'].includes(op.op) && !(op.op === 'files' && ['list', 'read'].includes(op.action)) && !(op.op === 'git' && ['status', 'branches', 'compare'].includes(op.operation.op)))
    const project = await this.project(user, projectId, write)
    const repository = repositoryId(project.gitUrl)
    const component = DEV_COMPONENT_IDS.find(id => DEV_COMPONENT_REGISTRY[id].repository.toLowerCase() === repository) ?? null
    const state: MakeStandResult = { standId: null, hostProjectId: null, machineId: null, component, branch: null, workingCopyPath: null, phase: 'idle', previewUrl: null, directUrls: [] }
    const machines = this.deps.machines
    const previewConfig = !component && this.deps.previews ? await this.deps.previews.config(projectId) : null
    let lock: string | undefined
    try {
      if (write) {
        lock = user + ':' + conversationId
        if (this.standMutations.has(lock)) { lock = undefined; throw new Error('operation_conflict') }
        this.standMutations.add(lock)
      }
      if (previewConfig && op.op !== 'component') return await this.previewMakeStand(user, conversationId, projectId, project, op, state, write)
      if (op.op === 'options' || op.op === 'create') {
        const hosts = await this.standHosts(user, projectId, component)
        const candidates: Array<typeof hosts[number] & { environments: EnvironmentDefinition[] }> = []
        for (const host of hosts) {
          const environments = await this.deps.db.environments.listEnvironments(user, host.project.id)
          candidates.push({ ...host, environments })
        }
        const hostFor = (agent: string) => candidates.find(h => readyStandEnvironment(h.environments, agent))
        if (op.op === 'options') {
          state.options = { component, repository, stands: [], machines: project.machines.filter(m => m.canUse).map(m => {
            const online = machines?.isOnline(m.agentId) ?? false
            const ready = Boolean(component && hostFor(m.agentId))
            return { agentId: m.agentId, name: machines?.nameOf(m.agentId) ?? m.name ?? m.agentId, online, canCreate: ready && online,
              ...(!ready ? { reason: !component && this.deps.previews ? 'preview_command_missing' : 'base_environment_missing' } : !online ? { reason: 'machine_unavailable' } : {}) }
          }) }
          // Kanban waits on an offline machine for its stand details; list entries are enough there.
          const details = await Promise.all(hosts.flatMap(host => host.stands.map(async summary => ({ host, stand:
            machines?.isOnline(summary.machineId)
              ? standDetail(await this.request(user, '/api/projects/' + encodeURIComponent(host.project.id) + '/dev-stands/' + encodeURIComponent(summary.standId)))
              : summary }))))
          for (const { host, stand } of details) {
            const live = stand.live?.find(l => l.component === component)
            const source = component ? stand.components?.[component] : undefined
            const reposRoot = host.project.machines.find(m => m.agentId === stand.machineId && m.canUse)?.reposRoot
            let conversation: StandConversationWorktree = {}
            if (machines?.isOnline(stand.machineId) && reposRoot && repository) {
              const clone = componentClone(repository)
              const inspected = await workspaceCommand(machines, user, stand.machineId, {
                action: 'inspect', reposRoot, repoName: clone.name, conversation: conversationId
              }).catch(() => undefined)
              if (inspected?.branch) conversation = { conversationWorktree: { branch: inspected.branch } }
            }
            state.options.stands.push({ ...conversation, standId: stand.standId, hostProjectId: host.project.id, hostProjectName: host.project.name,
              machineId: stand.machineId, machineName: machines?.nameOf(stand.machineId) ?? host.project.machines.find(m => m.agentId === stand.machineId)?.name ?? stand.machineId,
              online: machines?.isOnline(stand.machineId) ?? false, status: !(machines?.isOnline(stand.machineId) ?? false) ? 'stopped' : stand.status ?? (stand.error ? 'failed' : 'running'),
              componentSource: live ? 'live' : source?.source ?? 'base', branch: live?.branch ?? null, sha: live?.head ?? source?.sha ?? null })
          }
          return state
        }
        if (!component) throw new Error('component_not_in_stand')
        if (!machines?.isOnline(op.agentId) || !project.machines.some(m => m.canUse && m.agentId === op.agentId)) throw new Error('machine_unavailable')
        const host = hostFor(op.agentId)
        if (!host) throw new Error('base_environment_missing')
        await this.project(user, host.project.id, true)
        const environment = readyStandEnvironment(host.environments, op.agentId)!
        const created = await this.request<{ standId: string; operationId: string }>(user, '/api/projects/' + encodeURIComponent(host.project.id) + '/dev-stands', 'POST', { machineId: op.agentId, baseEnvironmentId: environment.id })
        if (!created?.standId || !created.operationId) throw new Error('operation_conflict')
        return { ...state, standId: created.standId, hostProjectId: host.project.id, machineId: op.agentId, operationId: created.operationId, phase: 'creating' }
      }
      if (!component) throw new Error('component_not_in_stand')
      let hostProjectId: string, stand: Stand
      if (op.op === 'files' || op.op === 'git' || (op.op === 'component' && (!op.standId || !op.hostProjectId))) {
        const matches: Array<{ hostProjectId: string; stand: Stand }> = []
        for (const host of await this.standHosts(user, projectId, component)) for (const summary of host.stands) {
          const machine = project.machines.find(m => m.canUse && m.agentId === summary.machineId)
          const reposRoot = host.project.machines.find(m => m.agentId === summary.machineId)?.reposRoot
          if (!machine || !reposRoot || !machines?.isOnline(summary.machineId)) continue
          const root = conversationWorktree(reposRoot, conversationId)
          const detail = standDetail(await this.request(user, '/api/projects/' + encodeURIComponent(host.project.id) + '/dev-stands/' + encodeURIComponent(summary.standId)))
          if (detail.live?.some(l => l.workingCopyPath === (l.component === component ? root : conversationWorktree(reposRoot, conversationId + '-' + l.component)))) matches.push({ hostProjectId: host.project.id, stand: detail })
        }
        if (!matches.length) throw new Error('stand_not_found')
        if (matches.length > 1) throw new Error('operation_conflict')
        ;({ hostProjectId, stand } = matches[0]!)
      } else {
        hostProjectId = op.hostProjectId!
        await this.project(user, hostProjectId, write)
        const standPath = '/api/projects/' + encodeURIComponent(hostProjectId) + '/dev-stands/' + encodeURIComponent(op.standId!)
        try {
          stand = standDetail(await this.request(user, standPath))
        } catch (error) {
          if ((error as { statusCode?: number }).statusCode !== 404) throw error
          // A deleted stand has nothing to detach from: report idle so the client drops its binding.
          if (op.op === 'detach') return { ...state, phase: 'idle' }
          if (op.op !== 'status') throw error
          Object.assign(state, { standId: op.standId, hostProjectId })
          // Kanban records the create job before publishing the stand manifest.
          const jobs = await this.request<unknown>(user, standPath + '/operations')
          const list = (Array.isArray(jobs) ? jobs : (jobs as { operations?: unknown[] })?.operations ?? []) as Array<{ kind?: string; status?: string; error?: string | null }>
          const create = list.find(job => job.kind === 'create' && job.status === 'running') ?? list.find(job => job.kind === 'create')
          // A succeeded create followed by 404 means the stand was deleted afterwards; only an unfinished create is "creating".
          if (!create || create.status === 'succeeded') throw error
          if (create.status === 'failed') return { ...state, phase: 'failed', error: makeStandErrorCode(create.error ?? 'operation_conflict') }
          return { ...state, phase: 'creating' }
        }
        if (stand.standId !== op.standId) throw new Error('stand_not_found')
      }
      const hostProject = await this.project(user, hostProjectId, write)
      Object.assign(state, { standId: stand.standId, hostProjectId, machineId: stand.machineId })
      if (op.op === 'status' && !stand.components && (stand.status === 'starting' || stand.operation?.phase === 'creating'))
        return { ...state, phase: 'creating' }
      if (!stand.components?.[component] || repositoryId(stand.components[component].repository) !== repository) throw new Error('component_not_in_stand')
      const machine = project.machines.find(m => m.canUse && m.agentId === stand.machineId)
      if (!machine || !machines) throw new Error('machine_unavailable')
      const reposRoot = hostProject.machines.find(m => m.agentId === stand.machineId)?.reposRoot
      if (!reposRoot) throw new Error('machine_unavailable')
      const primary = component
      const selected = ('component' in op && op.component) || primary
      const environment = (await this.deps.db.environments.listEnvironments(user, hostProjectId)).find(e => e.id === stand.baseEnvironmentId)
      if (selected !== primary && environment?.mode !== 'local-stand') throw new Error('component_not_in_stand')
      const targetRepository = stand.components?.[selected]?.repository
      if (!targetRepository) throw new Error('component_not_in_stand')
      const copyId = selected === primary ? conversationId : conversationId + '-' + selected
      const clone = componentClone(targetRepository)
      const location = { reposRoot, repoName: clone.name, repositoryUrl: clone.url }
      const root = conversationWorktree(reposRoot, copyId)
      const live = stand.live?.find(l => l.component === selected && l.workingCopyPath === root)
      state.components = environment?.mode === 'local-stand' ? (stand.live ?? []).flatMap(l => {
        const known = localComponentSchema.safeParse(l.component)
        if (!known.success || l.workingCopyPath !== conversationWorktree(reposRoot, l.component === primary ? conversationId : conversationId + '-' + l.component)) return []
        return [{ component: known.data, branch: l.branch ?? null, workingCopyPath: l.workingCopyPath, phase: l.error ? 'failed' as const : 'ready' as const }]
      }) : undefined
      if ((op.op === 'files' || op.op === 'git') && !live) throw new Error('component_not_in_stand')
      Object.assign(state, { workingCopyPath: root, branch: live?.branch ?? null,
        directUrls: stand.gateway?.urls.filter(url => /^https?:\/\//.test(url)) ?? [],
        phase: stand.error || live?.error || stand.operation?.status === 'failed' ? 'failed' : live || state.components?.length ? 'ready' : 'idle' })
      if (state.phase === 'failed') state.error = makeStandErrorCode(stand.error ?? live?.error ?? stand.operation?.error ?? 'operation_conflict')
      let phase = stand.operation?.phase ?? live?.status ?? live?.state
      // Kanban runs live/override jobs in the background and lists them only under
      // /operations; without this a status poll reports idle until the job finishes.
      if (op.op === 'status' && !phase && !stand.error) {
        const jobs = await this.request<unknown>(user, '/api/projects/' + encodeURIComponent(hostProjectId) + '/dev-stands/' + encodeURIComponent(stand.standId) + '/operations')
        const list = (Array.isArray(jobs) ? jobs : (jobs as { operations?: unknown[] })?.operations ?? []) as Array<{ kind?: string; component?: string | null; status?: string; error?: string | null }>
        const running = list.find(job => job.status === 'running' && (job.component === component || environment?.mode === 'local-stand') && ['live-start', 'live-stop', 'override'].includes(job.kind ?? ''))
        if (running) phase = running.kind === 'live-start' ? 'installing' : 'switching'
      }
      if (phase && ['creating', 'preparing', 'installing', 'switching'].includes(phase)) state.phase = phase as MakeStandResult['phase']
      if (phase === 'starting') state.phase = 'switching'
      if (phase === 'failed') { state.phase = 'failed'; state.error ??= 'operation_conflict' }
      const progress = this.standProgress.get(user + ':' + conversationId)
      if (op.op === 'status' && progress?.standId === stand.standId && progress.hostProjectId === hostProjectId) Object.assign(state, progress)
      if (op.op !== 'status' && !machines.isOnline(machine.agentId)) throw new Error('machine_unavailable')
      const workspace = buildGitWorkspaceId({ kind: 'project-machine', agentId: machine.agentId })
      if (op.op !== 'status') await this.deps.git.resolve(user, projectId, workspace, { write })
      const livePath = '/api/projects/' + encodeURIComponent(hostProjectId) + '/dev-stands/' + encodeURIComponent(stand.standId) + '/components/' + selected + '/live'
      if (restart) {
        // Reapply live only to this conversation's existing worktrees. Never prepare or switch branches.
        if (!machines.isOnline(machine.agentId) || state.phase !== 'ready') throw new Error('operation_conflict')
        await this.deps.git.resolve(user, projectId, workspace, { write: true })
        const targets = state.components?.length ? state.components : live ? [live] : []
        if (!targets.length) throw new Error('component_not_in_stand')
        for (const target of targets) {
          const path = '/api/projects/' + encodeURIComponent(hostProjectId) + '/dev-stands/' + encodeURIComponent(stand.standId) + '/components/' + target.component + '/live'
          await this.request(user, path, 'POST', { workingCopyPath: target.workingCopyPath }, () => { state.phase = 'installing' })
        }
      } else if (op.op === 'attach' || (op.op === 'component' && op.action === 'attach')) {
        state.phase = 'preparing'
        this.standProgress.set(lock!, state)
        const slug = (conversation.title ?? 'conversation').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'conversation'
        const settings = environment?.mode === 'local-stand'
          ? await this.deps.db.environments.listSettings(user, hostProjectId, environment.id) : []
        const seedRoot = settings.find(s => s.key === 'SISLEXA_STAND_SOURCES' && !s.secret)?.value
          || settings.find(s => s.key === 'SISLEXA_STAND_SHARE' && !s.secret)?.value
        const prepared = await workspaceCommand(machines, user, machine.agentId, { action: 'prepare', ...location, conversation: copyId, seedRoot,
          branch: op.op === 'attach' ? op.branch : undefined, newBranch: environment?.mode === 'local-stand' ? undefined : op.op === 'attach' ? op.newBranch : undefined, baseBranch: environment?.mode === 'local-stand' ? 'dev' : op.op === 'attach' ? op.baseBranch ?? (project.ciBaseBranch || 'main') : 'dev', defaultBranch: environment?.mode === 'local-stand' ? 'make/conversation-' + conversationId.slice(0, 8) : 'make/' + slug + '-' + conversationId.slice(0, 8), local: environment?.mode === 'local-stand' })
        if (prepared.root !== root) throw new Error('path_outside_working_copy')
        state.branch = prepared.branch
        state.phase = 'switching'
        await this.request(user, livePath, 'POST', { workingCopyPath: root }, () => { state.phase = 'installing' })
      } else if (op.op === 'detach' || (op.op === 'component' && op.action === 'detach')) {
        if (op.op === 'detach' && state.components?.some(c => c.component !== primary)) throw new Error('operation_conflict')
        // Never turn off a different conversation's live working copy.
        if (stand.live?.some(l => l.component === selected && l.workingCopyPath !== root)) throw new Error('operation_conflict')
        await this.request(user, livePath, 'DELETE', undefined, () => { state.phase = 'switching' })
        if (state.phase !== 'switching') state.phase = 'idle'
        if (op.op === 'component') { state.branch = state.components?.find(c => c.component === primary)?.branch ?? null; state.workingCopyPath = conversationWorktree(reposRoot, conversationId) }
        return state
      } else if (op.op === 'files' || op.op === 'git') {
        await this.workingCopyOperation(user, projectId, op, state, machines, machine.agentId, workspace, root, async (relative, allowMissing = false) => {
          if (relative !== '.' && (!isSafeRepoRelativePath(relative) || relative.split('/').some(p => p.toLowerCase() === '.git'))) throw new Error('path_outside_working_copy')
          const checked = await workspaceCommand(machines, user, machine.agentId, { action: 'check', ...location, conversation: copyId, relative, allowMissing })
          if (checked.root !== root) throw new Error('path_outside_working_copy')
          return checked
        })
      }
      if (selected !== primary) {
        state.branch = state.components?.find(c => c.component === primary)?.branch ?? null
        state.workingCopyPath = conversationWorktree(reposRoot, conversationId)
      }
      if (this.deps.previewAccess && state.directUrls.length) state.previewUrl = (await this.deps.previewAccess(user, hostProjectId, stand.standId)).url
      return state
    } catch (error) {
      if (error instanceof GitError && error.status === 403) projectModeError(403, error.code)
      const code = error instanceof GitError ? error.code : error instanceof Error ? error.message : ''
      const status = (error as { statusCode?: number }).statusCode
      if (status === 401 || status === 403) throw error
      if (code === 'file_too_large') projectModeError(413, code)
      return { ...state, phase: 'failed', error: makeStandErrorCode(code, status) }
    } finally { if (lock) { this.standMutations.delete(lock); this.standProgress.delete(lock) } }
  }

  async createTransferTask(user: string, args: CreateTransferTaskArgs) {
    const projectId = args.targetProjectId
    const project = await this.project(user, projectId, true)
    // The project owns the selected repository; callers cannot supply a sibling path.
    const repo = args.targetRepository === 'core-ui' ? 'sislexa-core-ui' : args.targetRepository === 'ui-kit' ? 'sielexa-ui' : ''
    if (!repo || !project.gitUrl || !new RegExp('(?:^|[:/])sislex/' + repo + '(?:\\.git)?/?$').test(project.gitUrl))
      projectModeError(409, 'target_repository_mismatch')
    const conversation = await this.deps.db.chat.getConversation(user, args.designConversationId)
    if (!conversation || conversation.assistantKind !== 'make' || await this.deps.db.chat.conversationOwner(args.designConversationId) !== user)
      projectModeError(403, 'design_access_forbidden')
    const files = [...new Set(args.files)]
    if (!args.title.trim() || args.title.length > 1000 || !files.length || files.length > 200 || files.some(path => !isSafeRepoRelativePath(path) || path.split('/').some(part => part.toLowerCase() === '.git')))
      projectModeError(400, 'invalid_transfer')
    const machine = project.machines.find(m => m.canUse && m.agentId === project.defaultAgentId)
      ?? project.machines.find(m => m.canUse)
    if (!machine) projectModeError(409, 'project_working_copy_unavailable')
    const workspace = buildGitWorkspaceId({ kind: 'project-machine', agentId: machine.agentId })
    const git = this.deps.git
    let lock: string | undefined
    try {
      const ref = await git.resolve(user, projectId, workspace, { write: true })
      const key = ref.agentId + ':' + ref.path
      if (this.transfers.has(key)) projectModeError(409, 'transfer_workspace_busy')
      this.transfers.add(key)
      lock = key
      const status = await git.status(user, projectId, workspace)
      if (status.problem || status.changes.length || !status.branch) projectModeError(409, 'transfer_workspace_not_clean')
      const contents: Array<{ path: string; content: string }> = []
      let total = 0
      for (const path of files) {
        const content = await this.deps.readDesignFile(user, args.designConversationId, path)
        if (Buffer.byteLength(content) > GIT_TEXT_MAX_BYTES) projectModeError(413, 'transfer_file_too_large')
        total += Buffer.byteLength(content)
        if (total > 4 * 1024 * 1024) projectModeError(413, 'transfer_too_large')
        contents.push({ path, content })
      }
      const board = await this.deps.db.tasks.getBoard(user, projectId)
      const column = board?.columns.find(c => c.semanticType === 'awaiting_merge')
      const backlog = board?.columns.find(c => c.semanticType === 'backlog')
      if (!column || !backlog) projectModeError(409, 'column_missing')
      const task = await this.deps.db.tasks.createTask(user, projectId, { title: args.title.trim(), columnId: backlog.id, source: 'make-components' })
      if (!task) projectModeError(409, 'task_not_created')
      await this.deps.db.tasks.linkTaskDesign(user, projectId, task.id, {
        conversationId: args.designConversationId, mode: 'files', paths: files
      }, { transfer: true })
      const slug = args.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'design'
      const branch = 'make/' + slug + '-' + randomUUID().slice(0, 8)
      let pushed = false
      try {
        await git.createBranch(user, projectId, workspace, branch, project.ciBaseBranch || 'main')
        for (const file of contents) await git.saveFile(user, projectId, workspace, file.path, file.content)
        const commit = await git.commit(user, projectId, workspace, { message: args.title.trim(), paths: files })
        const push = await git.push(user, projectId, workspace, branch)
        pushed = true
        const ci = await this.deps.db.ci.createCiWorkspace({ projectId, taskId: task.id, agentId: ref.agentId, path: ref.path })
        await this.deps.db.ci.updateCiWorkspaceRevision(ci.id, branch, push.sha || commit.sha, true)
        if (!await this.deps.db.tasks.moveTask(user, projectId, task.id, { columnId: column.id }))
          projectModeError(409, 'transfer_task_move_failed')
        const repositoryUrl = repositoryWebUrl(project.gitUrl)
        return { taskId: task.id, projectId, branch, taskUrl: searchHref({ source: 'tasks', projectId, taskId: task.id }),
          branchUrl: repositoryUrl + '/tree/' + branch, designUrl: '#/make/' + encodeURIComponent(args.designConversationId) }
      } finally {
        // Preserve failed writes for recovery; never discard a user's working tree.
        if (pushed) await git.checkout(user, projectId, workspace, status.branch, false)
        this.deps.boardChanged(projectId)
      }
    } catch (error) {
      if (error instanceof GitError) projectModeError(error.status, error.code)
      throw error
    } finally {
      if (lock) this.transfers.delete(lock)
    }
  }
}
