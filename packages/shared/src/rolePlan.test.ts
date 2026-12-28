import { expect, it } from 'vitest'
import {
  blockedBy, parseCheckResult, parseRoleDispatch, parseRolePlan, parseWorkerResult,
  planChangedFiles, planRunStatus, planWaves, readyStages, ROLE_LIMITS, type PlanStage, type PlanStageState, type TurnPlan
} from './roles'

function stage(id: string, ...needs: string[]): PlanStage {
  return { id, title: id, task: 'Review', result: { type: 'text', requirements: ['Cite sources'] },
    constraints: [], needs, access: 'read' }
}

const reply = (stages: unknown[]) => ({ kind: 'plan', plan: { version: 1, goal: 'Report', stages } })

it('accepts direct answers and referrals inside prose', () => {
  const value = { kind: 'answer', text: 'Ready {now}' }
  const forward = { kind: 'forward', reason: 'Needs research' }
  for (const parse of [parseRoleDispatch, parseRolePlan]) {
    expect(parse('Before ' + JSON.stringify(value) + ' after')).toEqual({ ok: true, value })
    expect(parse('{oops}')).toMatchObject({ ok: false, error: expect.stringContaining('JSON') })
    expect(parse('{"kind":"answer","text":" "}').ok).toBe(false)
    expect(parse(JSON.stringify(forward))).toEqual({ ok: true, value: forward })
    expect(parse('{"kind":"forward","reason":" "}').ok).toBe(false)
  }
})

it('schedules independent stages together, including forward references', () => {
  const a = stage('a'), b = stage('b'), c = stage('c', 'a', 'b'), d = stage('d', 'c')
  a.material = 'request'
  const value = reply([d, a, c, b])
  const parsed = parseRolePlan('Plan:\n' + JSON.stringify(value) + '\nEnd')
  expect(parsed).toEqual({ ok: true, value })
  if (!parsed.ok || parsed.value.kind !== 'plan') throw Error('Expected plan')
  expect(planWaves(parsed.value.plan)).toEqual([[a, b], [c], [d]])
})

it('requires explicit write permission for each plan and worker split', () => {
  const { plan } = reply([stage('a'), { ...stage('b', 'a'), access: 'write' }])
  for (const [kind, parse] of [['plan', parseRolePlan], ['split', parseWorkerResult]] as const) {
    const value = { kind, plan }
    const text = JSON.stringify(value)
    const denied = { ok: false, error: 'Этап b: разрешён только доступ read' }
    expect(parse(text)).toEqual(denied)
    expect(parse(text, { write: false })).toEqual(denied)
    expect(parse(text, { write: true })).toEqual({ ok: true, value })
    expect(parse(text.replace('"write"', '"admin"'), { write: true }).ok).toBe(false)
  }
})

it('marks a file list as truncated only when it exceeds 300 entries', () => {
  const files = Array.from({ length: 300 }, (_, i) => ({
    path: String(i), status: 'added' as const, additions: 1, deletions: 0
  }))
  expect(planChangedFiles(files)).toStrictEqual({ files })
  expect(planChangedFiles([...files, { ...files[0], path: 'extra' }])).toEqual({ files, truncated: true })
})

const limit = Array.from({ length: ROLE_LIMITS.maxRuns }, (_, i) => stage(String(i)))
it('accepts exactly the stage limit', () => {
  expect(parseRolePlan(JSON.stringify(reply(limit))).ok).toBe(true)
})

it.each([
  { stages: [{ ...stage('a'), material: 'history' }], reason: /material/ },
  { stages: [stage('a', 'b'), stage('b', 'a')], reason: /Цикл/ },
  { stages: [stage('a', 'missing')], reason: /needs/ },
  { stages: [stage('a'), stage('a')], reason: /Повтор/ },
  { stages: [{ ...stage('a'), task: ' ' }], reason: /задание/ },
  { stages: [{ ...stage('a'), result: { type: 'files', requirements: [] } }], reason: /требования/ },
  { stages: [{ ...stage('a'), result: { type: 'files', requirements: [' '] } }], reason: /требования/ },
  { stages: [...limit, stage('extra')], reason: /30/ }
])('rejects invalid plans ($reason)', ({ stages, reason }) => {
  expect(parseWorkerResult(JSON.stringify({ kind: 'split', plan: reply(stages).plan })))
    .toEqual({ ok: false, error: expect.stringMatching(reason) })
  expect(parseRolePlan(JSON.stringify(reply(stages)))).toEqual({ ok: false, error: expect.stringMatching(reason) })
})

