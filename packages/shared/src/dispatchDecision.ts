export type DispatchSkipReason = 'no_scenarios' | 'disabled_in_mode' | 'lab_run' | 'follow_up' | 'error'
export type DispatchReason = 'model_selected' | 'model_not_selected' | 'best_match' | 'lower_score'
  | 'tie_break' | 'below_threshold' | 'excluded_by_user' | 'error'

export interface DispatchConstraints {
  previewOnly?: boolean
  noCodeChanges?: boolean
}

export interface DispatchRecheckRequest {
  excludedScenarioIds?: string[]
  constraints?: DispatchConstraints
}

export interface DispatchCandidate {
  id: string
  title: string
  /** Count of distinct matching description keywords, never model confidence. */
  score: number
  matchedKeywords: string[]
  previewOnly: boolean
  changesCode: boolean
  result: 'selected' | 'rejected'
  reason: DispatchReason
}

/** Owner preview at POST /api/shared-modes/:id/routing. */
export interface StudioRoutingRequest { text: string }

export interface StudioRouting {
  mode: { id: string | null; name: string }
  scenario: { id: string; title: string } | null
  skills: { id: string; title: string }[]
  tools: string[]
  complexity: 'simple' | 'standard' | 'complex'
  missingInputs: string[]
  next: 'answer' | 'scenario' | 'clarify' | 'plan'
  reason: 'direct' | 'skill_match' | 'scenario_match' | 'higher_quality' | 'lower_cost' | 'required_inputs' | 'multi_step'
}

export interface DispatchDecision {
  routing?: StudioRouting
  method: 'model' | 'keyword' | 'skipped'
  selected: { id: string; title: string } | null
  candidates: DispatchCandidate[]
  requestLength: number
  /** Only the keyword projection uses this threshold. */
  threshold: number
  skipReason?: DispatchSkipReason
  /** Optional diagnostic projection, never used to execute a turn. */
  recalculated?: DispatchDecision
}

export interface DispatchRecheckResponse {
  original: DispatchDecision
  recalculated: DispatchDecision
}
