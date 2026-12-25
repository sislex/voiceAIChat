export type TurnStageKind = 'dispatcher' | 'assembly' | 'model' | 'tool' | 'summary'
export type TurnStageStatus = 'completed' | 'error' | 'skipped' | 'cancelled'

/** One terminal observation. Times are milliseconds, sizes are UTF-8 bytes.
 * Ordinals follow start order. Unknown measurements stay null. */
export interface TurnStage {
  conversationId: string
  turnId: string
  stageId: string
  attempt: number
  ordinal: number
  kind: TurnStageKind
  startedAt: number
  durationMs: number | null
  provider: string | null
  model: string | null
  status: TurnStageStatus
  errorReason: string | null
  inputTokens: number | null
  outputTokens: number | null
  inputBytes: number | null
  outputBytes: number | null
  toolName: string | null
}

export interface TurnStagesResponse {
  turnId: string | null
  stages: TurnStage[]
}
