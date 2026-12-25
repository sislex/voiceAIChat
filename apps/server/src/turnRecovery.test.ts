import { expect, it } from 'vitest'
import { TURN_ERROR_REASONS, type TurnLimits } from '@voicechat/shared'
import { turnLimits } from './config.js'
import { errorReason, recoveryDecision } from './turnRecovery.js'

const limits: TurnLimits = {
  configured: turnLimits({}),
  used: { attempts: 1, durationMs: 2, costUsd: 0, toolCalls: 0 }
}

it('normalizes only the eight contracted reasons', () => {
  expect(TURN_ERROR_REASONS).toEqual(['timeout', 'runner_unavailable', 'connection_lost',
    'budget_exhausted', 'limit_reached', 'cancelled', 'tool_failed', 'unknown'])
  for (const reason of TURN_ERROR_REASONS) expect(errorReason(reason)).toBe(reason)
  expect(errorReason('missing_result')).toBe('tool_failed')
  expect(errorReason('runner_error')).toBe('runner_unavailable')
  expect(errorReason('stream disconnected before completion')).toBe('connection_lost')
  expect(errorReason('Соединение с исполнителем Codex оборвалось до конца ответа')).toBe('connection_lost')
  expect(errorReason('Не удалось связаться с исполнителем Claude')).toBe('runner_unavailable')
  expect(errorReason('unexpected detail')).toBe('unknown')
})

it('counts the first invocation and never replays a tool', () => {
  expect(limits.configured.maxAttempts).toBe(2)
  for (const reason of ['timeout', 'runner_unavailable'] as const) {
    expect(recoveryDecision(reason, 1, limits)).toBe('retry')
    expect(recoveryDecision(reason, 2, limits)).toBe('stop')
    expect(recoveryDecision(reason, 1, { ...limits, used: { ...limits.used, toolCalls: 1 } })).toBe('stop')
  }
  expect(recoveryDecision('unknown', 1, limits)).toBe('switch_model')
  for (const reason of ['cancelled', 'budget_exhausted', 'tool_failed', 'limit_reached', 'connection_lost'] as const)
    expect(recoveryDecision(reason, 1, limits)).toBe('stop')
})

it('honors explicit zero budgets and per-turn overrides', () => {
  const configured = turnLimits({ TURN_MAX_ATTEMPTS: '3', TURN_MAX_DURATION_MS: '50',
    TURN_MAX_TOOL_CALLS: '1', TURN_MAX_COST_USD: '0' })
  expect(configured).toEqual({ maxAttempts: 3, maxDurationMs: 50, maxToolCalls: 1, maxCostUsd: 0 })
  expect(recoveryDecision('timeout', 1, { ...limits, configured })).toBe('stop')
})
