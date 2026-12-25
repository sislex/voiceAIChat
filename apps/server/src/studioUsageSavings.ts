import { labCapabilityKey, type LabRun, type LabVariant, type UsageSavings } from '@voicechat/shared'

function difference(on: LabVariant, off: LabVariant) {
  if (on.model !== off.model || on.provider !== off.provider || on.assistantMode !== off.assistantMode ||
    on.execTarget !== off.execTarget || on.extraInstructions !== off.extraInstructions ||
    labCapabilityKey({ ...on, disabledContext: [] }) !== labCapabilityKey({ ...off, disabledContext: [] })) return
  const enabled = new Set(on.disabledContext)
  const disabled = new Set(off.disabledContext)
  if (disabled.size !== enabled.size + 1 || [...enabled].some(id => !disabled.has(id))) return
  return [...disabled].find(id => !enabled.has(id))
}

/** Mean signed per-run deltas. Only compare matching tasks and repetitions. */
export function labSavings(variants: LabVariant[], runs: LabRun[], enabledRunId?: string) {
  const values = new Map<string, UsageSavings>()
  const done = runs.filter(r => (r.status === 'passed' || r.status === 'failed') && !r.result.error)
  const key = (r: LabRun, variant: string) => JSON.stringify([r.experimentId, r.taskId, r.attempt, r.source, variant])
  const index = new Map(done.map(r => [key(r, r.variantId), r]))
  for (const on of variants) for (const off of variants) {
    const id = difference(on, off)
    if (!id || id === '_unattributed') continue
    for (const run of done) {
      if (run.variantId !== on.id || (enabledRunId !== undefined && run.id !== enabledRunId)) continue
      const other = index.get(key(run, off.id))
      if (!other) continue
      const a = run.result, b = other.result
      if ((a.model ?? on.model) !== (b.model ?? off.model) ||
        a.inputTokens == null || b.inputTokens == null ||
        (a.contextItems && !a.contextItems.includes(id)) || b.contextItems?.includes(id)) continue
      const row = values.get(id) ?? { experimentId: run.experimentId, tokens: 0, costUsd: 0, runs: 0 }
      if (row.experimentId !== run.experimentId) continue
      row.runs += 2
      row.tokens += a.inputTokens + (a.cacheReadTokens ?? 0) - b.inputTokens - (b.cacheReadTokens ?? 0)
      if (row.costUsd === null || a.costEstimated || b.costEstimated || a.costUsd == null || b.costUsd == null) row.costUsd = null
      else row.costUsd += a.costUsd - b.costUsd
      values.set(id, row)
    }
  }
  for (const row of values.values()) {
    row.tokens /= row.runs / 2
    if (row.costUsd !== null) row.costUsd = Number((row.costUsd / (row.runs / 2)).toFixed(8))
  }
  return values
}
