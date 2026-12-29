import { expect, it, vi } from 'vitest'
import type { TurnStage } from '@voicechat/shared'
import { TurnStages } from './turnStages.js'

it.each(['dispatcher', 'summary'] as const)('prices %s using the resolved model and retained cache', kind => {
  const rows: TurnStage[] = []
  const stages = new TurnStages('c', 't', async row => { rows.push(row) }, () => {})
  const call = stages.begin(kind)
  call.row.model = 'haiku'
  const usage = { inputTokens: 2, outputTokens: 10, cacheReadTokens: 8000, cacheCreationTokens: 100 }
  call.usage(usage)
  call.usage({ resolvedModel: 'gpt-5.4' })
  call.finish('completed')
  expect(rows[0]).toMatchObject({ ...usage, model: 'gpt-5.4' })
  expect(rows[0]?.costUsd).toBeCloseTo((2 * 2.5 + 10 * 15 + 8000 * 0.25) / 1e6, 10)
})

it.each([undefined, 0, 0.125])('keeps the model turn cost %s without estimating it from tokens', costUsd => {
  const rows: TurnStage[] = []
  const stages = new TurnStages('c', 't', async row => { rows.push(row) }, () => {})
  stages.main('model').usage({ model: 'unpriced', inputTokens: 10, outputTokens: 3, costUsd })
  stages.close('completed', 'ok', { durationMs: 42 })
  expect(rows).toHaveLength(1)
  expect(rows[0]?.costUsd).toBe(costUsd)
})

it('matches concurrent calls by id and records no raw content', async () => {
  const rows: TurnStage[] = []
  const pending: Promise<void>[] = []
  const stages = new TurnStages('c', 't', async row => { rows.push(row) }, p => pending.push(p))
  stages.main('model')
  for (const id of ['a', 'b']) {
    stages.activity({ kind: 'tool_use', toolUseId: id, tool: id, summary: '', raw: 'private' })
  }
  stages.activity({ kind: 'tool_result', toolUseId: 'b', raw: '{"is_error":true}', detail: 'я', summary: '' })
  stages.activity({ kind: 'tool_result', toolUseId: 'a', raw: '', detail: 'xyz', summary: '' })
  stages.close('completed')
  await Promise.all(pending)
  expect(rows[0]).toMatchObject({ ordinal: 3, toolName: 'b', status: 'error', outputBytes: 2 })
  expect(rows[1]).toMatchObject({ ordinal: 2, toolName: 'a', status: 'completed', outputBytes: 3 })
  expect(rows[2]?.ordinal).toBe(1)
  expect(JSON.stringify(rows)).not.toContain('private')
})

it('attributes a tool result to the active model retry', () => {
  const rows: TurnStage[] = []
  const stages = new TurnStages('c', 't', async row => { rows.push(row) }, () => {})
  stages.main('model').row.attempt = 2
  stages.activity({ kind: 'tool_use', tool: 'read', toolUseId: 'r', summary: '', raw: '' })
  stages.activity({ kind: 'tool_result', toolUseId: 'r', summary: '', raw: '', detail: 'done' })
  stages.close('completed')
  expect(rows.map(row => row.attempt)).toEqual([2, 2])
})

it('isolates synchronous and asynchronous persistence failures', async () => {
  const pending: Promise<void>[] = []
  const save = vi.fn(async () => { throw Error('offline') })
  save.mockImplementationOnce(() => { throw Error('closed') })
  const stages = new TurnStages('c', 't', save, p => pending.push(p))
  stages.main('dispatcher').finish('skipped')
  stages.main('model')
  stages.close('completed')
  await Promise.all(pending)
  expect(save).toHaveBeenCalledTimes(2)
})

it('does not infer success from the model when a tool result is missing', () => {
  const rows: TurnStage[] = []
  const stages = new TurnStages('c', 't', async row => { rows.push(row) }, () => {})
  stages.main('model')
  stages.activity({ kind: 'tool_use', tool: 'read', raw: '', summary: '' })
  stages.activity({ kind: 'tool_use', tool: 'list', raw: '{"type":"item.completed","item":{"status":"completed"}}', summary: '' })
  stages.close('completed')
  expect(rows.find(row => row.toolName === 'read')).toMatchObject({ status: 'error', errorReason: 'tool_failed', durationMs: null })
  expect(rows.find(row => row.toolName === 'list')).toMatchObject({ status: 'completed', durationMs: null })
})

