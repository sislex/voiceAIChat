import { randomUUID } from 'node:crypto'
import { planScript } from '../git/planScripts.js'
import { gitBaseEnv } from '../git/scripts.js'
import { buildShellCommand } from '../util/shell.js'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { hasProjectPermission, uid } from '@sislexa/identity/server/users/auth'
import { planChangedFiles, type PlanChanges, type PlanChangesDiffQuery, type PlanChangesRequest } from '@voicechat/shared'
import type { CommandGate } from '../agents/commandGate.js'
import type { VoiceChatDb } from '../db/database.js'
import type { PlanChangeRow } from '../db/repos/chat.js'
import { changeCommand } from '../git/changeCommand.js'
import { GitError, type GitRuntime } from '../git/workspaceService.js'
import type { TurnManager } from '../turns.js'

type Target = { id: string; operationId: string }
type Runtime = Pick<GitRuntime, 'exec' | 'isOnline' | 'policyOf' | 'platformOf'>
interface Dependencies {
  db: VoiceChatDb
  runtime: Runtime
  turns: Pick<TurnManager, 'active' | 'publishPlan'>
  gate?: CommandGate
}

function summary(json: string): Pick<PlanChanges, 'files' | 'truncated'> {
  const value = JSON.parse(json)
  const files = Array.isArray(value) ? value : value.files
  return { ...planChangedFiles(files), ...(value.truncated ? { truncated: true } : {}) }
}

function state(row: PlanChangeRow): PlanChanges {
  return {
    operationId: row.operation_id, status: row.status, baseCommit: row.base_commit, headCommit: row.head_commit,
    ...summary(row.files_json),
    ...(row.conflicts_json ? { conflicts: JSON.parse(row.conflicts_json) } : {}),
    ...(row.error ? { error: row.error } : {})
  }
}

const busy = (row: PlanChangeRow) => row.status === 'applying' || row.status === 'reverting'
const missing = () => new GitError(404, 'not_found', 'Правки плана не найдены')
const offline = () => new GitError(409, 'machine_offline', 'Машина не в сети')


export class PlanChangeService {
  constructor(private readonly deps: Dependencies) {}

  private async run(row: Pick<PlanChangeRow, 'agent_id' | 'user_id'>, command: string, projectId?: string | null) {
    const { runtime, gate } = this.deps
    const meta = { source: 'console' as const, userId: row.user_id }
    const verdict = await gate?.({ command, projectId, ...meta })
    if (verdict && !verdict.allowed) throw new GitError(403, 'command_denied', verdict.reason ?? 'Команда запрещена')
    const result = await runtime.exec(row.agent_id, command, 120_000, undefined, meta)
    if (!runtime.isOnline(row.agent_id)) throw offline()
    if (result.timedOut || result.exitCode !== 0)
      throw new GitError(502, 'git_failed', 'Не удалось выполнить операцию Git')
    return result.output
  }

  private async lookup(user: string, target: Target) {
    const row = await this.deps.db.chat.planChange(user, target.id, target.operationId)
    if (!row || row.expires_at <= Date.now()) throw missing()
    return row
  }

  private async access(row: PlanChangeRow) {
    const { db, turns, runtime } = this.deps
    const { user_id: user, conversation_id: id, agent_id: agent } = row
    const chat = await db.chat.getConversation(user, id)
    if (!chat || (chat.projectId && !await db.projects.getProject(user, chat.projectId))) throw missing()
    if (!await db.machines.canUseAgent(user, agent, chat.projectId)) throw missing()
    if (!runtime.isOnline(agent)) throw offline()
    const role = (await db.identity.getUser(user))?.role
    if (!role || !hasProjectPermission(role, 'repository:write') || runtime.policyOf(agent)?.allowWrite === false ||
        chat.workspace?.readOnly || !await db.machines.canWriteAgent(user, agent, chat.projectId))
      throw new GitError(403, 'read_only_machine', 'Нет права записи в рабочую папку')
    if (turns.active(user).some(turn => turn.conversationId === id))
      throw new GitError(409, 'active_turn', 'Дождитесь завершения хода беседы')
    if (runtime.platformOf(agent) === 'win32') throw new GitError(409, 'unsupported', 'Рабочие копии плана недоступны на Windows')
    return chat.projectId
  }

