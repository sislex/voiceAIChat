export type UsageScope = 'work' | 'lab'
export const USAGE_KINDS = ['tool', 'skill', 'scenario', 'instruction', 'context'] as const
export type UsageKind = typeof USAGE_KINDS[number]

export const USAGE_PERIODS = ['today', '7d', '30d', '90d', 'all'] as const
export type UsagePeriod = typeof USAGE_PERIODS[number]
export interface UsageChange { invoked: number | null; sent: number | null }
export interface UsageDay extends UsageChange {
  day: string
  completed: number | null
  failed: number | null
}

export interface StudioUsageQuery {
  /** Inclusive start and exclusive end in epoch milliseconds. */
  from: number
  to: number
  scope: UsageScope
  sort?: UsageSort
  period?: UsagePeriod
  tz?: string
  itemId?: string
  projectId?: string
  kind?: UsageKind
}

export interface UsageCounters {
  attached: number
  sent: number
  invoked: number
  completed: number
  failed: number
  uniqueTurns: number
  lastUsedAt: number | null
  sentBytes: number
}

export interface UsageItem extends UsageCounters {
  source?: 'builtin'
  itemId: string
  kind: UsageKind
}

export interface StudioUsageRow extends UsageItem, UsageMetrics {
  avgPerDay: number
  previous: UsageCounters | null
  change: UsageChange | null
}

export interface StudioUsageResponse extends StudioUsageQuery {
  totals: StudioUsageTotals
  totalTurns: number
  /** Fractions of turns with a captured model snapshot and a recorded configuration. */
  coverage: number
  attachedCoverage: number
  series?: UsageDay[]
  items: StudioUsageRow[]
}

export const USAGE_SORTS = ['demand', 'quality', 'cost', 'problems', 'rare', 'idle', 'savings'] as const
export type UsageSort = typeof USAGE_SORTS[number]
export const USAGE_THRESHOLDS = {
  minCalls: 3, failureRate: 0.3, rareTurns: 2, minTurns: 20, recheckDays: 30
} as const

export interface UsageSignals {
  idle: boolean
  sentNeverInvoked: boolean
  failing: boolean
  rare: boolean
  needsRecheck: boolean
}

export interface StudioUsageTotals {
  /** Uncached input. Cache counters stay null when unavailable. */
  inputTokens: number | null
  cacheReadTokens: number | null
  cacheCreationTokens: number | null
  outputTokens: number | null
  costUsd: number | null
  estimatedCostUsd: number | null
}

export interface UsageSavings {
  tokens: number
  costUsd: number | null
  experimentId: string
  runs: number
}

export interface UsageMetrics extends Omit<StudioUsageTotals, 'costUsd' | 'estimatedCostUsd'> {
  turnsCostUsd: number | null
  turnsEstimatedCostUsd: number | null
  itemCostEstimateUsd: number | null
  successRate: number | null
  avgDurationMs: number | null
  avgInputTokens: number | null
  avgOutputTokens: number | null
  sentTokensEstimate: number | null
  /** At least one share in this row used the UTF-8 byte fallback. */
  estimatedFromBytes: boolean
  signals: UsageSignals
  potentialSavingsTokens: number | null
  potentialSavingsEstimated: true
  confirmedSavings: UsageSavings | null
}
