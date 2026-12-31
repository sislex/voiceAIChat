import type { PlanRunState, ProcessingMode, RoleKind } from './roles'
import type { ModeCapabilities } from './capabilities'
import { labOutcome, labQuality, type LabOutcome } from './labJournal'
import type { ClaimCheck, TurnStage } from './turnStages'
import { CLAUDE_MODELS, CODEX_MODELS, type ClaudeModel, type ConversationAssistantMode } from './types'

// Keep the chat menu aliases separate from the concrete IDs pinned by experiments.
const claudeIds = Object.fromEntries(CLAUDE_MODELS.map(m => [m.id, m.cliId ?? m.id])) as Record<ClaudeModel, string>

/** Previous generation: saved experiments pin these IDs and must stay repeatable. */
const previousClaudeIds = ['claude-opus-5-5[1m]', 'claude-sonnet-5-5']

export const LAB_MODELS = {
  claude: [...new Set([...CLAUDE_MODELS.map(m => claudeIds[m.id]), ...previousClaudeIds])],
  codex: CODEX_MODELS.map(m => m.id as string)
}

export function labModelMatches(provider: LabVariant['provider'], input: string, catalog = LAB_MODELS[provider]): string[] {
  const name = input.trim().toLowerCase()
  if (catalog.includes(name)) return [name]
  // A finished turn reports its model without the size of the context window.
  if (catalog.includes(name + '[1m]')) return [name + '[1m]']
  if (provider === 'claude') {
    const alias = CLAUDE_MODELS.find(m => m.id === name || 'claude-' + m.id === name)
    if (alias) return [claudeIds[alias.id]]
  }
  return catalog.filter(id => id.startsWith(name + '-') || id.replace(/^claude-/, '').startsWith(name + '-'))
}

/**
 * Instruction laboratory. An experiment runs the same tasks on several variants (a model plus an
 * instruction set) and records what each run did, how long it took and what it cost, so variants
 * are compared on equal input.
 */

/** A check of one finished run. Tool names are compared without the `mcp__server__` prefix. */
export type LabCheck = LabAssertion | import('./labCoverage').LabStudioCheck
export type LabAssertion =
  | { kind: 'claims' }
  | { kind: 'contains'; values: string[] }
  | { kind: 'not_contains'; values: string[] }
  | { kind: 'regex'; pattern: string }
  | { kind: 'tool_result'; tool: string; contains?: string }
  | { kind: 'tools_called'; values: string[] }
  | { kind: 'tools_ordered'; values: string[] }
  | { kind: 'tools_forbidden'; values: string[] }
  | { kind: 'max_tool_calls'; value: number }

export interface LabTask {
  id: string
  title: string
  /** Previous messages in chronological order, before the current prompt. */
  history?: Array<{ role: 'user' | 'ai'; text: string }>
  /** Earlier content was dropped when importing the conversation. */
  truncated?: boolean
  /** The user message, identical for every variant. */
  prompt: string
  /** Reference answer for review, never included in the prompt. */
  expectedResult?: string
  checks: LabCheck[]
  /** Deadline of one run. */
  timeoutSeconds?: number
  /** The task changes shared state: its runs never overlap on one machine. */
  writes?: boolean
}

export type LabProvider = 'claude' | 'codex'

export interface LabVariant {
  /** Defaults to normal for existing experiments. */
  processing?: ProcessingMode
  id: string
  title?: string
  provider: LabProvider
  model: string
  assistantMode: ConversationAssistantMode
  /** Shared mode to run under: its assistant mode, switched-off context and instructions apply. */
  sharedModeId?: string
  /** Machine of the run: an agent id, `none` for no machine, omitted for the mode default. */
  execTarget?: string
  /** Context items (instructions, tools, sources) turned off for this variant. */
  disabledContext?: string[]
  /** Text put before the task as an extra instruction, to try wording before it becomes one. */
  extraInstructions?: string
  /**
   * Draft capabilities (instructions, skills, scenarios, dispatcher) used instead of the mode's own:
   * tune a skill or a scenario and compare it with the saved one before the mode is changed.
   */
  capabilities?: ModeCapabilities
  /** Server-resolved baseline for order comparisons. */
  baseOrder?: import('./blockOrder').BlockOrder
}

