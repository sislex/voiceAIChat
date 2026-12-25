import { expect, it } from 'vitest'
import { costPerSolvedTask, localShare, type LabAcceptanceAttempt } from './labAcceptance'

const pass: LabAcceptanceAttempt = { lane: 'gemma', status: 'passed', costUsd: 1 }

it('counts distinct tasks and charges every repeat, failure, error and skip', () => {
  const tasks = Array.from({ length: 48 }, (_, i) => ({
    taskId: String(i), attempts: i < 45 ? [pass] : []
  }))
  tasks.push({ taskId: '0', attempts: [pass, { ...pass, status: 'failed', costUsd: 4 },
    { ...pass, status: 'error', costUsd: 30 }, { ...pass, status: 'skipped', costUsd: 10 }] })
  expect(localShare({ tasks })).toEqual({ value: 0.9375, numerator: 45, denominator: 48 })
  expect(costPerSolvedTask({ tasks })).toEqual({ value: 2, totalCostUsd: 90, solved: 45 })
})

it('counts paid and escalated successes only toward solved tasks', () => {
  const tasks = [{ taskId: 'a', attempts: [{ ...pass, escalated: true }, { ...pass, lane: 'codex' as const }] }]
  expect(localShare({ tasks }).value).toBe(0)
  expect(costPerSolvedTask({ tasks }).solved).toBe(1)
})

it('distinguishes empty sets, no successes, missing prices and explicit zero', () => {
  const cost = (...attempts: LabAcceptanceAttempt[]) => costPerSolvedTask({ tasks: [{ taskId: 'a', attempts }] })
  expect(localShare({ tasks: [] }).value).toBeNull()
  expect(cost({ ...pass, status: 'failed' })).toEqual({ value: null, totalCostUsd: 1, solved: 0, reason: 'no_successes' })
  expect(cost(pass, { lane: 'claude', status: 'skipped' })).toEqual({
    value: null, totalCostUsd: null, solved: 1, reason: 'incomplete_cost'
  })
  expect(cost({ ...pass, costUsd: 0 }).value).toBe(0)
})
