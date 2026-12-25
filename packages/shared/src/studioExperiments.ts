import type { LabExperiment, LabRun, LabVariant, StageReplaySource } from './lab'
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
  phase: StudioTrialRequest['phase']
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
}