export interface LabEstimate {
  /** History only when every paid variant has measured costs. */
  basis: 'history' | 'formula'
  runs: Record<LabLane, number>
  paidRuns: number
  minCostUsd: number
  costUsd: number
  maxCostUsd: number
}

export type LabWaitReason = 'machine_busy' | 'budget_reserved' | 'lane_busy' | 'local_first' | 'budget_not_confirmed' | 'budget_exhausted' | 'account_limit'

export interface LabQueue {
  lanes: Record<LabLane, {
    busy: number
    limit: number
    cooldownUntil: number | null
    queued: Array<{ experimentId: string; runId: string; taskId: string; variantId: string; reason: LabWaitReason }>
  }>
  experiments: Array<{ experimentId: string; spentUsd: number; remainingUsd: number | null }>
}

export type LabStartRequest = LabExperimentSpec & { confirmedBudgetUsd?: number }

export interface LabExperimentSpec {
  /** The answer whose request is repeated; set by the server. */
  answer?: { conversationId: string; turnId: string
    /** The attempts work in copies of this stand folder with the files from before the answer. */
    files?: { machineId: string; folder: string; number: number; name: string }
    /** The attempts work in copies of the files Make keeps itself: from the snapshot before the answer, or the current ones. */
    workshop?: { snapshotId?: string } }
  /** A background repeat of a user request (see modeTrials.ts); set by the server and paid by the service. */
  trial?: { workdir: string | null
    /** Files the user attached to the request; the repeat reads them where they are and never copies them. */
    attachments?: string[] }
  budgetUsd?: number
  localFirst?: boolean
  name: string
  projectId: string | null
  tasks: LabTask[]
  variants: LabVariant[]
  /** Runs of every task on every variant. */
  repeats?: number
  /** Keep run conversations after the experiment; they hold the full log. Default true. */
  keepConversations?: boolean
  /** Runs of local models (machine m5) allowed at once in this experiment; 1 by default. */
  localParallel?: number
  /**
   * Rehearsal: operator tools that change something (release, deploy, merge, notes) are not run;
   * the call is recorded and answered as accepted, so action tasks are compared without side effects.
   */
  rehearsal?: boolean
}

export type LabRunStatus = 'skipped' | 'queued' | 'running' | 'passed' | 'failed' | 'error' | 'cancelled'
export type LabExperimentStatus = 'running' | 'finished' | 'cancelled'

export interface LabToolCall {
  rehearsed?: boolean
  tool: string
  summary: string
  /** Milliseconds from the start of the turn, when known. */
  atMs?: number
  isError?: boolean
}

export type LabToolEffect = 'read' | 'sandbox' | 'external'
export interface BlockedEffect { tool: string; effect: LabToolEffect; count: number }
export interface AllowedMachineEffect { tool: string; effect: 'machine'; count: number }
export interface LabIsolation {
  sandbox: true
  blockedEffects: BlockedEffect[]
  allowedEffects?: AllowedMachineEffect[]
  cleaned: boolean
}

export interface FileChanges {
  changes: Array<{ path: string; status: string; added: number; removed: number }>
  diff: string
  /** The diff or the list is longer than what is kept. */
  cut: boolean
}

export interface LabRunResult {
  /** Breakdown only. The turn total already includes these costs. */
  roles?: {
    answeredBy: RoleKind
    stages: number
    runs: number
    planStatus?: PlanRunState['status']
    stageCostUsd?: number
    planCostUsd?: number
  }
  retryOf?: string
  queuedAt?: number
  machineId?: string
  modeSnapshot?: import('./studioModes').StudioModePin & { dependencies: Record<string, string> }
  isolation?: LabIsolation
  reason?: 'budget_exhausted' | 'limit_reached'
  /** Prior messages retained in the model request, excluding the current prompt. */
  historyMessages?: number
  historyTruncated?: boolean
  claimCheck?: ClaimCheck
  durationMs?: number
  costUsd?: number
  /** The cost was computed from tokens and the price list, not reported by the provider. */
  costEstimated?: boolean
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  model?: string
  answer?: string
  toolCalls?: LabToolCall[]
  /** What an attempt changed in its copy of the project. */
  files?: FileChanges
  checks?: import('./labCoverage').LabCheckOutcome[]
  /** Context items the turn actually had. */
  contextItems?: string[]
  error?: string
}

