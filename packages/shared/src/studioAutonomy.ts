export const STUDIO_AUTONOMY_PATH = '/api/studio/autonomy'
export const studioActions = ['search', 'compare', 'add', 'order', 'pay'] as const
export type StudioAction = typeof studioActions[number]
export type StudioLevel = 0 | 1 | 2 | 3 | 4

export interface StudioAutonomyPolicy {
  level: StudioLevel
  scenarioLevel?: StudioLevel
  deny?: StudioAction[]
  expiresAt?: number
  budgetCents?: number
}
export interface StudioAutonomyState {
  policy: StudioAutonomyPolicy
  revision: number
  operations: StudioOperation[]
}

export interface StudioTerms {
  store: string
  productId: string
  quantity: number
  amountCents: number
}
export interface StudioAutonomyGoal extends StudioTerms {
  projectId?: string
  trigger: 'request' | 'chain' | 'event' | 'schedule'
  steps: StudioAction[]
  requestedAdd: boolean
  expiresAt: number
  budgetCents: number
}
export type StudioAutonomyCommand = { operationId: string } & (
  | { action: 'start'; goal: StudioAutonomyGoal }
  | { action: 'stop' }
  | { action: 'confirm' | 'step'; index: number; step: StudioAction; terms: StudioTerms }
)
export interface StudioDecision {
  at: number
  actor: string
  index: number
  policyVersion: string
  confirmed: boolean
  outcome: 'allowed' | 'denied' | 'cancelled' | 'confirmed' | 'unknown' | 'reconciling' | 'completed'
  reason: string
}
export interface StudioOperation {
  operationId: string
  goal: StudioAutonomyGoal
  completed: StudioAction[]
  spentCents: number
  stopped: boolean
  pending?: string
  confirmation?: string
  decisions: StudioDecision[]
}