  private async execute(row: PlanChangeRow, action: string, path = '') {
    const projectId = await this.access(row)
    const chunks: Buffer[] = []
    let outcome = ''
    for (let page = 0; ; page++) {
      const command = changeCommand(row.cwd, row.base_commit, row.head_commit, action, path, page)
      const output = await this.run(row, command, projectId)
      const match = /PLAN:([a-z-]+):([\w+/=]*):END/.exec(output)
      if (!match || (page && match[1] !== outcome))
        throw new GitError(502, 'git_failed', 'Не удалось проверить или перенести правки Git')
      outcome = match[1]
      const chunk = Buffer.from(match[2], 'base64')
      chunks.push(chunk)
      if (chunk.length < 98304 || (action === 'diff' && page === 2)) break
      // Further pages are read-only even when the initial command mutated files.
      if (action !== 'diff') action = outcome === 'mixed' ? 'observe' : outcome.split('-')[0]
    }
    return { outcome, data: Buffer.concat(chunks) }
  }

  private async save(row: PlanChangeRow, changes: PlanChanges, holder?: string) {
    const saved = await this.deps.db.chat.transitionPlanChange(row, changes, holder ? async () => {
      const lock = await this.deps.db.machines.acquireGitWorkspaceLock(row.agent_id, row.cwd, holder, 'plan', 135_000)
      if (!lock) throw new GitError(409, 'workspace_busy', 'Рабочая папка занята другой операцией Git')
    } : undefined)
    if (!saved) return false
    row.updated_at = saved.updatedAt
    row.status = changes.status
    this.deps.turns.publishPlan?.(row.user_id, row.conversation_id, row.turn_id, saved.run)
    return true
  }

  private async inspect(row: PlanChangeRow, action: 'observe' | 'apply' | 'revert') {
    const { outcome, data } = await this.execute(row, action)
    const changes = state(row)
    delete changes.conflicts
    delete changes.error
    if (outcome === 'head') changes.status = 'applied'
    else if (outcome === 'base') changes.status = row.status === 'reverting' ? 'reverted' : 'pending'
    else {
      changes.conflicts = data.toString().split('\0').filter(Boolean)
      if (outcome === 'mixed') {
        changes.status = 'failed'
        changes.error = 'Файлы не соответствуют единому снимку. Проверьте изменения вручную.'
      } else {
        changes.status = action === 'revert' ? 'applied' : 'conflict'
        changes.error = 'Файлы изменены в рабочей папке'
      }
    }
    if (action !== 'observe' && (outcome === 'base' && action === 'apply' || outcome === 'head' && action === 'revert')) {
      changes.status = action === 'apply' ? 'failed' : 'applied'
      changes.error = 'Git не перенёс правки'
    }
    await this.save(row, changes)
  }

  private async recover(row: PlanChangeRow) {
    if (!busy(row)) return
    // A concurrent request (including another Core process) must not settle a live operation.
    if (await this.deps.db.machines.gitWorkspaceLockHolder(row.agent_id, row.cwd)) return
    await this.inspect(row, 'observe')
  }

  async change(user: string, target: Target, action: PlanChangesRequest['action']) {
    const row = await this.lookup(user, target)
    await this.access(row)
    const current = async () => ({ changes: state(await this.lookup(user, target)) })
    if (busy(row)) {
      await this.recover(row)
      return current()
    }
    if (action === 'revert' ? row.status !== 'applied' : !['pending', 'conflict', 'failed', 'reverted'].includes(row.status))
      return current()
    const holder = randomUUID()
    try {
      const previous = state(row)
      const next = { ...previous, conflicts: undefined, error: undefined }
      if (!await this.save(row, { ...next, status: action === 'apply' ? 'applying' : 'reverting' }, holder)) return current()
      try {
        await this.inspect(row, action)
      } catch (error) {
        if (!this.deps.runtime.isOnline(row.agent_id) || error instanceof GitError && error.status < 500) {
          await this.save(row, previous)
          if (!this.deps.runtime.isOnline(row.agent_id)) throw offline()
          throw error
        }
        // A lost response may follow a successful write. Only observation can settle it.
        await this.inspect(row, 'observe')
        throw error
      }
      return current()
    } finally {
      await this.deps.db.machines.releaseGitWorkspaceLock(row.agent_id, row.cwd, holder)
    }
  }

