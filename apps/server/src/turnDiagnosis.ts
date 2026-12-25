import { labToolName, modelWindowTokens, type LabRunResult, type TurnDiagnosis,
  type TurnDiagnosisCode, type TurnSnapshot, type TurnStage } from '@voicechat/shared'
import { matchesTool } from './actionClaims.js'

const recommendations: Record<TurnDiagnosisCode, string> = {
  instruction_skipped: 'Attach the missing instruction and retry.',
  instruction_conflict: 'Resolve conflicting instructions before retrying.',
  wrong_tool: 'Select a tool that supports the requested action.',
  bad_arguments: 'Check the arguments against the tool schema.',
  permission_denied: 'Check access to the resource and request the required permission.',
  file_missing: 'Check the file path and working directory or attach the missing file.',
  tool_unavailable: 'Enable the required tool or select an available alternative.',
  limit_reached: 'Reduce the request size or wait for the limit to reset.',
  connection_failure: 'Check the runner connection and retry.',
  knowledge_gap: 'Provide the missing source or refine the search.',
  context_overload: 'Shorten the history or remove unused context.',
  check_failed: 'Review the failed check and correct the output.'
}

const failures: Array<[TurnDiagnosisCode, RegExp]> = [
  ['permission_denied', /permission[ _-]denied|access denied|EACCES|EPERM|forbidden|отказано в доступе|недостаточно прав|нет прав/i],
  ['file_missing', /ENOENT|no such file|file[ _-]not[ _-]found|файл не найден|нет такого файла|файл отсутствует/i],
  ['tool_unavailable', /tool[ _-](?:unavailable|not[ _-](?:found|available))|unknown tool|инструмент недоступен|недоступен инструмент/i],
  ['limit_reached', /(?:rate[ _-])?limit[ _-](?:reached|exceeded)|quota exceeded|превышен лимит|лимит (?:исчерпан|превышен)/i],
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
    const recommendation = signal === 'timeout'
      ? 'Split the operation into smaller steps or increase the timeout.'
      : recommendations[code]
    diagnoses.push({ code, recommendation, stageId: stage.stageId, attempt: model?.attempt ?? stage.attempt,
      confidence: confirmed ? 'confirmed' : 'hypothesis', evidence: { signal, ...fields },
      ...(itemId ? { itemId } : {}) })
  }

  for (const stage of stages) {
    const reason = stage.errorReason
    if (reason === 'limit_reached' || reason === 'budget_exhausted') {
      add(stage, 'limit_reached', reason, true)
    } else if (reason === 'runner_unavailable' || reason === 'connection_lost') {
      add(stage, 'connection_failure', reason, true)
    } else if (reason === 'timeout' && (stage.kind === 'model' || stage.kind === 'tool')) {
      add(stage, 'connection_failure', 'timeout')
    }
    const message = stage.errorMessage ?? after?.events.find(e => e.stageId === stage.stageId)?.errorMessage ?? ''
    if (stage.kind === 'model' && stage.status === 'error' && /context_length_exceeded|context window exceeded|prompt is too long/i.test(message))
      add(stage, 'context_overload', 'context_length_exceeded', true)
    const result = calls.get(stage.stageId)?.result ?? ''
    if (stage.status === 'error' && (reason === 'tool_failed' || reason === 'unknown' || !reason)) {
      const match = failures.find(([, re]) => re.test(message) || re.test(result))
      if (match) add(stage, match[0], stage.kind === 'tool' ? 'tool_error' : 'stage_error', true)
      else if (/timed? out|timeout|тайм-?аут/i.test(message + ' ' + result))
        add(stage, 'connection_failure', 'timeout')
    }
    if (stage.kind !== 'tool') continue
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
