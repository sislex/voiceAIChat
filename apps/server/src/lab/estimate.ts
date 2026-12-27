import { technicalOnly } from './technical.js'
import { ROLE_LIMITS, estimateCostUsd, labLane, labModelMatches, type LabEstimate, type LabExperimentSpec } from '@voicechat/shared'

interface LabCostSample { processing?: string; provider: string; model: string; mode: string; shared: string; cost: number }

/** Each history sample includes the billed cost of system context and cache usage. */
export function estimateLab(spec: LabExperimentSpec, history: readonly LabCostSample[] = []): LabEstimate {
  const samples = new Map<string, number[]>()
  for (const variant of spec.variants) {
    const sameModel = (model: string) => {
      if (model === variant.model) return true
      const matches = labModelMatches(variant.provider, model)
      return matches.length === 1 && matches[0] === variant.model
    }
    const costs = history.filter(row => row.provider === variant.provider && sameModel(row.model) &&
      (row.processing ?? 'normal') === (variant.processing ?? 'normal') &&
      row.mode === variant.assistantMode && row.shared === (variant.sharedModeId ?? '') &&
      Number.isFinite(row.cost) && row.cost > 0).map(row => row.cost).sort((a, b) => a - b)
    if (costs.length) samples.set(variant.id, costs)
  }
  let usedFormula = false
  const runs = { claude: 0, codex: 0, gemma: 0 }
  const repeats = spec.repeats ?? 1
  let low = 0, expected = 0, high = 0
  for (const task of spec.tasks) {
    if (technicalOnly(task)) continue
    const chars = task.prompt.length + (task.history ?? []).reduce((n, m) => n + m.text.length + 8, 0)
    for (const variant of spec.variants) {
      const lane = labLane(variant)
      runs[lane] += repeats
      if (lane === 'gemma') continue
      const costs = samples.get(variant.id)
      if (costs) {
        const mid = Math.floor(costs.length / 2)
        const median = costs.length % 2 ? costs[mid]! : (costs[mid - 1]! + costs[mid]!) / 2
        low += repeats * costs[0]!
        expected += repeats * median
        high += repeats * costs[costs.length - 1]!
        continue
      }
      usedFormula = true
      const input = Math.ceil((chars + (variant.extraInstructions?.length ?? 0)) / 3)
      const price = (extra: number, outputTokens: number) => {
        const usage = { inputTokens: input + extra, outputTokens }
        // Unlisted aliases must still require a non-zero confirmation.
        return 8 * repeats * (estimateCostUsd(variant.model, usage) ?? estimateCostUsd('opus-4', usage)!)
      }
      low += price(1000, 256)
      // Without history the number of calls is unknown. Use the range midpoint for reservations.
      const calls = variant.processing === 'roles' ? ROLE_LIMITS.maxRuns : 1
      expected += price(4000, 1024) * (1 + calls) / 2
      high += price(12000, 4096) * calls
    }
  }
  const usd = (n: number) => Math.ceil(n * 1e6) / 1e6
  const paidRuns = runs.claude + runs.codex
  return { runs, paidRuns, basis: paidRuns && !usedFormula ? 'history' : 'formula', minCostUsd: usd(low), costUsd: usd(expected), maxCostUsd: usd(high) }
}
