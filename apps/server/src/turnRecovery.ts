import { TURN_ERROR_REASONS, estimateCostUsd, type RecoveryDecision, type TurnErrorReason,
  type TurnLimits, type CapabilitySelection, type TurnMeta } from '@voicechat/shared'
import { roleRunLimit } from './roles/limit.js'
import { turnLimits } from './config.js'
import { isProjectSyncMessage } from './projectSync.js'

export const preparationErrors = {
  noModels: 'WARNING: Для выбранного движка нет доступных моделей.',
  selectModel: 'WARNING: Выберите модель: запрос не отправлен.',
  delegationDenied: 'Нет разрешения на выполнение делегированного запроса.'
}

export function publicPreparationError(message?: string | null): boolean {
  return !!message && (Object.values(preparationErrors).includes(message) || isProjectSyncMessage(message))
}

export function errorReason(message: string): TurnErrorReason {
  const value = message.trim().toLowerCase()
  const exact = TURN_ERROR_REASONS.find(reason => reason === value)
  if (exact) return exact
  if (/cancelled|canceled|aborted|отменен|отменён/.test(value)) return 'cancelled'
  if (/budget.exhausted|insufficient.credit|бюджет.*исчерпан/.test(value)) return 'budget_exhausted'
  if (/limit.reached|limit.exceeded|rate.limit|лимит.*исчерпан|слишком много одновременных ходов|ошибку 429/.test(value)) return 'limit_reached'
  // The runner replied. The detail may itself mention a timeout or ECONNREFUSED.
  if (/model endpoint is unreachable|\bmodel_unavailable\b|модель .*сейчас недоступна/.test(value)) return 'model_unavailable'
  if (/timeout|timed out|etimedout|тайм-аут/.test(value)) return 'timeout'
  if (/runner_error|runner.*(unavailable|offline|not available|not connected)|no available runner|econnrefused|исполнитель.*(?:недоступен|не настроен|вернул ошибку 50[234])|нет доступного исполнителя|адрес исполнителя.*не разрешается|не удалось связаться с исполнителем|канал инструментов.*недоступен/.test(value)) return 'runner_unavailable'
  if (/disconnect|connection.*(lost|closed|reset)|econnreset|socket hang up|соединение.*(потеряно|разорвано|оборвалось)/.test(value)) return 'connection_lost'
  if (/tool_error|missing_result|tool.failed/.test(value)) return 'tool_failed'
  // The provider refused before any work: too many requests at the moment, not a spent limit of the account.
  if (/\b429\b|too many requests/.test(value)) return 'provider_busy'
  return 'unknown'
}

/** Text for the user; the raw connection error names neither the model nor the way out. */
export function modelUnavailableMessage(model: string): string {
  const [, family, version] = /^(qwen|gemma|inkling)-(\d+(?:-mini)?)/.exec(model) ?? []
  const name = family ? family[0].toUpperCase() + family.slice(1) + ' ' + version.replace('-', ' ') : model
  return `Модель ${name} сейчас недоступна: компьютер, на котором она работает, выключен или не в сети. Вопрос сохранён — выберите другую модель или повторите позже.`
}

type Exhaustion = 'budget_exhausted' | 'limit_reached'
export function exhausted({ configured: c, used: u }: TurnLimits): Exhaustion | null {
  if (u.costUsd !== null && u.costUsd >= c.maxCostUsd) return 'budget_exhausted'
  if (u.durationMs >= c.maxDurationMs || u.toolCalls >= c.maxToolCalls) return 'limit_reached'
  return null
}

export function recoveryDecision(reason: TurnErrorReason, attempt: number, limits: TurnLimits): RecoveryDecision {
  if (exhausted(limits) || limits.used.toolCalls > 0) return 'stop'
  // Nothing was done yet, so one repeat after a pause is safe; a second refusal needs another model, not a higher limit.
  if (reason === 'provider_busy') return attempt === 1 && limits.configured.maxAttempts > 1 ? 'retry' : 'switch_model'
  if (attempt >= limits.configured.maxAttempts) return 'stop'
  if (reason === 'runner_unavailable' || reason === 'timeout') return 'retry'
  // The machine with the model is off: a repeat waits for the same connection again.
  if (reason === 'unknown' || reason === 'model_unavailable') return 'switch_model'
  // An interrupted stream may already have executed operations at the provider.
  return 'stop'
}

export interface ResumeTurn {
  selection: CapabilitySelection | null
  turnId: string
  startedAt: number
  limits: TurnLimits
  /** Files of the stand already changed by the failed attempt. */
  note?: string
}

