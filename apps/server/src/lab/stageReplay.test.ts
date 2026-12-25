import { DEFAULT_BLOCK_ORDER } from '@voicechat/shared'
import { expect, it } from 'vitest'
import { runLabChecks, EMPTY_CAPABILITIES, instructionContextId, type LabRun, type LabVariant, type TurnStage } from '@voicechat/shared'
import { buildStageSnapshot } from '../turnStageSnapshots.js'
import { compareStageReplays, replayInput } from './stageReplay.js'

const stage: TurnStage = { conversationId: 'c', turnId: 't', stageId: 'model', attempt: 1, ordinal: 1,
  kind: 'model', startedAt: Date.now(), durationMs: 1, provider: 'claude', model: 'sonnet', status: 'completed',
  errorReason: null, inputTokens: 1, outputTokens: 1, inputBytes: 1, outputBytes: 1, toolName: null }

it('keeps the selection and renders linked skills once in a UTF-8 prompt', () => {
  const snapshot = buildStageSnapshot(stage, { input: '🙂old / old', output: 'ok', blocks: [
    { field: 'prompt', title: 'Scenario', offset: 4, bytes: 3,
      itemIds: ['mode-scenario-check', 'mode-skill-help'].map(instructionContextId) }
  ] })!
  const result = replayInput(snapshot, { ...EMPTY_CAPABILITIES,
    scenarios: [{ id: 'check', title: 'Check', when: 'always', inputs: [], steps: ['New step'],
      done: 'checked', skills: ['help'], tools: [], models: [] }],
    skills: [{ id: 'help', title: 'Help', when: 'always', text: 'New skill', tools: [] }] })
  if (typeof result === 'string') throw Error(result)
  expect(result.system).toBe('')
  expect(result.prompt).toMatch(/^🙂[\s\S]*New step[\s\S]* \/ old$/)
  expect(result.prompt.split('New skill')).toHaveLength(2)
  expect(result.blocks?.[0]).toMatchObject({ offset: 4, itemIds: ['mode-scenario-check', 'mode-skill-help'].map(instructionContextId) })
  expect(result.blocks?.[0]?.bytes).toBe(Buffer.byteLength(result.prompt.slice(2, -6)))
  expect(replayInput(snapshot)).toEqual({ system: '', prompt: '🙂old / old', blocks: snapshot.kind === 'model' ? snapshot.blocks.value : [] })
})

it('rejects composite model requests even without redaction or truncation', () => {
  expect(replayInput(buildStageSnapshot(stage, { input: 'x', output: 'y', composite: true }))).toBe('missing')
})

function replay(id: string, model: string, result: LabRun['result'], status: LabRun['status'] = 'passed', draft = false) {
  const variant: LabVariant = { id: 'replay', provider: 'claude', model, assistantMode: 'chat',
    ...(draft ? { capabilities: EMPTY_CAPABILITIES } : {}) }
  const run: LabRun = { id, experimentId: id, variantId: variant.id, taskId: 'replay', attempt: 1, status,
    source: stage, conversationId: null, startedAt: null, finishedAt: null, result: { claimCheck: 'none', answer: 'reply', ...result } }
  return { run, variant }
}

it('ranks comparable replays using all charges and flags failed claims', () => {
  const view = compareStageReplays({ ...stage, claimCheck: 'confirmed' }, [
    replay('fast', 'a', { costUsd: 0.1, durationMs: 1 }),
    replay('error', 'a', { costUsd: 0.3 }, 'error'),
    replay('cheap', 'b', { costUsd: 0.2, durationMs: 20 }),
    replay('draft', 'sonnet', { costUsd: 0.2, durationMs: 10 }, 'passed', true),
    replay('both', 'b', { costUsd: 0 }, 'passed', true),
    replay('claim', 'sonnet', { costUsd: 0, claimCheck: 'unconfirmed' }),
    replay('pending', 'c', {}, 'running'),
    replay('unknown', 'd', {})
  ])
  expect(view.ranking).toEqual(['draft', 'cheap', 'fast', 'unknown', 'claim'])
  expect(view.replays[0]).toMatchObject({ difference: 'model', totalCostUsd: 0.4, costUsd: 0.1 })
  expect(view.replays[3]).toMatchObject({ difference: 'capabilities', rank: 1 })
  expect(view.replays[4]).toMatchObject({ difference: 'both', comparable: false, rank: null })
  expect(view.replays[5]).toMatchObject({ difference: 'none', regression: true, passed: false })
  expect(view.replays[6]).toMatchObject({ regression: false, rank: null })
})

