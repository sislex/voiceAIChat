import { labToolName, modelWindowTokens, type LabRunResult, type TurnDiagnosis,
  type TurnDiagnosisCode, type TurnSnapshot, type TurnStage } from '@voicechat/shared'
import { matchesTool } from './actionClaims.js'

const failures: Array<[TurnDiagnosisCode, RegExp]> = [
  ['permission_denied', /permission[ _-]denied|access denied|EACCES|EPERM|forbidden|отказано в доступе/i],
  ['bad_arguments', /invalid[ _-](?:params|arguments|input)|bad_arguments|schema[ _-](?:error|validation)|validation error|-32602/i],
  ['connection_failure', /ECONNREFUSED|ECONNRESET|ENOTFOUND|connection[ _-](?:lost|closed|refused|failed)|(?:mcp|runner)[ _-]unavailable/i]
]
export const gap = /not enough (?:data|information)|insufficient (?:data|information)|недостаточно (?:данных|информации)|не хватает (?:данных|информации)/i
export const conflict = /conflicting instructions|instructions conflict|противоречивые инструкции|инструкции противоречат/i
export const knowledgeTool = /^(?:mcp__kb__|kb[:_])search$/i
export const emptySearch = /^(?:\[\]|null)$|no results|nothing found|ничего не нашлось|ничего не найдено|"results"\s*:\s*\[\]/i

/** Restrict outputs to constants and measured fields. Never copy error, check or response text. */
export function diagnoseTurn(stages: readonly TurnStage[], snapshot?: TurnSnapshot | null,
  checks: LabRunResult['checks'] = []): TurnDiagnosis[] {
  const diagnoses: TurnDiagnosis[] = []
  const model = stages.find(s => s.kind === 'model')
  const before = snapshot?.before
  const after = snapshot?.after
  const tools = stages.filter(s => s.kind === 'tool')
  const calls = new Map(after?.calls.map(call => [call.stageId, call]))
  function add(stage: TurnStage, code: TurnDiagnosisCode, signal: string, confirmed = false,
    fields: Partial<TurnDiagnosis['evidence']> = {}, itemId?: string) {
    const existing = diagnoses.find(d => d.stageId === stage.stageId && d.code === code && d.itemId === itemId)
    if (existing) {
      if (confirmed && existing.confidence === 'hypothesis') {
        existing.confidence = 'confirmed'
        existing.evidence = { signal, ...fields }
      }
      return
    }
    diagnoses.push({ code, stageId: stage.stageId, attempt: model?.attempt ?? stage.attempt,
      confidence: confirmed ? 'confirmed' : 'hypothesis', evidence: { signal, ...fields },
      ...(itemId ? { itemId } : {}) })
  }

  for (const stage of stages) {
    const reason = stage.errorReason
    if (reason === 'runner_unavailable' || reason === 'connection_lost') {
      add(stage, 'connection_failure', reason, true)
    } else if (reason === 'timeout' && (stage.kind === 'model' || stage.kind === 'tool')) {
      add(stage, 'connection_failure', 'timeout')
    }
    const message = stage.errorMessage ?? after?.events.find(e => e.stageId === stage.stageId)?.errorMessage ?? ''
    if (stage.kind === 'model' && stage.status === 'error' && /context_length_exceeded|context window exceeded|prompt is too long/i.test(message))
      add(stage, 'context_overload', 'context_length_exceeded', true)
    if (stage.kind !== 'tool') continue
    const result = calls.get(stage.stageId)?.result ?? ''
    if (stage.status === 'error' && reason === 'tool_failed') {
      const match = failures.find(([, re]) => re.test(message) || re.test(result))
      if (match) add(stage, match[0], 'tool_error', true)
    }
    if (knowledgeTool.test(stage.toolName ?? '') && emptySearch.test(result.trim()) && gap.test(after?.response ?? ''))
      add(stage, 'knowledge_gap', 'empty_search_and_missing_data')
  }
  if (!model) return diagnoses

  const actual = new Set(before?.blocks.flatMap(block => block.itemIds))
  const required = before?.parameters.requiredItemIds
  if (before?.blocks.length && Array.isArray(required)) {
    for (const id of required) {
      if (typeof id === 'string' && !actual.has(id)) add(model, 'instruction_skipped', 'required_item_absent', false, {}, id)
    }
  }
  const instructions = before?.items.filter(item => item.source === 'instruction' && actual.has(item.id)) ?? []
  if (instructions.length >= 2 && conflict.test(after?.response ?? ''))
    add(model, 'instruction_conflict', 'reported_instruction_conflict')

  const inputTokens = (model.inputTokens ?? 0) + (model.cacheReadTokens ?? 0) + (model.cacheCreationTokens ?? 0)
  const windowTokens = modelWindowTokens(model.model ?? before?.model ?? '')
  // Snapshot clipping is a storage limit, unrelated to what the model received.
  if (before?.parameters.historyTruncated === true) add(model, 'context_overload', 'history_truncated', true)
  else if (inputTokens >= windowTokens * 0.9) add(model, 'context_overload', 'near_window', false, { inputTokens, windowTokens })

  const healthy = tools.filter(tool => tool.status === 'completed' && !tool.errorReason)
  for (const claim of model.claims ?? []) {
    if (claim.verdict !== 'unconfirmed' || claim.stageId || !healthy.length) continue
    if (tools.some(tool => matchesTool({ ...tool, args: calls.get(tool.stageId)?.arguments }, claim.actionClass))) continue
    if (tools.some(tool => tool.status === 'error')) continue
    if (healthy.length === 1) add(healthy[0], 'wrong_tool', 'action_class_mismatch')
    else add(model, 'wrong_tool', 'action_class_mismatch')
  }
  checks.forEach((check, checkIndex) => {
    if (check.passed) return
    add(model, 'check_failed', 'failed_check', true, { checkIndex })
    if (check.kind !== 'tools_forbidden') return
    const rejected = check.detail.split(', ')
    for (const tool of healthy) {
      if (tool.toolName && rejected.includes(labToolName(tool.toolName)))
        add(tool, 'wrong_tool', 'forbidden_tool', true, { checkIndex })
    }
  })
  return diagnoses
}
