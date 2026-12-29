import { planWaves, type PlanForecast, type TurnPlan } from '@voicechat/shared'

export interface PastStage { model: string | null; costUsd: number | null; durationMs: number | null }

/** Fewer earlier stages than this say nothing about the next one. */
const MIN_SAMPLES = 5

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}

/**
 * Whether the user has to see a plan before it runs: it changes something, or stages like these used to cost
 * more than the limit. Without enough earlier stages the cost stays unknown and only a change asks.
 */
export function forecastPlan(plan: TurnPlan, past: PastStage[], models: { read: string; write: string }, limitUsd: number): { ask: boolean; forecast: PlanForecast } {
  const writes = plan.stages.some(stage => stage.access === 'write')
  const known = new Map<string, { costUsd: number; durationMs: number; samples: number }>()
  for (const model of new Set(plan.stages.map(stage => stage.access === 'write' ? models.write : models.read))) {
    // A Claude stage is stored under its full name while the target may hold an alias.
    const rows = past.filter(row => row.costUsd != null && row.durationMs != null && row.model?.includes(model))
    if (rows.length < MIN_SAMPLES) continue
    known.set(model, { costUsd: median(rows.map(row => row.costUsd!)), durationMs: median(rows.map(row => row.durationMs!)), samples: rows.length })
  }
  const stages = new Map(plan.stages.map(stage => [stage.id, known.get(stage.access === 'write' ? models.write : models.read)]))
  if ([...stages.values()].some(value => !value)) return { ask: writes, forecast: { reason: writes ? 'writes' : 'unknown', limitUsd } }
  const costUsd = [...stages.values()].reduce((sum, value) => sum + value!.costUsd, 0)
  const durationMs = planWaves(plan).reduce((sum, wave) => sum + Math.max(...wave.map(stage => stages.get(stage.id)!.durationMs)), 0)
  const expensive = costUsd > limitUsd
  return { ask: writes || expensive, forecast: { reason: writes ? 'writes' : expensive ? 'cost' : 'cheap', limitUsd, costUsd, durationMs,
    samples: [...known.values()].reduce((sum, value) => sum + value.samples, 0) } }
}
