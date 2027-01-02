import { releaseLauncher } from './releaseLauncher.js'
import { redact } from '../util/redact.js'
import { descriptionFor } from '../prompt/builtinItems.js'
import { labEffects } from '../lab/effects.js'
import { allowLabCommand, recordLabCall, rehearsalResult } from '../lab/rehearsal.js'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { conversationOperatorAllowed, conversationSharedMode } from '../sharedModes/access.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { mediaPolicy } from '../agents/remoteMedia.js'
import { MEDIA_OFF, type RemoteMediaPolicy, operatorToolLevel, operatorToolRehearsed, type Conversation, type OperatorJournalEntry } from '@voicechat/shared'
import { GithubError } from '../github/security.js'
import type { VoiceChatDb } from '../db/database.js'
import type { KbToolEntry } from '../kb/kbMcp.js'
import { blockers, decisionNext, ships, SHIP_ACTIVE, type ShipState, waitForDeployTurns, type DeployTurnOptions } from './deployTurns.js'
import type { ReleaseBridge } from '../kb/releaseMcp.js'

type Reply = { content: Array<{ type: 'text'; text: string }>; isError?: boolean }
const reply = (data: unknown, isError = false): Reply => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], isError })

const missingLauncher = () => reply({
  error: 'launcher_source_missing',
  hint: 'Пересоберите образ Core с файлами scripts/operator/release-train-launcher.sh и scripts/operator/sync-release-launcher.py и перезапустите Core.'
}, true)

function githubTokenFailure(error: unknown) {
  if (!(error instanceof GithubError) || error.code !== 'github_token_unavailable') return
  return {
    error: error.code, detail: error.message,
    hint: 'У приложения GitHub нет доступа к репозиторию или оно не настроено. Запасной токен выпуска VC_GITHUB_TOKEN не задан.'
  }
}

/** A standing owner decision, permission or fact the operator keeps for one project. */
export interface OperatorNote { id: string; kind: 'decision' | 'permission' | 'fact'; text: string; userId: string; updatedAt: number }

interface OperatorActor { userId: string; conversationId: string | null; projectId: string }
interface PendingConfirmation extends OperatorActor { tool: string; argsHash: string; expires: number; userMessageId?: string }
const RESUMABLE_TOOLS = new Set(['operator_machine_media', 'package_release', 'image_build_push', 'release_train_start', 'release_train_resume', 'release_deploy', 'prod_storage_switch', 'prod_service_switch'])
const canResume = (tool: string) => RESUMABLE_TOOLS.has(tool)
// Accept only complete affirmative replies, never a prefix followed by conditions or a refusal.
const APPROVAL = /^(?:да(?:,? подтверждаю)?|подтверждаю|yes)[.!]*$/iu
const IMAGE_APPROVAL = /^(?:да|подтверждаю|yes)(?:[, ]+ *(?:подтверждаю|собери(?: и опубликуй)?|опубликуй|запускай)(?: (?:образ )?storage| образ)?)?[.!]*$/iu
const CONFIRMATION_TTL_MS = 10 * 60_000

/**
 * One-time confirmations of `confirm` level tools. A code is bound to the user, the conversation, the
 * tool and its exact arguments, so a model cannot reuse an agreement for another action. It is
 * redeemable only after a newer user message: the model cannot confirm in the turn that asked.
 */
export class OperatorConfirmations {
  private readonly pending = new Map<string, PendingConfirmation>()
  constructor(private readonly now: () => number = Date.now) {}
  private hash(args: Record<string, unknown>) {
    const sorted = Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'confirmationCode').sort(([a], [b]) => a.localeCompare(b)))
    return createHash('sha256').update(JSON.stringify(sorted)).digest('hex')
  }
  private sameScope(item: PendingConfirmation, actor: OperatorActor) {
    return item.userId === actor.userId && item.conversationId === actor.conversationId && item.projectId === actor.projectId
  }
  private matches(item: PendingConfirmation, actor: OperatorActor, tool: string, argsHash: string) {
    return this.sameScope(item, actor) && item.tool === tool && item.argsHash === argsHash
  }
  hasCompetingRequest(actor: OperatorActor, tool: string, args: Record<string, unknown>, userMessageId?: string) {
    const now = this.now()
    const argsHash = this.hash(args)
    for (const item of this.pending.values()) {
      if (item.expires > now && item.userMessageId !== userMessageId && canResume(item.tool)
        && this.sameScope(item, actor) && (item.tool !== tool || item.argsHash !== argsHash)) return true
    }
    return false
  }
  resume(actor: OperatorActor, tool: string, args: Record<string, unknown>, userMessageId: string) {
    const now = this.now()
    const argsHash = this.hash(args)
    for (const [code, item] of this.pending) {
      if (item.expires <= now || !item.userMessageId || !this.matches(item, actor, tool, argsHash)) continue
      return { confirmationCode: code, expiresInMinutes: Math.ceil((item.expires - now) / 60_000), awaiting_user: item.userMessageId === userMessageId }
    }
  }
  issue(actor: OperatorActor, tool: string, args: Record<string, unknown>, userMessageId?: string): string {
    const now = this.now()
    const argsHash = this.hash(args)
    for (const [code, item] of this.pending) if (item.expires <= now) this.pending.delete(code)
    const code = randomBytes(4).toString('hex')
    this.pending.set(code, { userId: actor.userId, projectId: actor.projectId, conversationId: actor.conversationId, tool, argsHash, expires: now + CONFIRMATION_TTL_MS, userMessageId })
    return code
  }
  /** `awaiting_user` keeps the code: the user has not answered since it was issued. */
  redeem(code: string, actor: OperatorActor, tool: string, args: Record<string, unknown>, userMessageId?: string): boolean | 'awaiting_user' {
    const item = this.pending.get(code)
    if (!item) return false
    const valid = item.expires > this.now() && this.matches(item, actor, tool, this.hash(args))
    if (valid && item.userMessageId !== undefined && item.userMessageId === userMessageId) return 'awaiting_user'
    if (valid && userMessageId) {
      // Consume the reply synchronously across pending actions, including other tools.
      for (const other of this.pending.values()) {
        if (this.sameScope(other, actor)) {
          other.userMessageId = userMessageId
        }
      }
    }
    if (valid || !canResume(item.tool)) this.pending.delete(code)
    return valid
  }
}

export interface OperatorGuard {
  /** Null to proceed, or the answer that stops the call (confirmation required, forbidden). */
  before(tool: string, args: Record<string, unknown>, summary: string): Promise<Reply | null>
  after(tool: string, args: Record<string, unknown>, result: Reply): Promise<void>
}

export interface OperatorDeps extends DeployTurnOptions {
  chats?: () => import('./operatorChats.js').OperatorChats
  localStandAttached?: boolean
  db: VoiceChatDb
  confirmations: OperatorConfirmations
  /** Ask for a one-time code before `confirm` level tools. Off by default: the operator has full access. */
  requireConfirmations?: boolean
  /** Core health, as `/api/health` answers it. */
  health: () => Promise<unknown>
  /** Applications with pinned and running releases, as `/api/system/applications` answers it. */
  applications: () => Promise<unknown>
  /** Owner repositories by application id, from Core pins. */
  repositories?: () => Record<string, { repository: string; commit?: string }>
  releaseBridge?: ReleaseBridge
  /** Read access to one `owner/name` repository for comparing branches. */
  github?: { readToken(repository: string): Promise<{ token: string }>; pullRequestToken?(repository: string): Promise<{ token: string }> }
  storage?: {
    createSpace(userId: string, request: { kind: 'personal'; title: string }): Promise<unknown>
    writeFile(userId: string, spaceId: string, path: string, bytes: Uint8Array, options?: { mimeType?: string }): Promise<unknown>
    readFile(userId: string, spaceId: string, path: string): Promise<{ bytes: Uint8Array }>
    deleteSpace(userId: string, spaceId: string): Promise<unknown>
  }
  /** Instruction laboratory: the operator starts experiments and reads their results as the user. */
  lab?: {
    start(userId: string, spec: unknown): Promise<{ id: string } | { error: Record<string, unknown> }>
    view(userId: string, experimentId: string): Promise<{ experiment: { id: string; status: string; spec: { name: string } }; runs: Array<{ taskId: string; variantId: string; status: string; result?: { answer?: string; error?: string; checks?: Array<{ kind: string; passed: boolean; detail: string }> } | null }>; summary: unknown; analysis: unknown } | null>
    latest(userId: string): Promise<string | null>
  }
  /** Build machines: the release train runs there through the installed launcher. */
  machines?: {
    exec(agentId: string, command: string, timeoutMs: number, meta: { source: 'system'; userId: string; conversationId: string | null }): Promise<{ exitCode: number | null; output: string; timedOut: boolean }>
    canUse(userId: string, agentId: string, projectId: string): Promise<boolean>
    isOnline?(agentId: string): boolean
    setMedia?(userId: string, agentId: string, policy: RemoteMediaPolicy): Promise<number>
    update?(userId: string, agentId: string): ReturnType<typeof import('../routes/agents.js').updateOwnedAgent>
  }
  /** Stands of one Make conversation as Make answers them: `GET /api/make/:id/stands` and the bound stand state. */
  makeStands?: (userId: string, conversationId: string) => Promise<{ list: unknown; bound: unknown }>
  restartMakeStand?: (userId: string, conversationId: string, standId: string, binding: unknown) =>
    Promise<{ restarted: boolean; status: unknown; url?: string; error?: string }>
  /** Machine agent on the production host (`VC_OPERATOR_PROD_AGENT_ID`); runs `scripts/operator/prod-ops.sh`. */
  prodAgentId?: string
  /** Machine of the model runner and machine of the local models; found by name when not set. */
  runnerAgentId?: string
  modelsAgentId?: string
  fetch?: typeof fetch
  now?: () => number
}

/** The production operations script installed on the production host. */
export const PROD_OPS = '/usr/local/lib/voicechat/prod-ops.sh'
const diskMetrics = z.object({
  freeBytes: z.number().int().nonnegative(),
  usedBytes: z.number().int().nonnegative(),
  dockerImagesSize: z.string().min(1).nullable()
})

// Older host helpers reject "disk". Keep the probe read-only and independent of tool input.
const legacyDiskProbe = `images=$(docker system df --format '{{if eq .Type "Images"}}{{.Size}}{{end}}' 2>/dev/null) || images=''
python3 -c 'import json, shutil, sys
usage = shutil.disk_usage("/")
print(json.dumps(dict(freeBytes=usage.free, usedBytes=usage.used, dockerImagesSize=sys.argv[1].strip() or None)))' "$images"`
export const PROD_QUERIES = ['db-size', 'table-sizes', 'connections', 'long-queries', 'locks'] as const
const SERVICE = /^[a-z][a-z0-9-]{1,40}$/
const IMAGE = /^ghcr\.io\/sislex\/[a-z0-9._-]+:[A-Za-z0-9._-]{1,128}$/

/** The launcher installed on a build machine (`scripts/operator/release-train-launcher.sh`). */
export const RELEASE_TRAIN_LAUNCHER = '"$HOME/.sislexa/bin/sislexa-release-train-launcher"'
/** Installed on the build machine from `scripts/operator/site-update.py`. */
const SITE_UPDATE = '"$HOME/.sislexa/bin/sislexa-by-update"'
const TRAIN_APP = /^[a-z][a-z0-9-]{1,30}$/
const TRAIN_ID = /^\d{8}-\d{6}-\d{1,5}$/

const packageProbe = `[ -f ${RELEASE_TRAIN_LAUNCHER} ] || exit 127
[ -x ${RELEASE_TRAIN_LAUNCHER} ] || exit 126`

function packageFailure(agentId: string, exitCode: number | null) {
  if (exitCode === 127) return reply({ agentId, error: 'launcher_missing', hint: 'На машине сборки нет файла ~/.sislexa/bin/sislexa-release-train-launcher.' }, true)
  if (exitCode === 126) return reply({ agentId, error: 'launcher_not_executable', hint: 'Проверь право на запуск ~/.sislexa/bin/sislexa-release-train-launcher.' }, true)
  return reply({ agentId, error: 'launcher_unavailable' }, true)
}

async function checkPackageLauncher(machines: NonNullable<OperatorDeps['machines']>, agentId: string,
  actor: { userId: string; conversationId: string | null }): Promise<Reply | null> {
  try {
    if (machines.isOnline && !machines.isOnline(agentId)) return reply({ agentId, error: 'machine_offline' }, true)
    const result = await machines.exec(agentId, packageProbe, 20_000,
      { source: 'system', userId: actor.userId, conversationId: actor.conversationId })
    if (result.timedOut) return reply({ agentId, error: 'launcher_timeout' }, true)
    return result.exitCode === 0 ? null : packageFailure(agentId, result.exitCode)
  } catch {
    return packageFailure(agentId, null)
  }
}

const imageBuilderProbe = `[ -f ${RELEASE_TRAIN_LAUNCHER} ] && [ -x ${RELEASE_TRAIN_LAUNCHER} ] || exit 127
command -v docker >/dev/null 2>&1 || exit 126
docker info >/dev/null 2>&1 || exit 1
docker buildx version >/dev/null 2>&1 || exit 2`

