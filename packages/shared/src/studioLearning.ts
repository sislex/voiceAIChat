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

// Only controlled vocabulary crosses the boundary into the skill library.
export const studioSkillTerms = {
  goal: ['purchase', 'develop', 'verify', 'compare', 'extract', 'summarize', 'diagnose', 'transform'],
  input: ['cart', 'order', 'document', 'table', 'code', 'log', 'request', 'response'],
  output: ['verdict', 'report', 'total', 'list', 'summary', 'patch'],
  algorithm: ['read', 'normalize', 'validate', 'count', 'sum', 'compare', 'deduplicate', 'filter', 'sort', 'test', 'report'],
  tools: ['browser', 'calculator', 'search', 'interpreter', 'reader'],
  conditions: ['offline', 'online', 'read-only', 'empty', 'discount', 'multiple', 'tax', 'shipping']
} as const
export type StudioSkillMethod = {
  [K in keyof typeof studioSkillTerms]: K extends 'algorithm' | 'tools' | 'conditions'
    ? (typeof studioSkillTerms)[K][number][] : (typeof studioSkillTerms)[K][number]
}
export type StudioSkillState = 'observation' | 'candidate' | 'checking' | 'confirmed' | 'published' | 'stale' | 'rejected'
export type StudioSkillDecision = 'new' | 'addition' | 'test' | 'alternative' | 'statistics' | 'reject'
export interface StudioSkillMetrics {
  coverage: number
  trials: number
  quality: number | null
  costUsd: number | null
}
export interface StudioSkillMatch {
  id: string
  scores: Record<keyof StudioSkillMethod, number> & Record<'coverage' | 'quality' | 'price', number | null>
}
export const studioComponentChoices = {
  rule: { type: 'instruction', reason: 'Apply a fixed rule to each response.' },
  data: { type: 'knowledge', reason: 'Retrieve maintained facts when needed.' },
  computation: { type: 'function', reason: 'Repeat a deterministic calculation with explicit inputs.' },
  actions: { type: 'skill', reason: 'Reuse an ordered sequence of actions.' },
  service: { type: 'mcpServer', reason: 'Connect an external service through MCP.' },
  complex: { type: 'scenario', reason: 'Coordinate multiple dependent stages.' },
  style: { type: 'mode', reason: 'Set the response style across tasks.' },
  branching: { type: 'condition', reason: 'Select a path based on a predicate.' }
} as const
export type StudioComponentRequest = { need: keyof typeof studioComponentChoices }
export type StudioComponentChoice = typeof studioComponentChoices[StudioComponentRequest['need']]
export interface StudioRecurringRequest {
  /** Lab runs without a saved conversation are ignored. */
  observations: Array<Pick<StudioAttempt, 'turnId'> & { conversationId?: string | null; method: StudioSkillMethod }>
}
export interface StudioRecurringGroup extends Pick<StudioSkillMethod, 'goal' | 'input' | 'output'> {
  frequency: number
  unresolved: import('./turnStages').TurnStageKind[]
  decision: 'reuse' | 'extend' | 'new'
  skillId: string | null
  component: StudioComponentChoice
}
export interface StudioSkillSharingStatus {
  mode: 'off' | 'tenants' | 'installation'
  enabled: boolean
  moderator: boolean
  reason: 'installation_disabled' | 'tenant_not_allowed' | null
}

export type StudioSkillSharing = { mode: 'private' | 'manual' | 'suggest' }
  | ({ mode: 'automatic' } & Omit<StudioSkillSubmission, 'expectedVersion'>)
export interface StudioSkillProposal {
  sharing?: StudioSkillSharing
  knowledgeId: string
  version: number
  method: StudioSkillMethod
  experimentId?: string
}
export interface StudioSkillSubmission {
  expectedVersion: number
  text: string
  audience: 'everyone'
  consent: boolean
  materialRights: boolean
  aggregates: boolean
}
export interface StudioCubeRequest {
  expectedVersion: number
  consent: boolean
  materialRights: boolean
}
export interface StudioCubeProposal extends StudioCubeRequest {
  audience: 'pilot'
  text: string
}
export interface StudioCubeRun { values: unknown[] }
export type StudioCubeResult = number | 'invalid'
export interface StudioCubeDraft {
  version: number
  method: StudioSkillMethod
  text: string
  isolated: true
  workData: false
  permissions: StudioSkillMethod['tools']
  examples: Array<StudioCubeRun & {
    kind: 'positive' | 'error' | 'boundary'
    expected: StudioCubeResult
  }>
}
export interface StudioCubeComparison {
  budgetPerTask: number
  tasks: number
  baselineSteps: number
  candidateSteps: number
  savedSteps: number
  newErrors: number[]
  independentPassed: boolean
  isolationPassed: boolean
  eligible: boolean
}
export interface StudioCubeReport {
  version: number
  runs: number
  invalidInputs: number
  errors: number
  steps: number
}
export interface StudioCubeReview {
  audience: 'pilot'
  draft: StudioCubeDraft
  comparison: StudioCubeComparison
  report?: StudioCubeReport
}

export interface StudioSkillRevision {
  cube?: StudioCubeReview
  sharingMode?: StudioSkillSharing['mode']
  transfer?: { audience: 'everyone'; text: string; status: 'suggested' | 'submitted'; reviewId?: string }
  id: string
  version: number
  method: StudioSkillMethod
  text: string
  state: StudioSkillState
  decision: StudioSkillDecision
  reason: string
  createdAt: number
  dependency: string
  metrics: StudioSkillMetrics
  matches: StudioSkillMatch[]
  confirmations: string[]
}
export type StudioSkillModeration = { expectedVersion: number; reason: string } & (
  | { action: 'verify'; experimentId: string }
  | { action: 'publish' | 'reject' }
  | { action: 'dependency'; dependency: string }
  | { action: 'rollback'; version: number }
)
export type StudioLibrarySkill = Pick<StudioSkillRevision, 'id' | 'version' | 'method' | 'text' | 'dependency'>
export interface StudioSkillRecommendation extends StudioLibrarySkill {
  metrics: StudioSkillMetrics
  applicability: number
}

export type StudioSkillRoutingQuery = Omit<StudioSkillMethod, 'algorithm'>
export interface StudioSkillDashboard {
  queue: StudioSkillRevision[]
  suggestions: Array<{ task: string; owners: number; state: 'observation' }>
  errors: Array<{ task: string; failures: number }>
  expensiveStages: Array<{ task: string; model: string; costUsd: number; potentialSavingsUsd: number }>
}
export interface StudioSkillInventory {
  items: StudioSkillRevision[]
  submissions: Array<Pick<StudioSkillRevision, 'id' | 'version' | 'state'> & {
    origin: { id: string; version: number }
  }>
}