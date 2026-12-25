import type { BlockGroup } from './blockOrder'
import type { SnapshotItem, TurnSnapshotDiff } from './turnSnapshot'

export type RequestDiffReason = 'disabled_in_mode' | 'removed' | 'revision_changed' |
  'not_recorded' | 'condition_not_met' | 'access_revoked' | 'unknown'

export interface RequestDiffBlock {
  group: BlockGroup
  source: string[]
  title: string
  presentBefore: boolean | null
  presentNow: boolean
  /** Snapshot revision hashes include the ordered source IDs and the block text. */
  hashBefore: string | null
  hashNow: string | null
  bytesBefore: number | null
  bytesNow: number | null
  indexBefore: number | null
  indexNow: number | null
  changed: boolean | null
  reason?: RequestDiffReason
}

export interface RequestDiff {
  attempt: number
  identical: boolean
  blocks: RequestDiffBlock[]
  items: Array<{
    id: string
    source: SnapshotItem['source']
    before: string | null
    current: string | null
    reason?: RequestDiffReason
  }>
  gaps: Array<{ field: string; source?: string; reason: RequestDiffReason }>
  blockOrderChanged: boolean | null
  modelChanged: boolean | null
  toolsChanged: boolean | null
  toolsBasis: NonNullable<TurnSnapshotDiff['toolsBasis']>
}
