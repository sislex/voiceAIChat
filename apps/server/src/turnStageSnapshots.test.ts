import { expect, it } from 'vitest'
import { instructionContextId } from '@voicechat/shared'
import { stageSnapshotLimits } from './config.js'
import { promptBlock } from './prompt/contextBlocks.js'
import { TurnStages } from './turnStages.js'
import { buildStageSnapshot, requestBlocks } from './turnStageSnapshots.js'

const stages = new TurnStages('c', 't', async () => {}, () => {})
const secret = 'sk-' + 'Q'.repeat(32)

it('redacts before clipping, including nested metadata, arguments and responses', () => {
  const snapshot = buildStageSnapshot(stages.begin('model').row, {
    input: secret, system: secret, output: secret, tools: [secret],
    blocks: [{ field: 'system', offset: 0, bytes: 35, title: secret, itemIds: [secret] }]
  })
  expect(JSON.stringify(snapshot)).not.toContain(secret)
  expect(snapshot).toMatchObject({ redacted: true, replayable: false, blocks: { redacted: true },
    tools: { redacted: true }, system: { value: '<hidden>' }, response: { redacted: true } })
  for (const kind of ['tool', 'dispatcher'] as const) {
    const data = buildStageSnapshot(stages.begin(kind).row, { input: secret, output: secret })
    expect(data?.redacted).toBe(true)
    expect(JSON.stringify(data)).not.toContain(secret)
  }
  const limits = stageSnapshotLimits({ VC_STAGE_SNAPSHOT_FIELD_BYTES: '9' })
  expect(buildStageSnapshot(stages.begin('tool').row, { input: secret, output: 'я'.repeat(5) }, limits))
    .toMatchObject({ arguments: { value: '<hidden>', truncated: false },
      result: { value: 'яяяя', truncated: true }, truncated: true, replayable: false })
})

it('counts UTF-8 bytes at the default field limit and preserves complete array elements', () => {
  const exact = 'я'.repeat(128 * 1024)
  const snapshot = buildStageSnapshot(stages.begin('model').row, {
    input: exact + '!', system: exact, tools: ['read', exact], output: 'done'
  })
  expect(snapshot).toMatchObject({ prompt: { value: exact, truncated: true },
    system: { truncated: false }, tools: { value: ['read'], truncated: true }, replayable: false })
})

it('uses compiler positions even when a user repeats the scenario text', () => {
  const scenario = instructionContextId('mode-scenario-check')
  const block = promptBlock([scenario], 'Check', 'повтор')
  const base = 'повтор\n\n'
  const result = requestBlocks('', base + block.text + '!', { blocks: [block], offsets: [base.length] },
    { id: 'check', skills: ['lookup'], skillBytes: [4] })
  expect(result.map(b => b.bytes)).toEqual([14, 12, 1])
  expect(result[1]).toMatchObject({ offset: 14, itemBytes: [8, 4], itemIds: [scenario, instructionContextId('mode-skill-lookup')] })
})

it('keeps the whole request and answer of a role, split into its rules and the task', () => {
  const system = 'Ты вносишь правку в код.\nФормат ответа.\n\nПроверка страницы. Работай через браузер.\n\nНавык'
  const snapshot = buildStageSnapshot(stages.begin('worker').row, { system, input: 'Задача', output: 'Готово' })
  expect(snapshot).toMatchObject({ kind: 'model', system: { value: system }, prompt: { value: 'Задача' }, response: { value: 'Готово' }, replayable: false })
  const blocks = snapshot?.kind === 'model' ? snapshot.blocks.value : []
  expect(blocks.map(block => block.title)).toEqual(['Ты вносишь правку в код.', 'Проверка страницы. Работай через браузер.', 'Навык', 'Задание этапа'])
  expect(blocks.filter(block => block.field === 'system').reduce((sum, block) => sum + block.bytes, 0)).toBe(Buffer.byteLength(system))
  // Nothing was sent, so there is nothing to show.
  expect(buildStageSnapshot(stages.begin('worker').row, {})).toBeNull()
})
