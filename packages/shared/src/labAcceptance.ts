import type { LabLane, LabRunStatus } from './lab'

export interface LabAcceptanceAttempt {
  status: LabRunStatus
  lane: LabLane
  escalated?: boolean
  costUsd?: number | null
}

type Input = { tasks: readonly { taskId: string; attempts: readonly LabAcceptanceAttempt[] }[] }

export interface LabAcceptance {
  experimentId: string
  specHash: string
  models: string[]
  /** Experiment creation time in Unix milliseconds. */
  date: number
  localShare: { value: number | null; numerator: number; denominator: number }
  costPerSolvedTask: {
    value: number | null
    totalCostUsd: number | null
    solved: number
    reason?: 'no_successes' | 'incomplete_cost'
  }
}

export interface LabAcceptanceHistory {
  history: LabAcceptance[]
}

export function localShare({ tasks }: Input): LabAcceptance['localShare'] {
  const all = new Set<string>()
  const local = new Set<string>()
  for (const { taskId, attempts } of tasks) {
    all.add(taskId)
    if (attempts.some(a => a.status === 'passed' && a.lane === 'gemma' && !a.escalated)) local.add(taskId)
  }
  return { value: all.size ? local.size / all.size : null, numerator: local.size, denominator: all.size }
}

export function costPerSolvedTask({ tasks }: Input): LabAcceptance['costPerSolvedTask'] {
  const successes = new Set<string>()
  let totalCostUsd: number | null = 0
  for (const { taskId, attempts } of tasks) {
    for (const { status, costUsd } of attempts) {
      if (status === 'passed') successes.add(taskId)
      if (costUsd == null || !Number.isFinite(costUsd)) totalCostUsd = null
      else if (totalCostUsd !== null) totalCostUsd += costUsd
    }
  }
  const solved = successes.size
  if (!solved) return { value: null, totalCostUsd, solved, reason: 'no_successes' }
  if (totalCostUsd === null) return { value: null, totalCostUsd, solved, reason: 'incomplete_cost' }
  return { value: totalCostUsd / solved, totalCostUsd, solved }
}
