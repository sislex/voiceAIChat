import type { DispatchDecision, DispatchRecheckRequest, ModeCapabilities, StudioRouting } from '@voicechat/shared'
import { modelDecision, recheckDispatch, words } from './dispatchRanking.js'

interface ScenarioHistory {
  itemId: string
  sent: number
  stats?: { outcomes: number; successes: number; itemCostEstimateUsd?: number | null }
}

function supplied(text: string, name: string) {
  const key = name.replace(/[.*+?^${}()|[\]\\]/g, '\\PLACEHOLDER')
  return new RegExp('(?:^|[\\s,;])' + key + '[ \\t]*[:=][ \\t]*[^\\s,;]', 'iu').test(text)
}

export function routingCandidates(mode: ModeCapabilities, text: string) {
  const decision = modelDecision(mode, text, null)
  const best = Math.max(decision.threshold, ...decision.candidates.map(item => item.score))
  const tied = decision.candidates.filter(item => item.score === best)
  return { decision, tied }
}

export function routeRequest(mode: StudioRouting['mode'], capabilities: ModeCapabilities, text: string,
  { decision, tied }: ReturnType<typeof routingCandidates>, history: ScenarioHistory[], diagnostics?: DispatchRecheckRequest) {
  let finalists = tied.map(candidate => {
    const row = history.find(item => item.itemId === 'instruction-mode-scenario-' + candidate.id)
    const stats = row?.stats
    return { candidate, quality: stats?.outcomes ? stats.successes / stats.outcomes : null,
      cost: row?.sent && stats?.itemCostEstimateUsd != null ? stats.itemCostEstimateUsd / row.sent : null }
  })
  // Compare only like-for-like measurements. Missing data is neither free nor a failure.
  let reason: StudioRouting['reason'] = 'scenario_match'
  for (const field of ['quality', 'cost'] as const) {
    if (finalists.length < 2 || finalists.some(item => item[field] === null)) continue
    const values = finalists.map(item => item[field]!)
    const best = field === 'quality' ? Math.max(...values) : Math.min(...values)
    finalists = finalists.filter(item => item[field] === best)
    if (finalists.length < values.length) reason = field === 'quality' ? 'higher_quality' : 'lower_cost'
  }
  const winner = finalists[0]?.candidate
  const result: DispatchDecision = recheckDispatch(decision, {})
  if (winner && winner.id !== result.selected?.id) {
    result.selected = { id: winner.id, title: winner.title }
    for (const item of result.candidates) {
      if (item.score !== winner.score) continue
      item.result = item.id === winner.id ? 'selected' : 'rejected'
      item.reason = item.id === winner.id ? 'best_match' : 'tie_break'
    }
  }
  if (diagnostics) result.recalculated = recheckDispatch(result, diagnostics)
  const scenario = capabilities.scenarios.find(item => item.id === winner?.id)
  const missingInputs = scenario?.inputs.filter(input => input.required && !supplied(text, input.name)).map(input => input.name) ?? []
  const tokens = words(text)
  const skills = capabilities.skills.filter(skill => scenario ? scenario.skills.includes(skill.id)
    : [...words(skill.when)].some(word => tokens.has(word)))
  const complex = /поэтапно|пошагов|составь план|спланируй|разработай план|сначала.+затем|\bplan\b|step.by.step|first.+then/isu.test(text)
    || text.length > 800 || text.split(/;|\n|, затем |, then /i).filter(s => s.trim()).length >= 3
  result.routing = {
    mode, scenario: result.selected, skills: skills.map(({ id, title }) => ({ id, title })),
    tools: [...new Set([...(scenario?.tools ?? []), ...skills.flatMap(skill => skill.tools)])],
    complexity: complex ? 'complex' : scenario || skills.length ? 'standard' : 'simple',
    missingInputs,
    next: missingInputs.length ? 'clarify' : scenario ? 'scenario' : complex ? 'plan' : 'answer',
    reason: missingInputs.length ? 'required_inputs' : scenario ? reason : complex ? 'multi_step' : skills.length ? 'skill_match' : 'direct'
  }
  return result
}

export function routingInstruction(route?: StudioRouting) {
  if (route?.next === 'clarify') return '\n\nAsk for the missing inputs in one question. Check existing context first. Do not execute steps or call tools this turn. Fields: ' + JSON.stringify(route.missingInputs)
  if (route?.next === 'plan') return '\n\nFirst produce a step-by-step plan with dependencies and verification criteria. Wait for confirmation before executing it.'
  return ''
}