it('preserves Markdown and accepts all worker responses inside prose', () => {
  for (const value of [
    { kind: 'result', summary: 'Files', output: '- **src/index.ts**\n- README.md' },
    { kind: 'needs_input', missing: ['Path'] },
    { kind: 'split', plan: reply([stage('a')]).plan }
  ]) expect(parseWorkerResult('Before ' + JSON.stringify(value) + ' after')).toEqual({ ok: true, value })
})

it('rejects invalid worker responses', () => {
  for (const value of [
    { kind: 'result', summary: ' ', output: 'ok' },
    { kind: 'result', summary: 'ok', output: ' ' },
    { kind: 'result', summary: 'ok', output: [] },
    { kind: 'needs_input', missing: [] }, { kind: 'needs_input', missing: [' '] },
    { kind: 'split' }, { kind: 'answer', text: 'ok' }
  ]) expect(parseWorkerResult(JSON.stringify(value)).ok).toBe(false)
  expect(parseWorkerResult('{oops}')).toMatchObject({ ok: false, error: expect.stringContaining('JSON') })
})

it('validates checker fields and accepts surrounding prose', () => {
  const full = { answer: 'Report', complete: true, missing: [] }
  for (const value of [full, { answer: 'Draft', complete: false, missing: ['Sources'] }])
    expect(parseCheckResult('Before ' + JSON.stringify(value) + ' after')).toEqual({ ok: true, value })
  for (const fields of [{ answer: ' ' }, { complete: 1 }, { missing: [''] }, { missing: null }])
    expect(parseCheckResult(JSON.stringify({ ...full, ...fields })).ok).toBe(false)
  expect(parseCheckResult('{oops}')).toMatchObject({ ok: false, error: expect.stringContaining('JSON') })
})

function state(id: string, status: PlanStageState['status']): PlanStageState {
  return { id, title: id, status, needs: [], attempt: 1 }
}

const a = stage('a'), b = stage('b', 'a'), c = stage('c', 'a'), d = stage('d', 'b', 'c')
const plan: TurnPlan = { version: 1, goal: 'Report', stages: [d, c, a, b] }

it('returns only waiting stages with finished dependencies in declaration order', () => {
  expect(readyStages(plan, [])).toEqual([a])
  expect(readyStages(plan, [state('a', 'done'), state('b', 'waiting')])).toEqual([c, b])
  expect(readyStages(plan, [state('a', 'done'), state('b', 'queued'), state('c', 'running')])).toEqual([])
  expect(readyStages(plan, [state('a', 'error')])).toEqual([])
})

it('follows unfinished dependencies once across both branches', () => {
  expect(blockedBy(plan, [state('a', 'needs_input')], 'd')).toEqual(['b', 'a', 'c'])
  expect(blockedBy(plan, [state('a', 'done'), state('b', 'skipped'), state('c', 'done')], 'd')).toEqual(['b'])
  expect(blockedBy(plan, [state('b', 'done'), state('c', 'done')], 'd')).toEqual([])
})

it('requires every stage to finish for a done outcome', () => {
  expect(planRunStatus([state('a', 'done'), state('b', 'done')])).toBe('done')
  expect(planRunStatus([state('a', 'done'), state('b', 'error')])).toBe('partial')
  expect(planRunStatus([state('a', 'needs_input')])).toBe('partial')
})

it('accepts a clean page check and keeps its mark only with a browser', () => {
  expect(parseRoleDispatch('{"kind":"clean"}')).toEqual({ ok: true, value: { kind: 'clean' } })
  const stage = { id: 's1', title: 'T', task: 'T', access: 'read', clean: true, needs: [], constraints: [], result: { type: 'text', requirements: ['R'] } }
  const parse = (extra: object) => parseRolePlan(JSON.stringify({ kind: 'plan', plan: { version: 1, goal: 'G', stages: [{ ...stage, ...extra }] } }))
  expect(parse({ browser: true })).toMatchObject({ value: { plan: { stages: [{ clean: true }] } } })
  expect(JSON.stringify(parse({}))).not.toContain('clean')
})
