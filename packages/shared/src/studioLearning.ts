import type { LabCheck } from './lab'
import type { ClaimCheck } from './turnStages'

export interface StudioAttempt {
  conversationId: string
  turnId: string
  attempt: number
}

export type StudioOrigin =
  | { kind: 'file'; id: string; hash: string | null }
  | { kind: 'website'; stageId: string; origin: string | null }
  | { kind: 'tool'; stageId: string; name: string | null; hash: string }
  | { kind: 'knowledge'; revision: string }
  | { kind: 'history'; hash: string }
  | { kind: 'model'; stageId: string }

export interface StudioLearningSummary extends StudioAttempt {
  summary: string
  sources: StudioOrigin[]
  trust: 'reference'
  canPromoteToSystem: false
}

export interface StudioLearningReview extends StudioLearningSummary {
  status: 'pending' | 'confirmed'
  reason: 'no_answer' | 'incomplete' | 'unsupported_claim' | 'conflict' | 'failed_check'
    | 'no_evidence' | 'journal' | 'independent'
  claimCheck: ClaimCheck | null
  journalStageIds: string[]
  controls: Array<{ criterion: LabCheck; passed: boolean; detail: string }>
}
