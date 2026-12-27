export interface SnapshotBlock {
  group?: import('./blockOrder').BlockGroup
  field: 'system' | 'prompt'
  /** Byte range in the original UTF-8 field, before redaction. */
  offset: number
  bytes: number
  itemIds: string[]
  /** Relative UTF-8 weights in itemIds order, before redaction. */
  itemBytes?: number[]
  title: string
  revision?: string
}

export interface SnapshotField<T = string> {
  value: T
  redacted: boolean
  truncated: boolean
}

export type SnapshotContent =
  | { kind: 'model'; orderRevision?: string; blockOrder?: import('./blockOrder').BlockOrder; system: SnapshotField; prompt: SnapshotField; blocks: SnapshotField<SnapshotBlock[]>
      tools: SnapshotField<string[] | null>; response: SnapshotField }
  | { kind: 'dispatcher' | 'planner'; system?: SnapshotField; input: SnapshotField; choice: SnapshotField }
  | { kind: 'tool'; arguments: SnapshotField; result: SnapshotField }

export type TurnStageSnapshot = SnapshotContent & {
  conversationId: string
  turnId: string
  stageId: string
  attempt: number
  createdAt: number
  expiresAt: number
  redacted: boolean
  truncated: boolean
  replayable: boolean
}

export interface TurnStageSnapshotResponse {
  snapshot: TurnStageSnapshot
}
