import type { ItemRun } from './itemEvidence.js'

function deviation(values: (number | null)[]) {
  const xs = values.filter((x): x is number => x !== null && Number.isFinite(x))
  if (xs.length < 5) return null
  const mean = xs.reduce((sum, x) => sum + x, 0) / xs.length
  return Math.sqrt(xs.reduce((sum, x) => sum + (x - mean) ** 2, 0) / xs.length)
}

export function stability(runs: Pick<ItemRun, 'status' | 'costUsd' | 'durationMs'>[]) {
  const count = runs.length
  if (count < 5) return { status: 'insufficient_data', count } as const
  return { status: 'ok', count,
    successRate: runs.filter(r => r.status === 'passed' || r.status === 'completed').length / count,
    costUsdStdDev: deviation(runs.map(r => r.costUsd)),
    durationMsStdDev: deviation(runs.map(r => r.durationMs)) } as const
}
