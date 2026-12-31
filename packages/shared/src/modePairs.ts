import type { ProcessingMode as AnyMode } from './roles'

/** Pairs compare the ordinary mode with the roles; the dispatcher is measured in the laboratory. */
type ProcessingMode = Exclude<AnyMode, 'dispatcher'>

/**
 * One Make request run in the ordinary and the roles mode at the same time, each on its own stand.
 * The records are kept to learn which mode, stage and model is cheaper, better and faster on real work.
 */
export type PairPurpose = 'dispatch' | 'search' | 'edit' | 'read_for_edit' | 'check' | 'read_for_fix' | 'fix' | 'page' | 'answer'

export interface PairStage {
  purpose: PairPurpose
  /** `log` — the purpose was read from the tool calls; `stage` — the server ran it as a separate stage. */
  source: 'log' | 'stage'
  model?: string | undefined
  reasoning?: string | undefined
  durationMs: number
  calls: number
  errors?: number | undefined
  outputBytes?: number | undefined
  /** Known for separate stages only: one model run serves several purposes of the log. */
  costUsd?: number | undefined
  inputTokens?: number | undefined
  cacheReadTokens?: number | undefined
  outputTokens?: number | undefined
}

export interface PairVariant {
  mode: ProcessingMode
  stand: 'a' | 'b'
  model: string
  conversationId?: string | undefined
  turnId?: string | undefined
  costUsd: number | null
  durationMs: number | null
  files: number
  /** Errors of types and tests that the untouched source does not have; null — the check did not run. */
  newErrors: number | null
  /** No fix was needed after the first check of the variant itself. */
  firstTry?: boolean | undefined
  error?: string | undefined
  stages: PairStage[]
}

export type PairWinner = ProcessingMode | 'none'
export interface PairVerdict { winner: PairWinner; by: 'rule' | 'judge' | 'person'; reason: string; at: number }

export interface ModePairInput {
  conversationId?: string | undefined
  /** The request as the person wrote it. */
  task: string
  kind?: string | undefined
  /** Commits the stands were made from. */
  baseline?: Record<string, string> | undefined
  variants: [PairVariant, PairVariant]
  /** Verdict of a blind judge that saw neither modes nor prices. `none` means equal quality. */
  judge?: { winner: PairWinner; reason: string } | undefined
}

export interface ModePair extends Omit<ModePairInput, 'judge'> {
  id: string
  createdAt: number
  /** Null — the check is incomplete, a person decides. */
  auto: PairVerdict | null
  person: PairVerdict | null
}

/** Prices closer than this are equal: then the faster variant wins. */
const SAME_PRICE = 0.05

/** Broken variants drop out first, then quality, then price, then time. */
export function choosePair({ variants, judge }: Pick<ModePairInput, 'variants' | 'judge'>, at: number): PairVerdict | null {
  const [a, b] = variants
  const passed = variants.filter(item => !item.error && item.files > 0 && item.newErrors === 0)
  if (variants.some(item => !item.error && item.files > 0 && item.newErrors === null)) return null
  if (!passed.length) return { winner: 'none', by: 'rule', reason: 'Ни один вариант не прошёл проверку', at }
  if (passed.length === 1) return { winner: passed[0]!.mode, by: 'rule', reason: 'Второй вариант не прошёл проверку', at }
  if (judge && judge.winner !== 'none') return { winner: judge.winner, by: 'judge', reason: judge.reason, at }
  if (!judge || a.costUsd == null || b.costUsd == null) return null
  const difference = Math.abs(a.costUsd - b.costUsd) / Math.max(a.costUsd, b.costUsd, Number.EPSILON)
  if (difference >= SAME_PRICE) return { winner: (a.costUsd < b.costUsd ? a : b).mode, by: 'rule', reason: 'Качество равное, вариант дешевле', at }
  if (a.durationMs == null || b.durationMs == null) return null
  return { winner: (a.durationMs <= b.durationMs ? a : b).mode, by: 'rule', reason: 'Качество и цена равные, вариант быстрее', at }
}

export interface PairTotals { runs: number; wins: number; passed: number; costUsd: number; durationMs: number; costPerPassedUsd: number | null }
export interface PairStageTotals { mode: ProcessingMode; purpose: PairPurpose; model: string; runs: number; durationMs: number; calls: number; costUsd: number | null }
export interface PairSummary {
  pairs: number
  modes: Record<ProcessingMode, PairTotals>
  stages: PairStageTotals[]
  /** How often a person agreed with the automatic choice, among the pairs that have both. */
  agreement: { agreed: number; compared: number }
}

const mean = (sum: number, count: number) => count ? sum / count : 0

/** Averages per run. A failed run stays in the cost: it was paid for and belongs to the price of a good result. */
export function summarizePairs(pairs: ModePair[]): PairSummary {
  const totals = (mode: ProcessingMode): PairTotals => {
    const runs = pairs.flatMap(pair => pair.variants.filter(item => item.mode === mode))
    const passed = runs.filter(item => !item.error && item.files > 0 && item.newErrors === 0).length
    const cost = runs.reduce((sum, item) => sum + (item.costUsd ?? 0), 0)
    return { runs: runs.length, passed, wins: pairs.filter(pair => (pair.person ?? pair.auto)?.winner === mode).length,
      costUsd: mean(cost, runs.length), durationMs: mean(runs.reduce((sum, item) => sum + (item.durationMs ?? 0), 0), runs.length),
      costPerPassedUsd: passed ? cost / passed : null }
  }
  const groups = new Map<string, PairStageTotals>()
  for (const variant of pairs.flatMap(pair => pair.variants)) for (const stage of variant.stages) {
    const model = stage.model ?? variant.model
    const key = [variant.mode, stage.purpose, model].join('\n')
    const group = groups.get(key) ?? { mode: variant.mode, purpose: stage.purpose, model, runs: 0, durationMs: 0, calls: 0, costUsd: null }
    group.runs++
    group.durationMs += stage.durationMs
    group.calls += stage.calls
    if (stage.costUsd != null) group.costUsd = (group.costUsd ?? 0) + stage.costUsd
    groups.set(key, group)
  }
  const both = pairs.filter(pair => pair.auto && pair.person)
  return { pairs: pairs.length, modes: { normal: totals('normal'), roles: totals('roles') },
    stages: [...groups.values()].map(group => ({ ...group, durationMs: group.durationMs / group.runs, calls: group.calls / group.runs,
      costUsd: group.costUsd == null ? null : group.costUsd / group.runs })),
    agreement: { agreed: both.filter(pair => pair.auto!.winner === pair.person!.winner).length, compared: both.length } }
}
