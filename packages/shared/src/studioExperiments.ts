import type { LabExperiment, LabRun, LabTask, LabVariant, StageReplaySource } from './lab'
import type { TurnStage } from './turnStages'

export const STUDIO_GOALS = ['quality', 'stability', 'costUsd', 'durationMs', 'tokens', 'turns', 'tools'] as const
export type StudioGoal = typeof STUDIO_GOALS[number]

/** One immutable policy per completed Lab baseline. Quality is the fraction of passing runs. */
export interface StudioExperimentPolicy {
  baselineId: string
  goal: StudioGoal
  minQuality: number
  maxAttempts: number
  budgetUsd: number
}

export type StudioTrialRequest = (
  | { phase: 'manual'; variant: LabVariant }
  | { phase: 'stage'; runId: string; source: StageReplaySource; variant: LabVariant }
  | { phase: 'dependents' | 'full'; previousId: string }
) & { confirmedBudgetUsd: number }

export interface StudioTrial {
  phase: StudioTrialRequest['phase'] | 'comparison'
  comparison?: StudioComparisonBatch
  experimentId: string
  previousId?: string
  source?: StageReplaySource
  runId?: string
  reservedUsd: number
}

export interface StudioDiagnosis {
  runId: string
  passingRunId?: string
  source: StageReplaySource
  hypothesis: string
  suggestions: ('remove' | 'text' | 'examples' | 'items' | 'model' | 'schema' | 'split' | 'merge')[]
  dependents: string[]
}

export interface StudioMeasurement {
  experiment: LabExperiment
  runs: LabRun[]
  metrics: Record<StudioGoal, number | null>
  meetsQuality: boolean
}

export interface StudioTrialResult extends StudioTrial, StudioMeasurement {
  delta: Record<StudioGoal, number | null>
  dependencies?: Array<{ stageId: string; status: TurnStage['status'] | 'missing' }>
}

export interface StudioExperimentView extends StudioExperimentPolicy {
  baseline: StudioMeasurement
  diagnoses: StudioDiagnosis[]
  trials: StudioTrialResult[]
  remainingUsd: number
  remainingAttempts: number
  comparisons?: StudioComparisonView[]
  published?: StudioPublishedEdition
  previousEditions?: StudioPublishedEdition[]
}

export interface StudioSkillCall {
  tool: string
  parameters: Record<string, unknown>
  schema: Record<string, string>
}

export interface StudioTransfer {
  runId: string
  instruction: string
  steps: StudioSkillCall[]
  mistakes: string[]
  recovery: string[]
  forbidden: string[]
  operation?: { tools: string[]; observations: number }
  instructions: Record<'small' | 'local', string>
}

export interface StudioComparisonPlan {
  /** Optional for custom instructions supplied on every target. */
  runId?: string
  targets: Array<Pick<LabVariant, 'provider' | 'model'> & { instructions?: string }>
  examples: LabTask[]
  independent: LabTask[]
  dependentModeIds: string[]
}

export type StudioComparisonAction = (
  | { action: 'start'; plan: StudioComparisonPlan }
  | { action: 'advance'; comparisonId: string }
  | { action: 'recover'; comparisonId: string; confirmStrong: true }
) & { confirmedBudgetUsd: number }

export type StudioComparisonRequest = StudioComparisonAction
  | { action: 'publish'; comparisonId: string; variantId: string }
  | { action: 'cancel'; comparisonId: string }
  | { action: 'rollback' }

export type StudioComparisonPhase = 'examples' | 'independent' | 'mode' | 'suite'
export interface StudioComparisonBatch {
  comparisonId: string
  phase: StudioComparisonPhase | 'recovery'
  plan?: StudioComparisonPlan
  modes?: Array<{ id: string; version: number }>
  modeId?: string
  recoveryOf?: string
}

export interface StudioCandidateScore {
  variant: LabVariant
  bytes: number
  metrics: StudioMeasurement['metrics']
  delta: StudioMeasurement['metrics']
  deltaBytes: number
  recoveryUsd: number | null
  suiteDelta?: StudioMeasurement['metrics']
  suiteDeltaBytes?: number
  regression: boolean
  eligible: boolean
}

export interface StudioComparisonView {
  comparisonId: string
  batches: string[]
  next: StudioComparisonPhase | null
  candidates: StudioCandidateScore[]
  winnerId: string | null
}

export interface StudioPublishedEdition {
  experimentId: string
  variant: LabVariant
}
