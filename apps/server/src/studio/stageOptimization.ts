import { isDeepStrictEqual } from 'node:util'
import type { LabRun, LabVariant, StudioDiagnosis, TurnStage } from '@voicechat/shared'
import { turnStats } from '../studioUsageMetrics.js'

export function diagnose(run: LabRun, runs: LabRun[], stages: TurnStage[]): StudioDiagnosis[] {
  const passing = runs.find(r => r.taskId === run.taskId && r.status === 'passed' && r.id !== run.id)
  return stages.filter(s => s.kind === 'model').map(stage => {
    const { conversationId, turnId, stageId, attempt } = stage
    const later = downstream(stages, stage)
    const failure = [stage, ...later].find(s => s.status === 'error')
    const check = run.result.checks?.find(c => !c.passed)
    const excess = passing && run.result.toolCalls && passing.result.toolCalls &&
      run.result.toolCalls.length > passing.result.toolCalls.length
    const hypothesis = failure ? failure.stageId + ': ' + (failure.errorReason ?? 'execution error')
      : excess ? 'More tool calls than the passing run'
      : check ? 'Output may violate the ' + check.kind + ' criterion'
      : run.status !== 'passed' ? 'Model or input may be unsuitable' : 'Review redundant context'
    return { runId: run.id, passingRunId: passing?.id, source: { conversationId, turnId, stageId, attempt },
      hypothesis, suggestions: failure || excess ? ['remove', 'items', 'schema', 'split', 'model']
        : ['text', 'examples', 'model', 'merge'], dependents: later.map(s => s.stageId) }
  })
}

// Count a single changed field or a single insertion/deletion, including nested scenario steps.
function edits(a: unknown, b: unknown): number {
  if (isDeepStrictEqual(a, b)) return 0
  if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) {
    const [large, small] = a.length > b.length ? [a, b] : [b, a]
    if (large.length !== small.length + 1) return 2
    const index = large.findIndex((value, i) => !isDeepStrictEqual(value, small[i]))
    return isDeepStrictEqual(large.slice(index + 1), small.slice(index)) ? 1 : 2
  }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return 1
  let count = 0
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    count += edits(Reflect.get(a, key), Reflect.get(b, key))
    if (count > 1) break
  }
  return count
}

export function singleChange(base: LabVariant, variant: LabVariant) {
  const { id, title, model, capabilities, ...fixed } = base
  const { id: nextId, title: nextTitle, model: nextModel, capabilities: draft, ...rest } = variant
  if (!isDeepStrictEqual(fixed, rest)) return false
  if (model !== nextModel) return isDeepStrictEqual(capabilities, draft)
  return !!capabilities && !!draft && edits(capabilities, draft) === 1
}

export function stageMetrics(stage: TurnStage) {
  const { stats } = turnStats([{ ...stage, attachedJson: null, expiresAt: null, blocksJson: null, toolsJson: null, skillJson: null }], stage.startedAt)
  return { durationMs: stage.durationMs, costUsd: stats.estimatedCostUsd,
    tokens: stage.inputTokens == null || stage.outputTokens == null ? null :
      stage.inputTokens + stage.outputTokens + (stage.cacheReadTokens ?? 0) }
}

function downstream(stages: TurnStage[], target: TurnStage) {
  const later = stages.filter(s => s.ordinal > target.ordinal)
  const next = later.find(s => s.kind === 'model')
  return later.filter(s => (!next || s.ordinal < next.ordinal) && (s.kind === 'tool' || s.kind === 'summary'))
}

// The same remote tool can be logged by its MCP name or its short name.
const toolName = (name: string | null) => name?.replace(/^(mcp__remote__|remote:)/, '')

export function verifyDependents(original: TurnStage[], target: TurnStage, repeated: TurnStage[]) {
  const start = repeated.find(s => s.kind === 'model')
  const later = repeated.filter(s => start && s.ordinal > start.ordinal)
  let cursor = 0
  return downstream(original, target).map(expected => {
    const match = later.findIndex((s, i) => i >= cursor && s.kind === expected.kind && toolName(s.toolName) === toolName(expected.toolName))
    if (match >= 0) cursor = match + 1
    return { stageId: expected.stageId, status: later[match]?.status ?? 'missing' as const }
  })
}