it('settles missing results before evaluating the model and isolates turns', () => {
  const rows: TurnStage[] = []
  for (const id of ['ok', 'missing', 'other']) {
    const stages = new TurnStages('c', id, async row => { rows.push(row) }, () => {})
    stages.main('model')
    if (id !== 'other') stages.activity({
      kind: 'tool_use', tool: 'Write', toolUseId: 'a', detail: '{"path":"cart.ts"}', raw: '', summary: ''
    })
    if (id === 'ok') stages.activity({ kind: 'tool_result', toolUseId: 'a', raw: '', summary: '', detail: 'done' })
    stages.close('completed', 'Добавил cart.ts')
  }
  expect(rows.filter(row => row.kind === 'model').map(row => row.claimCheck)).toEqual(['confirmed', 'failed', 'unconfirmed'])
  expect(rows.find(row => row.turnId === 'missing' && row.kind === 'model')?.claims)
    .toMatchObject([{ matchedObject: true, verdict: 'failed', stageId: 'tool-2' }])
})

it('checkpoints only after all pending stage and snapshot writes settle', async () => {
  const pending: Promise<void>[] = []
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const checkpoint = vi.fn(async () => { throw new Error('storage unavailable') })
  const stages = new TurnStages('c', 't', async stage => {
    if (stage.kind === 'assembly') await gate
  }, write => pending.push(write), Date.now, undefined, checkpoint)
  stages.main('assembly').finish('completed')
  stages.main('model')
  stages.close('completed', 'ok', { costUsd: 0.05, inputTokens: 11, sessionId: 'private' })
  await Promise.resolve()
  expect(checkpoint).not.toHaveBeenCalled()
  release()
  await Promise.all(pending)
  expect(checkpoint).toHaveBeenCalledTimes(1)
  expect(checkpoint).toHaveBeenCalledWith(expect.objectContaining({ costUsd: 0.05, inputTokens: 11 }))
  expect(checkpoint).not.toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'private' }))
})

it('records both cache counters on the model stage, retaining explicit zero', async () => {
  const rows: TurnStage[] = []
  const pending: Promise<void>[] = []
  const stages = new TurnStages('c', 't', async row => { rows.push(row) }, p => pending.push(p))
  stages.main('model')
  stages.close('completed', 'ok', { inputTokens: 2, cacheReadTokens: 2046, cacheCreationTokens: 0 })
  await Promise.all(pending)
  expect(rows[0]).toMatchObject({ kind: 'model', inputTokens: 2, cacheReadTokens: 2046, cacheCreationTokens: 0 })
})

it('stores a normalized failure separately from the redacted runner detail', () => {
  const rows: TurnStage[] = []
  const stages = new TurnStages('c', 't', async row => { rows.push(row) }, () => {})
  stages.main('model')
  stages.close('error', '', undefined, 'runner_unavailable', undefined, 'retry',
    'runner unavailable Bearer abcdefghijklmnopqrstuvwxyz')
  expect(rows).toMatchObject([{ errorReason: 'runner_unavailable', recovery: 'retry',
    errorMessage: 'runner unavailable <hidden>' }])
})

it('tells sets of instructions apart, also when the rules travel inside the message', () => {
  const saved: TurnStage[] = []
  const stages = new TurnStages('c', 't', async stage => { saved.push(stage) }, () => {})
  const call = (draft: { system?: string; rules?: string }) => {
    const stage = stages.begin('worker', 'call-' + saved.length)
    stage.row.request = { history: false }
    Object.assign(stage.snapshot, draft)
    stage.finish('completed')
  }
  call({ system: 'Rules' })
  call({ system: '', rules: 'Rules' })
  call({ system: 'Other' })
  call({})
  const [separate, inside, other, none] = saved.map(stage => stage.request)
  expect(separate).toEqual({ history: false, instructions: expect.stringMatching(/^[0-9a-f]{8}$/), instructionBytes: 5 })
  expect(inside).toEqual(separate)
  expect(other?.instructions).not.toBe(separate?.instructions)
  expect(none).toEqual({ history: false })
})