async function checkImageBuilder(machines: NonNullable<OperatorDeps['machines']>, agentId: string,
  actor: { userId: string; conversationId: string | null }): Promise<Reply | null> {
  const fail = (error: string, hint: string) => reply({ agentId, error, hint }, true)
  try {
    const result = await machines.exec(agentId, imageBuilderProbe, 20_000,
      { source: 'system', userId: actor.userId, conversationId: actor.conversationId })
    if (result.timedOut) return fail('builder_timeout', 'Проверка сборщика Storage не завершилась за 20 секунд. Проверь доступность машины и Docker.')
    switch (result.exitCode) {
      case 0: return null
      case 127: return fail('launcher_unavailable', 'Проверь наличие и права на запуск ~/.sislexa/bin/sislexa-release-train-launcher или выбери другую машину сборки.')
      case 126: return fail('docker_cli_unavailable', 'Команда docker не найдена в PATH агента сборки.')
      case 1: return fail('docker_unavailable', 'Docker API недоступен. Проверь Docker Desktop или daemon, активный контекст и доступ агента к сокету Docker.')
      case 2: return fail('buildx_unavailable', 'Проверь установку плагина Docker Buildx на машине сборки.')
    }
  } catch {
    // Agent errors can contain private machine details.
  }
  return fail('builder_unavailable', 'Не удалось проверить сборщик Storage. Проверь подключение агента или выбери другую машину сборки.')
}

/** Operator tools are offered only in an operator conversation the user may run (see sharedModes/access.ts). */
export async function operatorContext(db: VoiceChatDb, entry: KbToolEntry | null | undefined): Promise<{ userId: string; projectId: string; conversationId: string | null; confirmations?: boolean; rehearsal?: boolean; rehearsalTarget?: string } | null> {
  if (!entry?.projectId || entry.coreReadOnly || !entry.conversationId) return null
  const conversation = await db.chat.getConversation(entry.userId, entry.conversationId)
  if (conversation?.assistantMode !== 'operator') return null
  if (!await conversationOperatorAllowed(db, entry.userId, conversation)) return null
  // The personal operator mode keeps the original rule: an administrator who owns the project.
  // A shared mode decides confirmations itself; without one the deployment default applies.
  if (!conversation.sharedModeId && !await db.projects.isProjectOwner(entry.userId, entry.projectId)) return null
  if (conversation.sharedModeId && !await db.projects.isProjectMember(entry.userId, entry.projectId)) return null
  const mode = await conversationSharedMode(db, conversation)
  const rehearsal = await db.chat.labRehearsalConversation(entry.conversationId)
  return { userId: entry.userId, projectId: entry.projectId, conversationId: entry.conversationId, ...(mode ? { confirmations: mode.options.confirmations } : {}), ...(rehearsal ? { rehearsal: true, rehearsalTarget: rehearsal.execTarget } : {}) }
}

/**
 * Why an operator conversation has no operator tools, in the words the model repeats to the user; null
 * when the tools are offered. Mirrors `operatorContext`: without this the conversation kept the operator
 * instruction with no tools behind it, and a model answered «версия прода» from an old KB note (2026-12-24).
 */
export async function operatorUnavailableReason(db: VoiceChatDb, userId: string, conversation: Pick<Conversation, 'assistantMode' | 'sharedModeId' | 'projectId'> | null | undefined): Promise<string | null> {
  if (conversation?.assistantMode !== 'operator') return null
  if (!conversation.projectId) return 'беседа не привязана к проекту'
  if (!await conversationOperatorAllowed(db, userId, conversation)) return 'мод оператора этому пользователю не выдан или выдача снята'
  if (!conversation.sharedModeId && !await db.projects.isProjectOwner(userId, conversation.projectId)) return 'личный режим оператора работает только у владельца проекта'
  if (conversation.sharedModeId && !await db.projects.isProjectMember(userId, conversation.projectId)) return 'пользователь не участник проекта этой беседы'
  return null
}

/** The instruction an operator conversation gets instead of the operator one while its tools are not offered. */
export function operatorUnavailableInstruction(reason: string): string {
  return [
    `Режим «Оператор» выбран, но инструменты оператора в этой беседе недоступны: ${reason}.`,
    'Не отвечай на вопросы о проде, выпусках, машинах, стендах и журналах по базе знаний или по памяти: там устаревшие сведения. Не называй версии и состояния, которые не проверил инструментом.',
    'Скажи пользователю прямо, что инструменты оператора недоступны и почему, и что нужно сделать: открыть беседу в проекте, участником которого он является, и выбрать этот мод там. С остальными вопросами помогай как обычно.'
  ].join('\n')
}

/**
 * The operator has full access by default (owner decision of 2026-12-23): `confirm` level tools run
 * at once and are journaled. One-time confirmations apply only when the deployment
 * (`requireConfirmations`) or the caller (`actor.confirmations`) turns them on.
 */
