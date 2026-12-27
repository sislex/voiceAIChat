import { expect, it } from 'vitest'
import { parseRoleDispatch, parseRolePlan, planWaves, ROLE_LIMITS, type PlanStage } from './roles'

function stage(id: string, ...needs: string[]): PlanStage {
  return { id, title: id, task: 'Review', result: { type: 'text', requirements: ['Cite sources'] },
    constraints: [], needs, access: 'read' }
}

const reply = (stages: unknown[]) => ({ kind: 'plan', plan: { version: 1, goal: 'Report', stages } })

it('accepts direct answers and dispatcher referrals inside prose', () => {
  const value = { kind: 'answer', text: 'Ready {now}' }
  for (const parse of [parseRoleDispatch, parseRolePlan]) {
    expect(parse('Before ' + JSON.stringify(value) + ' after')).toEqual({ ok: true, value })
    expect(parse('{oops}')).toMatchObject({ ok: false, error: expect.stringContaining('JSON') })
    expect(parse('{"kind":"answer","text":" "}').ok).toBe(false)
  }
  const forward = { kind: 'forward', reason: 'Needs research' }
  expect(parseRoleDispatch(JSON.stringify(forward))).toEqual({ ok: true, value: forward })
  expect(parseRolePlan(JSON.stringify(forward)).ok).toBe(false)
})

it('schedules independent stages together, including forward references', () => {
  const a = stage('a'), b = stage('b'), c = stage('c', 'a', 'b'), d = stage('d', 'c')
  const value = reply([d, a, c, b])
  const parsed = parseRolePlan('Plan:\n' + JSON.stringify(value) + '\nEnd')
  expect(parsed).toEqual({ ok: true, value })
  if (!parsed.ok || parsed.value.kind !== 'plan') throw Error('Expected plan')
  expect(planWaves(parsed.value.plan)).toEqual([[a, b], [c], [d]])
})

const limit = Array.from({ length: ROLE_LIMITS.maxRuns }, (_, i) => stage(String(i)))
it('accepts exactly the stage limit', () => {
  expect(parseRolePlan(JSON.stringify(reply(limit))).ok).toBe(true)
})

it.each([
  { stages: [stage('a', 'b'), stage('b', 'a')], reason: /Цикл/ },
  { stages: [stage('a', 'missing')], reason: /needs/ },
  { stages: [stage('a'), stage('a')], reason: /Повтор/ },
  { stages: [{ ...stage('a'), task: ' ' }], reason: /задание/ },
  { stages: [{ ...stage('a'), access: 'write' }], reason: /read/ },
  { stages: [{ ...stage('a'), result: { type: 'files', requirements: [] } }], reason: /требования/ },
  { stages: [{ ...stage('a'), result: { type: 'files', requirements: [' '] } }], reason: /требования/ },
  { stages: [...limit, stage('extra')], reason: /30/ }
])('rejects invalid plans ($reason)', ({ stages, reason }) => {
  expect(parseRolePlan(JSON.stringify(reply(stages)))).toEqual({ ok: false, error: expect.stringMatching(reason) })
})
