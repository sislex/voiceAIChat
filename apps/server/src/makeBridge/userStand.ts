import { createHash } from 'node:crypto'
import { z } from 'zod'
import { hasProjectPermission } from '@sislexa/identity/server/users/auth'
import type { UserStandCheckRequest, UserStandCheckResult, UserStandGitRequest, UserStandGitOperation, UserStandGitResult } from '@voicechat/shared'
export type { UserStandGitOperation, UserStandGitResult } from '@voicechat/shared'
import type { GithubService } from '../github/service.js'
import { maskGithubSecrets } from '../github/security.js'
import { isSafeRepoRelativePath, isValidGitBranchName, normalizeCommitMessage, parseGitGrep, splitGitSections, GIT_MAX_GREP } from '@voicechat/shared'
import type { MachineAccessLevel } from '@sislexa/agent-contracts'
import type { VoiceChatDb } from '../db/database.js'
import type { MachinesService } from '../machines/service.js'
import type { ProjectPreviews, ProjectPreviewRunResult } from './projectPreview.js'
import { externalStandUrl, resolveExternalStand, type ExternalStandTarget, type StandLookup } from '../standExternal.js'
import type { CommandGate } from '../agents/commandGate.js'
import { buildShellCommand } from '../util/shell.js'
import { checkoutScript, commitScript, createBranchScript, gitBaseEnv, type GitScript } from '../git/scripts.js'
import { parseStandCheck, standCheckResultSchema, standCheckScript, STAND_CHECK_EXEC_MS } from './standCheck.js'
import { parseStandCode, standCodeScript, STAND_CODE_EXEC_MS, type StandCodeInput, type StandCodeResult } from './standCode.js'
import { standResearchOperationSchema, standResearchResultSchema, type StandResearch, type StandResearchOperation, type StandResearchResult } from './standResearch.js'

// Make "stands library": user-scoped stands (no project) with a folder, a start command and a
// localhost URL on one of the user's machines. Local shapes mirror make-contracts 1.8.16 plus the
// `git` and `release` operations of the next Make release (feat/stands-n-tools)
// (`MakeProjectCore.userStand`); once Core pins that release the published types replace these.

export const USER_STAND_ERROR_CODES = ['machine_unavailable', 'machine_forbidden', 'path_outside_stand', 'stand_command_forbidden',
  'stand_proxy_unavailable', 'file_too_large', 'invalid_user_stand', 'stand_url_forbidden', 'not_a_repository'] as const
export const USER_STAND_MAX_FILE_BYTES = 2 * 1024 * 1024

const machineId = z.string().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/)
const folder = z.string().min(1).max(1000).refine(value => /^\/./.test(value) || /^[A-Za-z]:\\./.test(value), 'absolute folder')
  .refine(value => !/[\0\r\n]/.test(value), 'folder')
