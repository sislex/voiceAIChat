import type { LabRun, LabVariant, StudioComparisonView, StudioExperimentView, StudioTrialResult } from '@voicechat/shared'
import { differences, measure } from './experiments.js'

const bytes = (v: LabVariant) => Buffer.byteLength(v.extraInstructions ?? '')
const key = (r: LabRun) => JSON.stringify([r.taskId, r.attempt])
const passed = (runs: LabRun[]) => new Set(runs.filter(r => r.status === 'passed').map(key))

function scoreBatch(batch: StudioTrialResult, variant: LabVariant, recovery?: StudioTrialResult) {
  const rows = batch.runs.filter(r => r.variantId === variant.id)
  const retries = new Set(rows.map(r => r.result.retryOf))
  const final = rows.filter(r => !retries.has(r.id))
  const failed = new Set(final.filter(r => r.status === 'failed').map(r => r.taskId))
  const rescues = recovery?.runs.filter(r => failed.has(r.taskId)) ?? []
  const recoveryUsd = measure(batch.experiment,
    [...rows.filter(r => retries.has(r.id)), ...rescues], 0).metrics.costUsd
  const expected = batch.experiment.spec.tasks.length * (batch.experiment.spec.repeats ?? 1)
  const complete = final.length === expected && final.every(r => r.status === 'passed' || r.status === 'failed')
  return { final, recoveryUsd, complete, rescues }
}

export function comparison(view: StudioExperimentView, comparisonId: string): StudioComparisonView {
  const all = view.trials.filter(t => t.comparison?.comparisonId === comparisonId)
  const batches = all.filter(t => t.comparison!.phase !== 'recovery')
  const first = batches[0]!
  const plan = first.comparison!.plan!
  const done = all.every(t => t.experiment.status === 'finished')
  const suite = batches.at(-1)!.comparison!.phase === 'suite'
  const next = !done || suite ? null : batches.length === 1 ? 'independent' :
    batches.length < plan.dependentModeIds.length + 2 ? 'mode' : 'suite'
  const variants = first.experiment.spec.variants
  const scores = variants.map((variant, index) => {
    const control = variants[index - index % 2]!
    let regression = false
    let eligible = done && suite
    let suiteDelta, suiteDeltaBytes
    let recoveryUsd: number | null = 0
    const outcomes: LabRun[] = []
    const costs: LabRun[] = []
    for (const batch of batches) {
      const rescue = all.find(t => t.comparison?.recoveryOf === batch.experimentId)
      const result = scoreBatch(batch, variant, rescue)
      const reference = scoreBatch(batch, control)
      const successes = passed(result.final)
      const expected = passed(reference.final)
      if (batch.comparison!.phase === 'suite') {
        for (const id of passed(view.baseline.runs)) expected.add(id)
        const full = measure(batch.experiment, batch.runs.filter(r => r.variantId === variant.id), 0).metrics
        full.quality = measure(batch.experiment, result.final, 0).metrics.quality
        suiteDelta = differences(view.baseline.metrics, full)
        suiteDeltaBytes = bytes(variant) - bytes(view.baseline.experiment.spec.variants[0]!)
      }
      if ([...expected].some(id => !successes.has(id))) regression = true
      if (!result.complete || !reference.complete || successes.size < view.minQuality * result.final.length)
        eligible = false
      if (result.recoveryUsd == null) recoveryUsd = null
      else if (recoveryUsd != null) recoveryUsd += result.recoveryUsd
      outcomes.push(...result.final.map(r => ({ ...r, taskId: batch.experimentId + ':' + r.taskId })))
      costs.push(...batch.runs.filter(r => r.variantId === variant.id), ...result.rescues)
    }
    const metrics = measure(first.experiment, costs, 0).metrics
    const quality = measure(first.experiment, outcomes, 0).metrics
    metrics.quality = done ? quality.quality : null
    metrics.stability = done ? quality.stability : null
    return { variant, bytes: bytes(variant), metrics, recoveryUsd, regression, suiteDelta, suiteDeltaBytes,
      eligible: eligible && !regression && metrics.costUsd != null }
  })
  const candidates = scores.map((s, index) => {
    const before = scores[index - index % 2]!
    return { ...s, delta: differences(before.metrics, s.metrics), deltaBytes: s.bytes - before.bytes }
  })
  const winner = candidates.filter(s => s.eligible).sort((a, b) =>
    a.metrics.costUsd! - b.metrics.costUsd! || b.metrics.quality! - a.metrics.quality! || a.bytes - b.bytes)[0]
  return { comparisonId, batches: all.map(t => t.experimentId), next, candidates, winnerId: winner?.variant.id ?? null }
}
