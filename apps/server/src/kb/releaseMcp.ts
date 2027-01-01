import { descriptionFor } from '../prompt/builtinItems.js'
import { randomUUID } from 'node:crypto'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { WhoamiRequest, WhoamiResponse } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { KbToolEntry } from './kbMcp.js'
import { waitForDeployTurns, type DeployTurnOptions } from '../operator/deployTurns.js'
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
      if (res.status !== 202) return { error: 'release_rejected', status: res.status }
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
  const submit = async (actor: Actor, action: 'branches' | 'deploy', branch: string, agentId?: string, interruptedTurns = 0) => {
    if (!bridge) return reply({ error: 'kanban_unavailable' }, true)
    try {
      const result = await bridge.submit(actor, action, branch, agentId)
      return reply(interruptedTurns && !('error' in result) ? { ...result, interruptedTurns } : result, 'error' in result)
    } catch {
      return reply({ error: 'release_result_unknown' }, true)
    }
  }
  const run = async (action: 'branches' | 'deploy' | 'status', value: string,
    { agentId, confirmationCode }: { agentId?: string; confirmationCode?: string } = {}) => {
    if (!db || !entry?.projectId || entry.coreReadOnly) return reply({ error: 'project_required' }, true)
    const actor = { userId: entry.userId, projectId: entry.projectId }
    try {
      if (!await allowed(db, actor)) return reply({ error: 'forbidden' }, true)
      if (action === 'branches') return submit(actor, action, 'release/' + value, agentId)
      const record = await db.releases.getProjectRelease(actor.userId, actor.projectId, value)
      if (!record || record.id !== value || record.projectId !== actor.projectId || record.deletedAt || record.archivedAt)
        return reply({ error: 'release_not_found' }, true)
      const release = summary.parse(record)
      if (release.branch !== 'release/' + release.version) return reply({ error: 'invalid_branch' }, true)
      if (action === 'status') return reply(release)
      if (release.status !== 'ready' || !release.sha) {
        // A version may have two records (the deployed one and a fresh ready one); name the one that can be deployed.
        const ready = (await db.releases.listProjectReleases(actor.userId, actor.projectId, 20))
          .find(item => item.status === 'ready' && item.version === release.version && item.id !== release.id)
        return reply(ready
          ? { error: 'release_not_ready', status: release.status, readyReleaseId: ready.id, next: 'Эта запись уже не ready. Повтори release_deploy с readyReleaseId — это готовая запись той же версии. Новый поезд не нужен.' }
          : { error: 'release_not_ready', status: release.status, next: 'Выкладывается только запись со статусом ready из release_list. Готовой записи этой версии нет: сообщи это, новый поезд без просьбы владельца не запускай.' }, true)
      }
      const target = { releaseId: release.id, version: release.version, sha: release.sha, agentId: record.agentId ?? undefined }
      return withGuard('release_deploy', { ...target, confirmationCode },
        `Выложить на прод выпуск ${target.version} (ID ${target.releaseId}, SHA ${target.sha})`,
        async () => {
          if (!bridge) return reply({ error: 'kanban_unavailable' }, true)
          let waited = false
          const interruptedTurns = await waitForDeployTurns(turns, actor.userId, () => { waited = true })
          if (waited) {
            const current = await db.releases.getProjectRelease(actor.userId, actor.projectId, value)
            if (!current || current.deletedAt || current.archivedAt || current.status !== 'ready'
              || current.id !== release.id || current.projectId !== actor.projectId || current.branch !== release.branch
              || current.sha !== release.sha || current.agentId !== record.agentId)
              return reply({ error: 'release_changed' }, true)
          }
          return submit(actor, action, release.branch, target.agentId, interruptedTurns)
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
    description: descriptionFor(server, 'builtin.tool.kb.release_deploy', 'После явного согласия на выбранный релиз передать ready-подготовку в Release Center. Ждёт окончания ходов пользователей до 15 минут. Вернёт ID деплоя и при тайм-ауте число прерванных ходов interruptedTurns.'),
    inputSchema: { releaseId: id, confirmationCode: confirmCode }
  }, ({ releaseId, confirmationCode }) => run('deploy', releaseId, { confirmationCode }))

  // Availability depends on the turn and actor, never on a particular release's readiness.
  return (user: CurrentUser) => !!(deploy?.enabled && bridge && db && entry?.projectId && !entry.coreReadOnly)
    && allowed(db, { userId: entry.userId, projectId: entry.projectId }, user)
}
