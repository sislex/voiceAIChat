import type { RecoveryDecision } from './turnStages'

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
