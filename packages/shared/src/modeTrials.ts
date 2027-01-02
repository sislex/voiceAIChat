import type { ProcessingMode } from './roles'

/**
 * A trial repeats the request of a user in another mode, in the background and at the cost of the service, and
 * compares the two answers. The user sees and pays for the answer of the chosen mode only.
 */
export const TRIAL_KINDS = ['question', 'search', 'code_change', 'interface', 'page_check', 'operation', 'text', 'other'] as const
export type TrialKind = typeof TRIAL_KINDS[number]
export const TRIAL_COMPLEXITIES = ['simple', 'medium', 'complex'] as const
export type TrialComplexity = typeof TRIAL_COMPLEXITIES[number]
const PROCESSING = ['normal', 'roles', 'dispatcher'] as const satisfies readonly ProcessingMode[]

export interface ModeTrialSettings {
  enabled: boolean
  /** Mode of new conversations. */
  defaultProcessing: ProcessingMode
  /** Mode repeated in the background; a request already made in it is repeated in the default mode. */
  compareWith: ProcessingMode
  /** Share of the requests to repeat, 1–100. */
  sharePercent: number
  /** Repeats of a day stop at this price; the day is counted in UTC. */
  dailyBudgetUsd: number
  excludedConversations: string[]
}
export const DEFAULT_TRIAL_SETTINGS: ModeTrialSettings = { enabled: false, defaultProcessing: 'normal', compareWith: 'normal', sharePercent: 100, dailyBudgetUsd: 20, excludedConversations: [] }

export function parseTrialSettings(value: unknown): ModeTrialSettings | null {
  if (!value || typeof value !== 'object') return null
  const raw = { ...DEFAULT_TRIAL_SETTINGS, ...value as Partial<ModeTrialSettings> }
  const mode = (item: unknown): item is ProcessingMode => PROCESSING.some(known => known === item)
  const conversationId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
  if (!Array.isArray(raw.excludedConversations) ||
      !raw.excludedConversations.every(id => typeof id === 'string' && conversationId.test(id))) return null
  if (typeof raw.enabled !== 'boolean' || !mode(raw.defaultProcessing) || !mode(raw.compareWith) ||
      !Number.isInteger(raw.sharePercent) || raw.sharePercent < 1 || raw.sharePercent > 100 ||
      typeof raw.dailyBudgetUsd !== 'number' || !(raw.dailyBudgetUsd >= 0 && raw.dailyBudgetUsd <= 1000)) return null
  return { enabled: raw.enabled, defaultProcessing: raw.defaultProcessing, compareWith: raw.compareWith, sharePercent: raw.sharePercent, dailyBudgetUsd: raw.dailyBudgetUsd,
    excludedConversations: [...new Set(raw.excludedConversations.map(id => id.toLowerCase()))] }
}

/**
 * compared — both answers count; limited — the repeat could not really act (a machine, a board, a page), so its answer
 * is not judged; failed — the repeat ended with an error; skipped — it was not started.
 */
export type TrialStatus = 'running' | 'compared' | 'limited' | 'failed' | 'skipped'
export interface TrialSide {
  mode: ProcessingMode
  model: string | null
  costUsd: number | null
  durationMs: number | null
  toolCalls: number
  files: number
}
export interface ModeTrial {
  id: string
  createdAt: number
  conversationId: string
  turnId: string
  /** Release that produced both answers: later changes are compared by it. */
  release: string
  /** Where the request was made: make, workspace, operator, chat. */
  place: string
  status: TrialStatus
  /** Why there is no comparison. */
  reason?: string
  kind?: TrialKind
  complexity?: TrialComplexity
  /** A few neutral words about the request, without names and data of the user. */
  topic?: string
  main: TrialSide
  other: TrialSide | null
  /** `none` — the answers are equally good. */
  winner?: ProcessingMode | 'none'
  verdict?: string
  /** Paid by the service: the repeat and the judge. */
  serviceCostUsd: number
}

export interface TrialModeTotals {
  mode: ProcessingMode
  /** Compared requests this mode took part in. */
  runs: number
  better: number
  equal: number
  worse: number
  costUsd: number | null
  durationMs: number | null
}
export interface TrialGroup { key: string; trials: number; modes: TrialModeTotals[] }
export interface TrialSummary {
  requests: number
  compared: number
  statuses: Record<TrialStatus, number>
  reasons: Array<{ reason: string; count: number }>
  serviceCostUsd: number
  modes: TrialModeTotals[]
  byKind: TrialGroup[]
  byComplexity: TrialGroup[]
  byPlace: TrialGroup[]
  byRelease: TrialGroup[]
}

const mean = (values: Array<number | null>) => {
  const known = values.filter((value): value is number => value != null)
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null
}

/** Averages use the same requests for both modes: a request without a price or a time in one of them is left out. */
function totals(trials: ModeTrial[]): TrialModeTotals[] {
  return PROCESSING.flatMap(mode => {
    const own = trials.flatMap(trial => trial.main.mode === mode ? [{ trial, side: trial.main, rival: trial.other! }]
      : trial.other!.mode === mode ? [{ trial, side: trial.other!, rival: trial.main }] : [])
    if (!own.length) return []
    const judged = own.filter(({ trial }) => trial.winner)
    return [{
      mode, runs: own.length, better: judged.filter(({ trial }) => trial.winner === mode).length,
      equal: judged.filter(({ trial }) => trial.winner === 'none').length,
      worse: judged.filter(({ trial }) => trial.winner !== mode && trial.winner !== 'none').length,
      costUsd: mean(own.map(({ side, rival }) => rival.costUsd == null ? null : side.costUsd)),
      durationMs: mean(own.map(({ side, rival }) => rival.durationMs == null ? null : side.durationMs))
    }]
  })
}

function groups(trials: ModeTrial[], key: (trial: ModeTrial) => string | undefined, order?: readonly string[]): TrialGroup[] {
  const found = new Map<string, ModeTrial[]>()
  for (const trial of trials) { const name = key(trial) ?? 'other'; found.set(name, [...found.get(name) ?? [], trial]) }
  const rows = [...found].map(([name, items]) => ({ key: name, trials: items.length, modes: totals(items) }))
  return order ? rows.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)) : rows
}

export function summarizeTrials(trials: ModeTrial[]): TrialSummary {
  const compared = trials.filter(trial => trial.status === 'compared' && trial.other)
  const statuses: TrialSummary['statuses'] = { running: 0, compared: 0, limited: 0, failed: 0, skipped: 0 }
  const reasons = new Map<string, number>()
  for (const trial of trials) {
    statuses[trial.status]++
    if (trial.reason && trial.status !== 'compared') reasons.set(trial.reason, (reasons.get(trial.reason) ?? 0) + 1)
  }
  return {
    requests: trials.length, compared: compared.length, statuses,
    reasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, 10),
    serviceCostUsd: trials.reduce((sum, trial) => sum + trial.serviceCostUsd, 0),
    modes: totals(compared), byKind: groups(compared, trial => trial.kind, TRIAL_KINDS),
    byComplexity: groups(compared, trial => trial.complexity, [...TRIAL_COMPLEXITIES, 'other']), byPlace: groups(compared, trial => trial.place),
    byRelease: groups(compared, trial => trial.release).sort((a, b) => b.key.localeCompare(a.key, 'en', { numeric: true }))
  }
}
