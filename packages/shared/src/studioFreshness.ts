export const STUDIO_MEMORY = '/api/studio/memory'
export interface StudioMemoryChange {
  action: 'archive' | 'revoke' | 'delete' | 'restore'
  expectedRevision: number
}
export interface StudioMemoryResult {
  id: string
  revision: number
  state: 'archived' | 'revoked' | 'forgotten' | 'active'
  changed?: StudioVersionFreshness['changed']
  report?: StudioRecheckReport
  reason?: 'dependency_missing' | 'tests_unavailable' | 'budget_exhausted' | 'failed' | 'conflict'
}

export const STUDIO_FRESHNESS = '/api/studio/freshness'
export const STUDIO_FRESHNESS_REPORTS = '/api/studio/freshness/reports'

export interface StudioFreshnessDependency {
  kind: 'tool_schema' | 'model' | 'document' | 'item'
  id: string
  hash: string
}

export interface StudioFingerprint {
  itemId: string
  revision: string
  dependencies: StudioFreshnessDependency[]
}

export interface StudioVersionFreshness {
  revision: string
  state: 'fresh' | 'needs_recheck' | 'failed' | 'unknown'
  changed: Array<StudioFreshnessDependency & { currentHash: string | null }>
  recommended: boolean
  pending?: { trigger: 'change' | 'schedule'; reason?: 'budget_exhausted' }
}

export interface StudioFreshness extends Omit<StudioVersionFreshness, 'revision'> {
  itemId: string
  revision: string | null
  versions: StudioVersionFreshness[]
}

export interface StudioFreshnessReports {
  reports: StudioRecheckReport[]
}

export interface StudioRecheckReport {
  itemId: string
  revision: string
  checkedAt: number
  trigger: 'change' | 'schedule' | 'lab'
  result: 'passed' | 'failed'
  costUsd: number
}
