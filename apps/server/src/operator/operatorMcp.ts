import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { operatorToolLevel, type OperatorJournalEntry } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { KbToolEntry } from '../kb/kbMcp.js'
import type { ReleaseBridge } from '../kb/releaseMcp.js'

type Reply = { content: Array<{ type: 'text'; text: string }>; isError?: boolean }
const reply = (data: unknown, isError = false): Reply => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], isError })

/** Values that look like credentials never reach the journal or a tool answer. */
const SECRET = /(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9-]{20,}|Bearer\s+[A-Za-z0-9._~+/-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g
export function redact<T>(value: T): T {
  return JSON.parse(JSON.stringify(value ?? null).replace(SECRET, '<hidden>')) as T
}

interface PendingConfirmation { userId: string; conversationId: string | null; tool: string; argsHash: string; expires: number }
const CONFIRMATION_TTL_MS = 10 * 60_000

/**
 * One-time confirmations of `confirm` level tools. A code is bound to the user, the conversation, the
 * tool and its exact arguments, so a model cannot reuse an agreement for another action.
 */
export class OperatorConfirmations {
  private readonly pending = new Map<string, PendingConfirmation>()
  constructor(private readonly now: () => number = Date.now) {}
  private hash(args: Record<string, unknown>) {
    const sorted = Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'confirmationCode').sort(([a], [b]) => a.localeCompare(b)))
    return createHash('sha256').update(JSON.stringify(sorted)).digest('hex')
  }
  issue(userId: string, conversationId: string | null, tool: string, args: Record<string, unknown>): string {
    for (const [code, item] of this.pending) if (item.expires <= this.now()) this.pending.delete(code)
    const code = randomBytes(4).toString('hex')
    this.pending.set(code, { userId, conversationId, tool, argsHash: this.hash(args), expires: this.now() + CONFIRMATION_TTL_MS })
    return code
  }
  redeem(code: string, userId: string, conversationId: string | null, tool: string, args: Record<string, unknown>): boolean {
    const item = this.pending.get(code)
    this.pending.delete(code)
    return Boolean(item && item.expires > this.now() && item.userId === userId && item.conversationId === conversationId
      && item.tool === tool && item.argsHash === this.hash(args))
  }
}

export interface OperatorGuard {
  /** Null to proceed, or the answer that stops the call (confirmation required, forbidden). */
  before(tool: string, args: Record<string, unknown>, summary: string): Promise<Reply | null>
  after(tool: string, args: Record<string, unknown>, result: Reply): Promise<void>
}

export interface OperatorDeps {
  db: VoiceChatDb
  confirmations: OperatorConfirmations
  /** Core health, as `/api/health` answers it. */
  health: () => Promise<unknown>
  /** Applications with pinned and running releases, as `/api/system/applications` answers it. */
  applications: () => Promise<unknown>
  /** Owner repositories by application id, from Core pins. */
  repositories?: () => Record<string, { repository: string; commit?: string }>
  releaseBridge?: ReleaseBridge
  /** Read access to one `owner/name` repository for comparing branches. */
  github?: { readToken(repository: string): Promise<{ token: string }> }
  storage?: {
    createSpace(userId: string, request: { kind: 'personal'; title: string }): Promise<unknown>
    writeFile(userId: string, spaceId: string, path: string, bytes: Uint8Array, options?: { mimeType?: string }): Promise<unknown>
    readFile(userId: string, spaceId: string, path: string): Promise<{ bytes: Uint8Array }>
    deleteSpace(userId: string, spaceId: string): Promise<unknown>
  }
  fetch?: typeof fetch
  now?: () => number
}

/** Operator tools are offered only in an operator conversation of an active admin who owns the project. */
export async function operatorContext(db: VoiceChatDb, entry: KbToolEntry | null | undefined): Promise<{ userId: string; projectId: string; conversationId: string | null } | null> {
  if (!entry?.projectId || entry.coreReadOnly || !entry.conversationId) return null
  const conversation = await db.chat.getConversation(entry.userId, entry.conversationId)
  if (conversation?.assistantMode !== 'operator') return null
  const user = await db.identity.getUser(entry.userId)
  if (!user || user.blocked || user.mustChangePassword || user.role !== 'admin') return null
  if (!await db.projects.isProjectOwner(entry.userId, entry.projectId)) return null
  return { userId: entry.userId, projectId: entry.projectId, conversationId: entry.conversationId }
}