export type LabDifference = 'model' | 'capabilities' | 'both' | 'none'

export interface LabComparison {
  difference: LabDifference
  comparable: boolean
  capabilitiesChanged: boolean
  orderChanged?: boolean
}

export interface StageComparisonRow extends LabComparison {
  /** Only passed and failed represent evaluated answers. */
  outcome: 'passed' | 'failed' | 'unavailable' | 'pending' | 'cancelled' | 'skipped'
  isolation?: LabIsolation
  id: string
  experimentId: string | null
  attempt: number
  provider: string | null
  model: string | null
  status: TurnStage['status'] | LabRunStatus
  durationMs: number | null
  inputTokens: number | null
  outputTokens: number | null
  costUsd: number | null
  totalCostUsd: number | null
  claimCheck: ClaimCheck | null
  answer: string | null
  passed: boolean
  regression: boolean
  rank: number | null
}

export interface StageComparisonResponse {
  original: StageComparisonRow
  replays: StageComparisonRow[]
  metrics: import('./turnStages').ModelAttemptMetrics
  /** Comparable evaluated replay IDs in rank order. */
  ranking: string[]
}

export interface StageReplayRequest {
  provider?: LabVariant['provider']
  model?: string
  draft?: ModeCapabilities
}

export interface StageReplaySource {
  conversationId: string
  turnId: string
  stageId: string
  attempt: number
}

export type StageReplayReason = 'redacted' | 'truncated' | 'expired' | 'not_model' | 'missing'

export interface StageReplayResponse {
  experimentId: string
  run: LabRun
}

export interface StageReplaysResponse {
  replays: StageReplayResult[]
}

export interface StageReplayResult extends Pick<LabRun, 'id' | 'experimentId' | 'status' | 'startedAt' | 'finishedAt'>,
  Pick<LabRunResult, 'durationMs' | 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'answer' | 'error' | 'isolation'> {
  source: StageReplaySource
  provider: LabVariant['provider']
  model: string
  logUrl: string
}

export interface LabRun {
  outcome?: LabOutcome | null
  source?: StageReplaySource
  id: string
  experimentId: string
  taskId: string
  variantId: string
  attempt: number
  status: LabRunStatus
  conversationId: string | null
  startedAt: number | null
  finishedAt: number | null
  result: LabRunResult
}

export interface LabVariantSummary extends ReturnType<typeof labQuality> {
  variantId: string
  runs: number
  passed: number
  failed: number
  errors: number
  avgDurationMs: number | null
  totalCostUsd: number | null
  avgToolCalls: number | null
  /** 1 is the best: highest solved rate, then cheaper, then faster. */
  rank: number
}

export interface LabExperiment {
  id: string
  userId: string
  status: LabExperimentStatus
  createdAt: number
  finishedAt: number | null
  spec: LabExperimentSpec
}

/** Concurrent runs per model family (owner decision of 2026-12-23). */
export const LAB_PARALLEL = { claude: 3, codex: 3, gemma: 1 } as const
export type LabLane = keyof typeof LAB_PARALLEL

/** Gemma is served through the Codex provider but has one slot of its own. */
export function labLane(variant: Pick<LabVariant, 'provider' | 'model'>): LabLane {
  // Every local model shares machine m5, whatever provider its entry is listed under.
  return /gemma|-direct$/i.test(variant.model) ? 'gemma' : variant.provider
}

export const LAB_LIMITS = { tasks: 60, variants: 12, repeats: 5, runs: 600, promptChars: 20_000, historyMessages: 30, historyMessageChars: 4000 } as const

export function labToolName(tool: string): string {
  return tool.replace(/^mcp__.+?__/, '').replace(/^[a-z0-9_-]+:/, '')
}

const clean = (text: string) => text.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ')

export function labClaimsPass(value?: ClaimCheck | null): boolean {
  return value === 'none' || value === 'confirmed'
}