it('scores only answers but includes measured failed calls in the parent totals', () => {
  const view = compareStageReplays({ ...stage, costUsd: 0.25, claimCheck: 'none' }, [
    replay('empty', 'a', { answer: '  ', durationMs: 2, costUsd: 0 }, 'failed'),
    replay('missing', 'a', { answer: undefined, durationMs: 3, costUsd: 0 }),
    replay('provider', 'a', { error: 'offline', durationMs: 4, costUsd: 0.25 }, 'error'),
    replay('wrong', 'a', { durationMs: 5, costUsd: 0.5 }, 'failed'),
    replay('cancel', 'a', {}, 'cancelled'),
    replay('skip', 'a', {}, 'skipped'),
    replay('queue', 'a', {}, 'queued')
  ])
  expect(view.ranking).toEqual(['wrong'])
  expect(view.replays.map(row => row.outcome)).toEqual([
    'unavailable', 'unavailable', 'unavailable', 'failed', 'cancelled', 'skipped', 'pending'
  ])
  for (const row of view.replays) {
    if (row.id === 'wrong') expect(row).toMatchObject({ rank: 1, regression: true })
    else expect(row).toMatchObject({ rank: null, regression: false, comparable: false })
  }
  expect(view.metrics).toEqual({
    firstAttempt: { calls: 1, durationMs: 1, costUsd: 0.25 },
    repeats: { calls: 4, durationMs: 14, costUsd: 0.75 },
    total: { calls: 5, durationMs: 15, costUsd: 1 }
  })
})

it('keeps other source attempts out of totals and never infers a successful original', () => {
  const earlier = replay('earlier', 'a', { costUsd: 1 })
  earlier.run.source = { ...stage, attempt: 2 }
  const view = compareStageReplays(stage, [earlier, replay('current', 'a', { costUsd: 0.1 }, 'failed')])
  expect(view.ranking).toEqual(['current'])
  expect(view.metrics.repeats).toEqual({ calls: 1, durationMs: null, costUsd: 0.1 })
  expect(view.metrics.total.costUsd).toBeNull()
  expect(view.replays[1]).toMatchObject({ regression: false, totalCostUsd: 0.1 })
})

it('requires claims once on replay and normalizes legacy passed rows', () => {
  for (const claimCheck of ['none', 'confirmed', 'unconfirmed', 'failed'] as const) {
    const expected = claimCheck === 'none' || claimCheck === 'confirmed'
    const checks = runLabChecks([], 'same', [], claimCheck, true)
    expect(checks.passed).toBe(expected)
    expect(checks.results).toEqual([{ kind: 'claims', passed: expected, detail: expect.any(String) }])
    expect(runLabChecks([{ kind: 'claims' }], 'same', [], claimCheck, true)).toEqual(checks)
    const view = compareStageReplays({ ...stage, claimCheck }, [replay('r', 'sonnet', { answer: 'same', claimCheck })])
    expect(view.original.passed).toBe(expected)
    expect(view.replays[0]).toMatchObject({ passed: expected, status: expected ? 'passed' : 'failed' })
  }
  expect(runLabChecks([], 'same', [], 'failed').passed).toBe(true)
})

it('marks a different order as a comparable change on the original model', () => {
  const entry = replay('ordered', 'sonnet', {})
  entry.variant.capabilities = { ...EMPTY_CAPABILITIES, blockOrder: DEFAULT_BLOCK_ORDER }
  const view = compareStageReplays(stage, [entry])
  expect(view.replays[0]).toMatchObject({ difference: 'capabilities', orderChanged: true, comparable: true })
})
