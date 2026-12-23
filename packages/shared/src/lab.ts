import type { ConversationAssistantMode } from './types'

/**
 * Instruction laboratory. An experiment runs the same tasks on several variants (a model plus an
 * instruction set) and records what each run did, how long it took and what it cost, so variants
 * are compared on equal input.
 */

/** A check of one finished run. Tool names are compared without the `mcp__server__` prefix. */
export type LabCheck =
  | { kind: 'contains'; values: string[] }
  | { kind: 'not_contains'; values: string[] }
  | { kind: 'regex'; pattern: string }
  | { kind: 'tools_called'; values: string[] }
  | { kind: 'tools_ordered'; values: string[] }
  | { kind: 'tools_forbidden'; values: string[] }
  | { kind: 'max_tool_calls'; value: number }

export interface LabTask {
  id: string
  title: string
  /** The user message, identical for every variant. */
  prompt: string
  checks: LabCheck[]
  /** Deadline of one run. */
  timeoutSeconds?: number
  /** The task changes shared state: its runs never overlap on one machine. */
  writes?: boolean
}

export type LabProvider = 'claude' | 'codex'

export interface LabVariant {
  id: string
  title?: string
  provider: LabProvider
  model: string
  assistantMode: ConversationAssistantMode
  /** Machine of the run: an agent id, `none` for no machine, omitted for the mode default. */
  execTarget?: string
  /** Context items (instructions, tools, sources) turned off for this variant. */
  disabledContext?: string[]
  /** Text put before the task as an extra instruction, to try wording before it becomes one. */
  extraInstructions?: string
}

export interface LabExperimentSpec {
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
}

export type LabRunStatus = 'queued' | 'running' | 'passed' | 'failed' | 'error' | 'cancelled'
export type LabExperimentStatus = 'running' | 'finished' | 'cancelled'

export interface LabToolCall {
  tool: string
  summary: string
  /** Milliseconds from the start of the turn, when known. */
  atMs?: number
  isError?: boolean
}

export interface LabRunResult {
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
  checks?: Array<{ kind: string; passed: boolean; detail: string }>
  /** Context items the turn actually had. */
  contextItems?: string[]
  error?: string
}

export interface LabRun {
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

export interface LabVariantSummary {
  variantId: string
  runs: number
  passed: number
  failed: number
  errors: number
  avgDurationMs: number | null
  totalCostUsd: number | null
  avgToolCalls: number | null
  /** 1 is the best: most passed, then cheaper, then faster. */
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

export const LAB_LIMITS = { tasks: 60, variants: 12, repeats: 5, runs: 600, promptChars: 20_000 } as const

export function labToolName(tool: string): string {
  return tool.replace(/^mcp__.+?__/, '').replace(/^[a-z0-9_-]+:/, '')
}

const clean = (text: string) => text.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ')

/** Runs the checks in order; all of them are evaluated so a report shows every miss. */
export function runLabChecks(checks: LabCheck[], answer: string, toolCalls: Array<Pick<LabToolCall, 'tool'>>): { passed: boolean; results: Array<{ kind: string; passed: boolean; detail: string }> } {
  const text = clean(answer)
  const tools = toolCalls.map(call => labToolName(call.tool))
  const results = checks.map(check => {
    let missing: string[] = []
    switch (check.kind) {
      case 'contains': missing = check.values.filter(value => !text.includes(clean(value))); break
      case 'not_contains': missing = check.values.filter(value => text.includes(clean(value))); break
      case 'regex': {
        let ok = false
        try { ok = new RegExp(check.pattern, 'iu').test(answer) } catch { ok = false }
        if (!ok) missing = [check.pattern]
        break
      }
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

/** Ranks variants: most passed runs, then lower cost, then shorter time. */
export function summarizeLabRuns(variants: Array<Pick<LabVariant, 'id'>>, runs: LabRun[]): LabVariantSummary[] {
  const rows = variants.map(variant => {
    const own = runs.filter(run => run.variantId === variant.id)
    const done = own.filter(run => run.status === 'passed' || run.status === 'failed')
    const timed = done.filter(run => typeof run.result.durationMs === 'number')
    const priced = done.filter(run => typeof run.result.costUsd === 'number')
    return {
      variantId: variant.id, runs: own.length,
      passed: own.filter(run => run.status === 'passed').length,
      failed: own.filter(run => run.status === 'failed').length,
      errors: own.filter(run => run.status === 'error').length,
      avgDurationMs: timed.length ? Math.round(timed.reduce((sum, run) => sum + run.result.durationMs!, 0) / timed.length) : null,
      totalCostUsd: priced.length ? Number(priced.reduce((sum, run) => sum + run.result.costUsd!, 0).toFixed(6)) : null,
      avgToolCalls: done.length ? Number((done.reduce((sum, run) => sum + (run.result.toolCalls?.length ?? 0), 0) / done.length).toFixed(1)) : null,
      rank: 0
    }
  })
  const order = [...rows].sort((a, b) => b.passed - a.passed
    || (a.totalCostUsd ?? Infinity) - (b.totalCostUsd ?? Infinity)
    || (a.avgDurationMs ?? Infinity) - (b.avgDurationMs ?? Infinity))
  order.forEach((row, index) => { row.rank = index + 1 })
  return rows
}
