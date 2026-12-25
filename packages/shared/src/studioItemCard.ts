import type { StudioItemEditability, StudioItemType } from './studioItems'

export type StudioDependencyStatus = 'ok' | 'missing' | 'no_access' | 'disabled' | 'version_mismatch'
export interface StudioDependency {
  from: string
  type: StudioItemType
  name: string
  reason?: 'not_installed'
  id: string | null
  required: boolean
  status: StudioDependencyStatus
  revision?: string | null
  expectedRevision?: string
}
export interface StudioConflict {
  kind: 'duplicate_instruction' | 'forbidden_tool' | 'ambiguous_tool'
  from: string
  key: string
}
export interface StudioBlockPreview {
  text: string | null
  hash: string | null
  bytes: number | null
  comparison: 'same' | 'changed' | 'not_recorded'
}
export interface StudioItemComposition {
  revision?: string
  recording?: 'recorded' | 'not_recorded'
  id: string
  dependencies: StudioDependency[]
  cycles: string[][]
  conflicts: StudioConflict[]
  preview: StudioBlockPreview
}
export interface StudioItemVersion {
  revision: string
  author: string | null
  createdAt: number | null
  text: string
  hash: string
  comment?: string
}
export interface StudioItemDraft {
  baseRevision: string
  text: string
  comment: string
  updatedAt: number
}
export interface StudioItemVersions extends StudioItemEditability {
  id: string
  currentRevision: string
  versions: StudioItemVersion[]
  draft: (StudioItemDraft & StudioItemEditability) | null
}
export interface StudioVersionDiff {
  from: StudioItemVersion
  to: StudioItemVersion
  changed: boolean
  startLine: number
  removed: string[]
  added: string[]
}

export interface StudioItemRun {
  at: number
  status: string
  model: string | null
  costUsd: number | null
  durationMs: number | null
  inputTokens: number | null
  outputTokens: number | null
  stages: string[]
  source: 'lab' | 'turn'
  conversationId?: string
  turnId?: string
  attempt?: number
  experimentId?: string
  runId?: string
}

export type StudioItemStability =
  | { status: 'insufficient_data'; count: number }
  | { status: 'ok'; count: number; successRate: number; costUsdStdDev: number | null; durationMsStdDev: number | null }

export interface StudioItemResults {
  id: string
  revision: string
  page: number
  pageSize: number
  total: number
  stability: StudioItemStability
  items: StudioItemRun[]
}

export interface StudioItemUsage {
  id: string
  from: number
  to: number
  revision?: string
  modes: Array<{ id: string; name: string; revision: string }>
  scenarios: Array<{ id: string; name: string; revision: string }>
  templates: string[]
  /** Up to ten most recent work stages that sent or invoked the item. */
  recentCalls: Array<Pick<import('./turnStages').TurnStage, 'conversationId' | 'turnId' | 'stageId' | 'attempt' | 'startedAt'>>
  stages: string[]
  models: string[]
  series: Array<import('./studioUsage').UsageDay & { attempts?: number }>
}
