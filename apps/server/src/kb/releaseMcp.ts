import { descriptionFor } from '../prompt/builtinItems.js'
import { randomUUID } from 'node:crypto'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { redact } from '../util/redact.js'
import type { WhoamiRequest, WhoamiResponse } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { KbToolEntry } from './kbMcp.js'
import { blockers, decisionNext, ships, type DeployTurnOptions } from '../operator/deployTurns.js'
import type { OperatorGuard } from '../operator/operatorMcp.js'

type Actor = { projectId: string; userId: string }
const prefix = 'Bearer mcp-release-'
const version = z.string().max(64).regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
const id = z.string().min(1).max(128).regex(/^[\w-]+$/)
const summary = z.object({
  id, projectId: id, branch: z.string(), version, status: z.enum([
    'preparing', 'checking', 'ready', 'queued', 'switching', 'building', 'health_check', 'failed', 'released'
  ]), sha: z.string().regex(/^(?:[a-f0-9]{40})?$/)
})

async function rejectionReason(response: Response) {
  const parsed = z.record(z.string(), z.unknown()).safeParse(await response.json().catch(() => null))
  if (!parsed.success) return undefined
  const body = parsed.data
  const failed = z.record(z.string(), z.object({ ok: z.boolean(), message: z.string() })).safeParse(body?.checks)
  const check = failed.success && Object.values(failed.data).find(item => !item.ok)
  const message = [body?.error, body?.message, check && check.message, body?.code]
    .find((value): value is string => typeof value === 'string' && !!value.trim())
  if (!message) return undefined
  // Managed preflight can include command output. Keep only the first diagnostic.
  return redact(message.trim().split(/[\r\n]/, 1)[0])
    .replace(/(https?:\/\/)[^/\s]+@/gi, '$1<hidden>@')
    .replace(/\b(token|password|secret|api_key)=\S+/gi, '$1=<hidden>').slice(0, 400)
}

type CurrentUser = NonNullable<Awaited<ReturnType<VoiceChatDb['identity']['getUser']>>>

async function allowed(db: VoiceChatDb, actor: Actor, currentUser?: CurrentUser) {
  const user = currentUser ?? await db.identity.getUser(actor.userId)
  return user && !user.blocked && !user.mustChangePassword && user.role === 'admin'
    && await db.projects.isProjectOwner(actor.userId, actor.projectId)
}

// Only the authenticated internal whoami callback may redeem this grant. No user
// session is created. The grant belongs to one POST and expires with the request.
export class ReleaseBridge {
  private readonly pending = new Map<string, { actor: Actor; path: string; method: 'GET' | 'POST'; expires: number }>()
  constructor(private db: VoiceChatDb, private base: string, private send = fetch) {}

  async whoami(req: WhoamiRequest): Promise<WhoamiResponse | undefined> {
    const key = req.headers?.authorization
    if (!key?.startsWith(prefix)) return
    const grant = this.pending.get(key)
    this.pending.delete(key)
    if (!grant || grant.expires <= Date.now() || req.method !== grant.method || req.url !== grant.path
      || !await allowed(this.db, grant.actor)) return { ok: false, status: 403, error: 'forbidden' }
    return { ok: true, user: { name: grant.actor.userId, role: 'admin' } }
  }

  /** Hold admission across the asynchronous Release Center job, including the switch. */
  async deploy(actor: Actor, branch: string, agentId: string | undefined, options: DeployTurnOptions,
    settled?: (status: 'released' | 'failed') => void) {
    const submittedAt = Date.now()
    const resume = options.holdStarts?.()
    const result = await this.submit(actor, 'deploy', branch, agentId)
      .catch(() => ({ error: 'release_result_unknown' }))
    if (resume) {
      if ('error' in result && result.error === 'release_rejected') resume?.()
      else {
        const check = async () => {
          const release = 'id' in result
            ? await this.db.releases.getProjectRelease(actor.userId, actor.projectId, result.id)
            : (await this.db.releases.listProjectReleases(actor.userId, actor.projectId, 20))
                .find(item => item.branch === branch && item.createdAt >= submittedAt && item.status !== 'ready')
          if (release?.status === 'failed' || release?.status === 'released') {
            resume?.()
            settled?.(release.status)
            return
          }
          // A lost response can also mean the request never reached Release Center.
          if (!release && 'error' in result && Date.now() - submittedAt >= 120_000) {
            resume?.()
            return
          }
          schedule()
        }
        const schedule = () => setTimeout(() => { void check().catch(schedule) }, 5000).unref()
        schedule()
      }
    }
    return result
  }