  async diff(user: string, target: Target, path: string) {
    const row = await this.lookup(user, target)
    if (typeof path !== 'string' || !path || path.includes('\0') || path.length > 4096)
      throw new GitError(400, 'bad_path', 'Нужен путь файла')
    await this.recover(row)
    const { outcome, data } = await this.execute(row, 'diff', path)
    if (outcome !== 'diff') throw missing()
    const limit = 200 * 1024
    return { path, diff: data.subarray(0, limit).toString(), truncated: data.length > limit }
  }

  private recoveredPreviews = new Set<string>()

  async maintain() {
    const { db, runtime, turns } = this.deps
    // Interrupted plans remain available for retry until expiry. Stop their servers now.
    for (const row of await db.chat.unfinishedPlanWorkspaces()) {
      if (this.recoveredPreviews.has(row.operation_id) || !runtime.isOnline(row.agent_id) ||
          turns.active(row.user_id).some(t => t.conversationId === row.conversation_id)) continue
      try {
        const stop = planScript(row.operation_id, 'stopPreview', {}, 0)
        await this.run(row, buildShellCommand(stop.script, row.cwd, { ...gitBaseEnv(), ...stop.env }))
        this.recoveredPreviews.add(row.operation_id)
      } catch { /* Retry when the machine is reachable. */ }
    }
    for (const row of await db.chat.orphanWorkspaces()) {
      try {
        if (!runtime.isOnline(row.agent_id) || turns.active(row.user_id).some(t => t.conversationId === row.conversation_id)) continue
        const close = planScript(row.operation_id, 'close', {}, 0)
        await this.run(row, buildShellCommand(close.script, row.cwd, { ...gitBaseEnv(), ...close.env }))
        await db.chat.forgetWorkspace(row.operation_id)
      } catch {
        // Retain the location until the machine confirms removal.
      }
    }
    for (const row of await this.deps.db.chat.pendingChangeMaintenance()) {
      try {
        if (row.expires_at > Date.now()) await this.recover(row)
        else {
          const projectId = await this.access(row)
          if (await this.deps.db.machines.gitWorkspaceLockHolder(row.agent_id, row.cwd)) continue
          const close = planScript(row.operation_id, 'close', {
            VC_EXPECT_BASE: row.base_commit, VC_EXPECT_HEAD: row.head_commit
          }, 0)
          await this.run(row, buildShellCommand(close.script, row.cwd, { ...gitBaseEnv(), ...close.env }), projectId)
          await db.chat.forgetExpiredChange(row.operation_id)
          await db.chat.forgetWorkspace(row.operation_id)
        }
      } catch {
        // Keep unavailable machines queued for the next sweep.
      }
    }
  }
}

export function registerPlanChanges(app: FastifyInstance, deps: Dependencies) {
  const service = new PlanChangeService(deps)
  const route = '/api/conversations/:id/plan-changes/:operationId'
  async function handle(reply: FastifyReply, work: () => Promise<unknown>) {
    try { return await work() }
    catch (error) {
      if (!(error instanceof GitError)) throw error
      return reply.code(error.status).send({ error: error.code, message: error.message })
    }
  }
  app.post<{ Params: Target; Body: PlanChangesRequest }>(route, (req, reply) => handle(reply, async () => {
    const action = req.body?.action
    if (action !== 'apply' && action !== 'revert') throw new GitError(400, 'bad_action', 'Нужны apply или revert')
    return service.change(uid(req), req.params, action)
  }))
  app.get<{ Params: Target; Querystring: PlanChangesDiffQuery }>(route + '/diff', (req, reply) =>
    handle(reply, () => service.diff(uid(req), req.params, req.query.path)))
  return service
}