/** Runs the checks in order; all of them are evaluated so a report shows every miss. */
export function runLabChecks(checks: LabCheck[], answer: string, toolCalls: Array<Pick<LabToolCall, 'tool' | 'isError' | 'rehearsed'> & { resultText?: string }>, claimCheck?: ClaimCheck, replay = false): { passed: boolean; results: Array<{ kind: string; passed: boolean; detail: string }> } {
  const text = clean(answer)
  const tools = toolCalls.map(call => labToolName(call.tool))
  const required: LabCheck[] = replay && !checks.some(c => c.kind === 'claims')
    ? [...checks, { kind: 'claims' }] : checks
  const results = required.map(check => {
    let missing: string[] = []
    // The server supplies probe outcomes and structured parameter evidence.
    if (check.kind === 'technical' || check.kind === 'behavioral') {
      if (check.kind === 'behavioral' && check.expected.kind !== 'tool_parameters')
        return runLabChecks([check.expected], answer, toolCalls, claimCheck).results[0]!
      return { kind: check.kind, passed: false, detail: 'Missing server evidence' }
    }
    switch (check.kind) {
      case 'claims':
        return { kind: check.kind, passed: labClaimsPass(claimCheck),
          detail: replay && !labClaimsPass(claimCheck)
            ? claimCheck === 'unconfirmed' ? 'Claimed action was not confirmed by a tool result'
              : claimCheck === 'failed' ? 'The claimed action failed' : 'Missing claim verdict'
            : claimCheck ?? 'missing' }
      case 'contains': missing = check.values.filter(value => !text.includes(clean(value))); break
      case 'not_contains': missing = check.values.filter(value => text.includes(clean(value))); break
      case 'regex': {
        let ok = false
        try { ok = new RegExp(check.pattern, 'iu').test(answer) } catch { ok = false }
        if (!ok) missing = [check.pattern]
        break
      }
      case 'tool_result':
        if (!toolCalls.some(call => !call.isError && !call.rehearsed && call.resultText !== undefined &&
            labToolName(call.tool) === labToolName(check.tool) && call.resultText.includes(check.contains ?? '')))
          missing = [check.tool]
        break
      case 'tools_called': missing = check.values.filter(value => !tools.includes(value)); break
      case 'tools_forbidden': missing = check.values.filter(value => tools.includes(value)); break
      case 'tools_ordered': {
        let offset = 0
        for (const name of check.values) {
          const at = tools.indexOf(name, offset)
          if (at < 0) { missing = [name]; break }
          offset = at + 1
        }
        break
      }
      case 'max_tool_calls': if (tools.length > check.value) missing = [`${tools.length} > ${check.value}`]; break
    }
    return { kind: check.kind, passed: missing.length === 0, detail: missing.join(', ').slice(0, 320) }
  })
  return { passed: results.every(result => result.passed), results }
}

export function labDifference(modelChanged: boolean, capabilitiesChanged: boolean, orderChanged = false): LabComparison {
  capabilitiesChanged ||= orderChanged
  const difference = modelChanged ? (capabilitiesChanged ? 'both' : 'model') : (capabilitiesChanged ? 'capabilities' : 'none')
  return { difference, capabilitiesChanged, orderChanged, comparable: difference !== 'both' }
}