  async submit(actor: Actor, action: 'branches' | 'deploy', branch: string, agentId?: string) {
    const path = '/api/projects/' + encodeURIComponent(actor.projectId) + '/releases/' + action
    const key = prefix + randomUUID()
    this.pending.set(key, { actor, path, method: 'POST', expires: Date.now() + 30_000 })
    try {
      const res = await this.send(this.base.replace(/\/+$/, '') + path, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
        headers: { authorization: key, 'content-type': 'application/json' },
        body: JSON.stringify({ branch, agentId, ...(action === 'branches' ? { baseBranch: 'main' } : {}) })
      })
      if (res.status !== 202) {
        const reason = action === 'deploy' ? await rejectionReason(res) ?? `HTTP ${res.status}` : undefined
        return { error: 'release_rejected', status: res.status, reason }
      }
      const result = summary.parse(await res.json())
      if (result.projectId !== actor.projectId || result.branch !== branch || branch !== 'release/' + result.version)
        throw new Error('Unexpected release')
      return result
    } finally {
      this.pending.delete(key)
    }
  }

  /** Release Center readiness for the project; a read-only grant for one GET. */
  async preflight(actor: Actor, agentId?: string): Promise<unknown> {
    const path = '/api/projects/' + encodeURIComponent(actor.projectId) + '/releases/preflight' + (agentId ? '?agentId=' + encodeURIComponent(agentId) : '')
    const key = prefix + randomUUID()
    this.pending.set(key, { actor, path, method: 'GET', expires: Date.now() + 30_000 })
    try {
      const res = await this.send(this.base.replace(/\/+$/, '') + path, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30_000), headers: { authorization: key }
      })
      if (!res.ok) return { error: 'preflight_rejected', status: res.status }
      return await res.json()
    } finally {
      this.pending.delete(key)
    }
  }
}

