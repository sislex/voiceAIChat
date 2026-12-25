import type { LabLane, LabRun, LabRunStatus } from './lab'

export type LabOutcome = 'solved' | 'failed_solution' | 'infrastructure' | 'cancelled' | 'skipped'

export function labOutcome({ status, result }: Pick<LabRun, 'status' | 'result'>): LabOutcome | null {
  switch (status) {
    case 'passed':
      return result.claimCheck === 'failed' || result.claimCheck === 'unconfirmed' ||
        result.checks?.some(check => !check.passed) ? 'failed_solution' : 'solved'
    case 'failed': return 'failed_solution'
    case 'error': return 'infrastructure'
    case 'cancelled': case 'skipped': return status
    default: return null
  }
}

export function labQuality(runs: LabRun[]) {
  const outcomes = runs.map(labOutcome)
  const solved = outcomes.filter(value => value === 'solved').length
  const failedSolution = outcomes.filter(value => value === 'failed_solution').length
  const infrastructure = outcomes.filter(value => value === 'infrastructure').length
  const evaluated = solved + failedSolution
  return { solved, failedSolution, infrastructure, evaluated, solvedRate: evaluated ? solved / evaluated : null }
}

export interface LabRunQuery {
  experimentId?: string
  status?: LabRunStatus
  lane?: LabLane
  from?: number
  to?: number
  page: number
  pageSize: number
}

export interface LabJournalEntry extends Omit<LabRun, 'result' | 'source'> {
  experimentName: string
  taskTitle: string
  variantTitle: string
  model: string
  lane: LabLane
  machineId: string | null
  queuedAt: number
  queueMs: number
  durationMs: number
  costUsd: number | null
  costEstimated: boolean
  outcome: LabOutcome | null
  reason: string | null
  retryOf: string | null
}

export interface LabRunPage {
  runs: LabJournalEntry[]
  total: number
  page: number
  pageSize: number
}
