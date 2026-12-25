import type { DispatchCandidate, DispatchDecision, DispatchRecheckRequest, DispatchSkipReason, ModeCapabilities } from '@voicechat/shared'

const threshold = 1
export const words = (value: string) => new Set(value.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])

export function validDispatchRequest(value: unknown): value is DispatchRecheckRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => key !== 'constraints' && key !== 'excludedScenarioIds')) return false
  const { constraints, excludedScenarioIds } = value as DispatchRecheckRequest
  if (excludedScenarioIds !== undefined && (!Array.isArray(excludedScenarioIds) || excludedScenarioIds.length > 1000
    || !excludedScenarioIds.every(id => typeof id === 'string' && id.trim().length && id.length <= 256))) return false
  return constraints === undefined || (!!constraints && typeof constraints === 'object' && !Array.isArray(constraints)
    && Object.entries(constraints).every(([key, flag]) =>
      (key === 'previewOnly' || key === 'noCodeChanges') && typeof flag === 'boolean'))
}

export function skippedDispatch(requestLength: number, skipReason: DispatchSkipReason): DispatchDecision {
  return { method: 'skipped', selected: null, requestLength, threshold, skipReason, candidates: [] }
}

// Tool declarations are hints. Only explicitly preview-scoped tools qualify for preview-only diagnostics.
const previewTool = /^(?:preview(?:_\w+)?|make_preview(?:_\w+)?|stand_(?:inspect|styles|screenshot|network|source))$/
const writeTool = /^(?:make_)?(?:write|edit|apply_changes|write_file|edit_file|delete_file|create_file|move_file|rename_file|apply_patch|bash|exec|stand_files|stand_copy|machine_to_make|attachment_to_make)$/

export function modelDecision(mode: ModeCapabilities, request: string, selection: { scenarioId?: string } | null,
  options?: DispatchRecheckRequest): DispatchDecision {
  const tokens = words(request)
  const skills = new Map(mode.skills.map(skill => [skill.id, skill.tools]))
  const picked = mode.scenarios.find(item => item.id === selection?.scenarioId)
  const candidates = mode.scenarios.map((scenario): DispatchCandidate => {
    const { id, title } = scenario
    const matchedKeywords = [...words(scenario.when)].filter(word => tokens.has(word))
    const tools = [...scenario.tools, ...scenario.skills.flatMap(key => skills.get(key) ?? [])]
      .map(tool => tool.toLowerCase().replace(/^mcp__[^_]+__/, ''))
    const selected = scenario === picked
    return {
      id, title, matchedKeywords, score: matchedKeywords.length,
      previewOnly: tools.length > 0 && tools.every(tool => previewTool.test(tool)),
      changesCode: tools.some(tool => writeTool.test(tool)),
      result: selected ? 'selected' : 'rejected',
      reason: !selection ? 'error' : selected ? 'model_selected' : 'model_not_selected'
    }
  })
  const decision: DispatchDecision = {
    method: 'model', requestLength: request.length, threshold, candidates,
    selected: picked ? { id: picked.id, title: picked.title } : null
  }
  if (options) decision.recalculated = recheckDispatch(decision, options)
  return decision
}

export function recheckDispatch(original: DispatchDecision, options: DispatchRecheckRequest): DispatchDecision {
  const excluded = new Set(options.excludedScenarioIds)
  const blocked = (item: DispatchCandidate) => excluded.has(item.id)
    || (options.constraints?.previewOnly && !item.previewOnly)
    || (options.constraints?.noCodeChanges && item.changesCode)
  let best: DispatchCandidate | undefined
  for (const item of original.candidates) {
    if (!blocked(item) && item.score >= original.threshold && (!best || item.score > best.score)) best = item
  }
  const winner = best
  return {
    method: 'keyword', threshold: original.threshold, requestLength: original.requestLength,
    selected: winner ? { id: winner.id, title: winner.title } : null,
    candidates: original.candidates.map((item): DispatchCandidate => ({
      ...item, result: item === winner ? 'selected' : 'rejected',
      reason: blocked(item) ? 'excluded_by_user' : item === winner ? 'best_match'
        : item.score < original.threshold ? 'below_threshold'
        : item.score === winner?.score ? 'tie_break' : 'lower_score'
    }))
  }
}
