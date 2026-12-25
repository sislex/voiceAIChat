import type { LabCheck } from './lab'
import type { ClaimCheck, RecoveryDecision } from './turnStages'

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

export type StudioKnowledgeScope = 'personal' | 'project' | 'system'
export interface StudioKnowledgeContent {
  key: string
  goal: string
  conditions: string[]
  text: string
  source: string
  evidence: string[]
  enabled: boolean
}
export interface StudioKnowledgeRevision extends StudioKnowledgeContent {
  id: string
  version: number
  scope: StudioKnowledgeScope
  projectId: string | null
  owner: string
  author: string
  createdAt: number
}
export interface StudioKnowledgeQuery {
  projectId?: string
  q?: string
  task?: string
  explicitKeys?: string[]
}
export interface StudioKnowledgeItem extends StudioKnowledgeRevision {
  audience: 'owner' | 'project-members' | 'everyone'
  editable: boolean
  transferable: boolean
}
export interface StudioKnowledgeWrite extends StudioKnowledgeContent {
  scope: StudioKnowledgeScope
  projectId?: string
  id?: string
  expectedVersion: number
}
export interface StudioKnowledgeTransfer {
  expectedVersion: number
  scope: 'project' | 'system'
  projectId?: string
}
export interface StudioKnowledgeResponse { items: StudioKnowledgeItem[] }

export interface StudioAttemptRef {
  turnId: string
  attempt: number
}
export interface StudioCorrection extends StudioAttemptRef {
  conversationId: string
  messageId: string
}
export type StudioOutcome = 'success' | 'failure' | 'unverified' | 'cancelled'
export interface StudioExample extends StudioAttemptRef {
  conversationId: string
  outcome: StudioOutcome
  evidence: 'journal' | 'check' | null
  stageIds: string[]
  correctionIds: string[]
  recovery: RecoveryDecision | null
  previousAttempt: number | null
  contribution: 'regression-test' | 'verified-example' | 'review'
}
export interface StudioExperienceReport {
  counts: Record<StudioOutcome, number>
  examples: StudioExample[]
  analysis: StudioAttemptRef[]
}
