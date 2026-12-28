import { afterEach, expect, it, vi } from 'vitest'
import type { PlanRunState, PlanStage, TurnPlan } from '@voicechat/shared'
import { TurnBudget } from '../turnRecovery.js'
import { executePlan, type ExecuteOptions, type StageRequest } from './execute.js'

function stage(id: string, ...needs: string[]): PlanStage {
  return { id, title: id, task: id, needs, constraints: [], access: 'read', model: 'ignored',
    result: { type: 'text', requirements: ['short'] } }
}
const plan = (...stages: PlanStage[]): TurnPlan => ({ version: 1, goal: 'private', stages })
const answer = (output: string, costUsd = 0) => ({ kind: 'result' as const, output, summary: 'summary', costUsd })
const split = (...children: PlanStage[]) => ({ kind: 'split' as const, plan: plan(...children) })
function options(...stages: PlanStage[]): ExecuteOptions {
  return { plan: plan(...stages), budget: new TurnBudget(), sourceMessageId: 'message', model: 'chosen',
    runStage: async r => answer(r.task), assemble: async () => answer('assembled') }
}
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

it('serializes the turn browser even for independent stages', async () => {
  const events: string[] = []
  const opts = options(...['a', 'b'].map(id => ({ ...stage(id), browser: true as const })))
  await executePlan({ ...opts, parallel: 3, runStage: async r => {
    events.push(r.task)
    await wait(10)
    events.push('end ' + r.task)
    return answer('ok')
  } })
  expect(events).toEqual(['a', 'end a', 'b', 'end b'])
})

it('drains readers before a writer and resets failures before admitting the next job', async () => {
  const write = (id: string): PlanStage => ({ ...stage(id), access: 'write' })
  const log: string[] = []
  const workspace = {
    head: 'base', paths: vi.fn(),
    reset: async () => { await wait(5); log.push('reset') },
    commitStage: async () => { log.push('commit'); return undefined }
  }
  const opts = options(stage('a'), stage('b'), write('c'), write('d'), stage('e'))
  const { state } = await executePlan({ ...opts, workspace, runStage: async r => {
    log.push(r.task)
    await wait(5)
    log.push('end ' + r.task)
    if (r.task === 'c') throw Error('failure')
    if (r.task === 'e') return split(write('forbidden'))
    return answer('ok')
  } })
  // The first reset drops what the readers left behind, the second one the failed writer.
  expect(log).toEqual(['a', 'b', 'end a', 'end b', 'reset', 'c', 'end c', 'reset', 'd', 'end d', 'commit', 'e', 'end e'])
  expect(state.stages.map(s => s.status)).toEqual(['done', 'done', 'error', 'done', 'error'])
})

it('allows a child to request material only through an opted-in parent', async () => {
  for (const enabled of [false, true]) {
    const parent = stage('parent')
    if (enabled) parent.material = 'request'
    const { state } = await executePlan({ ...options(parent), materialTruncated: true,
      runStage: async r => r.task === 'parent' ? split({ ...stage('child'), material: 'request' }) : answer('ok') })
    expect(state.stages).toHaveLength(enabled ? 2 : 1)
    expect(state.stages[0].status).toBe(enabled ? 'done' : 'error')
    if (enabled) expect(state.stages[1].materialTruncated).toBe(true)
  }
})

it('fills slots immediately, passing only values and isolated worker instructions', async () => {
  vi.useFakeTimers()
  const snapshots: PlanRunState[] = []
  const starts: string[] = []
  const calls: StageRequest[] = []
  const opts = options(stage('a'), stage('slow'), stage('next', 'a'), stage('last'))
  const result = executePlan({ ...opts, parallel: 2, onChange: s => snapshots.push(s),
    runStage: async (request, ctx) => {
      starts.push(request.task)
      calls.push(request)
      expect(ctx).toMatchObject({ model: 'chosen', access: 'read' })
      await wait(request.task === 'slow' ? 100 : 10)
      return answer(request.task + ' output')
    } })
  expect(starts).toEqual(['a', 'slow'])
  await vi.advanceTimersByTimeAsync(10)
  expect(starts).toEqual(['a', 'slow', 'next'])
  expect(calls[2]).toEqual({ task: 'next', constraints: [], inputs: [{ value: 'a output' }],
    result: stage('next').result, allowSplit: true })
  await vi.advanceTimersByTimeAsync(10)
  expect(starts.at(-1)).toBe('last')
  await vi.runAllTimersAsync()
  const { state } = await result
  expect(state.status).toBe('done')
  expect(snapshots[0].stages.every(s => s.status === 'waiting')).toBe(true)
  expect(snapshots).toHaveLength(10)
  expect(snapshots.at(-1)).toEqual(state)
  expect(Math.max(...snapshots.map(s => s.stages.filter(j => j.status === 'running').length))).toBe(2)
})

it('retries only failed and blocked work and can explicitly skip a missing dependency', async () => {
  const opts = options(stage('fail'), stage('ok'), stage('child', 'fail', 'ok'))
  const previous = await executePlan({ ...opts, runStage: async r => {
    if (r.task === 'fail') throw Error('secret')
    return answer('saved')
  } })
  expect(previous.state.status).toBe('partial')
  expect(previous.state.stages.map(s => s.status)).toEqual(['error', 'done', 'waiting'])
  expect(previous.state.runs).toBe(2)
  const runStage = vi.fn(opts.runStage)
  const retry = await executePlan({ ...opts, previous, runStage })
  expect(runStage.mock.calls.map(([r]) => r.task)).toEqual(['fail', 'child'])
  expect(retry.state.stages[0].attempt).toBe(2)
  expect(retry.state.status).toBe('done')
  runStage.mockClear()
  await executePlan({ ...opts, previous, skip: ['fail'], runStage })
  expect(runStage).toHaveBeenCalledOnce()
  expect(runStage.mock.calls[0][0].inputs).toEqual([{ missing: true }, { value: 'saved' }])
})

