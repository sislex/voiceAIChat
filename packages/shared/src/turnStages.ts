export type TurnStageKind = 'dispatcher' | 'planner' | 'worker' | 'checker' | 'assembly' | 'model' | 'tool' | 'summary'
export type TurnStageStatus = 'completed' | 'error' | 'skipped' | 'cancelled'

export type ActionClass = 'create' | 'update' | 'delete' | 'send' | 'release' | 'run'
export type ClaimCheck = 'none' | 'confirmed' | 'unconfirmed' | 'failed'
export interface ActionClaim {
  text: string
  actionClass: ActionClass
  verdict: Exclude<ClaimCheck, 'none'>
  stageId?: string
  matchedObject?: boolean
}

/** One terminal observation. Times are milliseconds, sizes are UTF-8 bytes.
 * Ordinals follow start order. Unknown measurements stay null. */
/** What one model call was given. Missing on stages recorded before 2026-12-29. */
export interface StageRequest {
  /** Short hash of the instructions: calls with the same value had the same set. */
  instructions?: string
  instructionBytes?: number
  /** Earlier messages of the conversation were in the request. */
  history?: boolean
  /** The current message of the user was in the request. */
  userMessage?: boolean
  /** The instructions demanded a fixed answer format. */
  answerFormat?: boolean
  /** The dispatcher of hybrid mode 2: whether it laid out the request. */
  outline?: boolean
  /** The call continued its own thread, so earlier parts were not sent again by the caller. */
  continued?: boolean
}

/** One request to the model inside a stage: a stage with tools asks the model once before every tool and once after the last. */
export interface ModelCall {
  startedAt: number
  durationMs: number
  /** Input that was not read from the cache. */
  inputTokens: number
  cacheReadTokens: number
  cacheCreationTokens?: number
  outputTokens: number
}

/** The dispatcher that only records its choice: it is not a part of the turn, of its outcome, time or price. */
export const SHADOW_DISPATCHER_ID = 'shadow-dispatcher'

export interface TurnStage {
  /** Calls inside the stage; missing when the runner did not report them. */
  calls?: ModelCall[]
  request?: StageRequest
  parentStageId?: string
  planStageId?: string
  /** What a stage called as a tool answered; kept to compare models on the same task. */
  answer?: string
  reason?: string
  planStageCount?: number
  planDepth?: number
  depth?: number
  title?: string
  modeName?: string
  outcome?: 'answered' | 'forwarded' | 'planned' | 'done' | 'needs_input' | 'failed'
  decision?: import('./dispatchDecision').DispatchDecision
  conversationId: string
  turnId: string
  stageId: string
  attempt: number
  ordinal: number
  kind: TurnStageKind
  startedAt: number
  durationMs: number | null
  /** Recorded model attempt cost, when available. */
  costUsd?: number | null
  provider: string | null
  model: string | null
  status: TurnStageStatus
  errorReason: TurnErrorReason | null
  errorMessage?: string | null
  recovery?: RecoveryDecision | null
  inputTokens: number | null
  cacheReadTokens?: number | null
  cacheCreationTokens?: number | null
  outputTokens: number | null
  inputBytes: number | null
  outputBytes: number | null
  toolName: string | null
  attachedItemIds?: string[]
  claimCheck?: ClaimCheck
  claims?: ActionClaim[]
}

export interface ModelCallMetrics {
  calls: number
  durationMs: number | null
  costUsd: number | null
}

/** Model work only. Nested tools do not add another model call or elapsed time. */
export interface ModelAttemptMetrics {
  firstAttempt: ModelCallMetrics
  repeats: ModelCallMetrics
  total: ModelCallMetrics
}

export interface TurnStagesResponse {
  metrics?: ModelAttemptMetrics
  turnId: string | null
  stages: TurnStage[]
  attempts?: Array<{ attempt: number; hasSnapshot: boolean }>
  limits?: TurnLimits | null
}

export const TURN_ERROR_REASONS = [
  'timeout', 'runner_unavailable', 'connection_lost', 'budget_exhausted',
  'limit_reached', 'cancelled', 'tool_failed', 'provider_busy', 'model_unavailable', 'unknown'
] as const
export type TurnErrorReason = typeof TURN_ERROR_REASONS[number]
export type RecoveryDecision = 'retry' | 'switch_model' | 'stop'

export interface TurnLimits {
  stopReason?: 'limit_reached' | 'budget_exhausted'
  configured: { maxAttempts: number; maxDurationMs: number; maxToolCalls: number; maxCostUsd: number }
  used: { attempts: number; durationMs: number; toolCalls: number; costUsd: number | null }
}