export function registerReleaseTools(server: McpServer, db: VoiceChatDb | undefined,
  entry: KbToolEntry | undefined | null, bridge?: ReleaseBridge, guard?: OperatorGuard, turns: DeployTurnOptions = {}) {
  const reply = (data: unknown, isError = false) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(data) }], isError
  })
  const create = async (actor: Actor, branch: string, agentId?: string) => {
    if (!bridge) return reply({ error: 'kanban_unavailable' }, true)
    try {
      const result = await bridge.submit(actor, 'branches', branch, agentId)
      return reply(result, 'error' in result)
    } catch {
      return reply({ error: 'release_result_unknown' }, true)
    }
  }
  const run = async (action: 'branches' | 'deploy' | 'status', value: string,
    { agentId, confirmationCode, forceReason }: { agentId?: string; confirmationCode?: string; forceReason?: string } = {}) => {
    if (!db || !entry?.projectId || entry.coreReadOnly) return reply({ error: 'project_required' }, true)
    const actor = { userId: entry.userId, projectId: entry.projectId }
    try {
      if (!await allowed(db, actor)) return reply({ error: 'forbidden' }, true)
      if (action === 'branches') return create(actor, 'release/' + value, agentId)
      let record = await db.releases.getProjectRelease(actor.userId, actor.projectId, value)
      if (!record || record.id !== value || record.projectId !== actor.projectId || record.deletedAt || record.archivedAt)
        return reply({ error: 'release_not_found' }, true)
      let release = summary.parse(record)
      if (release.branch !== 'release/' + release.version) return reply({ error: 'invalid_branch' }, true)
      if (action === 'status') return reply(release)
      // A completed deployment points to the preparation, which owns the CI agent.
      if ((release.status === 'released' || release.status === 'failed') && record.previousReleaseId && release.sha) {
        const prepared = await db.releases.getProjectRelease(actor.userId, actor.projectId, record.previousReleaseId)
        if (prepared && prepared.id === record.previousReleaseId && prepared.projectId === actor.projectId
          && !prepared.deletedAt && !prepared.archivedAt && prepared.status === 'ready'
          && prepared.branch === release.branch && prepared.version === release.version && prepared.sha === release.sha) {
          record = prepared
          release = summary.parse(prepared)
        }
      }
      if (release.status !== 'ready' || !release.sha) {
        // A version may have two records (the deployed one and a fresh ready one); name the one that can be deployed.
        const ready = (await db.releases.listProjectReleases(actor.userId, actor.projectId, 20))
          .find(item => item.status === 'ready' && item.version === release.version && item.id !== release.id)
        return reply(ready
          ? { error: 'release_not_ready', status: release.status, readyReleaseId: ready.id, next: 'Эта запись уже не ready. Повтори release_deploy с readyReleaseId — это готовая запись той же версии. Новый поезд не нужен.' }
          : { error: 'release_not_ready', status: release.status, next: 'Выкладывается только запись со статусом ready из release_list. Готовой записи этой версии нет: сообщи это, новый поезд без просьбы владельца не запускай.' }, true)
      }
      const target = { releaseId: release.id, version: release.version, sha: release.sha, agentId: record.agentId ?? undefined }
      return withGuard('release_deploy', { ...target, confirmationCode, forceReason },
        `Выложить на прод выпуск ${target.version} (ID ${target.releaseId}, SHA ${target.sha})${forceReason ? ` с прерыванием ответов по причине «${forceReason}»` : ""}`,
        async () => {
          if (!bridge) return reply({ error: 'kanban_unavailable' }, true)
          const current = await db.releases.getProjectRelease(actor.userId, actor.projectId, release.id)
          if (!current || current.deletedAt || current.archivedAt || current.status !== 'ready'
            || current.id !== release.id || current.projectId !== actor.projectId || current.branch !== release.branch
            || current.version !== release.version || current.sha !== release.sha || (current.agentId ?? undefined) !== target.agentId)
            return reply({ error: 'release_changed' }, true)
          const state = ships.get(actor.projectId)
          if (state?.stage === 'deploying' || state?.stage === 'waiting-turns')
            return reply({ error: 'ship_running', stage: state.stage }, true)
          const pending = blockers(turns, actor.userId)
          if (pending.activeTurns && !forceReason)
            return reply({ ...target, ...pending, stage: 'waiting-decision', next: decisionNext })
          const chain = state?.releaseId === release.id ? state : undefined
          const interruptedTurns = pending.activeTurns
          if (chain) Object.assign(chain, { stage: 'deploying', interruptedTurns })
          const result = await bridge.deploy(actor, release.branch, target.agentId, turns, chain && (status => {
            if (status === 'failed') Object.assign(chain, { stage: 'failed', error: 'deploy_failed' })
            else chain.stage = 'done'
          }))
          if (chain && 'error' in result) Object.assign(chain, { stage: 'failed', error: result.error })
          return reply({ ...result, ...(interruptedTurns ? { interruptedTurns } : {}) }, 'error' in result)
        })
    } catch {
      return reply({ error: 'release_result_unknown' }, true)
    }
  }
  // In an operator conversation the guard turns release actions into confirmed, journaled calls.
  const confirmCode = z.string().max(32).optional()
  const withGuard = async (tool: string, args: Record<string, unknown>, summary: string, action: () => Promise<ReturnType<typeof reply>>) => {
    const stop = guard ? await guard.before(tool, args, summary) : null
    if (stop) return { ...stop, isError: stop.isError ?? false }
    const result = await action()
    await guard?.after(tool, args, result)
    return result
  }
  server.registerTool('release_create', {
    description: descriptionFor(server, 'builtin.tool.kb.release_create', 'Подготовить release/x.y.z из main текущего проекта через Release Center. Вернёт ID подготовки.'),
    inputSchema: { version, agentId: id.optional(), confirmationCode: confirmCode }
  }, (args) => withGuard('release_create', args, `Подготовить release/${args.version} из main`, () => run('branches', args.version, args)))
  server.registerTool('release_status', {
    description: descriptionFor(server, 'builtin.tool.kb.release_status', 'Проверить состояние подготовки или деплоя по ID в текущем проекте.'),
    inputSchema: { releaseId: id }
  }, ({ releaseId }) => run('status', releaseId))
  const deploy = server.registerTool('release_deploy', {
    description: descriptionFor(server, 'builtin.tool.kb.release_deploy', 'Выложить готовый releaseId без сборки после согласия владельца. При waiting-decision заверши ход. Только для явно подтверждённого прерывания ответов передай непустую причину forceReason.'),
    inputSchema: { releaseId: id, confirmationCode: confirmCode, forceReason: z.string().trim().min(1).max(500).optional() }
  }, args => run('deploy', args.releaseId, args))

  // Availability depends on the turn and actor, never on a particular release's readiness.
  return (user: CurrentUser) => !!(deploy?.enabled && bridge && db && entry?.projectId && !entry.coreReadOnly)
    && allowed(db, { userId: entry.userId, projectId: entry.projectId }, user)
}
