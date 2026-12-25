import { estimateCostUsd, labLane, type LabEstimate, type LabExperimentSpec } from '@voicechat/shared'

/** Planning scenarios, not a billing cap. Allow for the system prompt and a variable reply. */
export function estimateLab(spec: LabExperimentSpec): LabEstimate {
  const runs = { claude: 0, codex: 0, gemma: 0 }
  const repeats = spec.repeats ?? 1
  let low = 0, expected = 0, high = 0
  for (const task of spec.tasks) {
    const chars = task.prompt.length + (task.history ?? []).reduce((n, m) => n + m.text.length + 8, 0)
    for (const variant of spec.variants) {
      const lane = labLane(variant)
      runs[lane] += repeats
      if (lane === 'gemma') continue
      const input = Math.ceil((chars + (variant.extraInstructions?.length ?? 0)) / 3)
      const price = (extra: number, outputTokens: number) => {
        const usage = { inputTokens: input + extra, outputTokens }
        // Unlisted aliases must still require a non-zero confirmation.
        return repeats * (estimateCostUsd(variant.model, usage) ?? estimateCostUsd('opus-4', usage)!)
      }
      low += price(1000, 256)
      expected += price(4000, 1024)
      high += price(12000, 4096)
    }
  }
  const usd = (n: number) => Math.ceil(n * 1e6) / 1e6
  return { runs, paidRuns: runs.claude + runs.codex, minCostUsd: usd(low), costUsd: usd(expected), maxCostUsd: usd(high) }
}