/** Only Claude stream results carry a session counter. Settlements are already per run. */
export function claudeTurnCost(meta: TurnMeta, resumed: string | null, actual: string | null,
  previous: number | null): TurnMeta {
  const total = meta.claudeSessionCostUsd
  if (total == null) return meta
  // The counter of a resumed session goes on only while the CLI still has the state of its last run; on a clean
  // runner it starts again. The tokens belong to this turn alone, so the nearer reading of the counter is the right one.
  const own = estimateCostUsd(meta.resolvedModel ?? meta.model, meta)
  const restarted = own != null && own > 0 && (previous === null || total < previous || Math.abs(total - own) < Math.abs(total - previous - own))
    // An unknown start is accepted only when the counter clearly shows one turn.
    && (previous !== null || Math.abs(total - own) < own / 2)
  const base = !resumed || (actual && actual !== resumed) || restarted ? 0 : previous
  const result = { ...meta }
  if (base === null || base < 0 || !Number.isFinite(total) || total < base) {
    delete result.costUsd
  } else {
    // Additional web charges are already per run.
    result.costUsd = Number(((meta.costUsd ?? total) - base).toFixed(12))
  }
  return result
}

/** Only tool-free attempts can be resumed, so their accumulated tool count is zero. */
export class TurnBudget {
  readonly startedAt: number
  readonly attempt: number
  private readonly configured: TurnLimits['configured']
  private readonly prior: number | null
  readonly roleRuns = roleRunLimit(true)
  private readonly reservations = new Map<string, number>()
  get reservedUsd() {
    return [...this.reservations.values()].reduce((sum, cost) => sum + cost, 0)
  }

  /** Reservations affect admission only. Snapshots report actual spend. */
  reserve(key: string, estimate: number) {
    if (!Number.isFinite(estimate) || estimate < 0 || this.reservations.has(key) ||
        this.knownCost() + this.reservedUsd + estimate > this.configured.maxCostUsd) return false
    this.reservations.set(key, estimate)
    return true
  }

  settle(key: string, costUsd?: number) {
    this.reservations.delete(key)
    if (costUsd != null) this.record(key, { costUsd })
  }

  private readonly costs = new Map<string, number>()
  private readonly unknown = new Set<string>()
  private tools = 0
  private sawToolResult = false
  private attempts: number
  readonly cancellation = new AbortController()
  get stopped() { return this.cancellation.signal.aborted }

  constructor(resume?: ResumeTurn) {
    this.startedAt = resume?.startedAt ?? Date.now()
    this.configured = resume?.limits.configured ?? turnLimits()
    this.prior = resume ? resume.limits.used.costUsd : 0
    this.attempts = resume?.limits.used.attempts ?? 0
    this.attempt = this.attempts + 1
    this.tools = resume?.limits.used.toolCalls ?? 0
  }

  get remaining() { return this.configured.maxDurationMs - (Date.now() - this.startedAt) }

  snapshot(): TurnLimits {
    return { configured: this.configured, used: {
      durationMs: Math.max(0, Date.now() - this.startedAt), attempts: this.attempts,
      toolCalls: this.tools, costUsd: this.unknown.size || this.prior === null ? null : this.knownCost()
    } }
  }

  siteCost() {
    return this.costs.has('model') ? this.snapshot().used.costUsd : null
  }

  private knownCost() {
    return [...this.costs.values()].reduce((a, b) => a + b, this.prior ?? 0)
  }

  unknownCost(key: string) {
    this.costs.delete(key)
    this.unknown.add(key)
  }

  record(key: string, usage?: TurnMeta, model?: string | null) {
    if (!usage) return
    if (usage.claudeSessionCostUsd != null && usage.costUsd == null) {
      this.unknownCost(key)
      return
    }
    if (usage.costUsd == null && usage.inputTokens == null && usage.outputTokens == null &&
        usage.cacheReadTokens == null && usage.cacheCreationTokens == null) return
    const cost = usage.costUsd ?? estimateCostUsd(usage.resolvedModel || model || usage.model, usage)
    if (cost != null && Number.isFinite(cost) && cost >= 0) {
      this.unknown.delete(key)
      this.costs.set(key, cost)
    }
  }

  beginModel() { this.attempts = this.attempt }
  tool() { this.tools++ }
  result() { this.sawToolResult = true }
  get hasTools() { return this.sawToolResult || this.tools > 0 }
  limit(): Exhaustion | null { return this.knownCost() >= this.configured.maxCostUsd ? 'budget_exhausted' :
    this.attempt > this.configured.maxAttempts ? 'limit_reached' : exhausted(this.snapshot()) }
}