it('reserves before launch, retries after settlement and stops on actual overspend', async () => {
  vi.useFakeTimers()
  vi.stubEnv('TURN_MAX_COST_USD', '0.012')
  const opts = options(stage('a'), stage('b'), stage('c'), stage('d'))
  const held: number[] = []
  const result = executePlan({ ...opts, runStage: async r => {
    held.push(opts.budget.reservedUsd)
    await wait(r.task === 'a' ? 10 : 30)
    return answer(r.task, r.task === 'a' ? 0 : 0.02)
  } })
  expect(held).toHaveLength(2)
  expect(held[1]).toBeGreaterThan(held[0])
  expect(held[1]).toBeLessThanOrEqual(0.012)
  await vi.advanceTimersByTimeAsync(10)
  expect(held).toHaveLength(3)
  await vi.runAllTimersAsync()
  const { state } = await result
  expect(state).toMatchObject({ status: 'budget_exhausted', runs: 3, costUsd: 0.04 })
  expect(opts.budget.snapshot().used.costUsd).toBe(0.04)
  expect(opts.budget.reservedUsd).toBe(0)
})

it('aborts active work and cancels the queue without losing answers', async () => {
  const opts = options(stage('a'), stage('b'), stage('c'))
  const result = await executePlan({ ...opts, parallel: 1, runStage: async (r, { signal }) => {
    if (r.task === 'a') return answer('saved')
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason))
      opts.budget.cancellation.abort()
    })
  } })
  expect(result.state.status).toBe('cancelled')
  expect(result.state.stages.map(s => s.status)).toEqual(['done', 'cancelled', 'cancelled'])
  expect(result.answers.get('a')?.output).toBe('saved')
  expect(opts.budget.reservedUsd).toBe(0)
})

it('shares 30 calls across levels including earlier calls and leaves one final call', async () => {
  const opts = options(stage('root'))
  expect(opts.budget.roleRuns.take()).toBe(true)
  const { state } = await executePlan({ ...opts, runStage: async r => r.task === 'root'
    ? split(...Array.from({ length: 30 }, (_, i) => stage(String(i)))) : answer(r.task) })
  expect(state).toMatchObject({ runs: 28, status: 'budget_exhausted' })
  expect(opts.budget.roleRuns.take()).toBe(true)
  expect(opts.budget.roleRuns.take()).toBe(false)
})

it('assembles back up ten levels with one slot and forbids further splits', async () => {
  const allowed: boolean[] = []
  const { state, answers } = await executePlan({ ...options(stage('1')), parallel: 1,
    runStage: async r => {
      allowed.push(r.allowSplit)
      return r.allowSplit ? split(stage(String(Number(r.task) + 1))) : answer('leaf')
    }, assemble: async r => answer(r.task + '/' + ('value' in r.inputs[0] ? r.inputs[0].value : 'missing')) })
  expect(allowed).toEqual([...Array(9).fill(true), false])
  expect(state.stages.at(-1)?.id).toBe('1/2/3/4/5/6/7/8/9/10')
  expect(state.runs).toBe(19)
  expect(answers.get('1')?.output).toBe('1/2/3/4/5/6/7/8/9/leaf')
})

it('resumes a split without regenerating the subplan or rerunning a completed sibling', async () => {
  const opts = options(stage('root'), stage('consumer', 'root'))
  const previous = await executePlan({ ...opts, runStage: async r => {
    if (r.task === 'root') return split(stage('a'), stage('b'))
    if (r.task === 'b') throw Error()
    return answer('saved')
  } })
  expect(previous.state.status).toBe('partial')
  const runStage = vi.fn(opts.runStage)
  const assemble = vi.fn(opts.assemble)
  const retry = await executePlan({ ...opts, previous, runStage, assemble })
  expect(runStage.mock.calls.map(([r]) => r.task)).toEqual(['b', 'consumer'])
  expect(assemble.mock.calls[0][0].inputs).toEqual([{ value: 'saved' }, { value: 'b' }])
  expect(runStage.mock.calls[1][0].inputs).toEqual([{ value: 'assembled' }])
  expect(retry.state.status).toBe('done')
})

it('uses observed cost to stop before the next call even with unspent money', async () => {
  vi.stubEnv('TURN_MAX_COST_USD', '0.1')
  const opts = options(stage('a'), stage('b', 'a'))
  const { state } = await executePlan({ ...opts, runStage: async () => answer('ok', 0.06) })
  expect(state).toMatchObject({ status: 'budget_exhausted', runs: 1, costUsd: 0.06 })
  expect(opts.budget.reservedUsd).toBe(0)
})

it('rejects repeated parent tasks and preserves needs_input', async () => {
  const { state } = await executePlan({ ...options(stage('root'), stage('other')),
    runStage: async r => r.task === 'root' ? split({ ...stage('new'), task: ' ROOT ' })
      : { kind: 'needs_input', missing: ['file'] } })
  expect(state.stages.map(s => s.status)).toEqual(['error', 'needs_input'])
  expect(state.stages[1].missing).toEqual(['file'])
})
