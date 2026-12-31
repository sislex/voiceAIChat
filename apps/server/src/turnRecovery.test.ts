import { expect, it } from 'vitest'
import { TURN_ERROR_REASONS, type TurnLimits } from '@voicechat/shared'
import { createClaudeSink } from './llm/sinks.js'
import { turnLimits } from './config.js'
import { TurnBudget, claudeTurnCost, errorReason, modelUnavailableMessage, recoveryDecision } from './turnRecovery.js'

const limits: TurnLimits = {
  configured: turnLimits({}),
  used: { attempts: 1, durationMs: 2, costUsd: 0, toolCalls: 0 }
}

it('normalizes only the contracted reasons', () => {
  expect(TURN_ERROR_REASONS).toEqual(['timeout', 'runner_unavailable', 'connection_lost',
    'budget_exhausted', 'limit_reached', 'cancelled', 'tool_failed', 'provider_busy', 'model_unavailable', 'unknown'])
  for (const reason of TURN_ERROR_REASONS) expect(errorReason(reason)).toBe(reason)
  const offline = errorReason('Model endpoint is unreachable: connect timeout')
  expect(offline).toBe('model_unavailable')
  expect(recoveryDecision(offline, 1, limits)).toBe('switch_model')
  expect(errorReason('missing_result')).toBe('tool_failed')
  expect(errorReason('runner_error')).toBe('runner_unavailable')
  expect(errorReason('stream disconnected before completion')).toBe('connection_lost')
  expect(errorReason('Соединение с исполнителем Codex оборвалось до конца ответа')).toBe('connection_lost')
  expect(errorReason('Не удалось связаться с исполнителем Claude')).toBe('runner_unavailable')
  expect(errorReason('unexpected detail')).toBe('unknown')
  expect(errorReason('exceeded retry limit, last status: 429 Too Many Requests')).toBe('provider_busy')
})

it('counts the first invocation and never replays a tool', () => {
  expect(limits.configured.maxAttempts).toBe(2)
  for (const reason of ['timeout', 'runner_unavailable'] as const) {
    expect(recoveryDecision(reason, 1, limits)).toBe('retry')
    expect(recoveryDecision(reason, 2, limits)).toBe('stop')
    expect(recoveryDecision(reason, 1, { ...limits, used: { ...limits.used, toolCalls: 1 } })).toBe('stop')
  }
  expect(recoveryDecision('unknown', 1, limits)).toBe('switch_model')
  expect(recoveryDecision('provider_busy', 1, limits)).toBe('retry')
  expect(recoveryDecision('provider_busy', 2, limits)).toBe('switch_model')
  for (const reason of ['cancelled', 'budget_exhausted', 'tool_failed', 'limit_reached', 'connection_lost'] as const)
    expect(recoveryDecision(reason, 1, limits)).toBe('stop')
})

it('honors explicit zero budgets and per-turn overrides', () => {
  const configured = turnLimits({ TURN_MAX_ATTEMPTS: '3', TURN_MAX_DURATION_MS: '50',
    TURN_MAX_TOOL_CALLS: '1', TURN_MAX_COST_USD: '0' })
  expect(configured).toEqual({ maxAttempts: 3, maxDurationMs: 50, maxToolCalls: 1, maxCostUsd: 0 })
  expect(recoveryDecision('timeout', 1, { ...limits, configured })).toBe('stop')
})

it('distinguishes Claude session counters from per-run costs and preserves web charges', () => {
  const raw = { claudeSessionCostUsd: 0.086, costUsd: 0.086, inputTokens: 100 }
  expect(claudeTurnCost(raw, null, 'a', null).costUsd).toBe(0.086)
  expect(claudeTurnCost(raw, 'a', 'a', 0.037).costUsd).toBe(0.049)
  expect(claudeTurnCost(raw, 'a', 'b', 0.037).costUsd).toBe(0.086)
  expect(claudeTurnCost({ costUsd: 0.086 }, 'a', 'a', 0.037).costUsd).toBe(0.086)
  expect(claudeTurnCost({ ...raw, costUsd: 0.096 }, 'a', 'a', 0.037).costUsd).toBe(0.059)
  // Sonnet 5.6 on a stand: 0.478 after the first turn, then a counter of the second turn alone.
  const turn = { model: 'claude-sonnet-5-6', inputTokens: 6, outputTokens: 1270, cacheReadTokens: 163301, cacheCreationTokens: 8145 }
  for (const previous of [0.4782, 0.03, null]) expect(claudeTurnCost({ ...turn, claudeSessionCostUsd: 0.0616 }, 'a', 'a', previous).costUsd).toBe(0.0616)
  expect(claudeTurnCost({ ...turn, claudeSessionCostUsd: 0.5398 }, 'a', 'a', 0.4782).costUsd).toBe(0.0616)
  expect(claudeTurnCost({ ...turn, claudeSessionCostUsd: 0.5398 }, 'a', 'a', null).costUsd).toBeUndefined()
  for (const previous of [null, 0.1]) {
    const budget = new TurnBudget()
    budget.record('model', { costUsd: 0.02 })
    const unknown = claudeTurnCost(raw, 'a', 'a', previous)
    expect(unknown.costUsd).toBeUndefined()
    budget.record('model', unknown, 'sonnet')
    expect(budget.snapshot().used.costUsd).toBeNull()
  }
})

it('marks only the raw result counter at the Claude transport boundary', async () => {
  let cost: number | undefined
  const sink = createClaudeSink({
    onSession() {}, onDelta() {}, onError(message) { throw Error(message) },
    onDone(_text, meta) { cost = meta?.claudeSessionCostUsd }
  })
  await sink.line(JSON.stringify({ type: 'result', is_error: false, result: 'ok', total_cost_usd: 0.086 }))
  expect(cost).toBe(0.086)
})

it('names a model whose machine is off and offers another one instead of a repeat', () => {
  for (const detail of ['fetch failed', 'connect ETIMEDOUT', 'ECONNREFUSED'])
    expect(errorReason('Model endpoint is unreachable: ' + detail)).toBe('model_unavailable')
  expect(recoveryDecision('model_unavailable', 1, limits)).toBe('switch_model')
  const text = modelUnavailableMessage('qwen-4-35b-a3b-direct')
  expect(text).toContain('Модель Qwen 4 сейчас недоступна')
  expect(modelUnavailableMessage('inkling-2-mini-direct')).toContain('Inkling 2 mini')
  // Another Core receives this text through the model API and must recognise it.
  expect(errorReason(text)).toBe('model_unavailable')
})
