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
  itemId: string
  kind: UsageKind
}

export interface StudioUsageRow extends UsageItem {
  avgPerDay: number
  previous: UsageCounters | null
  change: UsageChange | null
}

export interface StudioUsageResponse extends StudioUsageQuery {
  totalTurns: number
  /** Fractions of turns with a captured model snapshot and a recorded configuration. */
  coverage: number
  attachedCoverage: number
  series?: UsageDay[]
  items: StudioUsageRow[]
}
