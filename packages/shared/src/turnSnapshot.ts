import type { SnapshotBlock, TurnStage, TurnMeta, BlockOrder } from './index'

export interface SnapshotItem {
  id: string
  revision: string
  hash: string
  text: string
  source: 'skill' | 'scenario' | 'instruction' | 'block' | 'builtin'
}
export interface SnapshotFile {
  id: string
  size: number | null
  hash: string | null
  unavailable?: boolean
}
export interface SnapshotToolSchema {
  name: string
  inputSchema: unknown
  outputSchema?: unknown
}
export interface TurnSnapshotBefore {
  provider: string
  model: string
  parameters: Record<string, unknown>
  coreVersion: string
  items: SnapshotItem[]
  attachedItemIds: string[]
  tools: SnapshotToolSchema[]
  blockOrder?: BlockOrder
  orderRevision: string
  blocks: SnapshotBlock[]
  history: { count: number; lastMessageId: string | null; hash: string }
  files: SnapshotFile[]
  knowledgeRevision?: string
  redacted: boolean
  truncated: boolean
}
export interface TurnSnapshotAfter {
  response: string
  calls: Array<{ stageId: string; tool: string | null; arguments: string; result: string; hash: string; truncated: boolean }>
  changes: Array<{ path: string; kind: 'created' | 'modified' | 'deleted'; size: number }>
  workspaceComplete: boolean
  events: TurnStage[]
  context?: {
    missingBaseline: boolean
    contextTokens?: number
    calls?: Array<import('./contextQuality').ContextTokens & { model?: string; basis: 'stream' | 'child' }>
  }
  metrics: Pick<TurnMeta, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheCreationTokens' | 'costUsd' | 'durationMs'>
  resolvedModel: string | null
  reportedTools: string[] | null
  status: TurnStage['status']
  reason: TurnStage['errorReason']
  redacted: boolean
  truncated: boolean
}
export interface TurnSnapshot {
  before: TurnSnapshotBefore
  after: TurnSnapshotAfter | null
  attempt: number
  complete: boolean
}
export interface TurnSnapshotDiff {
  attempt: number
  items: Array<{ id: string; before: string; current: string | null }>
  files: Array<{ id: string; kind: 'modified' | 'deleted' | 'unavailable' }>
  unavailable: string[]
  blockOrderChanged: boolean
  modelChanged: boolean
  toolsChanged: boolean | null
  toolsBasis?: 'live' | 'last_observed' | 'unavailable'
}