export function operatorGuard(deps: OperatorDeps, actor: { userId: string; projectId: string; conversationId: string | null }): OperatorGuard {
  const now = deps.now ?? Date.now
  const record = async (tool: string, args: Record<string, unknown>, outcome: OperatorJournalEntry['outcome'], result: string) => {
    const level = operatorToolLevel(tool)
    if (!level || level === 'read') return
    const { confirmationCode: _code, ...safeArgs } = args
    await deps.db.settings.addOperatorJournal(redact({
      id: randomUUID(), userId: actor.userId, projectId: actor.projectId, conversationId: actor.conversationId,
      tool, level, args: safeArgs, outcome, result: result.slice(0, 500), createdAt: now()
    })).catch(() => undefined)
  }
  return {
    async before(tool, args, summary) {
      if (operatorToolLevel(tool) !== 'confirm') return null
      const code = typeof args.confirmationCode === 'string' ? args.confirmationCode : ''
      if (code && deps.confirmations.redeem(code, actor.userId, actor.conversationId, tool, args)) return null
      const issued = deps.confirmations.issue(actor.userId, actor.conversationId, tool, args)
      await record(tool, args, 'confirmation_required', summary)
      return reply({
        confirmation_required: true, summary, confirmationCode: issued, expiresInMinutes: CONFIRMATION_TTL_MS / 60_000,
        instruction: 'Опиши пользователю действие и дождись явного «да» в беседе; затем повтори вызов с теми же аргументами и confirmationCode.'
      })
    },
    async after(tool, args, result) {
      const text = result.content.map(item => item.text).join('\n')
      await record(tool, args, result.isError ? 'error' : 'ok', text)
    }
  }
}

const SKIP_COMMIT = /^(Merge pull request|Merge branch|docs\(kb\)|docs: обновить индекс БЗ|Pin release train)/

