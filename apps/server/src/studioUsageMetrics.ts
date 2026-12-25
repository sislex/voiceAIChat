import {
  estimateCostUsd, USAGE_THRESHOLDS as limits, type StudioUsageRow, type TurnMeta,
  type UsageItem, type UsageMetrics, type UsageSort, type StudioUsageTotals
} from '@voicechat/shared'
import type { UsageStage } from './studioUsage.js'

export interface UsageStats extends StudioUsageTotals {
  successes: number
  outcomes: number
  duration: number
  durations: number
  inputs: number
  outputs: number
  share: number | null
  inputCostEstimateUsd?: number | null
  itemCostEstimateUsd?: number | null
  estimatedFromBytes: boolean
  appliedAt: number | null
  firstAt: number
}

export type CountedItem = UsageItem & { stats?: UsageStats }

export function turnStats(stages: UsageStage[], at: number, meta: TurnMeta = {}) {
  const models = stages.filter(s => s.kind === 'model')
  const last = models[models.length - 1]
  const sum = (key: 'inputTokens' | 'cacheReadTokens' | 'cacheCreationTokens' | 'outputTokens' | 'inputBytes') =>
    models.some(s => s[key] != null) ? models.reduce((n, s) => n + (s[key] ?? 0), 0) : null
  const inputTokens = meta.inputTokens ?? sum('inputTokens')
  const cacheReadTokens = meta.cacheReadTokens ?? sum('cacheReadTokens')
  const cacheCreationTokens = meta.cacheCreationTokens ?? sum('cacheCreationTokens')
  const outputTokens = meta.outputTokens ?? sum('outputTokens')
  const model = meta.resolvedModel || last?.model || meta.model
  const duration = meta.durationMs ?? (last?.durationMs != null ? Math.max(0, last.startedAt + last.durationMs - at) : null)
  const success = last?.status === 'completed' && !models.some(s => s.claimCheck === 'unconfirmed' || s.claimCheck === 'failed')
  const estimatedCostUsd = inputTokens === null || outputTokens === null ? null :
    estimateCostUsd(model, { ...meta, inputTokens, outputTokens,
      cacheReadTokens: cacheReadTokens ?? undefined, cacheCreationTokens: cacheCreationTokens ?? undefined }) ?? null
  const stats: UsageStats = {
    inputTokens, cacheReadTokens, cacheCreationTokens, outputTokens, estimatedFromBytes: false,
    costUsd: meta.costUsd ?? null, estimatedCostUsd,
    inputCostEstimateUsd: inputTokens === null ? null : estimateCostUsd(model, {
      ...meta, inputTokens, outputTokens: 0, cacheReadTokens: cacheReadTokens ?? undefined,
      cacheCreationTokens: cacheCreationTokens ?? undefined
    }) ?? null,
    inputs: Number(inputTokens !== null), outputs: Number(outputTokens !== null),
    successes: Number(success), outcomes: Number(!!last || stages.some(s => s.status === 'error' || s.status === 'cancelled')),
    duration: duration ?? 0, durations: Number(duration !== null), share: null, appliedAt: null, firstAt: at
  }
  return { stats, model, requestBytes: sum('inputBytes'), claimCheck: last?.claimCheck, status: last?.status }
}

export function assignStats(items: UsageItem[], stats: UsageStats, requestBytes: number | null, covered: number): CountedItem[] {
  const size = Math.max(requestBytes ?? 0, items.reduce((sum, item) => sum + item.sentBytes, 0))
  // Some providers only report one cache counter. Explicit zero is a measurement.
  const fullInput = stats.inputTokens == null || (stats.cacheReadTokens == null && stats.cacheCreationTokens == null)
    ? null : stats.inputTokens + (stats.cacheReadTokens ?? 0) + (stats.cacheCreationTokens ?? 0)
  return items.map(item => {
    const share = !covered || !size ? null : Math.floor(fullInput === null
      ? item.sentBytes / 4 : fullInput * item.sentBytes / size)
    const estimatedFromBytes = share !== null && fullInput === null && item.sentBytes > 0
    const appliedAt = item.invoked || item.sent ? item.lastUsedAt : null
    const denominator = fullInput ?? Math.max(stats.inputTokens ?? 0, size / 4)
    const itemCostEstimateUsd = share === null || stats.inputCostEstimateUsd == null ? null
      : denominator > 0 ? stats.inputCostEstimateUsd * share / denominator : 0
    return { ...item, stats: { ...stats, appliedAt, share, estimatedFromBytes, itemCostEstimateUsd } }
  })
}