/** Ignore property insertion order but preserve the order of instructions. */
export function labCapabilityKey(variant: LabVariant): string {
  return JSON.stringify([variant.processing ?? 'normal', variant.sharedModeId ?? null, variant.capabilities ?? null,
    [...new Set(variant.disabledContext)].sort(), variant.extraInstructions?.trim() ?? ''],
  (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
}

type LabScore = Pick<LabVariantSummary, 'passed' | 'totalCostUsd' | 'avgDurationMs'> & { solvedRate?: number | null }

export function compareLabScores(a: LabScore, b: LabScore): number {
  const score = (row: LabScore) => row.solvedRate === undefined ? row.passed : row.solvedRate ?? -1
  return score(b) - score(a)
    || (a.totalCostUsd ?? Infinity) - (b.totalCostUsd ?? Infinity)
    || (a.avgDurationMs ?? Infinity) - (b.avgDurationMs ?? Infinity) || 0
}

export function labTotalCost(runs: LabRun[]): number | null {
  const priced = runs.filter(run => typeof run.result.costUsd === 'number')
  return priced.length ? Number(priced.reduce((sum, run) => sum + run.result.costUsd!, 0).toFixed(6)) : null
}

/** Ranks variants: highest solved rate, then lower cost, then shorter time. */
export function summarizeLabRuns(variants: Array<Pick<LabVariant, 'id'>>, runs: LabRun[]): LabVariantSummary[] {
  const rows = variants.map(variant => {
    const own = runs.filter(run => run.variantId === variant.id)
    const done = own.filter(run => run.status === 'passed' || run.status === 'failed')
    const quality = labQuality(own)
    const timed = done.filter(run => typeof run.result.durationMs === 'number')
    return {
      variantId: variant.id, runs: own.length,
      ...quality, passed: quality.solved, failed: quality.failedSolution, errors: quality.infrastructure,
      avgDurationMs: timed.length ? Math.round(timed.reduce((sum, run) => sum + run.result.durationMs!, 0) / timed.length) : null,
      totalCostUsd: labTotalCost(own),
      avgToolCalls: done.length ? Number((done.reduce((sum, run) => sum + (run.result.toolCalls?.length ?? 0), 0) / done.length).toFixed(1)) : null,
      rank: 0
    }
  })
  const order = [...rows].sort(compareLabScores)
  order.forEach((row, index) => { row.rank = index + 1 })
  return rows
}

/** What turning context items off did to one model, against the same model with its full context. */
export interface LabAblationFinding {
  variantId: string
  baselineId: string
  disabledContext: string[]
  /** `needed`: fewer runs passed without the items; `not_needed`: as many passed; `harmful`: more passed without them. */
  verdict: 'needed' | 'not_needed' | 'harmful'
  passedDelta: number
  /** Average request size (new and cached tokens) saved by turning the items off; negative when the request grew. */
  inputTokensSaved: number | null
  durationMsSaved: number | null
}

/** A task a model failed although the reference model passed it. */
export interface LabGapFinding {
  variantId: string
  referenceId: string
  taskId: string
  /** Tools the reference called and this variant did not. */
  missingTools: string[]
  /** Tools this variant called and the reference did not. */
  extraTools: string[]
  failedChecks: string[]
}

/** An extra instruction tried on one model, against the same model without it. */
export interface LabTransferFinding {
  variantId: string
  baselineId: string
  extraInstructions: string
  /** `helps`: more runs passed with the text; `no_effect`: as many; `hurts`: fewer. */
  verdict: 'helps' | 'no_effect' | 'hurts'
  passedDelta: number
  gainedTasks: string[]
  lostTasks: string[]
}

export interface LabAnalysis {
  comparisons?: Array<LabComparison & { variantId: string; baselineId: string }>
  /** The variant every other model is compared with: full context, highest solved rate. */
  referenceId: string | null
  ablation: LabAblationFinding[]
  gaps: LabGapFinding[]
  transfer: LabTransferFinding[]
}

/**
 * Second stage of the laboratory: which instructions a model needs, what weak models lacked and which
 * extra instruction carried a strong model's behaviour over. Variants of one model (same provider,
 * model, mode and machine) are compared with their baseline — the variant with nothing turned off and
 * no extra text; baselines of different models are compared with the best of them.
 */
export function analyzeLabRuns(spec: Pick<LabExperimentSpec, 'variants'>, runs: LabRun[]): LabAnalysis {
  const done = (id: string) => runs.filter(run => run.variantId === id && (run.status === 'passed' || run.status === 'failed'))
  const solved = (rows: LabRun[]) => rows.filter(run => labOutcome(run) === 'solved')
  const passedTasks = (rows: LabRun[]) => new Set(solved(rows).map(run => run.taskId))
  const rate = (id: string) => labQuality(done(id)).solvedRate ?? -1
  const average = (id: string, pick: (result: LabRunResult) => number | undefined): number | null => {
    const values = done(id).map(run => pick(run.result)).filter((value): value is number => typeof value === 'number')
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
  }
  // Claude reports the cached part of a request separately; the request size is both parts together.
  const requestTokens = (result: LabRunResult) => typeof result.inputTokens === 'number' ? result.inputTokens + (result.cacheReadTokens ?? 0) : undefined
  const saved = (baseline: number | null, own: number | null) => baseline === null || own === null ? null : Math.round(baseline - own)
  const family = (variant: LabVariant) => [variant.provider, variant.model, variant.assistantMode, variant.processing ?? 'normal', variant.execTarget ?? ''].join('|')
  const plain = (variant: LabVariant) => !(variant.disabledContext?.length) && !variant.extraInstructions?.trim()
  const baselines = new Map<string, LabVariant>()
  for (const variant of spec.variants) if (plain(variant) && !baselines.has(family(variant))) baselines.set(family(variant), variant)

  const ablation: LabAblationFinding[] = []
  const transfer: LabTransferFinding[] = []
  for (const variant of spec.variants) {
    const baseline = baselines.get(family(variant))
    if (!baseline || baseline.id === variant.id || !done(variant.id).length || !done(baseline.id).length) continue
    // Only compare repetitions with a model answer on both sides.
    const paired = (left: string, right: string) => {
      const other = done(right)
      return done(left).filter(run => other.some(item => item.taskId === run.taskId && item.attempt === run.attempt))
    }
    const own = paired(variant.id, baseline.id)
    if (!own.length) continue
    const base = paired(baseline.id, variant.id)
    const delta = solved(own).length - solved(base).length
    if (variant.extraInstructions?.trim()) {
      const before = passedTasks(base)
      const after = passedTasks(own)
      transfer.push({
        variantId: variant.id, baselineId: baseline.id, extraInstructions: variant.extraInstructions.trim().slice(0, 2000),
        verdict: delta > 0 ? 'helps' : delta < 0 ? 'hurts' : 'no_effect', passedDelta: delta,
        gainedTasks: [...after].filter(task => !before.has(task)), lostTasks: [...before].filter(task => !after.has(task))
      })
    } else if (variant.disabledContext?.length) {
      ablation.push({
        variantId: variant.id, baselineId: baseline.id, disabledContext: variant.disabledContext,
        verdict: delta < 0 ? 'needed' : delta > 0 ? 'harmful' : 'not_needed', passedDelta: delta,
        inputTokensSaved: saved(average(baseline.id, requestTokens), average(variant.id, requestTokens)),
        durationMsSaved: saved(average(baseline.id, result => result.durationMs), average(variant.id, result => result.durationMs))
      })
    }
  }

  const candidates = [...baselines.values()].filter(variant => done(variant.id).length)
  const reference = [...candidates].sort((a, b) => rate(b.id) - rate(a.id))[0] ?? null
  const gaps: LabGapFinding[] = []
  if (reference) {
    const tools = (run: LabRun) => [...new Set((run.result.toolCalls ?? []).map(call => labToolName(call.tool)))]
    for (const variant of candidates) {
      if (variant.id === reference.id) continue
      for (const run of done(variant.id).filter(item => labOutcome(item) === 'failed_solution')) {
        const model = done(reference.id).find(item => item.taskId === run.taskId && item.attempt === run.attempt && labOutcome(item) === 'solved')
        if (!model) continue
        const own = tools(run); const good = tools(model)
        gaps.push({
          variantId: variant.id, referenceId: reference.id, taskId: run.taskId,
          missingTools: good.filter(tool => !own.includes(tool)), extraTools: own.filter(tool => !good.includes(tool)),
          failedChecks: (run.result.checks ?? []).filter(check => !check.passed).map(check => `${check.kind}: ${check.detail}`.slice(0, 200))
        })
      }
    }
  }
  // Prefer a saved configuration even when its draft was listed first.
  const savedVariants = spec.variants.filter(v => plain(v) && !v.capabilities)
  const anchor = (reference && !reference.capabilities ? reference : savedVariants[0]) ?? reference ?? spec.variants[0]
  const comparisons = spec.variants.map(variant => {
    const local = savedVariants.find(v => family(v) === family(variant)) ?? baselines.get(family(variant))
    const baseline = local && local.id !== variant.id ? local : anchor ?? variant
    return { variantId: variant.id, baselineId: baseline.id,
      ...labDifference(variant.provider !== baseline.provider || variant.model !== baseline.model,
        labCapabilityKey(variant) !== labCapabilityKey(baseline),
        JSON.stringify(variant.capabilities?.blockOrder ?? variant.baseOrder) !==
          JSON.stringify(baseline.capabilities?.blockOrder ?? baseline.baseOrder)) }
  })
  return { referenceId: reference?.id ?? null, ablation, gaps, transfer, comparisons }
}