const command = z.string().min(1).max(2000).refine(value => !/[\0\r\n]/.test(value), 'command')
const port = z.number().int().min(1).max(65535)
const proxyRoute = z.object({
  path: z.string().min(2).max(200).regex(/^\/[A-Za-z0-9._~!$&'()*+,;=:@%-]+(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%-]+)*$/)
    .refine(value => !value.split('/').some(part => part === '.' || part === '..'), 'path'),
  port,
  targetHost: z.string().regex(/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/),
  origin: z.string().url().max(2000).refine(value => { const url = new URL(value); return (url.protocol === 'http:' || url.protocol === 'https:') && (url.hostname === 'localhost' || url.hostname === '127.0.0.1') }, 'origin'),
  stripPrefix: z.boolean(),
}).strict().superRefine((route, context) => {
  try {
    const target = new URL('http://' + route.targetHost)
    if ((target.port ? Number(target.port) : 80) !== route.port) context.addIssue({ code: 'custom', path: ['targetHost'], message: 'port' })
  } catch { context.addIssue({ code: 'custom', path: ['targetHost'], message: 'port' }) }
})
export interface UserStandProxyRoute { path: string; port: number; targetHost: string; origin: string; stripPrefix: boolean }
const relative = z.string().min(1).max(1000).refine(value => value === '.' || (isSafeRepoRelativePath(value) && !value.split('/').some(part => part.toLowerCase() === '.git')), 'path')
const filePath = relative.refine(value => value !== '.', 'path')
const branch = z.string().refine(isValidGitBranchName, 'branch')
/** Git in a stand folder (make-contracts `userStandGitOperationSchema`). */
const gitOperation = z.discriminatedUnion('op', [
  z.object({ op: z.literal('status') }).strict(),
  z.object({ op: z.literal('branches') }).strict(),
  z.object({ op: z.literal('checkout'), name: branch }).strict(),
  z.object({ op: z.literal('create_branch'), name: branch, from: branch.optional() }).strict(),
  z.object({ op: z.literal('commit'), message: z.string().min(1).max(4000), files: z.array(filePath).min(1).max(200).optional() }).strict(),
  z.object({ op: z.literal('diff'), path: relative.optional(), commit: z.string().regex(/^[0-9a-f]{4,40}$/).optional() }).strict(),
  z.object({ op: z.literal('log'), path: relative.optional(), query: z.string().min(1).max(500).regex(/^[^\r\n\0]+$/).optional() }).strict(),
  z.object({ op: z.literal('grep'), query: z.string().min(1).max(500).regex(/^[^\r\n\0]+$/), path: relative.optional(), glob: z.string().min(1).max(200).regex(/^[^:\r\n\0][^\r\n\0]*$/).optional() }).strict(),
  z.object({ op: z.literal('sync_dev') }).strict(),
  z.object({ op: z.literal('push'), name: branch.optional() }).strict(),
  z.object({ op: z.literal('merge_dev'), name: branch.optional(), projectRef: machineId.optional() }).strict()
])
export const USER_STAND_GIT_OUTPUT_MAX = 200_000
/** In base64 it still fits USER_STAND_GIT_OUTPUT_MAX. */
const USER_STAND_GREP_BYTES = 120_000
const USER_STAND_GREP_REPOS = 12

/** `files` variants share `op`, so operations validate as a plain union; RPC args are `[userId, operation]`. */
export const userStandOperationSchema = z.union([
  z.object({ op: z.literal('machines') }).strict(),
  z.object({ op: z.enum(['start', 'status', 'stop']), machineId, folder, command, port }).strict(),
  // `host` is the stand URL host (`localhost:5173`); servers routing by Host (Caddy, Vite allowedHosts) need it, not 127.0.0.1.
  z.object({ op: z.literal('preview'), machineId, port, routes: z.array(proxyRoute).max(20).optional(),
    host: z.string().regex(/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/).optional() }).strict(),
  // External http(s) stand (no machine): proxied through a `ue-` lease after the SSRF guard.
  z.object({ op: z.literal('preview'), url: z.string().min(1).max(4000) }).strict(),
  z.object({ op: z.literal('files'), machineId, folder, action: z.literal('list'), dir: relative }).strict(),
  z.object({ op: z.literal('files'), machineId, folder, action: z.literal('read'), path: filePath }).strict(),
  z.object({ op: z.literal('files'), machineId, folder, action: z.literal('write'), path: filePath,
    content: z.string().max(Math.ceil(USER_STAND_MAX_FILE_BYTES / 3) * 4 + 4), encoding: z.enum(['utf8', 'base64']) }).strict(),
  z.object({ op: z.literal('git'), machineId, folder, operation: gitOperation }).strict(),
  z.object({ op: z.literal('check'), machineId, folder, checks: z.array(z.enum(['types', 'tests'])).min(1).max(2).optional(),
    files: z.array(filePath).min(1).max(60).optional() }).strict(),
  // Free the StandProxy lease of a stand Make no longer shows (deleted, moved or off screen).
  z.object({ op: z.literal('release'), machineId, port }).strict(),
  z.object({ op: z.literal('release'), url: z.string().min(1).max(4000) }).strict(),
  // Read-only page research of a stand in the conversation's headless browser-runner session.
  standResearchOperationSchema
])
export const userStandArgsSchema = z.tuple([z.string().min(1), userStandOperationSchema])
export const userStandResultSchema = z.union([
  z.object({ machines: z.array(z.object({ agentId: z.string(), name: z.string(), online: z.boolean() }).strict()) }).strict(),
  z.object({ status: z.enum(['stopped', 'starting', 'running', 'failed']), error: z.string().optional(), phase: z.literal('installing').optional(), exitCode: z.number().int().nullable().optional(), logs: z.string().optional() }).strict(),
  z.object({ url: z.string().min(1), interactive: z.boolean() }).strict(),
  z.object({ entries: z.array(z.object({ path: z.string(), kind: z.enum(['file', 'directory']) }).strict()) }).strict(),
  z.object({ content: z.string(), encoding: z.enum(['utf8', 'base64']) }).strict(),
  z.object({ ok: z.literal(true) }).strict(),
  z.object({ git: z.object({
    op: z.enum(['status', 'branches', 'checkout', 'create_branch', 'commit', 'diff', 'log', 'grep', 'sync_dev', 'push', 'merge_dev']), ok: z.boolean(),
    prNumber: z.number().int().positive().optional(), mergeSha: z.string().optional(),
    gate: z.object({ command: z.string(), ok: z.boolean(), exitCode: z.number().int().nullable() }).strict().optional(),
    branch: z.string().nullable().optional(), files: z.array(z.object({ path: z.string(), status: z.string() }).strict()).optional(),
    branches: z.array(z.object({ name: z.string(), current: z.boolean() }).strict()).optional(),
    commit: z.string().optional(), diff: z.string().optional(), truncated: z.boolean().optional(), output: z.string().optional(),
    matches: z.array(z.object({ path: z.string(), line: z.number().int(), text: z.string() }).strict()).optional()
  }).strict() }).strict(),
  z.object({ check: standCheckResultSchema }).strict(),
  standResearchResultSchema
])

export type UserStandStatus = 'stopped' | 'starting' | 'running' | 'failed'
export type UserStandOperation =
  | { op: 'machines' }
  | { op: 'start' | 'status' | 'stop'; machineId: string; folder: string; command: string; port: number }
  | { op: 'preview'; machineId: string; port: number; routes?: UserStandProxyRoute[]; host?: string }
  | { op: 'preview'; url: string }
  | { op: 'files'; machineId: string; folder: string; action: 'list'; dir: string }
  | { op: 'files'; machineId: string; folder: string; action: 'read'; path: string }
  | { op: 'files'; machineId: string; folder: string; action: 'write'; path: string; content: string; encoding: 'utf8' | 'base64' }
  | UserStandGitRequest
  | UserStandCheckRequest
  | { op: 'release'; machineId: string; port: number }
  | { op: 'release'; url: string }
  | StandResearchOperation
export type UserStandResult =
  | { check: UserStandCheckResult }
  | { machines: Array<{ agentId: string; name: string; online: boolean }> }
  | ProjectPreviewRunResult
  | { url: string; interactive: boolean }
  | { entries: Array<{ path: string; kind: 'file' | 'directory' }> }
  | { content: string; encoding: 'utf8' | 'base64' }
  | { ok: true }
  | { git: UserStandGitResult }
  | StandResearchResult

const STATUS_CODES: Record<typeof USER_STAND_ERROR_CODES[number], number> = {
  invalid_user_stand: 400, path_outside_stand: 400, machine_forbidden: 403, stand_command_forbidden: 403,
  machine_unavailable: 409, file_too_large: 413, stand_proxy_unavailable: 503, stand_url_forbidden: 403, not_a_repository: 409
}
export function userStandError(code: typeof USER_STAND_ERROR_CODES[number]): never {
  throw Object.assign(new Error(code), { statusCode: STATUS_CODES[code] })
}
/** Maps preview program and machine bridge failures onto the user stand error codes. */
function translate(error: unknown): never {
  const code = error instanceof Error ? error.message : ''
  if ((USER_STAND_ERROR_CODES as readonly string[]).includes(code)) userStandError(code as typeof USER_STAND_ERROR_CODES[number])
  if (code === 'path_outside_working_copy') userStandError('path_outside_stand')
  if (code === 'preview_command_forbidden') userStandError('stand_command_forbidden')
  if (code === 'preview_invalid_config' || code === 'invalid_action') userStandError('invalid_user_stand')
  userStandError('machine_unavailable')
}

/** `us-<machineId>-<port>`: StandProxy id of a user stand. Machine ids may contain `-`, so the port is the last segment. */
export function userStandId(machine: string, port: number): string { return 'us-' + machine + '-' + port }
export function parseUserStandId(standId: string): { machineId: string; port: number } | null {
  const match = /^us-([A-Za-z0-9_-]+)-(\d{1,5})$/.exec(standId)
  if (!match) return null
  const port = Number(match[2])
  return port >= 1 && port <= 65535 ? { machineId: match[1]!, port } : null
}

/** `ue-<sha256(origin)>`: StandProxy id of an external user stand; the origin itself is kept by `UserStands`. */
export function externalUserStandId(origin: string): string { return 'ue-' + createHash('sha256').update(origin).digest('hex').slice(0, 32) }

export type UserStandMachines = Pick<MachinesService, 'isOnline' | 'fsList' | 'fsRead' | 'fsWrite' | 'exec'>
interface Deps {
  db: Pick<VoiceChatDb, 'machines' | 'identity'>
  github?: Pick<GithubService, 'mergeStandDev'>
  /** Command policy (role layer; user stands have no project) applied to every Git script. */
  gate?: CommandGate
  /** Drops the StandProxy leases of this user for a `us-`/`ue-` stand id. */
  releaseAccess?: (user: string, standId: string) => Promise<void>
  machines: UserStandMachines
  previews: Pick<ProjectPreviews, 'runAt' | 'check'>
  /** StandProxy listener ports; a stand may never target one. */
  reservedPorts: number[]
  /** Make inspector lease for a `us-` stand id; absent when the proxy has no ports. */
  previewAccess?: (user: string, standId: string) => Promise<{ url: string }>
  /** SSRF guard overrides (tests); defaults to system DNS and `VC_STAND_PROXY_ALLOW_PRIVATE`. */
  externalGuard?: { lookup?: StandLookup; allowPrivate?: boolean }
  /** Stand research through browser-runner; absent when Core has no runner. */
  research?: Pick<StandResearch, 'research'>
}

export class UserStands {
  /** `ue-` id -> upstream origin, registered by `preview {url}`; bounded, oldest entries drop first. */
  private readonly external = new Map<string, string>()
  /** Per-user route configuration of active local stand leases. */
  private readonly routes = new Map<string, UserStandProxyRoute[]>()
  private readonly hosts = new Map<string, string>()
  constructor(private readonly deps: Deps) {}

  /** Usable machine of the user or `machine_forbidden`; `write` requires owner or full share access. */
  private async machine(user: string, agentId: string, write: boolean): Promise<{ agentId: string; access: MachineAccessLevel }> {
    const machine = (await this.deps.db.machines.listUserMachineAccess(user)).find(item => item.agentId === agentId)
    if (!machine || (write && machine.access === 'read')) userStandError('machine_forbidden')
    if (!this.deps.machines.isOnline(agentId)) userStandError('machine_unavailable')
    return machine
  }

  private port(value: number): number {
    if (this.deps.reservedPorts.includes(value)) userStandError('invalid_user_stand')
    return value
  }

  private routeKey(user: string, standId: string): string { return `${user}\0${standId}` }

  /** StandProxy resolver for `us-` ids; re-run on every proxied request. */
  async target(user: string, standId: string): Promise<({ machineId: string; gatewayPort: number; routes?: Array<{ path: string; target: { machineId: string; gatewayPort: number }; targetHost: string; origin: string; stripPrefix: boolean }> }) | ExternalStandTarget> {
    if (standId.startsWith('ue-')) {
      const origin = this.external.get(standId)
      if (!origin) throw Object.assign(new Error('stand_not_found'), { statusCode: 404 })
      return resolveExternalStand(origin, this.deps.externalGuard)
    }
    const parsed = parseUserStandId(standId)
    if (!parsed) throw Object.assign(new Error('stand_not_found'), { statusCode: 404 })
    await this.machine(user, parsed.machineId, false)
    const routes = this.routes.get(this.routeKey(user, standId))
    const host = this.hosts.get(this.routeKey(user, standId))
    return {
      machineId: parsed.machineId,
      gatewayPort: this.port(parsed.port),
      ...(host ? { host } : {}),
      ...(routes?.length ? { routes: routes.map(route => ({
        path: route.path, target: { machineId: parsed.machineId, gatewayPort: this.port(route.port) },
        targetHost: route.targetHost, origin: route.origin, stripPrefix: route.stripPrefix,
      })) } : {}),
    }
  }

  async userStand(user: string, operation: UserStandOperation): Promise<UserStandResult> {
    const parsed = userStandOperationSchema.safeParse(operation)
    if (!parsed.success) userStandError(operation && (operation as { op?: string }).op === 'files' ? 'path_outside_stand' : 'invalid_user_stand')
    const op = parsed.data as UserStandOperation
    if (op.op === 'machines') {
      const machines = await this.deps.db.machines.listUserMachineAccess(user)
      return { machines: machines.map(m => ({ agentId: m.agentId, name: m.name, online: this.deps.machines.isOnline(m.agentId) })) }
    }
    if (op.op === 'preview' && 'url' in op) {
      const url = externalStandUrl(op.url)
      await resolveExternalStand(url.href, this.deps.externalGuard)
      if (!this.deps.previewAccess) userStandError('stand_proxy_unavailable')
      const standId = externalUserStandId(url.origin)
      this.external.delete(standId); this.external.set(standId, url.origin)
      if (this.external.size > 1000) this.external.delete(this.external.keys().next().value!)
      const lease = await this.deps.previewAccess(user, standId).catch((error: { statusCode?: number }) => {
        userStandError(error?.statusCode === 403 ? 'stand_url_forbidden' : 'stand_proxy_unavailable')
      })
      // The proxied app is served at the root of the lease origin; keep the stand path and query.
      return { url: new URL(lease.url).origin + url.pathname + url.search + url.hash, interactive: true }
    }
    if (op.op === 'preview') {
      await this.machine(user, op.machineId, false)
      this.port(op.port)
      for (const route of op.routes ?? []) this.port(route.port)
      if (!this.deps.previewAccess) userStandError('stand_proxy_unavailable')
      const standId = userStandId(op.machineId, op.port)
      const routeKey = this.routeKey(user, standId)
      const previousRoutes = this.routes.get(routeKey)
      const previousHost = this.hosts.get(routeKey)
      this.routes.delete(routeKey); this.routes.set(routeKey, op.routes ?? [])
      this.hosts.delete(routeKey)
      if (op.host && Number(new URL('http://' + op.host).port || 80) === op.port) this.hosts.set(routeKey, op.host)
      if (this.hosts.size > 1000) this.hosts.delete(this.hosts.keys().next().value!)
      if (this.routes.size > 1000) this.routes.delete(this.routes.keys().next().value!)
      const lease = await this.deps.previewAccess(user, standId).catch((error: { statusCode?: number }) => {
        this.routes.delete(routeKey)
        if (previousRoutes) this.routes.set(routeKey, previousRoutes)
        this.hosts.delete(routeKey)
        if (previousHost) this.hosts.set(routeKey, previousHost)
        if (error?.statusCode === 403) userStandError('machine_forbidden')
        userStandError('stand_proxy_unavailable')
      })
      return { url: lease.url, interactive: true }
    }
    if (op.op === 'files') return this.files(user, op)
    if (op.op === 'git') return { git: await this.git(user, op) }
    if (op.op === 'check') return { check: await this.check(user, op) }
    if (op.op === 'release') {
      let standId: string
      if ('url' in op) {
        try { standId = externalUserStandId(new URL(op.url).origin) } catch { userStandError('invalid_user_stand') }
      } else standId = userStandId(op.machineId, op.port)
      this.routes.delete(this.routeKey(user, standId))
      this.hosts.delete(this.routeKey(user, standId))
      await this.deps.releaseAccess?.(user, standId)
      return { ok: true }
    }
    if (op.op === 'research') {
      if (!this.deps.research) userStandError('stand_proxy_unavailable')
      return this.deps.research.research(user, op)
    }
    await this.machine(user, op.machineId, op.op !== 'status')
    this.port(op.port)
    // One state file per (user, machine, folder, port): the same folder on another port is another stand.
    const id = createHash('sha256').update(JSON.stringify(['user-stand', user, op.machineId, op.folder, op.port])).digest('hex')
    try {
      let details: ProjectPreviewRunResult | undefined
      const status = await this.deps.previews.runAt(user, op.machineId, op.op, { id, root: op.folder, command: op.command, port: op.port, projectId: null }, value => { details = value })
      return { ...(details ?? {}), status, ...(status === 'failed' ? { error: 'stand_start_failed' } : {}) }
    } catch (error) { translate(error) }
  }

  private async files(user: string, op: Extract<UserStandOperation, { op: 'files' }>): Promise<UserStandResult> {
    await this.machine(user, op.machineId, op.action === 'write')
    const { machines, previews } = this.deps
    const check = (relativePath: string, allowMissing = false, createParents = false) =>
      previews.check(user, op.machineId, op.folder, relativePath, allowMissing, createParents).catch(translate)
    try {
      if (op.action === 'list') {
        const target = await check(op.dir)
        if (!target.directory) userStandError('path_outside_stand')
        const entries = (await machines.fsList(op.machineId, target.target)).entries ?? []
        // Symlinks are never listed; every later read/write re-checks realpath containment.
        return { entries: entries.filter(e => (e.kind === 'file' || e.kind === 'dir') && e.name !== '.git' && !/[/\\\0]/.test(e.name) && e.name !== '.' && e.name !== '..')
          .map(e => ({ path: op.dir === '.' ? e.name : op.dir + '/' + e.name, kind: e.kind === 'dir' ? 'directory' as const : 'file' as const })) }
      }
      if (op.action === 'read') {
        const target = await check(op.path)
        if (target.directory) userStandError('path_outside_stand')
        const file = await machines.fsRead(op.machineId, target.target)
        const content = Buffer.from(file.dataBase64 ?? '', 'base64')
        if (file.truncated || content.length > USER_STAND_MAX_FILE_BYTES) userStandError('file_too_large')
        const text = content.toString('utf8')
        return Buffer.from(text, 'utf8').equals(content) && !text.includes('\0')
          ? { content: text, encoding: 'utf8' } : { content: content.toString('base64'), encoding: 'base64' }
      }
      const data = op.encoding === 'base64' ? Buffer.from(op.content, 'base64') : Buffer.from(op.content, 'utf8')
      if (data.length > USER_STAND_MAX_FILE_BYTES) userStandError('file_too_large')
      const target = await check(op.path, true, true)
      if (target.directory) userStandError('path_outside_stand')
      await machines.fsWrite(op.machineId, target.target, data.toString('base64'))
      return { ok: true }
    } catch (error) { translate(error) }
  }

  /**
   * Git in the realpath of a stand folder that must be a repository root, so `add -A` and
   * checkout never reach files outside the stand. Mutations need write access to the machine;
   * every script goes through the command gate and the per-folder Git lock shared with Core's
   * project Git. A failing git command answers `ok: false` with git's own message.
   */
  private async git(user: string, op: Extract<UserStandOperation, { op: 'git' }>): Promise<UserStandGitResult> {
    const git = op.operation
    const mutates = !['status', 'branches', 'diff', 'log', 'grep'].includes(git.op)
    await this.machine(user, op.machineId, mutates)
    if (mutates) {
      const role = (await this.deps.db.identity.getUser(user))?.role
      if (!role || !hasProjectPermission(role, 'repository:write')) userStandError('machine_forbidden')
    }
    if (git.op === 'grep') return this.grep(user, op, git)
    const root = (await this.deps.previews.check(user, op.machineId, op.folder, '.').catch(translate)).root
    const script = userStandGitScript(git, user)
    const command = buildShellCommand(script.script, root, { ...gitBaseEnv(), ...script.env, VC_GIT_ROOT: root })
    const verdict = await this.deps.gate?.({ command, userId: user, projectId: null, source: 'console' })
    if (verdict && !verdict.allowed) userStandError('stand_command_forbidden')
    const holder = `${user}:${process.pid}:${Date.now()}`
    const locks = this.deps.db.machines
    if (!await locks.acquireGitWorkspaceLock(op.machineId, root, holder, 'user-stand ' + git.op, git.op === 'merge_dev' ? 12 * 60_000 : 6 * 60_000))
      return { op: git.op, ok: false, output: 'Another Git operation is running in this folder' }
    let result: { output: string; exitCode: number | null; timedOut: boolean }
    try {
      const remote = git.op === 'sync_dev' || git.op === 'push' || git.op === 'merge_dev'
      result = await this.deps.machines.exec(op.machineId, command, remote || git.op === 'checkout' ? 300_000 : 60_000, undefined, { source: 'console', userId: user })
      if (remote && result.exitCode !== 64) return await remoteResult(git, user, this.deps.github, result)
    } catch { userStandError('machine_unavailable') } finally { await locks.releaseGitWorkspaceLock(op.machineId, root, holder) }
    if (result.exitCode === 64) userStandError('not_a_repository')
    const output = result.output.slice(0, USER_STAND_GIT_OUTPUT_MAX)
    const tail = (text: string) => text.trim().split(/\r?\n/).slice(-20).join('\n').slice(-4000)
    if (result.timedOut || result.exitCode !== 0) return { op: git.op, ok: false, output: maskGithubSecrets(tail(output.replace(/^==VC:[a-z_0-9]+==$/gm, ''))) }
    const sections = splitGitSections(output)
    const current = (sections.branch ?? '').trim() || null
    if (git.op === 'status') {
      const files = (sections.status ?? '').split('\n').filter(line => line.length > 3).map(line => ({ status: line.slice(0, 2), path: line.slice(3) }))
      return { op: 'status', ok: true, branch: current, files }
    }
    if (git.op === 'branches') {
      const branches = (sections.branches ?? '').split('\n').filter(Boolean).map(line => ({ name: line.slice(2), current: line.startsWith('*') }))
      return { op: 'branches', ok: true, branch: current, branches }
    }
    if (git.op === 'log') return { op: 'log', ok: true, branch: current, output: (sections.log ?? '').trimEnd() || 'No commits' }
    if (git.op === 'diff') {
      const diff = sections.diff ?? ''
      return { op: 'diff', ok: true, branch: current, diff, truncated: result.output.length > USER_STAND_GIT_OUTPUT_MAX }
    }
    if (git.op === 'commit') return { op: 'commit', ok: true, branch: current, commit: /[0-9a-f]{7,40}/.exec(sections.sha ?? '')?.[0] }
    return { op: git.op, ok: true, branch: current ?? ('name' in git ? git.name : null) }
  }

  /** Runs code of the project, like the start of a stand: needs write access to the machine and the command gate. */
  private async check(user: string, op: Extract<UserStandOperation, { op: 'check' }>): Promise<UserStandCheckResult> {
    await this.machine(user, op.machineId, true)
    const root = (await this.deps.previews.check(user, op.machineId, op.folder, '.').catch(translate)).root
    const { script, env } = standCheckScript({ checks: op.checks, files: op.files })
    const command = buildShellCommand(script, root, env)
    const verdict = await this.deps.gate?.({ command, userId: user, projectId: null, source: 'console' })
    if (verdict && !verdict.allowed) userStandError('stand_command_forbidden')
    const result = await this.deps.machines.exec(op.machineId, command, STAND_CHECK_EXEC_MS, undefined, { source: 'console', userId: user }).catch(() => userStandError('machine_unavailable'))
    if (result.exitCode === 78) return { ok: false, error: 'node_unavailable' }
    return parseStandCheck(result.output) ?? { ok: false, error: result.timedOut ? 'timeout' : 'check_failed' }
  }

  /** Code for a model and its edits (roles/codeChange.ts). Core calls it directly; Make has no such operation. */
  async code(user: string, stand: { machineId: string; folder: string }, input: StandCodeInput): Promise<StandCodeResult> {
    const mutates = input.op === 'apply' || input.op === 'copy' || input.op === 'drop'
    await this.machine(user, stand.machineId, mutates)
    if (mutates) {
      const role = (await this.deps.db.identity.getUser(user))?.role
      if (!role || !hasProjectPermission(role, 'repository:write')) userStandError('machine_forbidden')
    }
    const root = (await this.deps.previews.check(user, stand.machineId, stand.folder, '.').catch(translate)).root
    const { script, env } = standCodeScript(input)
    const command = buildShellCommand(script, root, env)
    const verdict = await this.deps.gate?.({ command, userId: user, projectId: null, source: 'console' })
    if (verdict && !verdict.allowed) userStandError('stand_command_forbidden')
    const result = await this.deps.machines.exec(stand.machineId, command, STAND_CODE_EXEC_MS, undefined, { source: 'console', userId: user }).catch(() => userStandError('machine_unavailable'))
    if (result.exitCode === 78) return { error: 'node_unavailable' }
    return parseStandCode(result.output) ?? { error: result.timedOut ? 'timeout' : 'code_failed' }
  }

  /** A search changes nothing, so it takes no Git lock and never waits for a gate or a push. */
  private async grep(user: string, op: { machineId: string; folder: string }, git: Extract<UserStandGitOperation, { op: 'grep' }>): Promise<UserStandGitResult> {
    const target = await this.deps.previews.check(user, op.machineId, op.folder, git.path ?? '.').catch(translate)
    const wanted = git.path === '.' ? '' : (git.path ?? '').replace(/\/$/, '')
    const [base, name] = target.directory ? [wanted, ''] : [wanted.split('/').slice(0, -1).join('/'), wanted.split('/').at(-1)!]
    const cwd = target.directory ? target.target : target.target.replace(/[\\/][^\\/]*$/, '')
    const script = grepScript(git.query, name ? ':(literal)' + name : git.glob ? ':(glob)' + (git.glob.includes('/') ? '' : '**/') + git.glob : '.')
    const command = buildShellCommand(script.script, cwd, { ...gitBaseEnv(), ...script.env })
    const verdict = await this.deps.gate?.({ command, userId: user, projectId: null, source: 'console' })
    if (verdict && !verdict.allowed) userStandError('stand_command_forbidden')
    const result = await this.deps.machines.exec(op.machineId, command, 60_000, undefined, { source: 'console', userId: user }).catch(() => userStandError('machine_unavailable'))
    if (result.timedOut || result.exitCode !== 0) return { op: 'grep', ok: false, output: result.timedOut ? 'timeout' : 'search_failed' }
    return grepResult(result.output, base)
  }
}

const mark = (name: string): string => `printf '%s\\n' '==VC:${name}=='`
const READ = 'git --no-optional-locks -c core.quotepath=false'

type RemoteGit = Extract<UserStandGitOperation, { op: 'push' | 'sync_dev' | 'merge_dev' }>

// Suppress transport and npm output at the source. Agent logs must not contain
// credential-bearing URLs or arbitrary hook output. Emit only protocol fields.
function remoteScript(git: RemoteGit, user: string): GitScript {
  const env = { VC_GIT_NAME: git.op === 'sync_dev' ? '' : git.name ?? '', VC_GIT_USER: user }
  const lines = [
    'ref=$(git symbolic-ref --quiet HEAD) || exit 65',
    'case "$ref" in refs/heads/*) branch=${ref#refs/heads/} ;; *) exit 65 ;; esac',
    'case "$branch" in [Mm][Aa][Ii][Nn]|[Dd][Ee][Vv]|-*|*[!a-zA-Z0-9._/-]*) exit 65 ;; esac',
    mark('branch'), 'printf "%s\\n" "$branch"'
  ]
  const clean = 'changes=$(git status --porcelain) && [ -z "$changes" ] || exit 66'
  const fetchDev = 'git fetch --no-tags origin refs/heads/dev:refs/remotes/origin/dev >/dev/null 2>&1 || exit 67'
  if (git.op === 'sync_dev') {
    lines.push(clean, 'git rev-parse -q --verify MERGE_HEAD >/dev/null && exit 66', fetchDev,
      'git -c merge.autoStash=false -c user.name="$VC_GIT_USER" -c user.email="$VC_GIT_USER@users.noreply.voicechat" merge --no-edit refs/remotes/origin/dev >/dev/null 2>&1 && exit 0',
      'git rev-parse -q --verify MERGE_HEAD >/dev/null || exit 68',
      mark('conflicts'), 'git -c core.quotepath=false diff --name-only --diff-filter=U',
      'git merge --abort >/dev/null 2>&1 || exit 69', 'exit 70')
  } else {
    lines.push('if [ -n "$VC_GIT_NAME" ]; then [ "$branch" = "$VC_GIT_NAME" ] || exit 65; else case "$branch" in stand/*) ;; *) exit 65 ;; esac; fi',
      'sha=$(git rev-parse --verify HEAD) || exit 68')
    if (git.op === 'merge_dev') {
      lines.push(clean, fetchDev,
        'url=$(git remote get-url --push --all origin 2>/dev/null) || exit 71',
        'test "$url" = "$(git remote get-url origin 2>/dev/null)" || exit 71',
        mark('repository'),
        `printf '%s' "$url" | node -e 'const match = /^(?:https:\\/\\/github\\.com\\/|git@github\\.com:|ssh:\\/\\/git@github\\.com\\/)([\\w-]+\\/[\\w.-]+?)(?:\\.git)?\\/?$/i.exec(require("fs").readFileSync(0,"utf8")); if (!match) process.exit(1); console.log(match[1])' || exit 71`,
        mark('gate'),
        'if git grep -q -F "npm run gate:task" HEAD -- AGENTS.md; then',
        '  echo "npm run gate:task -- --base origin/dev"',
        '  npm run gate:task -- --base origin/dev >/dev/null 2>&1',
        'elif git grep -q -F "npm run gate:quick" HEAD -- AGENTS.md; then',
        '  echo "npm run gate:quick -- --base origin/dev"',
        '  npm run gate:quick -- --base origin/dev >/dev/null 2>&1',
        'else exit 72; fi',
        'code=$?', mark('exit'), 'echo "$code"', '[ "$code" = 0 ] || exit 73', clean,
        '[ "$(git rev-parse HEAD)" = "$sha" ] && [ "$(git remote get-url --push --all origin)" = "$url" ] || exit 74')
    }
    lines.push('git -c push.followTags=false push origin "$sha:refs/heads/$branch" >/dev/null 2>&1 || exit 75',
      mark('sha'), 'echo "$sha"')
  }
  return { env, script: lines.join('\n') }
}

async function remoteResult(git: RemoteGit, user: string, github: Deps['github'],
  result: { output: string; exitCode: number | null; timedOut: boolean }): Promise<UserStandGitResult> {
  const sections = splitGitSections(maskGithubSecrets(result.output))
  const branch = sections.branch && isValidGitBranchName(sections.branch.trim()) ? sections.branch.trim() : undefined
  const command = sections.gate?.trim()
  const code = sections.exit?.trim()
  const gate = command && /^npm run gate:(task|quick) -- --base origin\/dev$/.test(command)
    ? { command, ok: code === '0', exitCode: code && /^\d+$/.test(code) ? Number(code) : null } : undefined
  const errors: Record<number, string> = {
    65: 'branch_forbidden', 66: 'dirty_workspace', 67: 'fetch_failed', 68: 'merge_failed',
    69: 'abort_failed', 70: 'conflict', 71: 'invalid_origin', 72: 'unsupported_gate',
    73: 'gate_failed', 74: 'workspace_changed', 75: 'push_failed'
  }
  if (result.timedOut || result.exitCode !== 0 || !branch) {
    const files = sections.conflicts?.split('\n').filter(Boolean).map(path => ({ path, status: 'U' }))
    return { op: git.op, ok: false, branch, gate, files,
      output: result.timedOut ? 'timeout' : errors[result.exitCode ?? -1] ?? 'git_failed' }
  }
  if (git.op !== 'merge_dev') return { op: git.op, ok: true, branch }
  const sha = sections.sha?.trim()
  const repository = sections.repository?.trim()
  if (!github || !gate?.ok || !sha || !repository) return { op: git.op, ok: false, branch, gate, output: 'merge_unavailable' }
  return { ...await github.mergeStandDev(user, repository, branch, sha, git.projectRef), branch, gate }
}

/**
 * Search in the current folder: in its repository, or in every repository inside a folder that only holds
 * several of them. Files outside Git (data, logs, private keys of a stand) are never searched.
 * Each output line is `<base64 of git grep -z> <repository folder>`.
 */
function grepScript(query: string, spec: string): GitScript {
  const search = (bytes: number) => `${READ} grep --untracked -I -n -i -F -z -e "$VC_GIT_QUERY" -- "$VC_GIT_PATH" | head -c ${bytes} | base64 | tr -d '\\n'`
  return { env: { VC_GIT_QUERY: query, VC_GIT_PATH: spec }, script: [
    `inside=$(${READ} rev-parse --is-inside-work-tree) || inside=no`,
    mark('grep'),
    `if [ "$inside" = true ]; then ${search(USER_STAND_GREP_BYTES)}; printf ' %s\\n' .; else`,
    `find . -maxdepth 4 -name node_modules -prune -o -name .git -print | head -n ${USER_STAND_GREP_REPOS} | while IFS= read -r found; do`,
    `dir=\${found%/.git}; (cd "$dir" && ${search(USER_STAND_GREP_BYTES / USER_STAND_GREP_REPOS)}); printf ' %s\\n' "$dir"; done; fi`,
    mark('done')
  ].join('\n') }
}

function grepResult(output: string, base: string): UserStandGitResult {
  const rows = (splitGitSections(output).grep ?? '').split('\n').flatMap(row => {
    const space = row.indexOf(' ')
    return space < 0 ? [] : [{ found: Buffer.from(row.slice(0, space), 'base64'), dir: row.slice(space + 1).replace(/^\.\/?/, '') }]
  })
  if (!rows.length) userStandError('not_a_repository')
  const limit = rows.length > 1 ? USER_STAND_GREP_BYTES / USER_STAND_GREP_REPOS : USER_STAND_GREP_BYTES
  const all = rows.map(({ found, dir }) => ({ ...parseGitGrep(found.toString('utf8')), cut: found.length >= limit, prefix: [base, dir].filter(Boolean).join('/') }))
  // Repositories share the limit, so a common word in the first one does not hide the others.
  const each = Math.ceil(GIT_MAX_GREP / Math.max(1, all.filter(repo => repo.matches.length).length))
  return { op: 'grep', ok: true, truncated: all.some(repo => repo.truncated || repo.cut || repo.matches.length > each),
    matches: all.flatMap(repo => repo.matches.slice(0, each).map(match => ({ ...match, path: repo.prefix ? repo.prefix + '/' + match.path : match.path }))) }
}

/**
 * Script for one stand Git operation. User data only travels in `VC_GIT_*` variables (see
 * git/scripts.ts); no redirections, so read operations also run on read-only machine shares.
 * Exit 64 = the folder is not the root of a Git repository.
 */
export function userStandGitScript(git: Exclude<UserStandGitOperation, { op: 'grep' }>, user: string): GitScript {
  const guard = [
    `top=$(${READ} rev-parse --show-toplevel) || { printf '%s\\n' 'not_a_repository'; exit 64; }`,
    `[ "$top" -ef "$VC_GIT_ROOT" ] || { printf '%s\\n' 'not_a_repository'; exit 64; }`
  ]
  const branchSection = [mark('branch'), `${READ} symbolic-ref --short -q HEAD || true`]
  const wrap = (body: GitScript, after: string[] = []): GitScript => ({ env: body.env, script: [...guard, body.script, ...after].join('\n') })
  if (git.op === 'status') return wrap({ env: {}, script: [...branchSection, mark('status'), `${READ} status --porcelain=v1 --untracked-files=all`, mark('done')].join('\n') })
  if (git.op === 'branches') return wrap({ env: {}, script: [...branchSection, mark('branches'), `${READ} for-each-ref --format='%(HEAD) %(refname:short)' refs/heads`, mark('done')].join('\n') })
  if (git.op === 'diff') return wrap({ env: { VC_GIT_PATH: git.path ?? '.', VC_GIT_COMMIT: git.commit ?? '' }, script: [...branchSection, mark('diff'),
    git.commit ? `${READ} show --no-color --no-ext-diff --format='%h %ad %an%n%B' --date=short "$VC_GIT_COMMIT^{commit}" -- "$VC_GIT_PATH"` : `${READ} diff --no-color HEAD -- "$VC_GIT_PATH"`, mark('done')].join('\n') })
  // A repository without commits has no HEAD: git log fails there, the answer is an empty list.
  if (git.op === 'log') return wrap({ env: { VC_GIT_PATH: git.path ?? '.', VC_GIT_QUERY: git.query ?? '' }, script: [...branchSection, mark('log'),
    `if ${READ} rev-parse -q --verify HEAD >/dev/null; then ${READ} log -n 30 --no-color --format='%h %ad %an: %s' --date=short ${git.query ? '-i -F --grep="$VC_GIT_QUERY" ' : ''}-- "$VC_GIT_PATH"; fi`, mark('done')].join('\n') })
  if (git.op === 'sync_dev' || git.op === 'push' || git.op === 'merge_dev') return wrap(remoteScript(git, user))
  if (git.op === 'checkout') return wrap(checkoutScript(git.name))
  if (git.op === 'create_branch') return wrap(createBranchScript(git.name, git.from ?? 'HEAD'))
  const message = normalizeCommitMessage(git.message) ?? 'Update'
  return wrap(commitScript({ message, paths: git.files ?? [], all: !git.files, user, email: `${user}@users.noreply.voicechat` }), branchSection)
}