export function addStats(a?: UsageStats, b?: UsageStats): UsageStats | undefined {
  if (!a || !b) return a ?? b
  const sum = (x: number | null, y: number | null) => x === null && y === null ? null : (x ?? 0) + (y ?? 0)
  return {
    inputTokens: sum(a.inputTokens, b.inputTokens), outputTokens: sum(a.outputTokens, b.outputTokens),
    cacheReadTokens: sum(a.cacheReadTokens ?? null, b.cacheReadTokens ?? null),
    cacheCreationTokens: sum(a.cacheCreationTokens ?? null, b.cacheCreationTokens ?? null),
    estimatedFromBytes: a.estimatedFromBytes || b.estimatedFromBytes,
    costUsd: sum(a.costUsd, b.costUsd),
    itemCostEstimateUsd: a.itemCostEstimateUsd == null || b.itemCostEstimateUsd == null
      ? null : a.itemCostEstimateUsd + b.itemCostEstimateUsd,
    estimatedCostUsd: a.estimatedCostUsd === null || b.estimatedCostUsd === null ? null : a.estimatedCostUsd + b.estimatedCostUsd,
    inputs: a.inputs + b.inputs, outputs: a.outputs + b.outputs,
    successes: a.successes + b.successes, outcomes: a.outcomes + b.outcomes,
    duration: a.duration + b.duration, durations: a.durations + b.durations,
    share: sum(a.share, b.share), firstAt: Math.min(a.firstAt, b.firstAt),
    appliedAt: a.appliedAt === null ? b.appliedAt : Math.max(a.appliedAt, b.appliedAt ?? 0)
  }
}

export function totals(s?: UsageStats): StudioUsageTotals {
  return { inputTokens: s?.inputTokens ?? null, outputTokens: s?.outputTokens ?? null,
    cacheReadTokens: s?.cacheReadTokens ?? null, cacheCreationTokens: s?.cacheCreationTokens ?? null,
    costUsd: s?.costUsd ?? null, estimatedCostUsd: s?.estimatedCostUsd ?? null }
}

export function metrics(row: CountedItem, total: number, now: number, history?: Pick<UsageStats, 'firstAt' | 'appliedAt'>): UsageMetrics {
  const s = row.stats
  const { costUsd: turnsCostUsd, estimatedCostUsd: turnsEstimatedCostUsd, ...tokens } = totals(s)
  const idle = row.attached > 0 && !row.sent && !row.invoked
  const sentNeverInvoked = (row.kind === 'tool' || row.kind === 'skill') && row.sent > 0 && !row.invoked
  const last = history?.appliedAt ?? history?.firstAt ?? s?.appliedAt ?? s?.firstAt ?? row.lastUsedAt
  const candidate = idle || sentNeverInvoked
  return {
    ...tokens, turnsCostUsd, turnsEstimatedCostUsd, itemCostEstimateUsd: s?.itemCostEstimateUsd ?? null,
    successRate: s?.outcomes ? s.successes / s.outcomes : null,
    avgDurationMs: s?.durations ? s.duration / s.durations : null,
    avgInputTokens: s?.inputs ? s.inputTokens! / s.inputs : null,
    avgOutputTokens: s?.outputs ? s.outputTokens! / s.outputs : null,
    sentTokensEstimate: s?.share ?? null, estimatedFromBytes: s?.estimatedFromBytes ?? false,
    signals: { idle, sentNeverInvoked,
      failing: row.invoked >= limits.minCalls && row.failed / row.invoked > limits.failureRate,
      rare: row.uniqueTurns <= limits.rareTurns && total >= limits.minTurns,
      needsRecheck: last != null && now - last >= limits.recheckDays * 86400000 },
    potentialSavingsTokens: candidate ? s?.share ?? null : null, potentialSavingsEstimated: true,
    confirmedSavings: null
  }
}

export function sortUsage(items: StudioUsageRow[], sort: UsageSort = 'demand') {
  function score(row: StudioUsageRow) {
    switch (sort) {
      case 'quality': return row.successRate ?? -1
      case 'cost': return row.itemCostEstimateUsd ?? -1
      case 'problems': return Number(row.signals.failing) * 2 + row.failed / (row.invoked || 1)
      case 'rare': return row.signals.rare ? 1 / (1 + row.uniqueTurns) : -row.uniqueTurns
      case 'idle': return Number(row.signals.idle)
      case 'savings': return row.potentialSavingsTokens ?? -1
      default: return row.invoked
    }
  }
  return items.sort((a, b) => score(b) - score(a) || b.uniqueTurns - a.uniqueTurns || a.itemId.localeCompare(b.itemId))
}
