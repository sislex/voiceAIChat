export const TURN_DIAGNOSIS_CODES = [
  'instruction_skipped', 'instruction_conflict', 'wrong_tool', 'bad_arguments',
  'permission_denied', 'file_missing', 'tool_unavailable', 'limit_reached', 'connection_failure', 'knowledge_gap', 'context_overload', 'check_failed'
] as const

export type TurnDiagnosisCode = typeof TURN_DIAGNOSIS_CODES[number]

export interface TurnDiagnosis {
  code: TurnDiagnosisCode
  recommendation: string
  stageId: string
  attempt: number
  itemId?: string
  experimentId?: string
  replayId?: string
  confidence: 'confirmed' | 'hypothesis'
  /** Only normalized signals and measurements. */
  evidence: {
    signal: string
    inputTokens?: number
    windowTokens?: number
    checkIndex?: number
  }
}

export type TurnDiagnosisResponse = TurnDiagnosis[]
export interface ConfirmTurnDiagnosisRequest { replayId: string }