export function registerOperatorTools(server: McpServer, deps: OperatorDeps, actor: { userId: string; projectId: string; conversationId: string | null }) {
  const guard = operatorGuard(deps, actor)
  const fetchImpl = deps.fetch ?? fetch
  const guarded = (tool: string, summary: (args: Record<string, unknown>) => string, handler: (args: Record<string, unknown>) => Promise<Reply>) =>
    async (args: Record<string, unknown>) => {
      const stop = await guard.before(tool, args, summary(args))
      if (stop) return stop
      let result: Reply
      try { result = redact(await handler(args)) } catch (error) { result = reply({ error: 'operator_tool_failed', detail: error instanceof Error ? error.message : String(error) }, true) }
      await guard.after(tool, args, result)
      return result
    }

  server.registerTool('prod_status', {
    description: 'Оператор: состояние этого развёртывания — версия, коммит и время установки Core, режим только чтения, версии приложений (закреплённые и запущенные) с датами обновления.',
    inputSchema: {}
  }, guarded('prod_status', () => 'prod status', async () => reply({ health: await deps.health(), applications: await deps.applications() })))

  server.registerTool('release_list', {
    description: 'Оператор: последние выпуски проекта в Release Center — версия, ветка, статус, коммит, время. Без журналов.',
    inputSchema: { limit: z.number().int().min(1).max(50).optional() }
  }, guarded('release_list', () => 'release list', async (args) => {
    const releases = await deps.db.releases.listProjectReleases(actor.userId, actor.projectId, typeof args.limit === 'number' ? args.limit : 10)
    return reply(releases.map(release => ({ id: release.id, version: release.version, branch: release.branch, status: release.status,
      sha: release.sha, agentId: release.agentId ?? null, createdAt: release.createdAt })))
  }))

  server.registerTool('release_preflight', {
    description: 'Оператор: готовность Release Center к подготовке выпуска на выбранной машине сборки (машина в сети, ветки, блокировки).',
    inputSchema: { agentId: z.string().min(1).max(128).regex(/^[\w-]+$/).optional() }
  }, guarded('release_preflight', () => 'release preflight', async (args) => {
    if (!deps.releaseBridge) return reply({ error: 'kanban_unavailable' }, true)
    return reply(await deps.releaseBridge.preflight(actor, typeof args.agentId === 'string' ? args.agentId : undefined))
  }))

  server.registerTool('repo_changes', {
    description: 'Оператор: что сделано в dev и ещё не выпущено. Для Core — коммиты от ветки выпуска, работающей на проде, до dev; для приложений — от закреплённого коммита до dev их репозитория.',
    inputSchema: { applications: z.array(z.string().max(40)).max(12).optional() }
  }, guarded('repo_changes', () => 'repo changes', async (args) => {
    if (!deps.github) return reply({ error: 'github_unavailable' }, true)
    const health = await deps.health() as { version?: string | null }
    const targets: Array<{ id: string; repository: string; base: string }> = []
    if (health.version) targets.push({ id: 'core', repository: 'sislex/voiceAIChat', base: 'release/' + health.version })
    for (const [id, pin] of Object.entries(deps.repositories?.() ?? {})) if (pin.commit) targets.push({ id, repository: pin.repository, base: pin.commit })
    const wanted = Array.isArray(args.applications) && args.applications.length ? new Set(args.applications as string[]) : null
    const results = await Promise.all(targets.filter(target => !wanted || wanted.has(target.id)).map(async target => {
      try {
        const { token } = await deps.github!.readToken(target.repository)
        const response = await fetchImpl(`https://api.github.com/repos/${target.repository}/compare/${encodeURIComponent(target.base)}...dev`, {
          headers: { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json', 'user-agent': 'sislexa-operator' }, signal: AbortSignal.timeout(15_000)
        })
        if (!response.ok) return { id: target.id, repository: target.repository, error: 'github_' + response.status }
        const body = await response.json() as { ahead_by?: number; commits?: Array<{ sha: string; commit: { message: string; author?: { name?: string; date?: string } } }> }
        const commits = (body.commits ?? []).map(item => ({ sha: item.sha.slice(0, 9), subject: item.commit.message.split('\n')[0], author: item.commit.author?.name, date: item.commit.author?.date }))
          .filter(item => !SKIP_COMMIT.test(item.subject))
        return { id: target.id, repository: target.repository, base: target.base, aheadBy: body.ahead_by ?? 0, commits: commits.slice(-15) }
      } catch (error) {
        return { id: target.id, repository: target.repository, error: error instanceof Error ? error.message : 'unknown' }
      }
    }))
    return reply(results)
  }))

  server.registerTool('prod_smoke', {
    description: 'Оператор: проверка после выкладки — health Core и запись, чтение и удаление файла в хранилище от имени пользователя во временном пространстве.',
    inputSchema: {}
  }, guarded('prod_smoke', () => 'smoke check', async () => {
    const checks: Record<string, unknown> = {}
    const health = await deps.health() as { ok?: boolean; version?: string | null; readOnly?: boolean }
    checks.health = { ok: health.ok === true && !health.readOnly, version: health.version ?? null, readOnly: health.readOnly ?? false }
    if (!deps.storage) checks.storage = { ok: null, reason: 'storage_disabled' }
    else {
      let spaceId: string | undefined
      try {
        const created = await deps.storage.createSpace(actor.userId, { kind: 'personal', title: 'operator-smoke-' + (deps.now ?? Date.now)() }) as { id?: string; space?: { id?: string } }
        spaceId = created.id ?? created.space?.id
        if (!spaceId) throw new Error('space_id_missing')
        const payload = new TextEncoder().encode('{ "smoke": "проверка" }\n')
        await deps.storage.writeFile(actor.userId, spaceId, 'smoke.json', payload, { mimeType: 'application/json' })
        const read = await deps.storage.readFile(actor.userId, spaceId, 'smoke.json')
        checks.storage = { ok: Buffer.from(read.bytes).equals(Buffer.from(payload)) }
      } catch (error) {
        checks.storage = { ok: false, error: error instanceof Error ? error.message : String(error) }
      } finally {
        if (spaceId) await deps.storage.deleteSpace(actor.userId, spaceId).catch(() => undefined)
      }
    }
    const ok = Object.values(checks).every(check => (check as { ok?: boolean | null }).ok !== false)
    return reply({ ok, checks }, !ok)
  }))

  server.registerTool('operator_journal', {
    description: 'Оператор: последние действия режима «Оператор» в проекте — кто, какой инструмент, аргументы без секретов, результат.',
    inputSchema: { limit: z.number().int().min(1).max(100).optional() }
  }, guarded('operator_journal', () => 'journal', async (args) =>
    reply(await deps.db.settings.listOperatorJournal(actor.projectId, typeof args.limit === 'number' ? args.limit : 20))))

  return guard
}

/** Instructions of the operator mode; appended to the prompt of an operator conversation. */
export const OPERATOR_INSTRUCTIONS = [
  'Режим «Оператор». Ты ведёшь выпуск и эксплуатацию Sislexa от имени владельца: состояние прода, выпуски, карточки, проверки после выкладки.',
  'Начинай с фактов: prod_status, release_list, repo_changes. Не угадывай версии и причины — проверь инструментом и назови источник.',
  'Сначала причина, потом повтор: при падении прочитай статус и журнал, устрани причину и только потом повторяй. Если разработка прошла, а упал мерж — перезапускай мерж на готовой работе, а не разработку.',
  'Подтверждённый дефект или улучшение — сразу карточка в «Готово к разработке» с автопилотом (mcp__kanban__*); владельцу сообщай после.',
  'Действия уровня confirm (подготовка и выкладка выпуска, деплой) инструмент вернёт с confirmation_required: перескажи действие пользователю простыми словами, дождись явного «да» в этой беседе и повтори вызов с confirmationCode. Согласие на одно действие не переносится на другое.',
  'После выкладки проверь результат: prod_status (новая версия), prod_smoke, при необходимости браузер. Сообщай итог: что сделано, что проверено, что не проверено.',
  'Никогда не выводи токены, ключи, пароли и строки подключения, даже если они попались в выводе инструмента.',
  'Пиши коротко и по-русски: что сделано, что дальше, что требует решения владельца.'
].join('\n')
