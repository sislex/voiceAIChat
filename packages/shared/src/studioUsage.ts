export type UsageScope = 'work' | 'lab'
export const USAGE_KINDS = ['tool', 'skill', 'scenario', 'instruction', 'context'] as const
export type UsageKind = typeof USAGE_KINDS[number]

export interface StudioUsageQuery {
  /** Inclusive start and exclusive end in epoch milliseconds. */
  from: number
  to: number
  scope: UsageScope
  projectId?: string
  kind?: UsageKind
}

export interface StudioUsageRow {
  itemId: string
  kind: UsageKind
  attached: number
  sent: number
  invoked: number
  completed: number
  failed: number
  uniqueTurns: number
  lastUsedAt: number
  sentBytes: number
}

export interface StudioUsageResponse extends StudioUsageQuery {
  totalTurns: number
  /** Fractions of turns with a live model snapshot and a recorded configuration. */
  coverage: number
  attachedCoverage: number
  items: StudioUsageRow[]
}