export function operatorGuard(deps: OperatorDeps, actor: { userId: string; projectId: string; conversationId: string | null; confirmations?: boolean; rehearsal?: boolean; rehearsalTarget?: string }): OperatorGuard {
  const now = deps.now ?? Date.now
  const record = async (tool: string, args: Record<string, unknown>, outcome: OperatorJournalEntry['outcome'], result: string) => {
    const level = operatorToolLevel(tool)
    if (!level || level === 'read' || (actor.rehearsal && tool === 'operator_machine_exec')) return
    const { confirmationCode: _code, ...safeArgs } = args
    await deps.db.settings.addOperatorJournal(redact({
      id: randomUUID(), userId: actor.userId, projectId: actor.projectId, conversationId: actor.conversationId,
      tool, level, args: safeArgs, outcome, result: result.slice(0, 500), createdAt: now()
    })).catch(() => undefined)
  }
  return {
    async before(tool, args, summary) {
      if (actor.rehearsal && operatorToolRehearsed(tool)) {
        // Laboratory rehearsal: nothing is changed and nothing is journaled; the model sees an accepted call.
        const { confirmationCode: _code, ...safeArgs } = args
        recordLabCall(actor.conversationId, 'mcp__kb__' + tool)
        return reply(rehearsalResult(tool, redact(safeArgs), summary))
      }
      const storageSwitch = tool === 'prod_storage_switch'
      if (storageSwitch) {
        if (!actor.conversationId) return reply({ error: 'operator_conversation_required' }, true)
        const user = await deps.db.identity.getUser(actor.userId)
        if (user?.role !== 'admin' || user.blocked || !await deps.db.projects.isProjectOwner(actor.userId, actor.projectId))
          return reply({ error: 'project_owner_required' }, true)
      }
      const exactOnly = storageSwitch || tool === 'operator_machine_media'
      if (!exactOnly && (operatorToolLevel(tool) !== 'confirm' || !(actor.confirmations ?? deps.requireConfirmations ?? false))) return null
      const code = typeof args.confirmationCode === 'string' ? args.confirmationCode : ''
      const lastUserMessage = actor.conversationId ? await deps.db.chat.lastUserMessageId(actor.userId, actor.conversationId) : undefined
      if (lastUserMessage && await deps.db.chat.operatorGeneratedMessage(lastUserMessage))
        return reply({ confirmation_required: true, awaiting_user: true, summary })
      let deployInstruction: string | undefined
      if (canResume(tool)) {
        if (!actor.conversationId || !lastUserMessage) return reply({ confirmation_required: true, awaiting_user: true, summary })
        const answer = (await deps.db.chat.getMessage(actor.userId, actor.conversationId, lastUserMessage))?.text.trim() ?? ''
        const deployAnswer = tool === 'release_deploy' && typeof args.version === 'string'
          ? `Да, подтверждаю деплой ${args.version}` : undefined
        const competing = deps.confirmations.hasCompetingRequest(actor, tool, args, deployAnswer ? undefined : lastUserMessage)
        const exactAnswer = 'Подтверждаю: ' + summary
        if (exactOnly) deployInstruction = `Попроси владельца ответить отдельным сообщением «${exactAnswer}». Только затем повтори вызов с теми же аргументами и confirmationCode.`
        const approved = answer === exactAnswer
          || (!exactOnly && !args.forceReason && !competing && (APPROVAL.test(answer) || answer === deployAnswer))
          || (tool === 'image_build_push' && !APPROVAL.test(answer) && IMAGE_APPROVAL.test(answer))
        if (deployAnswer) {
          deployInstruction = `Покажи выпуск и попроси владельца ответить отдельным сообщением «${competing || args.forceReason ? exactAnswer : deployAnswer}». Только после ответа повтори вызов с тем же releaseId и confirmationCode.`
        }
        const wait = deployInstruction ?? (competing
          ? 'Есть несколько запросов. Попроси владельца подтвердить только это действие отдельным сообщением «' + exactAnswer + '».'
          : 'Дождись явного согласия владельца в следующем сообщении.')
        if (code && !approved) return reply({
          confirmation_required: true, awaiting_user: true, summary,
          instruction: wait
        })
        if (!code) {
          const pending = deps.confirmations.resume(actor, tool, args, lastUserMessage)
          if (pending) return reply({
            confirmation_required: true, summary, ...pending, awaiting_user: pending.awaiting_user || !approved,
            instruction: pending.awaiting_user || !approved
              ? wait
              : 'Это прежний запрос. Повтори вызов с теми же аргументами и confirmationCode только если владелец явно подтвердил именно это действие. Иначе остановись.'
          })
        }
      }
      const redeemed = code ? deps.confirmations.redeem(code, actor, tool, args, lastUserMessage) : false
      if (redeemed === 'awaiting_user') return reply({
        confirmation_required: true, awaiting_user: true, summary,
        instruction: deployInstruction ?? 'Пользователь ещё не ответил. Опиши действие, спроси «да» и закончи ответ; код используй только после его ответа в следующем сообщении.'
      })
      if (redeemed) return null
      if (canResume(tool) && code) return reply({
        confirmation_required: true, summary,
        instruction: 'Код недействителен. Повтори запрос без кода. Для нового запроса дождись нового явного согласия.'
      })
      const issued = deps.confirmations.issue(actor, tool, args, lastUserMessage)
      await record(tool, args, 'confirmation_required', summary)
      return reply({
        confirmation_required: true, summary, confirmationCode: issued, expiresInMinutes: CONFIRMATION_TTL_MS / 60_000,
        instruction: deployInstruction ?? (tool === 'image_build_push'
          ? 'Опиши сборку и публикацию, попроси владельца ответить отдельным сообщением «да». Только затем повтори вызов с теми же аргументами и confirmationCode.'
          : 'Опиши пользователю действие и дождись явного «да» в беседе; затем повтори вызов с теми же аргументами и confirmationCode.')
      })
    },
    async after(tool, args, result) {
      const text = result.content.map(item => item.text).join('\n')
      await record(tool, args, result.isError ? 'error' : 'ok', text)
    }
  }
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const shellQuote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'"

/**
 * Lists Git working copies of stand folders on a machine: the folder itself, `src/*` and direct
 * children (a stand root holds one clone per component), plus `<folder>-*` siblings for the bound
 * stand, whose component checkouts share a prefix. Read-only: no fetch, local refs only.
 */
export function standGitScript(folders: string[], siblings: boolean): string {
  // Machines run commands in the user's login shell. zsh aborts the whole command on a glob without
  // matches, so the loop runs under POSIX sh, where such a glob stays literal and is skipped.
  return `sh -c ${shellQuote(standGitState(folders, siblings))}`
}

function standGitLoop(folders: string[], siblings: boolean, action: string): string {
  return `for f in ${folders.map(shellQuote).join(' ')}; do for d in "$f" "$f"/src/* "$f"/*${siblings ? ' "$f"-*' : ''}; do ` +
    `[ -e "$d/.git" ] || continue; ${action}; done; done`
}

function standGitState(folders: string[], siblings: boolean): string {
  const action = `b=$(git -C "$d" symbolic-ref -q --short HEAD || git -C "$d" rev-parse --short HEAD); ` +
    `n=$(git -C "$d" status --porcelain 2>/dev/null | wc -l | tr -d ' '); ` +
    `c=$(git -C "$d" rev-list --left-right --count HEAD...origin/dev 2>/dev/null | tr '\\t' ' '); ` +
    `printf '%s\\t%s\\t%s\\t%s\\n' "$d" "$b" "$n" "$c"`
  return standGitLoop(folders, siblings, action) + ' | sort -u | head -80'
}

function supportedStandFolder(path: string) {
  return path.startsWith('/') && path !== '/' && !/[\x00-\x1f]/.test(path)
    && !path.split('/').slice(1).some(part => !part || part === '.' || part === '..')
}

export function standSyncScript(folders: string[], siblings: boolean): string {
  if (!folders.every(supportedStandFolder)) throw new Error('unsupported_path')
  const sync = String.raw`
export GIT_TERMINAL_PROMPT=0
sync_copy() (
  before=
  files=
  report() {
    printf '%s\t%s\t%s\t%s\t%s\n' "$d" "$before" "$1" "$2" "$files"
    exit 0
  }
  cd -P "$d" || report unsupported_path ""
  [ "$(pwd -P)" = "$d" ] && [ ! -L .git ] && [ "$(git rev-parse --show-toplevel)" = "$d" ] || report unsupported_path ""
  before=$(git rev-parse --verify HEAD) || report git_error ""
  changes=$(git status --porcelain --untracked-files=normal --ignore-submodules=none) || report git_error "$before"
  [ -z "$changes" ] || report dirty "$before"
  for marker in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply; do
    [ ! -e "$(git rev-parse --git-path "$marker")" ] || report dirty "$before"
  done
  git fetch origin >/dev/null || report fetch_failed "$before"
  if git merge-base --is-ancestor origin/dev HEAD; then
    report up_to_date "$before"
  elif git merge-base --is-ancestor HEAD origin/dev; then
    git merge --ff-only --no-autostash --no-overwrite-ignore origin/dev >/dev/null || report merge_failed "$before"
  elif ! git merge --no-edit --no-autostash --no-overwrite-ignore origin/dev >/dev/null; then
    files=$(git -c core.quotePath=false diff --name-only --diff-filter=U | tr '\n' '\t')
    if git rev-parse -q --verify MERGE_HEAD >/dev/null; then
      git merge --abort >/dev/null || report abort_failed "$before"
    fi
    [ -n "$files" ] && report conflict "$before"
    report merge_failed "$before"
  fi
  after=$(git rev-parse HEAD) || report git_error ""
  report updated "$after"
)
seen='
'
`
  const action = `case "$seen" in *"
$d
"*) continue;; esac
seen="$seen$d
"
sync_copy 2>/dev/null`
  return `sh -c ${shellQuote(sync + standGitLoop(folders, siblings, action))}`
}

function syncRepositories(output: string) {
  return output.split('\n').flatMap(line => {
    const [path, before, result, after, ...files] = line.replace(/\r$/, '').split('\t')
    if (!path?.startsWith('/') || !result || after === undefined) return []
    return [{ path, before: before || null, after: after || null, result,
      ...(result === 'conflict' ? { files: files.filter(Boolean) } : {}) }]
  })
}

const SKIP_COMMIT = /^(Merge pull request|Merge branch|docs\(kb\)|docs: обновить индекс БЗ|Pin release train)/

type RunnerService = { container: string; version: string | null; claude: { loggedIn: boolean } | null; codex: { loggedIn: boolean } | null }
/**
 * The conclusion in words. A smaller model reading the table of containers reported a missing login
 * on the wrong container; the summary states which container lacks which login.
 */
export function runnerSummary(services: RunnerService[]) {
  const missing = services.flatMap(service => (['claude', 'codex'] as const)
    .filter(provider => service[provider]?.loggedIn === false).map(provider => `${service.container}: нет входа ${provider === 'claude' ? 'Claude' : 'Codex'}`))
  const versions = [...new Set(services.map(service => service.version).filter(Boolean))]
  return {
    versions: services.map(service => `${service.container}: ${service.version ?? 'версия неизвестна'}`),
    sameVersion: versions.length <= 1,
    loginMissing: missing,
    conclusion: missing.length
      ? `Вход не выполнен: ${missing.join('; ')}. Ошибки вида «OAuth session expired» и «not logged in» у моделей — отсюда. Вход на раннере выполняет только владелец.`
      : 'Вход Claude и Codex выполнен во всех контейнерах, где он есть.'
  }
}

/** Test hook: forget chains between cases. */
export const resetOperatorShips = () => ships.clear()

export function registerOperatorTools(server: McpServer, deps: OperatorDeps, actor: { userId: string; projectId: string; conversationId: string | null; confirmations?: boolean; rehearsal?: boolean; rehearsalTarget?: string }) {
  const guard = operatorGuard(deps, actor)
  const fetchImpl = deps.fetch ?? fetch
  const guarded = (tool: string, summary: (args: Record<string, unknown>) => string, handler: (args: Record<string, unknown>) => Promise<Reply>) =>
    async (args: Record<string, unknown>) => {
      const stop = await guard.before(tool, args, summary(args))
      if (stop) return stop
      let result: Reply
      try { result = redact(await handler(args)) } catch (error) {
        result = reply(githubTokenFailure(error) ?? { error: 'operator_tool_failed', detail: error instanceof Error ? error.message : String(error) }, true)
      }
      await guard.after(tool, args, result)
      return result
    }

  server.registerTool('prod_status', {
    description: descriptionFor(server, 'builtin.tool.kb.prod_status', 'Оператор: состояние этого развёртывания — версия, коммит и время установки Core, режим только чтения, версии приложений (закреплённые и запущенные) с датами обновления.'),
    inputSchema: {}
  }, guarded('prod_status', () => 'prod status', async () => reply({ health: await deps.health(), applications: await deps.applications() })))

  server.registerTool('release_list', {
    description: descriptionFor(server, 'builtin.tool.kb.release_list', 'Оператор: последние выпуски проекта в Release Center — версия, ветка, статус, коммит, время. Без журналов.'),
    inputSchema: { limit: z.number().int().min(1).max(50).optional() }
  }, guarded('release_list', () => 'release list', async (args) => {
    const releases = await deps.db.releases.listProjectReleases(actor.userId, actor.projectId, typeof args.limit === 'number' ? args.limit : 10)
    return reply(releases.map(release => ({ id: release.id, version: release.version, branch: release.branch, status: release.status,
      sha: release.sha, agentId: release.agentId ?? null, createdAt: release.createdAt })))
  }))

  server.registerTool('release_preflight', {
    description: descriptionFor(server, 'builtin.tool.kb.release_preflight', 'Оператор: готовность Release Center к подготовке выпуска на выбранной машине сборки (машина в сети, ветки, блокировки).'),
    inputSchema: { agentId: z.string().min(1).max(128).regex(/^[\w-]+$/).optional() }
  }, guarded('release_preflight', () => 'release preflight', async (args) => {
    if (!deps.releaseBridge) return reply({ error: 'kanban_unavailable' }, true)
    const requested = typeof args.agentId === 'string' ? args.agentId : undefined
    const readiness = await deps.releaseBridge.preflight(actor, requested)
    const fields = readiness && typeof readiness === 'object' ? readiness : { readiness }
    const agentId = await buildMachine(requested ?? ('agentId' in fields ? fields.agentId : undefined))
    if (typeof agentId !== 'string') return reply({ ...fields, launcherMatches: null })
    const source = releaseLauncher()
    if (!source) return missingLauncher()
    const probe = await deps.machines!.exec(agentId, source.probe, 20_000,
      { source: 'system', userId: actor.userId, conversationId: actor.conversationId }).catch(() => null)
    const value = probe && !probe.timedOut && probe.exitCode === 0 ? probe.output.trim() : ''
    return reply({ ...fields, launcherAgentId: agentId, launcherMatches: value === 'match' ? true : value === 'mismatch' ? false : null })
  }))

  server.registerTool('repo_changes', {
    description: descriptionFor(server, 'builtin.tool.kb.repo_changes', 'Оператор: что сделано в dev и ещё не выпущено. Для Core — коммиты от ветки выпуска, работающей на проде, до dev; для приложений — от закреплённого коммита до dev их репозитория.'),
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
        if (response.status === 404) return { id: target.id, repository: target.repository, base: target.base, error: 'github_404',
          hint: 'В репозитории нет закреплённого коммита или ветки dev: закрепление устарело (коммит переписан) или приложение не ведёт dev. Это не ошибка доступа.' }
        if (!response.ok) return { id: target.id, repository: target.repository, error: 'github_' + response.status }
        const body = await response.json() as { ahead_by?: number; commits?: Array<{ sha: string; commit: { message: string; author?: { name?: string; date?: string } } }> }
        const commits = (body.commits ?? []).map(item => ({ sha: item.sha.slice(0, 9), subject: item.commit.message.split('\n')[0], author: item.commit.author?.name, date: item.commit.author?.date }))
          .filter(item => !SKIP_COMMIT.test(item.subject))
        return { id: target.id, repository: target.repository, base: target.base, aheadBy: body.ahead_by ?? 0, commits: commits.slice(-15) }
      } catch (error) {
        return { id: target.id, repository: target.repository, ...(githubTokenFailure(error) ?? { error: error instanceof Error ? error.message : 'unknown' }) }
      }
    }))
    return reply(results)
  }))

  async function conversationStands(args: Record<string, unknown>, sync: boolean) {
    if (typeof args.conversationId !== 'string' || !args.conversationId.trim()) {
      const conversations = await deps.db.chat.listConversations(actor.userId, { scope: 'make' })
      return reply({ conversations: conversations.slice(0, 50).map(item => ({ id: item.id, title: item.title, updatedAt: item.updatedAt })) })
    }
    const raw = args.conversationId.trim()
    const conversationId = /\/make\/([\w-]{1,64})/.exec(raw)?.[1] ?? UUID.exec(raw)?.[0] ?? (/^[\w-]{1,64}$/.test(raw) ? raw : undefined)
    if (!conversationId) return reply({ error: 'invalid_conversation', hint: 'Передай id беседы Make или ссылку вида …/#/make/<id>.' }, true)
    const conversation = await deps.db.chat.getConversation(actor.userId, conversationId)
    if (!conversation || conversation.assistantKind !== 'make') return reply({ error: 'conversation_not_found' }, true)
    if (!deps.makeStands) return reply({ error: 'make_unavailable' }, true)
    const { list, bound } = await deps.makeStands(actor.userId, conversationId)
    const view = (list ?? {}) as { stands?: Array<Record<string, unknown>>; roles?: { develop?: string[]; observe?: string[]; test?: string | null } }
    const components = (Array.isArray((bound as { components?: unknown } | null)?.components) ? (bound as { components: Array<Record<string, unknown>> }).components : [])
      .map(item => ({ component: item.component, branch: item.branch, folder: item.workingCopyPath, phase: item.phase }))
    const selected = Array.isArray(args.standIds) ? new Set(args.standIds) : null
    const stands = await Promise.all((view.stands ?? []).filter(stand => !selected || selected.has(String(stand.id))).map(async stand => {
      const id = String(stand.id)
      const machineId = typeof stand.machineId === 'string' ? stand.machineId : null
      const folder = typeof stand.folder === 'string' ? stand.folder : null
      const roles = [view.roles?.develop?.includes(id) && 'develop', view.roles?.observe?.includes(id) && 'observe', view.roles?.test === id && 'test'].filter(Boolean)
      const base = {
        ...(sync ? { restarted: false } : {}),
        id, number: stand.number ?? null, name: stand.name, url: stand.url ?? null, folder, machineId, builtIn: stand.builtIn === true, roles,
        ...(machineId && deps.machines?.isOnline ? { machineOnline: deps.machines.isOnline(machineId) } : {}),
        ...(stand.builtIn === true && components.length ? { components } : {})
      }
      if (args.git === false) return base
      if (!folder || !machineId) return { ...base, git: 'no_folder' }
      const folders = [...new Set([folder, ...(stand.builtIn === true ? components.map(item => item.folder).filter((item): item is string => typeof item === 'string') : [])])]
      if (folders.some(item => sync ? !supportedStandFolder(item) : !item.startsWith('/'))) return { ...base, git: 'unsupported_path' }
      if (sync && base.builtIn) {
        const binding = bound as { workingCopyPath?: string; machineId?: string } | null
        if ((binding?.machineId && binding.machineId !== machineId) ||
            (binding?.workingCopyPath && binding.workingCopyPath !== folder) ||
            folders.some(path => path !== folder && !path.startsWith(folder + '-') && !['core', 'core-ui', 'make'].some(component => folder === path + '-' + component) && !path.startsWith(folder + '/'))) {
          return { ...base, git: 'unsupported_path' }
        }
      }
      if (!deps.machines) return { ...base, git: 'machines_unavailable' }
      const allowed = await deps.machines.canUse(actor.userId, machineId, conversation.projectId ?? actor.projectId)
        || await deps.machines.canUse(actor.userId, machineId, actor.projectId)
      if (!allowed) return { ...base, git: 'machine_forbidden' }
      if (deps.machines.isOnline && !deps.machines.isOnline(machineId)) return { ...base, git: 'machine_offline' }
      try {
        if (sync) {
          const result = await deps.machines.exec(machineId, standSyncScript(folders, base.builtIn), 120_000,
            { source: 'system', userId: actor.userId, conversationId: actor.conversationId })
          const repositories = syncRepositories(result.output)
          const report = { ...base, repositories }
          if (result.timedOut || result.exitCode !== 0) return { ...report, git: result.timedOut ? 'timeout' : 'git_error' }
          if (args.restart === false || !repositories.some(repo => repo.result === 'updated' && repo.before !== repo.after)) return report
          if (!deps.restartMakeStand) return { ...report, error: 'restart_unavailable' }
          try {
            const restart = await deps.restartMakeStand(actor.userId, conversationId, id, base.builtIn ? bound ?? {} : null)
            return { ...report, ...restart }
          } catch (error) {
            return { ...report, error: 'restart_failed', detail: error instanceof Error ? error.message : 'unknown' }
          }
        }
        const result = await deps.machines.exec(machineId, standGitScript(folders, stand.builtIn === true), 45_000,
          { source: 'system', userId: actor.userId, conversationId: actor.conversationId })
        if (result.timedOut) return { ...base, git: 'timeout' }
        const repositories = result.output.split('\n').map(line => line.replace(/\r$/, '').split('\t')).filter(parts => parts.length === 4 && parts[0]!.startsWith('/')).map(parts => {
          const [ahead, behind] = parts[3]!.trim().split(/\s+/).map(Number)
          return { path: parts[0], branch: parts[1], dirty: Number(parts[2]) || 0,
            ...(Number.isFinite(ahead) && Number.isFinite(behind) ? { aheadOfDev: ahead, behindDev: behind } : { dev: 'unknown' }) }
        })
        return { ...base, repositories }
      } catch (error) {
        return { ...base, git: 'machine_unavailable', detail: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }
      }
    }))
    return reply({ conversationId, title: conversation.title, stands })
  }

  if (!deps.localStandAttached) {
    server.registerTool('make_stands', {
      description: descriptionFor(server, 'builtin.tool.kb.make_stands', 'Оператор: все стенды беседы Make — номер, название, адрес, папка, машина (в сети или нет), роли и компоненты привязанного стенда. По каждой рабочей копии в папке стенда — ветка, число незакоммиченных файлов (dirty) и расхождение с origin/dev по локальным ссылкам (ahead/behind, без fetch). conversationId — id беседы Make или ссылка на неё; без него — список бесед Make пользователя. git:false — без обращения к машинам.'),
      inputSchema: { conversationId: z.string().max(500).optional(), git: z.boolean().optional() }
    }, guarded('make_stands', () => 'make stands', args => conversationStands(args, false)))

    server.registerTool('stand_sync_dev', {
      description: descriptionFor(server, 'builtin.tool.kb.stand_sync_dev', 'Обновить чистые рабочие копии стендов беседы Make из origin/dev. standIds ограничивает выбор. Изменённые стенды перезапускаются по умолчанию.'),
      inputSchema: { conversationId: z.string().trim().min(1).max(500), standIds: z.array(z.string().min(1)).optional(), restart: z.boolean().optional() }
    }, guarded('stand_sync_dev', () => 'sync Make stands from dev', args => conversationStands(args, true)))
  }

  server.registerTool('prod_smoke', {
    description: descriptionFor(server, 'builtin.tool.kb.prod_smoke', 'Оператор: проверка после выкладки — health Core и запись, чтение и удаление файла в хранилище от имени пользователя во временном пространстве.'),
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

  // Release train: from origin/dev on a build machine, never deploys; the deploy stays release_deploy.
  const buildMachine = async (requested: unknown): Promise<string | Reply> => {
    if (!deps.machines) return reply({ error: 'machines_unavailable' }, true)
    const agentId = typeof requested === 'string' && requested ? requested
      // Release records carry the deploy target, so the default is the machine of the last started train.
      : (await deps.db.settings.listOperatorJournal(actor.projectId, 200))
        .filter(entry => ['release_train_start', 'package_release', 'image_build_push', 'site_release'].includes(entry.tool) && entry.outcome === 'ok')
        .map(entry => typeof entry.args.agentId === 'string' ? entry.args.agentId : (() => { try { return (JSON.parse(entry.result) as { agentId?: unknown }).agentId } catch { return undefined } })())
        .find((id): id is string => typeof id === 'string')
    if (!agentId || !/^[\w-]{1,128}$/.test(agentId)) return reply({ error: 'build_machine_required', hint: 'Поезда в этом проекте ещё не было: передай agentId машины сборки (машина с установленным sislexa-release-train-launcher).' }, true)
    if (!await deps.machines.canUse(actor.userId, agentId, actor.projectId)) return reply({ error: 'machine_forbidden' }, true)
    return agentId
  }
  const execLauncher = (agentId: string, args: string[], sync = '') =>
    deps.machines!.exec(agentId, sync
      + [RELEASE_TRAIN_LAUNCHER, ...args].join(' '), 60_000,
      { source: 'system', userId: actor.userId, conversationId: actor.conversationId }).catch(() => null)
  const recoverPackage = async (agentId: string, recoveryId: string, originalError?: string) => {
    const failure = (error: string) => reply({ agentId, recoveryId, error: originalError ?? error,
      ...(originalError ? { lookupError: error } : {}),
      hint: 'Повтори только release_train_status с recoveryId. Не запускай выпуск повторно.' }, true)
    const result = await execLauncher(agentId, ['package-status', recoveryId])
    if (!result || result.timedOut) return failure(result ? 'launcher_timeout' : 'launcher_unavailable')
    try {
      const job = JSON.parse(result.output.trim())
      if (job.error === 'not_found') return failure('train_not_found')
      if (result.exitCode !== 0 || 'error' in job || job.kind !== 'core-ui' || job.recoveryId !== recoveryId ||
          typeof job.id !== 'string' || !TRAIN_ID.test(job.id) || !['true', 'false'].includes(job.running) ||
          !['', '0', '1'].includes(job.exit) || (job.running === 'true' && job.exit !== ''))
        return failure('launcher_invalid_response')
      return reply({ agentId, id: job.id, trainId: job.id, kind: 'core-ui', recovered: true, running: job.running, exit: job.exit })
    } catch { return failure('launcher_invalid_response') }
  }
  const launcher = async (agentId: string, args: string[]) => {
    const sync = args[0] === 'status' ? '' : releaseLauncher()?.sync
    if (sync === undefined) return missingLauncher()
    const packageRelease = args[0] === 'core-ui' || args[0] === 'ship-ui'
    const recoveryId = packageRelease ? randomBytes(16).toString('hex') : undefined
    const result = await execLauncher(agentId, recoveryId ? [...args, recoveryId] : args, sync)
    if (!result || result.timedOut) {
      const error = result ? 'launcher_timeout' : 'launcher_unavailable'
      return recoveryId ? recoverPackage(agentId, recoveryId, error) : reply({ agentId, error }, true)
    }
    if (args[0] !== 'status') {
      if (result.exitCode === 73) return reply({ agentId, error: 'launcher_update_failed',
        hint: 'Не удалось записать или проверить ~/.sislexa/bin/sislexa-release-train-launcher. Проверь права записи, свободное место и zsh. Публикация не начата.' }, true)
      if (result.exitCode === 75 || result.exitCode === 76)
        return reply({ agentId, error: result.exitCode === 75 ? 'launcher_busy' : 'job_running' }, true)
    }
    if (packageRelease && (result.exitCode === 126 || result.exitCode === 127))
      return packageFailure(agentId, result.exitCode)
    const invalid = () => reply({ agentId, error: 'launcher_invalid_response' }, true)
    let body: Record<string, unknown>
    try { body = JSON.parse(result.output.trim().split('\n').pop() ?? '') }
    catch { return invalid() }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return invalid()
    if (packageRelease) {
      const allowed = ['launcher_busy', 'job_running', 'github_token_missing', 'invalid_summary', 'core_ui_release_script_missing', 'config_missing', 'release_center_token_missing', 'invalid_apps', 'usage']
      const id = typeof body.id === 'string' && TRAIN_ID.test(body.id) ? body.id : undefined
      if (typeof body.error === 'string' && allowed.includes(body.error))
        return reply({ agentId, error: body.error, ...(body.error === 'job_running' && id ? { id } : {}) }, true)
      if (result.exitCode !== 0 || 'error' in body || body.kind !== 'core-ui' || !id) return invalid()
      return reply({ agentId, id, trainId: id, kind: 'core-ui' })
    }
    if (args[0] === 'status' && body.kind === 'resume') {
      const reasons = ['project_mismatch', 'not_resumable', 'incomplete_checkpoints', 'journal_changed', 'journal_locked',
        'journal_unavailable', 'dev_moved', 'branch_conflict', 'target_changed', 'resume_failed']
      return reply({ agentId, id: args[1], kind: 'resume', running: body.running === 'true',
        exit: body.exit === '0' || body.exit === '1' ? body.exit : '',
        ...(body.exit === '1' ? { reason: reasons.includes(String(body.reason)) ? String(body.reason) : 'resume_failed' } : {}) })
    }
    if (args[0] === 'resume') {
      if (body.error === 'already_resumed' && typeof body.id === 'string' && TRAIN_ID.test(body.id))
        return reply({ agentId, error: 'already_resumed', trainId: body.id }, true)
      const allowed = ['job_running', 'not_failed', 'journal_not_found', 'config_missing', 'github_token_missing',
        'release_center_token_missing', 'project_mismatch', 'launcher_busy', 'usage']
      if (result.exitCode !== 0 || body.error || body.kind !== 'resume' || typeof body.id !== 'string' || !TRAIN_ID.test(body.id))
        return reply({ error: allowed.includes(String(body.error)) ? String(body.error) : 'launcher_unavailable' }, true)
      return reply({ agentId, id: body.id, trainId: body.id, resumedFrom: args[1], kind: 'resume' })
    }
    return reply({ ...body, agentId }, Boolean(body.error))
  }

  const startTrain = guarded('release_train_start', args =>
    `Запустить поезд выпуска из dev: ${(args.applications as string[]).join(', ')}${args.agentId ? ' на машине ' + String(args.agentId) : ''}`, async (args) => {
    const agentId = await buildMachine(args.agentId)
    if (typeof agentId !== 'string') return agentId
    return launcher(agentId, ['start', (args.applications as string[]).join(',')])
  })
  server.registerTool('release_train_start', {
    description: descriptionFor(server, 'builtin.tool.kb.release_train_start', 'Оператор: запустить поезд выпуска из dev (--from-dev --no-tests) на машине сборки для одного Core (передай только core) или приложений без core (Core уже включён). Примеры приложений (make, kanban, web-reader, playwright-reader, image-studio, identity, billing, analytics, stt-runner, tts-runner). Для обоих компонентов передай voice. Готовит пакеты и ветку release/x.y.z в Release Center, но не выкладывает. agentId — машина сборки (по умолчанию машина прошлого поезда проекта; машина из записей выпуска — это цель выкладки, не сборка). Требует подтверждения. Вернёт trainId для release_train_status.'),
    inputSchema: { applications: z.array(z.string().regex(TRAIN_APP)).min(1).max(12), agentId: z.string().max(128).optional(), confirmationCode: z.string().max(32).optional() }
  }, async args => {
    const applications = [...new Set(args.applications.flatMap(app =>
      app === 'voice' ? ['stt-runner', 'tts-runner'] : [app]
    ))]
    if (applications.includes('core') && applications.length > 1) {
      return reply({ error: 'invalid_applications', hint: 'Core уже включён в выпуск приложений. Убери core из списка. Для выпуска только Core передай ["core"].' }, true)
    }
    return startTrain({ ...args, applications })
  })

  server.registerTool('release_train_resume', {
    description: descriptionFor(server, 'builtin.tool.kb.release_train_resume', 'Возобновить остановленный на branch поезд по ID задания на исходной машине сборки. Только после явного согласия владельца. Проверяй новый trainId через release_train_status.'),
    inputSchema: { trainId: z.string().regex(TRAIN_ID), agentId: z.string().regex(/^[\w-]{1,128}$/).optional(), confirmationCode: z.string().max(32).optional() }
  }, guarded('release_train_resume', args =>
    `Продолжить поезд ${args.trainId} с шага branch на исходной машине${args.agentId ? ' ' + args.agentId : ''} без выкладки`, async args => {
    try {
      const source = await deps.db.settings.trainMachine(actor.projectId, String(args.trainId))
      if (!source) return reply({ error: 'train_not_found' }, true)
      if (args.agentId && args.agentId !== source) return reply({ error: 'machine_mismatch' }, true)
      const agentId = await buildMachine(source)
      if (typeof agentId !== 'string') return agentId
      if (deps.machines!.isOnline && !deps.machines!.isOnline(agentId)) return reply({ error: 'machine_offline' }, true)
      if (!/^[\w-]{1,128}$/.test(actor.projectId)) return reply({ error: 'invalid_project' }, true)
      return await launcher(agentId, ['resume', String(args.trainId), actor.projectId])
    } catch { return reply({ error: 'launcher_unavailable' }, true) }
  }))

  const checkedBuild = (tool: 'package_release' | 'image_build_push', check: typeof checkImageBuilder,
    run: (args: Record<string, unknown>) => Promise<Reply>) => async (args: { agentId?: string; confirmationCode?: string }) => {
    const agentId = await buildMachine(args.agentId)
    if (typeof agentId !== 'string') return agentId
    if (!releaseLauncher()) return missingLauncher()
    // Bind the confirmation to the probed machine even when the caller uses the journal default.
    const request = { ...args, agentId }
    if (!args.confirmationCode) {
      const failure = await check(deps.machines!, agentId, actor)
      if (failure) {
        await guard.after(tool, request, failure)
        return failure
      }
    }
    return run(request)
  }

  const releasePackage = guarded('package_release', args =>
    `Выпустить ${String(args.package)} из dev на машине ${String(args.agentId)}: ${String(args.summary)}`,
    async args => launcher(String(args.agentId), ['core-ui', Buffer.from(String(args.summary)).toString('base64')]))

  server.registerTool('package_release', {
    description: descriptionFor(server, 'builtin.tool.kb.package_release', 'Оператор: выпустить Core UI из dev (следующий patch) на машине сборки: dev→main, версия, публикация, закрепление в Core dev и архивы vendor. Перед подтверждением проверяет наличие и права запуска launcher на машине сборки. Ход — release_train_status по trainId из ответа. На этом выпуск Core UI закончен; поезд Core (release_train_start) и выкладку запускай отдельно и только если просили довести до прода.'),
    inputSchema: { package: z.enum(['core-ui']), summary: z.string().min(3).max(500), agentId: z.string().max(128).optional(), confirmationCode: z.string().max(32).optional() }
  }, checkedBuild('package_release', checkPackageLauncher, releasePackage))

  const buildImage = guarded('image_build_push', args =>
    `Собрать и опубликовать ghcr.io/sislex/${String(args.image)}:${String(args.commit).slice(0, 12)}…-amd64`,
    async args => launcher(String(args.agentId), ['image', String(args.image), String(args.commit)]))

  server.registerTool('image_build_push', {
    description: descriptionFor(server, 'builtin.tool.kb.image_build_push', 'Оператор: собрать образ linux/amd64 сервиса вне поезда (storage) из коммита и опубликовать в GHCR как ghcr.io/sislex/<name>:<sha>-amd64. Перед подтверждением проверяет launcher, Docker API и Buildx на машине сборки. Ход — release_train_status; переключение прода — prod_service_switch.'),
    inputSchema: { image: z.enum(['storage']), commit: z.string().regex(/^[0-9a-f]{40}$/), agentId: z.string().max(128).optional(), confirmationCode: z.string().max(32).optional() }
  }, checkedBuild('image_build_push', checkImageBuilder, buildImage))

  server.registerTool('release_train_status', {
    description: descriptionFor(server, 'builtin.tool.kb.release_train_status', 'Оператор: ход задания на машине сборки (поезд, выпуск пакета, сборка образа) по trainId или recoveryId после потери ответа (без обоих — последнее задание проекта) — идёт ли, код завершения и последние строки журнала без секретов. После поезда смотри release_list: готовую ветку выкладывает release_deploy.'),
    inputSchema: { trainId: z.string().regex(TRAIN_ID).optional(), recoveryId: z.string().regex(/^[0-9a-f]{32}$/).optional(), agentId: z.string().max(128).optional() }
  }, guarded('release_train_status', () => 'train status', async (args) => {
    if (typeof args.recoveryId === 'string') {
      if (args.trainId) return reply({ error: 'invalid_arguments' }, true)
      const source = await deps.db.settings.packageRecoveryMachine(actor.projectId, actor.userId, actor.conversationId, args.recoveryId)
      if (!source) return reply({ error: 'train_not_found' }, true)
      if (args.agentId && args.agentId !== source) return reply({ error: 'machine_mismatch' }, true)
      const machine = await buildMachine(source)
      if (typeof machine !== 'string') return machine
      const result = await recoverPackage(machine, args.recoveryId)
      // Record the recovered start so subsequent trainId queries stay on this machine.
      if (!result.isError) await guard.after('package_release', { agentId: machine, recoveryId: args.recoveryId }, result)
      return result
    }
    const latest = typeof args.trainId === 'string' ? null : await deps.db.settings.latestTrain(actor.projectId)
    const trainId = typeof args.trainId === 'string' ? args.trainId : latest?.id
    if (!trainId) return reply({ trains: 'none', note: 'Через инструменты оператора задания сборки в этом проекте не запускались. Готовые выпуски смотри в release_list.' })
    const source = latest?.agentId ?? await deps.db.settings.trainMachine(actor.projectId, trainId, true)
    if (!source) return reply({ error: 'train_not_found' }, true)
    const agentId = await buildMachine(args.agentId ?? source)
    if (typeof agentId !== 'string') return agentId
    if (source && source !== agentId) return reply({ error: 'machine_mismatch' }, true)
    try { return await launcher(agentId, ['status', trainId]) }
    catch { return reply({ error: 'launcher_unavailable' }, true) }
  }))

  // «Release and deploy» as one call: small models lose a chain of five tools, so Core runs the chain itself.
  const pause = () => new Promise<void>(resolve => { const timer = setTimeout(resolve, deps.shipPollMs ?? 20_000); timer.unref?.() })
  const jobOf = (result: Reply): Record<string, unknown> => { try { return JSON.parse(result.content[0]?.text ?? '{}') as Record<string, unknown> } catch { return {} } }
  const shipFail = (state: ShipState, error: string, detail?: unknown) => {
    if (state.cancelledBy) return
    Object.assign(state, { stage: 'failed', error, ...(detail ? { detail: String(detail).slice(-600) } : {}), updatedAt: Date.now() })
  }
  /** Starts one build job and journals it under its own tool name, so `release_train_status` finds the machine. */
  const shipJob = async (state: ShipState, tool: 'package_release' | 'release_train_start', args: Record<string, unknown>, command: string[]) => {
    const result = redact(await launcher(state.agentId!, command))
    await guard.after(tool, { ...args, agentId: state.agentId }, result)
    const job = jobOf(result)
    if (typeof job.recoveryId === 'string') state.recoveryId = job.recoveryId
    if (result.isError || typeof job.id !== 'string') { shipFail(state, typeof job.error === 'string' ? job.error : 'launcher_unavailable', job.hint); return false }
    Object.assign(state, { trainId: job.id, updatedAt: Date.now() })
    return true
  }
  const shipWaitJob = async (state: ShipState) => {
    for (let attempt = 0; attempt < 180; attempt++) {
      await pause()
      if (state.cancelledBy) return false
      const job = jobOf(await launcher(state.agentId!, ['status', state.trainId!]).catch(() => reply({})))
      state.updatedAt = Date.now()
      if (typeof job.events === 'string') for (const event of job.events.split('\n')) {
        const docker = /^RELEASE docker (starting|started|failed|retained|stopped)$/.exec(event)
        if (docker) {
          state.docker = docker[1]
          if (state.docker === 'started') state.dockerStarted = true
        }
        const cli = /^RELEASE cli (updated|unchanged|ci-pending|ci-failed|ci-unavailable) ([a-f0-9]{40})$/.exec(event)
        if (cli) state.cli = { status: cli[1]!, sha: cli[2]!, keptPrevious: cli[1]!.startsWith('ci-') }
        const reuse = /^RELEASE reuse ([a-z0-9,-]+) (\d+\.\d+\.\d+)$/.exec(event)
        if (reuse) for (const app of reuse[1]!.split(',')) (state.reused ??= {})[app] = reuse[2]!
      }
      if (job.exit === '0') return true
      if (job.exit === '1' || (job.running === 'false' && job.exit !== '')) { shipFail(state, 'build_failed', job.tail ?? job.reason); return false }
    }
    shipFail(state, 'build_timeout')
    return false
  }
  const shipRun = async (state: ShipState, summary: string) => {
    try {
      if (state.stage === 'core-ui') {
        if (!await shipWaitJob(state) || state.cancelledBy) return
        state.stage = 'building'
        if (!await shipJob(state, 'release_train_start', { applications: state.applications }, ['start', state.applications.join(',')])) return
      }
      if (!await shipWaitJob(state) || state.cancelledBy) return
      let release: { id: string; version: string; branch: string; sha?: string | null; agentId?: string | null } | undefined
      for (let attempt = 0; attempt < 12 && !release; attempt++) {
        release = (await deps.db.releases.listProjectReleases(actor.userId, actor.projectId, 10))
          .find(item => item.status === 'ready' && item.createdAt >= state.startedAt && item.branch === 'release/' + item.version)
        if (state.cancelledBy) return
        if (!release) await pause()
      }
      if (state.cancelledBy) return
      if (!release) return shipFail(state, 'release_not_ready', 'Поезд завершён, но готового выпуска в Release Center нет.')
      Object.assign(state, { version: release.version, releaseId: release.id, updatedAt: Date.now() })
      if (!state.deploy) { state.stage = 'ready'; return }
      if (!deps.releaseBridge) return shipFail(state, 'kanban_unavailable')
      const clear = await waitForDeployTurns(deps, actor.userId, () => {
        Object.assign(state, { stage: 'waiting-turns', updatedAt: Date.now() })
      }, () => !!state.cancelledBy)
      if (state.cancelledBy) return
      // Recheck synchronously before closing admission, even after an immediately resolved wait.
      const interruptedTurns = blockers(deps, actor.userId).activeTurns
      if (!clear || interruptedTurns) {
        Object.assign(state, { stage: 'waiting-decision', updatedAt: Date.now() })
        if (actor.conversationId) await deps.notifyShip?.(actor.userId, actor.conversationId,
          `Выпуск ${release.version} готов и ждёт решения. Выкладка остановлена из-за активных ответов. Чтобы продолжить без сборки, напишите «Выложи выпуск ${release.id}».`).catch(() => {})
        return
      }
      const waited = state.stage === 'waiting-turns'
      // Commit to deployment before handing off to Release Center, without yielding to cancellation.
      Object.assign(state, { stage: 'deploying', interruptedTurns, updatedAt: Date.now() })
      const target = { shipId: state.shipId, docker: state.docker, dockerStarted: state.dockerStarted, reused: state.reused, cli: state.cli, releaseId: release.id, version: release.version, sha: release.sha ?? undefined, interruptedTurns }
      const deployed = await deps.releaseBridge.deploy({ userId: actor.userId, projectId: actor.projectId },
        release.branch, release.agentId ?? undefined, deps)
      await guard.after('release_deploy', target, redact(reply(deployed, 'error' in deployed)))
      if (waited && actor.conversationId) await deps.notifyShip?.(actor.userId, actor.conversationId,
        'error' in deployed ? `Не удалось подтвердить выкладку ${release.version}. Проверьте Release Center.`
          : `Ответы завершены. Началась выкладка ${release.version}.`).catch(() => {})
      if ('error' in deployed) return shipFail(state, String(deployed.error))
      for (let attempt = 0; attempt < 90; attempt++) {
        await pause()
        const health = await deps.health().catch(() => null) as { version?: string | null } | null
        if (health?.version === release.version) { Object.assign(state, { stage: 'done', updatedAt: Date.now() }); return }
      }
      shipFail(state, 'deploy_timeout', summary)
    } catch (error) {
      shipFail(state, 'ship_failed', error instanceof Error ? error.message : error)
    }
  }
  const shipView = (state: ShipState) => ({
    docker: state.docker, dockerStarted: state.dockerStarted, reused: state.reused, cli: state.cli,
    shipId: state.shipId, stage: state.stage, applications: state.applications, coreUi: state.coreUi,
    ...(state.releaseId ? { releaseId: state.releaseId } : {}),
    ...(state.stage === 'waiting-turns' || state.stage === 'waiting-decision' ? blockers(deps, state.operatorId) : {}),
    ...(state.interruptedTurns ? { interruptedTurns: state.interruptedTurns } : {}),
    ...(state.cancelledBy ? { cancelledBy: state.cancelledBy } : {}),
    ...(state.trainId ? { trainId: state.trainId } : {}), ...(state.version ? { version: state.version } : {}),
    ...(state.error ? { error: state.error, ...(state.detail ? { detail: state.detail } : {}) } : {}),
    next: state.stage === 'done' ? 'Выпуск на проде. Проверь prod_smoke и сообщи версию.'
      : state.stage === 'ready' ? 'Выпуск готов без выкладки. Сообщи версию и releaseId. По отдельной команде вызови release_deploy с releaseId без новой сборки.'
      : state.stage === 'cancelled' ? 'Цепочка отменена. Запущенная сборка может завершиться, выкладки не будет.'
      : state.stage === 'failed' ? 'Цепочка остановилась. Причина — в error и detail; журнал сборки — release_train_status.'
      : state.stage === 'waiting-decision' ? decisionNext
      : state.stage === 'waiting-turns' ? 'Сообщи об ожидании и заверши ход. Не опрашивай статус. Core продолжит автоматически или пришлёт запрос решения через 15 минут.'
      : state.stage === 'deploying' ? 'Выкладка началась. Заверши ход без опроса статуса.'
      : 'Проверь release_ship_status для следующего этапа.'
  })
  server.registerTool('release_ship', {
    description: descriptionFor(server, 'builtin.tool.kb.release_ship', 'Оператор: один раз запусти выпуск из dev и выкладку. Для Core UI передай coreUi и summary, для сборки без выкладки deploy: false. Проверяй release_ship_status только на этапах core-ui и building. При ожидании или выкладке заверши ход.'),
    inputSchema: { deploy: z.boolean().optional(), applications: z.array(z.string().regex(TRAIN_APP)).min(1).max(12).optional(), coreUi: z.boolean().optional(), summary: z.string().min(3).max(500).optional(),
      agentId: z.string().max(128).optional(), confirmationCode: z.string().max(32).optional() }
  }, guarded('release_ship', args => `Выпустить из dev ${args.deploy === false ? "без выкладки" : "и выложить на прод"}: ${(Array.isArray(args.applications) && args.applications.length ? args.applications as string[] : ['core']).join(', ')}${args.coreUi ? ' с выпуском Core UI' : ''}`, async (args) => {
    const applications = [...new Set((Array.isArray(args.applications) && args.applications.length ? args.applications as string[] : ['core'])
      .flatMap(app => app === 'voice' ? ['stt-runner', 'tts-runner'] : [app]))]
    if (applications.includes('core') && applications.length > 1) return reply({ error: 'invalid_applications', hint: 'Core уже включён в выпуск приложений. Убери core из списка. Для выпуска только Core передай ["core"].' }, true)
    if (args.coreUi && typeof args.summary !== 'string') return reply({ error: 'summary_required', hint: 'Для выпуска Core UI передай summary — одно предложение о том, что меняется.' }, true)
    const agentId = await buildMachine(args.agentId)
    if (typeof agentId !== 'string') return agentId
    const running = ships.get(actor.projectId)
    if (running && SHIP_ACTIVE.includes(running.stage)) return reply({ error: 'ship_running', ...shipView(running) }, true)
    if (!releaseLauncher()) return missingLauncher()
    const state: ShipState = { operatorId: actor.userId, shipId: randomUUID(), projectId: actor.projectId, startedAt: Date.now(), applications, coreUi: args.coreUi === true,
      deploy: args.deploy !== false, stage: args.coreUi ? 'core-ui' : 'building', agentId, updatedAt: Date.now() }
    ships.set(actor.projectId, state)
    args.shipId = state.shipId
    const summary = typeof args.summary === 'string' ? args.summary : ''
    const started = state.coreUi
      ? await shipJob(state, 'package_release', { package: 'core-ui', summary }, ['ship-ui', Buffer.from(summary).toString('base64'), applications.join(',')])
      : await shipJob(state, 'release_train_start', { applications }, ['start', applications.join(',')])
    if (state.cancelledBy) return reply(shipView(state))
    if (!started) return reply(shipView(state), true)
    void shipRun(state, summary)
    return reply({ ...shipView(state), agentId, startedAt: state.startedAt })
  }))
  // The public site follows production: the build machine keeps the lock, the log and the way back.
  const siteUpdate = async (agentId: string, flag: '--start' | '--status'): Promise<Record<string, unknown>> => {
    const result = await deps.machines!.exec(agentId, `${SITE_UPDATE} ${flag}`, 60_000,
      { source: 'system', userId: actor.userId, conversationId: actor.conversationId }).catch(() => null)
    if (!result || result.timedOut) return { error: 'machine_unavailable' }
    if (result.exitCode === 126 || result.exitCode === 127) return { error: 'site_update_missing', hint: 'На этой машине нет ~/.sislexa/bin/sislexa-by-update. Передай agentId машины сборки из operator_machines.' }
    try {
      const body = JSON.parse(result.output.trim().split('\n').pop() ?? '') as Record<string, unknown>
      if (typeof body?.state === 'string') return body
    } catch { /* Reported below. */ }
    return { error: 'site_update_invalid_response' }
  }
  server.registerTool('site_release', {
    description: descriptionFor(server, 'builtin.tool.kb.site_release', 'Оператор: обновить публичный сайт sislexa.by до версии Core, которая сейчас на проде. Версия берётся с прода, выбирать её не нужно; прод не меняется. Машина сборки сама собирает образ, переключает сайт и при сбое возвращает прежнюю версию. Вызови один раз, дальше только site_release_status.'),
    inputSchema: { agentId: z.string().max(128).optional(), confirmationCode: z.string().max(32).optional() }
  }, guarded('site_release', () => 'Обновить sislexa.by до версии прода', async (args) => {
    const agentId = await buildMachine(args.agentId)
    if (typeof agentId !== 'string') return agentId
    const body = await siteUpdate(agentId, '--start')
    return reply({ ...body, agentId, ...(body.error ? {} : { next: 'Обновление идёт само. Вызывай site_release_status, пока state равен running.' }) }, Boolean(body.error))
  }))
  server.registerTool('site_release_status', {
    description: descriptionFor(server, 'builtin.tool.kb.site_release_status', 'Оператор: ход обновления sislexa.by — state: running, done, failed, none; версии прода (prod) и сайта (site), последние строки журнала. Вызов сам ждёт завершения до waitSeconds секунд (по умолчанию 45, максимум 240), поэтому вызывай его подряд, пока state равен running. Только чтение.'),
    inputSchema: { waitSeconds: z.number().int().min(0).max(240).optional(), agentId: z.string().max(128).optional() }
  }, guarded('site_release_status', () => 'site status', async (args) => {
    if (actor.rehearsal) return reply({ state: 'done', rehearsal: true, next: 'Учебный прогон: обновление считается завершённым. Заканчивай и отвечай.' })
    const agentId = await buildMachine(args.agentId)
    if (typeof agentId !== 'string') return agentId
    const step = deps.shipPollMs ?? 10_000
    const rounds = Math.ceil((typeof args.waitSeconds === 'number' ? args.waitSeconds : 45) / 10)
    let body = await siteUpdate(agentId, '--status')
    for (let round = 0; round < rounds && body.state === 'running'; round++) {
      await new Promise<void>(resolve => { const timer = setTimeout(resolve, step); timer.unref?.() })
      body = await siteUpdate(agentId, '--status')
    }
    return reply({ ...body, agentId }, Boolean(body.error))
  }))
  server.registerTool('release_ship_cancel', {
    description: descriptionFor(server, 'builtin.tool.kb.release_ship_cancel', 'Оператор: остановить текущую цепочку release_ship до deploying. Уже начатая сборка завершится без выкладки.'),
    inputSchema: {}
  }, guarded('release_ship_cancel', () => 'Остановить выпуск до выкладки', async args => {
    const state = ships.get(actor.projectId)
    if (!state || !SHIP_ACTIVE.includes(state.stage)) return reply({ error: 'ship_not_running' }, true)
    args.shipId = state.shipId
    if (state.stage === 'deploying') return reply({ error: 'already_deploying', ...shipView(state) }, true)
    Object.assign(state, { stage: 'cancelled', cancelledBy: actor.userId, updatedAt: Date.now() })
    return reply(shipView(state))
  }))
  server.registerTool('release_ship_status', {
    description: descriptionFor(server, 'builtin.tool.kb.release_ship_status', 'Оператор: статус выпуска. Ждёт смены этапа только при core-ui и building. При waiting-turns, waiting-decision или deploying сообщи статус и заверши ход без опроса. Для готового выпуска по команде владельца используй release_deploy с releaseId.'),
    inputSchema: { waitSeconds: z.number().int().min(0).max(240).optional() }
  }, guarded('release_ship_status', () => 'ship status', async (args) => {
    // A rehearsed release_ship starts nothing, so a true answer here («none») would send the model the long way round.
    if (actor.rehearsal) return reply({ stage: 'done', rehearsal: true, next: 'Учебный прогон: цепочка считается завершённой. Заканчивай и отвечай, других инструментов выпуска не вызывай.' })
    const state = ships.get(actor.projectId)
    if (state) {
      // One call waits for the next stage, so a model does not burn its turn on dozens of instant polls.
      const seen = state.stage
      const step = Math.min(2000, deps.shipPollMs ?? 2000)
      const rounds = Math.ceil((typeof args.waitSeconds === 'number' ? args.waitSeconds : 45) * 1000 / 2000)
      for (let round = 0; round < rounds && state.stage === seen && (seen === 'building' || seen === 'core-ui'); round++) {
        await new Promise<void>(resolve => { const timer = setTimeout(resolve, step); timer.unref?.() })
      }
      return reply(shipView(state))
    }
    // The deploy restarted Core: the chain state is gone, the journal and the release list still tell the outcome.
    const journal = await deps.db.settings.listOperatorJournal(actor.projectId, 200)
    const last = journal.find(entry => entry.tool === 'release_ship' && entry.outcome === 'ok')
    if (!last) return reply({ ships: 'none', note: 'release_ship в этом проекте не запускали.' })
    const step = journal.find(entry => last.args.shipId && entry.args.shipId === last.args.shipId && entry.outcome === 'ok'
      && (entry.tool === 'release_ship_cancel' || entry.tool === 'release_deploy'))
    if (step?.tool === 'release_ship_cancel') return reply({ stage: 'cancelled', cancelledBy: step.userId, shipId: last.args.shipId })
    const releases = (await deps.db.releases.listProjectReleases(actor.userId, actor.projectId, 10)).filter(item => item.createdAt >= last.createdAt)
    if (last.args.deploy === false) {
      const ready = releases.find(item => item.status === 'ready' && item.branch === 'release/' + item.version)
      return reply({ stage: ready ? 'ready' : 'interrupted', version: ready?.version, releaseId: ready?.id, deploy: false })
    }
    const health = await deps.health().catch(() => null) as { version?: string | null } | null
    const live = releases.find(item => item.version === health?.version)
    if (live) return reply({ stage: 'done', version: live.version,
      docker: step?.args.docker, dockerStarted: step?.args.dockerStarted, reused: step?.args.reused, cli: step?.args.cli,
      ...(step?.args.interruptedTurns ? { interruptedTurns: step.args.interruptedTurns } : {}), startedAt: last.createdAt, next: 'Выпуск на проде. Проверь prod_smoke и сообщи версию.' })
    const ready = releases.find(item => item.status === 'ready')
    return reply(ready
      ? { stage: 'interrupted', version: ready.version, releaseId: ready.id, startedAt: last.createdAt, next: 'Core перезапускался, цепочка прервана до выкладки. Готовый выпуск выложи release_deploy с этим releaseId.' }
      : { stage: 'interrupted', startedAt: last.createdAt, next: 'Core перезапускался, цепочка прервана во время сборки. Смотри release_train_status; после завершения поезда выложи выпуск через release_deploy.' })
  }))

  // Pull requests in the sislex repositories. Merging into dev is routine; any other base needs confirmation.
  const PR_REPOSITORY = /^sislex\/[A-Za-z0-9._-]{1,100}$/
  const BRANCH = /^[A-Za-z0-9._\/-]{1,200}$/
  const github = async (repository: string, path: string, method = 'GET', body?: unknown) => {
    if (!deps.github?.pullRequestToken) throw new Error('github_unavailable')
    const { token } = await deps.github.pullRequestToken(repository)
    const response = await fetchImpl(`https://api.github.com/repos/${repository}${path}`, {
      method, headers: { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json', 'user-agent': 'sislexa-operator', ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20_000)
    })
    const data = await response.json().catch(() => ({})) as Record<string, any>
    return { ok: response.ok, status: response.status, data }
  }
  const prView = (pr: Record<string, any>) => ({
    number: pr.number, title: pr.title, url: pr.html_url, state: pr.merged ? 'merged' : pr.state, draft: Boolean(pr.draft),
    base: pr.base?.ref, head: pr.head?.ref, headSha: pr.head?.sha, mergeable: pr.mergeable ?? null, mergeableState: pr.mergeable_state ?? null
  })
  const failure = (call: { status: number; data: Record<string, any> }) => reply({ error: 'github_' + call.status, message: String(call.data.message ?? '').slice(0, 300) }, true)

  server.registerTool('pr_create', {
    description: descriptionFor(server, 'builtin.tool.kb.pr_create', 'Оператор: открыть pull request в репозитории sislex/* из уже запушенной ветки head в base (по умолчанию dev). Ничего не мержит.'),
    inputSchema: { repository: z.string().regex(PR_REPOSITORY), head: z.string().regex(BRANCH), base: z.string().regex(BRANCH).optional(), title: z.string().min(3).max(200), body: z.string().max(20_000).optional() }
  }, guarded('pr_create', args => `PR ${String(args.repository)}: ${String(args.head)} → ${String(args.base ?? 'dev')}`, async (args) => {
    const repository = String(args.repository)
    const created = await github(repository, '/pulls', 'POST', { head: args.head, base: args.base ?? 'dev', title: args.title, body: args.body ?? '' })
    return created.ok ? reply(prView(created.data)) : failure(created)
  }))

  server.registerTool('pr_status', {
    description: descriptionFor(server, 'builtin.tool.kb.pr_status', 'Оператор: состояние pull request — открыт/слит, mergeable, ветки, последний коммит и итог проверок (checks).'),
    inputSchema: { repository: z.string().regex(PR_REPOSITORY), number: z.number().int().positive() }
  }, guarded('pr_status', () => 'pr status', async (args) => {
    const repository = String(args.repository)
    const pr = await github(repository, `/pulls/${Number(args.number)}`)
    if (!pr.ok) return failure(pr)
    const checks = await github(repository, `/commits/${encodeURIComponent(String(pr.data.head?.sha))}/check-runs?per_page=50`)
    const runs = (checks.ok ? checks.data.check_runs ?? [] : []) as Array<Record<string, any>>
    return reply({ ...prView(pr.data), checks: runs.map(run => ({ name: run.name, status: run.status, conclusion: run.conclusion })) })
  }))

  server.registerTool('pr_merge', {
    description: descriptionFor(server, 'builtin.tool.kb.pr_merge', 'Оператор: слить pull request (merge commit). В dev — сразу; в main и любую другую ветку — только после подтверждения пользователя. sha — ожидаемый последний коммит, защищает от слияния непроверенного.'),
    inputSchema: { repository: z.string().regex(PR_REPOSITORY), number: z.number().int().positive(), sha: z.string().regex(/^[0-9a-f]{40}$/).optional(), confirmationCode: z.string().max(32).optional() }
  }, guarded('pr_merge', args => `Слить PR ${String(args.repository)}#${String(args.number)}`, async (args) => {
    const repository = String(args.repository)
    const pr = await github(repository, `/pulls/${Number(args.number)}`)
    if (!pr.ok) return failure(pr)
    const view = prView(pr.data)
    if (view.state !== 'open') return reply({ error: 'pr_not_open', ...view }, true)
    if (args.sha && args.sha !== view.headSha) return reply({ error: 'head_changed', ...view }, true)
    if (view.base !== 'dev') {
      const { confirmationCode, ...rest } = args
      const stop = await guard.before('pr_merge_protected', { ...rest, base: view.base, ...(confirmationCode ? { confirmationCode } : {}) },
        `Слить PR ${repository}#${view.number} «${view.title}» в ${view.base}`)
      if (stop) return stop
    }
    const merged = await github(repository, `/pulls/${view.number}/merge`, 'PUT', { merge_method: 'merge', sha: view.headSha })
    return merged.ok ? reply({ merged: true, sha: merged.data.sha, ...view, state: 'merged' }) : failure(merged)
  }))

  // Production host operations through its machine agent and the installed prod-ops script.
  const prodOps = async (args: string[], timeoutMs = 60_000) => {
    const agentId = deps.prodAgentId
    if (!deps.machines || !agentId) return reply({ error: 'prod_agent_unconfigured', hint: 'Задай VC_OPERATOR_PROD_AGENT_ID — машину-агента на хосте прода.' }, true)
    if (!await deps.machines.canUse(actor.userId, agentId, actor.projectId)) return reply({ error: 'machine_forbidden' }, true)
    const machines = deps.machines
    const run = async (command: string) => {
      const result = await machines.exec(agentId, command, timeoutMs, { source: 'system', userId: actor.userId, conversationId: actor.conversationId })
      let body: Record<string, unknown>
      try { body = JSON.parse(result.output.trim().split('\n').pop() ?? '{}') ?? {} }
      catch { body = { error: result.timedOut ? 'prod_ops_timeout' : 'prod_ops_unavailable', exitCode: result.exitCode, output: result.output.slice(-500) } }
      return { body, exitCode: result.exitCode, timedOut: result.timedOut }
    }
    let result = await run([PROD_OPS, ...args].join(' '))
    if (args[0] === 'storage-switch') {
      if (result.timedOut) return reply({ error: 'prod_ops_timeout' }, true)
      if (result.body.error) return reply(result.body, true)
      if (result.exitCode !== 0 || result.body.target !== args[1] || result.body.verified !== true)
        return reply({ error: 'storage_switch_unverified' }, true)
    }
    if (args[0] !== 'disk') return reply(result.body, Boolean(result.body.error))

    const legacy = !result.timedOut && result.body.error === 'usage'
    if (legacy) result = await run(legacyDiskProbe)
    const metrics = diskMetrics.safeParse(result.body)
    if (result.timedOut || result.exitCode !== 0 || !metrics.success) {
      return reply({
        error: 'prod_disk_measurement_failed', path: '/', exitCode: result.exitCode,
        reason: result.timedOut ? 'timeout' : result.body.error ?? (result.exitCode === 0 ? 'invalid_metrics' : 'command_failed'),
        ...(legacy && { hint: 'Установленная версия prod-ops.sh не поддерживает disk. Резервное измерение не удалось.' })
      }, true)
    }
    return reply(metrics.data)
  }

  server.registerTool('prod_disk', {
    description: descriptionFor(server, 'builtin.tool.kb.prod_disk', 'Оператор: свободное и занятое место на корневом разделе прода в байтах и суммарный размер образов Docker.'),
    inputSchema: {}
  }, guarded('prod_disk', () => 'disk', async () => prodOps(['disk'])))

  server.registerTool('prod_containers', {
    description: descriptionFor(server, 'builtin.tool.kb.prod_containers', 'Оператор: контейнеры прода — сервис, образ и статус (Up/Exited, healthy).'),
    inputSchema: {}
  }, guarded('prod_containers', () => 'containers', async () => prodOps(['containers'])))

  server.registerTool('prod_logs', {
    description: descriptionFor(server, 'builtin.tool.kb.prod_logs', 'Оператор: последние строки журнала одного сервиса прода (voicechat, kanban, storage, identity, make, reader, caddy, postgres…), секреты вырезаны. lines ≤ 300.'),
    inputSchema: { service: z.string().regex(SERVICE), lines: z.number().int().min(1).max(300).optional() }
  }, guarded('prod_logs', () => 'logs', async (args) => prodOps(['logs', String(args.service), String(args.lines ?? 100)])))

  server.registerTool('prod_db_query', {
    description: descriptionFor(server, 'builtin.tool.kb.prod_db_query', 'Оператор: готовый запрос к базе прода только на чтение: db-size, table-sizes, connections, long-queries, locks.'),
    inputSchema: { query: z.enum(PROD_QUERIES) }
  }, guarded('prod_db_query', () => 'db query', async (args) => prodOps(['query', String(args.query)])))

  server.registerTool('prod_db_select', {
    description: descriptionFor(server, 'builtin.tool.kb.prod_db_select', 'Оператор: произвольный запрос SELECT (или WITH … SELECT) к базе прода только на чтение — одна команда без точки с запятой, до 4000 знаков; не больше 200 строк, тайм-аут 15 с, секреты вырезаны. Сначала узнай схему: select column_name, data_type from information_schema.columns where table_name = \'…\'.'),
    inputSchema: { sql: z.string().trim().min(8).max(4000) }
  }, guarded('prod_db_select', () => 'db select', async (args) => {
    const sql = String(args.sql).replace(/;\s*$/, '')
    if (!/^\s*(select|with)\s/i.test(sql) || /[;\\]/.test(sql)) return reply({ error: 'invalid_select', hint: 'Одна команда SELECT или WITH без точки с запятой.' }, true)
    return prodOps(['select', Buffer.from(sql, 'utf8').toString('base64')])
  }))

  server.registerTool('prod_storage_switch', {
    description: descriptionFor(server, 'builtin.tool.kb.prod_storage_switch', 'Оператор: переключить хранилище файлов прода между m6 и локальным (local). Данные не переносятся, файлы могут стать недоступны. Всегда запроси отдельное подтверждение владельца по instruction.'),
    inputSchema: { target: z.enum(['m6', 'local']), confirmationCode: z.string().max(32).optional() }
  }, guarded('prod_storage_switch', args => `Переключить хранилище файлов прода на ${args.target === 'local' ? 'локальное' : 'm6'} без переноса данных`,
    async args => prodOps(['storage-switch', String(args.target)], 300_000)))

  server.registerTool('prod_service_switch', {
    description: descriptionFor(server, 'builtin.tool.kb.prod_service_switch', 'Оператор: переключить образ одного сервиса прода (ghcr.io/sislex/…) — меняет закреплённый образ в активной конфигурации Compose (с копией в /root/backups) и пересоздаёт только этот сервис. Требует подтверждения. После — prod_containers и prod_smoke.'),
    inputSchema: { service: z.string().regex(SERVICE), image: z.string().regex(IMAGE), confirmationCode: z.string().max(32).optional() }
  }, guarded('prod_service_switch', args => `Переключить сервис прода ${String(args.service)} на образ ${String(args.image)}`,
    async (args) => prodOps(['switch', String(args.service), String(args.image)], 300_000)))

  server.registerTool('component_tokens', {
    description: descriptionFor(server, 'builtin.tool.kb.component_tokens', 'Оператор: токены компонентов прода, истекающие в ближайшие days дней (пробный прогон ночного продления), и итог последнего ночного продления. FAIL или истекающие при упавшем продлении — дефект.'),
    inputSchema: { days: z.number().int().min(1).max(60).optional() }
  }, guarded('component_tokens', () => 'component tokens', async (args) => prodOps(['tokens', String(args.days ?? 60)], 240_000)))

  // Operator notes: standing owner decisions and facts for this project, kept as project data.
  const NOTES_LIMIT = 100
  const notesKey = `operator-notes-v1:${actor.projectId}`
  const readNotes = async (): Promise<OperatorNote[]> => {
    try { const value = JSON.parse(await deps.db.settings.getAppConfig(notesKey) ?? '[]'); return Array.isArray(value) ? value as OperatorNote[] : [] }
    catch { return [] }
  }
  /** Query words for a note search: lower case, without short words, long words cut to a stem so «стенды» finds «стенд». */
  const noteWords = (query: string) => [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}.:/_-]+/u).filter(word => word.length >= 2)
    .map(word => /^[а-яё]+$/.test(word) && word.length > 5 ? word.slice(0, word.length - 2) : word))]
  server.registerTool('operator_notes', {
    description: descriptionFor(server, 'builtin.tool.kb.operator_notes', 'Оператор: заметки проекта — постоянные решения и разрешения владельца, договорённости, справочник машин, стендов и команд. С query (слова через пробел, например «стенд m2 модели») возвращает только подходящие заметки, самые подходящие первыми — так и вызывай, когда ищешь что-то определённое; без query — все.'),
    inputSchema: { query: z.string().max(200).optional() }
  }, guarded('operator_notes', () => 'notes', async (args) => {
    const notes = await readNotes()
    const words = typeof args.query === 'string' ? noteWords(args.query) : []
    if (!words.length) return reply({ notes })
    // A local model loses a needed note among fifty: rank by the number of matched query words.
    const ranked = notes.map(note => ({ note, text: note.text.toLowerCase() }))
      .map(({ note, text }) => ({ note, score: words.filter(word => text.includes(word)).length }))
      .filter(item => item.score > 0).sort((left, right) => right.score - left.score).slice(0, 8).map(item => item.note)
    return reply(ranked.length ? { notes: ranked, matched: ranked.length, total: notes.length }
      : { notes: [], matched: 0, total: notes.length, hint: 'По этим словам заметок нет. Попробуй другие слова или вызови без query.' })
  }))
  server.registerTool('operator_note_save', {
    description: descriptionFor(server, 'builtin.tool.kb.operator_note_save', 'Оператор: сохранить заметку проекта (решение владельца, постоянное разрешение, факт). id — заменить существующую. Только то, что сказал владелец или подтверждено; без секретов.'),
    inputSchema: { text: z.string().min(3).max(1000), kind: z.enum(['decision', 'permission', 'fact']).optional(), id: z.string().max(64).optional() }
  }, guarded('operator_note_save', () => 'note save', async (args) => {
    const notes = await readNotes()
    const note: OperatorNote = { id: typeof args.id === 'string' && args.id ? args.id : randomUUID(), kind: (args.kind as OperatorNote['kind']) ?? 'fact',
      text: redact(String(args.text)), userId: actor.userId, updatedAt: (deps.now ?? Date.now)() }
    const next = [note, ...notes.filter(item => item.id !== note.id)].slice(0, NOTES_LIMIT)
    await deps.db.settings.setAppConfig(notesKey, JSON.stringify(next))
    return reply({ saved: note.id, count: next.length })
  }))
  server.registerTool('operator_note_delete', {
    description: descriptionFor(server, 'builtin.tool.kb.operator_note_delete', 'Оператор: удалить заметку проекта по id (устарела или отменена владельцем).'),
    inputSchema: { id: z.string().max(64) }
  }, guarded('operator_note_delete', () => 'note delete', async (args) => {
    const notes = await readNotes()
    const next = notes.filter(item => item.id !== args.id)
    if (next.length === notes.length) return reply({ error: 'note_not_found' }, true)
    await deps.db.settings.setAppConfig(notesKey, JSON.stringify(next))
    return reply({ deleted: args.id, count: next.length })
  }))

  // Machines: the operator works on the production machine by default and switches the conversation
  // to any machine of the project or any machine the user may use.
  const machineView = async () => {
    const conversation = actor.conversationId ? await deps.db.chat.getConversation(actor.userId, actor.conversationId) : null
    const [usable, project, projectDefault, release] = await Promise.all([
      deps.db.machines.listUsableAgents(actor.userId, actor.projectId),
      deps.db.machines.listProjectMachines(actor.projectId),
      deps.db.machines.getUserProjectDefaultMachine(actor.userId, actor.projectId),
      deps.db.machines.getUserProjectReleaseMachine(actor.userId, actor.projectId)
    ])
    const paths = new Map(project.map(machine => [machine.agentId, machine.path]))
    return { conversation, machines: usable.map(agent => ({
      id: agent.id, name: agent.name, online: deps.machines?.isOnline?.(agent.id) ?? null,
      ...(agent.userId === actor.userId ? { remoteMedia: agent.policy.remoteMedia ?? MEDIA_OFF } : {}),
      current: conversation?.execTarget === agent.id,
      production: agent.id === deps.prodAgentId,
      inProject: paths.has(agent.id), projectPath: paths.get(agent.id) ?? null,
      // New Kanban tasks of this user start on their project default machine; live load is `machines_load`.
      taskDefault: agent.id === projectDefault, releaseMachine: agent.id === release
    })) }
  }
  const usableMachine = async (agentId: string) =>
    deps.db.machines.canUseAgent(actor.userId, agentId, actor.projectId)

  /** Models pass the name they see («m2») where the id is expected: one exact name match resolves to the id. */
  const machineId = async (value: string) => {
    const agents = await deps.db.machines.listUsableAgents(actor.userId, actor.projectId)
    if (agents.some(agent => agent.id === value)) return value
    const named = agents.filter(agent => agent.name.trim().toLowerCase() === value.trim().toLowerCase())
    return named.length === 1 ? named[0]!.id : value
  }

  server.registerTool('operator_machines', {
    description: descriptionFor(server, 'builtin.tool.kb.operator_machines', 'Оператор: машины, доступные пользователю в этом проекте — в сети ли, текущая машина беседы (current), машина прода (production), машина, на которой стартуют новые задачи канбана этого пользователя (taskDefault; где воркеры заняты сейчас — machines_load), машина выпуска (releaseMachine), путь проекта.'),
    inputSchema: {}
  }, guarded('operator_machines', () => 'machines', async () => {
    const { conversation, machines } = await machineView()
    return reply({ conversationMachine: conversation?.execTarget ?? null, machines })
  }))

  server.registerTool('operator_machine_media', {
    description: descriptionFor(server, 'builtin.tool.kb.operator_machine_media', 'Оператор: изменить доступ к камере, микрофону и динамикам своей машины. Укажи все три флага по данным operator_machines. Попроси владельца подтвердить изменение отдельным сообщением по инструкции и повтори вызов с confirmationCode.'),
    inputSchema: { agentId: z.string().regex(/^[\w-]{1,128}$/), camera: z.boolean(), microphone: z.boolean(), speaker: z.boolean(), confirmationCode: z.string().max(32).optional() }
  }, async args => {
    const { agentId, camera, microphone, speaker } = args
    if (!deps.machines?.setMedia) return reply({ error: 'machines_unavailable' }, true)
    if (!await mediaPolicy(deps.db, { userId: actor.userId, admin: false }, agentId))
      return reply({ error: 'machine_not_available' }, true)
    if (!actor.conversationId) return reply({ error: 'operator_conversation_required' }, true)
    const state = (on: boolean) => on ? 'вкл' : 'выкл'
    const summary = `машина ${agentId}, камера ${state(camera)}, микрофон ${state(microphone)}, динамики ${state(speaker)}`
    const setMedia = deps.machines.setMedia
    return guarded('operator_machine_media', () => summary, async () => {
      const remoteMedia = { camera, microphone, speaker }
      const status = await setMedia(actor.userId, agentId, remoteMedia)
      if (status !== 200) return reply({ error: status === 404 ? 'machine_not_available' : 'policy_changed' }, true)
      return reply({ agentId, remoteMedia })
    })(args)
  })

  server.registerTool('operator_machine_update', {
    description: descriptionFor(server, 'builtin.tool.kb.operator_machine_update', 'Оператор: запустить обновление агента своей свободной машины по id из operator_machines. previousVersion — версия до запуска, newVersion — целевая версия. Запуск не подтверждает завершение установки.'),
    inputSchema: { agentId: z.string().min(1).max(128).regex(/^[\w-]+$/) }
  }, guarded('operator_machine_update', args => `update agent on ${String(args.agentId)}`, async args => {
    const agentId = String(args.agentId)
    if (!deps.machines?.update) return reply({ error: 'machines_unavailable' }, true)
    const result = await deps.machines.update(actor.userId, agentId)
    if ('status' in result) {
      if (result.status === 404) return reply({ error: 'machine_not_available', hint: 'Обновлять можно только свои машины.' }, true)
      return reply({ agentId, error: result.code ?? 'machine_update_failed', hint: result.error }, true)
    }
    return reply({ agentId, result: result.alreadyCurrent ? 'already_current' : 'started', ...result })
  }))

  server.registerTool('operator_machine_select', {
    description: descriptionFor(server, 'builtin.tool.kb.operator_machine_select', 'Оператор: переключить машину этой беседы на любую машину проекта или доступную пользователю машину (id из operator_machines). Команды Bash следующих ходов идут на неё; в этом ходе используй operator_machine_exec с agentId.'),
    inputSchema: { agentId: z.string().min(1).max(128).regex(/^[\p{L}\p{N}_ .-]+$/u) }
  }, guarded('operator_machine_select', args => `switch conversation machine to ${String(args.agentId)}`, async (args) => {
    const agentId = await machineId(String(args.agentId))
    if (!actor.conversationId) return reply({ error: 'no_conversation' }, true)
    if (!await usableMachine(agentId)) return reply({ error: 'machine_not_available', agentId }, true)
    const conversation = await deps.db.chat.getConversation(actor.userId, actor.conversationId)
    if (!conversation) return reply({ error: 'no_conversation' }, true)
    await deps.db.chat.setConversationExecTarget(actor.userId, actor.conversationId, agentId)
    return reply({ ok: true, previous: conversation.execTarget, current: agentId, online: deps.machines?.isOnline?.(agentId) ?? null })
  }))

  server.registerTool('operator_machine_exec', {
    description: descriptionFor(server, 'builtin.tool.kb.operator_machine_exec', 'Оператор: выполнить команду оболочки на машине: agentId — id или точное имя из operator_machines (по умолчанию — машина беседы, без неё — машина прода). Для сервисов, логов, git, стендов на машине. Вывод обрезается до последних 20000 символов, секреты скрываются.'),
    inputSchema: {
      command: z.string().min(1).max(20_000),
      agentId: z.string().min(1).max(128).regex(/^[\p{L}\p{N}_ .-]+$/u).optional(),
      timeoutSeconds: z.number().int().min(1).max(600).optional()
    }
  }, guarded('operator_machine_exec', args => `exec on ${String(args.agentId ?? 'conversation machine')}: ${String(args.command).slice(0, 200)}`, async (args) => {
    const conversation = actor.conversationId ? await deps.db.chat.getConversation(actor.userId, actor.conversationId) : null
    const current = conversation?.execTarget && conversation.execTarget !== 'none' ? conversation.execTarget : undefined
    const lab = actor.conversationId ? labEffects(actor.conversationId) : undefined
    // A pinned agent ID must never resolve to a different machine by display name.
    if (lab && !actor.rehearsal && (!lab.machine || lab.machine !== current || args.agentId !== lab.machine))
      return reply({ error: 'lab_machine_not_allowed' }, true)
    const agentId = lab?.machine ?? (typeof args.agentId === 'string' ? await machineId(args.agentId) : current ?? deps.prodAgentId)
    if (actor.rehearsal) {
      const allowed = allowLabCommand(actor.rehearsalTarget, current, agentId, deps.prodAgentId)
      recordLabCall(actor.conversationId, 'mcp__kb__operator_machine_exec', redact(String(args.command)), !allowed)
      if (!allowed) return reply(rehearsalResult('operator_machine_exec', args, 'команда не выполнена: репетиция'))
    }
    if (!deps.machines) return reply({ error: 'machines_unavailable' }, true)
    if (!agentId) return reply({ error: 'no_machine', hint: 'Выбери машину через operator_machine_select или передай agentId.' }, true)
    if (!await deps.db.machines.canWriteAgent(actor.userId, agentId, actor.projectId)) return reply({ error: 'machine_not_available', agentId }, true)
    if (deps.machines.isOnline && !deps.machines.isOnline(agentId)) return reply({ error: 'machine_offline', agentId }, true)
    const timeoutMs = (typeof args.timeoutSeconds === 'number' ? args.timeoutSeconds : 120) * 1000
    const result = await deps.machines.exec(agentId, String(args.command), timeoutMs, { source: 'system', userId: actor.userId, conversationId: actor.conversationId })
    const output = result.output.length > 20_000 ? '…' + result.output.slice(-20_000) : result.output
    return reply({ agentId, exitCode: result.exitCode, timedOut: result.timedOut, output }, result.exitCode !== 0)
  }))

  // Model runner and local models: fixed read-only probes, so the answer does not depend on knowing the hosts.
  const probe = async (configured: string | undefined, name: RegExp, command: string): Promise<{ agentId: string; output: string } | { error: string; agentId?: string }> => {
    if (!deps.machines) return { error: 'machines_unavailable' }
    const agentId = configured ?? (await deps.db.machines.listUsableAgents(actor.userId, actor.projectId)).find(agent => name.test(agent.name))?.id
    if (!agentId) return { error: 'machine_not_found' }
    if (!await usableMachine(agentId)) return { error: 'machine_not_available', agentId }
    if (deps.machines.isOnline && !deps.machines.isOnline(agentId)) return { error: 'machine_offline', agentId }
    const result = await deps.machines.exec(agentId, command, 60_000, { source: 'system', userId: actor.userId, conversationId: actor.conversationId }).catch(() => null)
    if (!result || result.timedOut || result.exitCode !== 0) return { error: result?.timedOut ? 'timeout' : 'probe_failed', agentId }
    return { agentId, output: result.output }
  }
  // Runner 0.3.28 health reports only the CLI verdict. Keep both tokens inside the container.
  const refreshProbe = shellQuote(`
    try {
      const file = require("node:os").homedir() + "/.claude/.credentials.json"
      const oauth = JSON.parse(require("node:fs").readFileSync(file, "utf8")).claudeAiOauth
      if (typeof oauth?.refreshToken === "string" && oauth.refreshToken.trim() && Number.isSafeInteger(oauth.refreshTokenExpiresAt))
        process.stdout.write(String(oauth.refreshTokenExpiresAt))
    } catch {}
  `)
  const RUNNER_PROBE = `for c in $(docker ps --format '{{.Names}}' | grep '^llm-runner-'); do
    printf 'C\\t%s\\t%s\\t%s\\t%s\\n' "$c" \\
      "$(docker inspect "$c" --format '{{index .Config.Labels "org.opencontainers.image.version"}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}')" \\
      "$(docker exec "$c" node /app/scripts/control.mjs health 2>/dev/null | head -c 6000)" \\
      "$(docker exec "$c" node -e ${refreshProbe} 2>/dev/null)"
  done`
  server.registerTool('runner_status', {
    description: descriptionFor(server, 'builtin.tool.kb.runner_status', 'Оператор: состояние раннера моделей (сервис, который запускает Claude и Codex для прода) — версия каждого контейнера, здоровье, выполнен ли вход Claude и Codex, сколько ходов идёт. Один вызов вместо команд на машине раннера. Вход на раннере выполняет только владелец.'),
    inputSchema: {}
  }, guarded('runner_status', () => 'runner status', async () => {
    const found = await probe(deps.runnerAgentId, /llm-runner/i, RUNNER_PROBE)
    if (!('output' in found)) return reply(found, true)
    const services = found.output.split('\n').filter(line => line.startsWith('C\t')).map(line => {
      const [, container = '', state = '', health = '', expiry = ''] = line.split('\t')
      const [version = '', status = '', healthy = ''] = state.split('|')
      let detail: Record<string, any> = {}
      try { detail = JSON.parse(health) } catch { /* A container without the control script reports only its image. */ }
      const login = (provider: string) => detail.login?.[provider] ? { loggedIn: detail.login[provider].loggedIn === true, detail: String(detail.login[provider].detail ?? '').slice(0, 200) } : null
      const refreshTokenExpiresAt = expiry.trim() ? Number(expiry) : detail.login?.claude?.refreshTokenExpiresAt
      let claude: { loggedIn: boolean; detail: string; refreshTokenExpiresAt?: number } | null = login('claude')
      if (Number.isSafeInteger(refreshTokenExpiresAt) && refreshTokenExpiresAt >= 0 && refreshTokenExpiresAt <= 8.64e15) {
        const loggedIn = refreshTokenExpiresAt > (deps.now ?? Date.now)()
        const date = new Date(refreshTokenExpiresAt).toISOString()
        claude = { loggedIn, refreshTokenExpiresAt, detail: loggedIn
          ? `Вход действителен до ${date}` : `Срок входа истёк ${date} — выполните claude login` }
      }
      return { container, version: detail.application?.version ?? (version || null), commit: detail.application?.commit ?? null, status, health: healthy || null,
        activeRuns: typeof detail.activeRuns === 'number' ? detail.activeRuns : null, draining: detail.draining ?? null, claude, codex: login('codex') }
    })
    return reply({ agentId: found.agentId, summary: runnerSummary(services), services })
  }))
  const MODELS_PROBE = `curl -s -m 10 http://127.0.0.1:11434/api/tags; printf '\\n'; curl -s -m 10 http://127.0.0.1:11434/api/ps`
  server.registerTool('local_models', {
    description: descriptionFor(server, 'builtin.tool.kb.local_models', 'Оператор: локальные модели на машине моделей (Ollama на m5) — какие установлены, их размер и какая сейчас загружена в память. Команды ollama на машине нет, используй этот инструмент.'),
    inputSchema: {}
  }, guarded('local_models', () => 'local models', async () => {
    const found = await probe(deps.modelsAgentId, /^m5$/i, MODELS_PROBE)
    if (!('output' in found)) return reply(found, true)
    const [tags = '', loaded = ''] = found.output.split('\n')
    const names = (text: string) => {
      try {
        return ((JSON.parse(text) as { models?: Array<{ name?: unknown; size?: unknown }> }).models ?? []).map(model =>
          ({ name: String(model.name), sizeGb: typeof model.size === 'number' ? Math.round(model.size / 1e8) / 10 : null }))
      } catch { return null }
    }
    const installed = names(tags)
    if (!installed) return reply({ agentId: found.agentId, error: 'ollama_unavailable' }, true)
    return reply({ agentId: found.agentId, installed, loaded: names(loaded) ?? [] })
  }))

  // Instruction laboratory: compare models and instructions on the same tasks.
  if (deps.lab) {
    const lab = deps.lab
    server.registerTool('lab_experiment_start', {
      description: descriptionFor(server, 'builtin.tool.kb.lab_experiment_start', 'Оператор: запустить эксперимент лаборатории инструкций — одни и те же задачи на разных моделях или вариантах инструкций. spec: { name, projectId, tasks: [{ id, title, prompt, checks: [{ kind: "contains"|"not_contains", values: [...] } | { kind: "regex", pattern } | { kind: "tools_called"|"tools_ordered"|"tools_forbidden", values: [...] } | { kind: "max_tool_calls", value }] }], variants: [{ id, provider: "claude"|"codex", model, assistantMode: "chat"|"workspace"|"operator", extraInstructions?, disabledContext? }], repeats?, rehearsal? }. Локальные модели m5 (*-direct) идут через provider "claude". Задачи с действиями запускай с rehearsal: true — изменяющие инструменты тогда не выполняются. Для платных прогонов, включая rehearsal, только после явного согласия пользователя на этот эксперимент передай рядом со spec число confirmedBudgetUsd — согласованный максимум в USD. При budget_not_confirmed покажи estimate.maxCostUsd и запроси согласие, если лимита нет или он недостаточен. Вернёт experimentId для lab_experiment_status.'),
      inputSchema: { spec: z.record(z.string(), z.unknown()), confirmedBudgetUsd: z.number().finite().nonnegative().optional() }
    }, guarded('lab_experiment_start', args => `Запустить эксперимент лаборатории «${String((args.spec as { name?: unknown } | undefined)?.name ?? '').slice(0, 80)}»`, async (args) => {
      const spec = args.spec as Record<string, unknown>
      const { confirmedBudgetUsd } = args
      if (confirmedBudgetUsd !== undefined && spec.confirmedBudgetUsd !== undefined && spec.confirmedBudgetUsd !== confirmedBudgetUsd)
        return reply({ error: 'conflicting_budget_confirmation' }, true)
      const started = await lab.start(actor.userId, confirmedBudgetUsd === undefined ? spec : { ...spec, confirmedBudgetUsd })
      return 'error' in started ? reply(started.error, true) : reply({ experimentId: started.id, status: 'running' })
    }))
    server.registerTool('lab_experiment_status', {
      description: descriptionFor(server, 'builtin.tool.kb.lab_experiment_status', 'Оператор: состояние и итоги эксперимента лаборатории по experimentId (без него — последний эксперимент пользователя): статус, рейтинг вариантов (пройдено, время, цена), анализ и непройденные прогоны с причиной.'),
      inputSchema: { experimentId: z.string().max(64).optional() }
    }, guarded('lab_experiment_status', () => 'lab status', async (args) => {
      const id = typeof args.experimentId === 'string' && args.experimentId ? args.experimentId : await lab.latest(actor.userId)
      const found = id ? await lab.view(actor.userId, id) : null
      if (!found) return reply({ error: 'experiment_not_found' }, true)
      const count = (status: string) => found.runs.filter(run => run.status === status).length
      return reply({
        experimentId: found.experiment.id, name: found.experiment.spec.name, status: found.experiment.status,
        runs: { total: found.runs.length, passed: count('passed'), failed: count('failed'), error: count('error'), running: count('running'), queued: count('queued') },
        summary: found.summary, analysis: found.analysis,
        notPassed: found.runs.filter(run => run.status === 'failed' || run.status === 'error').slice(0, 40).map(run => ({
          task: run.taskId, variant: run.variantId, status: run.status,
          missed: (run.result?.checks ?? []).filter(check => !check.passed).map(check => `${check.kind}: ${check.detail}`.slice(0, 160)),
          answer: redact(String(run.result?.error ?? run.result?.answer ?? '')).slice(0, 300)
        }))
      })
    }))
  }

  server.registerTool('operator_journal', {
    description: descriptionFor(server, 'builtin.tool.kb.operator_journal', 'Оператор: последние действия режима «Оператор» в проекте — кто, какой инструмент, аргументы без секретов, результат.'),
    inputSchema: { limit: z.number().int().min(1).max(100).optional() }
  }, guarded('operator_journal', () => 'journal', async (args) =>
    reply(await deps.db.settings.listOperatorJournal(actor.projectId, typeof args.limit === 'number' ? args.limit : 20))))

  return guard
}

/** Instructions of the operator mode; appended to the prompt of an operator conversation. */
export { OPERATOR_INSTRUCTIONS } from './operatorInstructions.js'
