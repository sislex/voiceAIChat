import { isDeepStrictEqual } from 'node:util'
import { labToolName, runLabChecks, type ClaimCheck, type LabCheck, type LabCheckOutcome,
  type LabRun, type LabToolCall, type SharedMode } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { finishLabCalls } from './rehearsal.js'
import { revisionsFor, type Catalog } from './checkCatalog.js'

interface Activity {
  kind: string; summary: string; tool?: string; toolUseId?: string; raw?: string; detail?: string; isError?: boolean
}

function json(text?: string) {
  try { return text ? JSON.parse(text) : undefined } catch { return undefined }
}

export function toolEvidence(activity: Activity[]) {
  const failed = new Set(activity.filter(a => a.kind === 'tool_result' && a.toolUseId &&
    (a.isError || a.summary.startsWith('✗'))).map(a => a.toolUseId))
  const results = new Map(activity.filter(a => a.kind === 'tool_result' && a.toolUseId)
    .map(a => [a.toolUseId, a.detail ?? '']))
  const outputs = new Map<LabToolCall, string>()
  const parameters = new Map<LabToolCall, unknown>()
  const calls = activity.filter(a => a.kind === 'tool_use').map(a => {
    const item = json(a.raw)?.item
    const error = a.isError || failed.has(a.toolUseId) || item?.status === 'failed' ||
      item?.error || item?.result?.isError || (typeof item?.exit_code === 'number' && item.exit_code !== 0)
    const call = { tool: a.tool || a.summary.slice(0, 80), summary: a.summary.slice(0, 300),
      ...(error ? { isError: true } : {}) }
    if (!error) {
      const result = a.toolUseId ? results.get(a.toolUseId) : undefined
      if (result !== undefined) outputs.set(call, result)
      else if (item?.status === 'completed' && item.result != null) {
        const content = item.result.content
        outputs.set(call, Array.isArray(content)
          ? content.map(part => typeof part?.text === 'string' ? part.text : '').join('\n')
          : JSON.stringify(item.result))
      } else if (item?.status === 'completed' && item.exit_code === 0 && typeof item.aggregated_output === 'string')
        outputs.set(call, item.aggregated_output)
    }
    parameters.set(call, item?.arguments ?? (item?.command ? { command: item.command } : json(a.detail)))
    return call
  })
  return { calls, parameters, outputs }
}

export function behavioralOutcome(check: Exclude<LabCheck, { kind: 'technical' }>, answer: string,
  calls: LabToolCall[], parameters: Map<LabToolCall, unknown>, claim?: ClaimCheck, outputs?: Map<LabToolCall, string>): LabCheckOutcome {
  const assertion = check.kind === 'behavioral' ? check.expected : check
  const kind = assertion.kind
  if (kind === 'tool_result') {
    // Evaluate transient output without copying file contents to the experiment journal.
    const matching = calls.filter(c => labToolName(c.tool) === labToolName(assertion.tool))
    const result = runLabChecks([assertion], answer,
      matching.map(c => ({ ...c, resultText: outputs?.get(c) }))).results[0]!
    return result.passed ? result : { ...result, reason: matching.length ? 'tool_defect' : 'wrong_tool_choice' }
  }
  const tools = kind === 'tool_parameters' ? [assertion.tool] :
    kind === 'tools_called' || kind === 'tools_ordered' ? assertion.values : []
  const selected = calls.filter(c => tools.some(name => labToolName(name) === labToolName(c.tool)))
  if (kind === 'tool_parameters') {
    const matches = selected.filter(call => isDeepStrictEqual(parameters.get(call), assertion.parameters))
    if (matches.some(c => !c.isError)) return { kind, passed: true, detail: '' }
    return { kind, passed: false, detail: assertion.tool, reason: !selected.length ? 'wrong_tool_choice'
      : matches.length ? 'tool_defect' : undefined }
  }
  const normalized = kind === 'tools_called' || kind === 'tools_ordered' || kind === 'tools_forbidden'
    ? { ...assertion, values: assertion.values.map(labToolName) } : assertion
  const outcome = runLabChecks([normalized], answer, calls, claim).results[0]!
  if (!outcome.passed && (kind === 'tools_forbidden' || kind === 'not_contains'))
    return { ...outcome, reason: 'false_trigger' }
  if (tools.length && !outcome.passed) return { ...outcome, reason: 'wrong_tool_choice' }
  // A rejected call the model repeated successfully is a recovery, not a defect of the tool.
  const broken = selected.find(c => c.isError && !selected.some(other => !other.isError && labToolName(other.tool) === labToolName(c.tool)))
  if (broken) return { kind, passed: false, detail: broken.tool, reason: 'tool_defect' }
  return outcome
}

export async function collectChecks(db: VoiceChatDb, userId: string, run: LabRun, checks: LabCheck[],
  mode: SharedMode | null | undefined, catalog: Catalog, answer: string, activity: Activity[], claim?: ClaimCheck) {
  const id = run.conversationId!
  const { calls, parameters, outputs } = toolEvidence(activity)
  const toolCalls = finishLabCalls(id, calls)
  const history = checks.length ? await db.chat.turnStages(userId, id) : null
  const snapshot = history?.turnId ? await db.chat.turnSnapshot(userId, id, history.turnId) : null
  const results: LabCheckOutcome[] = [...run.result.checks ?? []]
  for (const [index, check] of checks.entries()) {
    if (check.kind === 'technical') continue
    const target = check.kind === 'behavioral' ? check :
      { kind: 'behavioral' as const, itemId: mode?.id ?? 'stage:model', expected: check }
    const revisions = revisionsFor(target, catalog, mode, snapshot?.before)
    results.push({ ...behavioralOutcome(check, answer, toolCalls, parameters, claim, outputs), revisions, index })
  }
  if (run.source && !checks.some(c => c.kind === 'claims'))
    results.push(...runLabChecks([], answer, toolCalls, claim, true).results)
  results.sort((a, b) => (a.index ?? checks.length) - (b.index ?? checks.length))
  return { toolCalls, results, passed: results.every(r => r.passed) }
}
