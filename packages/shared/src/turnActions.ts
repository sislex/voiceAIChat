import type { LabTask } from './lab'

export interface TurnActionSelection {
  attempt?: number
  stageId?: string
}

export interface TurnSnapshotRef extends TurnActionSelection {
  conversationId: string
  turnId: string
  attempt: number
}

export interface OpenTurnInStudioResponse {
  href: string
  snapshotRef: TurnSnapshotRef
}

export type CapabilityDraftKind = 'instruction' | 'skill' | 'scenario'
export type SaveTurnRequest = TurnActionSelection & { name: string } & (
  | { kind: 'test' }
  | { kind: 'reference'; taskId: string }
  | { kind: CapabilityDraftKind; targetModeId: string }
)

export interface SaveTurnResponse {
  kind: SaveTurnRequest['kind']
  id: string
  href: string
  sourceRef: TurnSnapshotRef
}

export interface ModeCapabilityDraft {
  id: string
  targetModeId: string
  kind: CapabilityDraftKind
  name: string
  text: string
  sourceRef: TurnSnapshotRef
}

export interface SavedLabTask {
  task: LabTask
  sourceRef: TurnSnapshotRef
  expectedSourceRef: TurnSnapshotRef
}

export type TurnActionReason = 'no_snapshot' | 'not_owner' | 'not_admin' | 'no_editable_mode'
  | 'stage_not_replayable' | 'no_result' | 'no_user_message' | 'prompt_too_long'
export type TurnActionState = { available: true } | { available: false; reason: TurnActionReason }
export interface TurnActionsResponse {
  actions: Record<'open-in-studio' | 'replay' | SaveTurnRequest['kind'], TurnActionState>
}
