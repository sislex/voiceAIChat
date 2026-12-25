import { expect, it } from 'vitest'
import type { LabRun, LabVariant } from '@voicechat/shared'
import { labSavings } from './studioUsageSavings.js'

const on: LabVariant = { id: 'on', provider: 'claude', model: 'haiku', assistantMode: 'chat',
  disabledContext: ['other'] }
const off: LabVariant = { ...on, id: 'off', disabledContext: ['tool-x', 'other'] }
const a: LabRun = { id: 'a', experimentId: 'exp', taskId: 'task', variantId: 'on', attempt: 1,
  conversationId: null, startedAt: 1, finishedAt: 2, status: 'passed',
  result: { inputTokens: 110, costUsd: 0.1 } }
const b: LabRun = { ...a, id: 'b', variantId: 'off', result: { inputTokens: 80, costUsd: 0.05 } }

it('rejects unmatched runs and variants with any additional difference', () => {
  for (const patch of [{ model: 'other' }, { execTarget: 'different' }, { extraInstructions: 'different' },
    { disabledContext: ['tool-x'] }, { disabledContext: ['tool-x', 'other', 'tool-y'] }]) {
    expect(labSavings([on, { ...off, ...patch }], [a, b]).size).toBe(0)
  }
  for (const patch of [{ taskId: 'other' }, { attempt: 2 }, { experimentId: 'other' },
    { status: 'running' as const }, { result: { inputTokens: 20, model: 'other' } }]) {
    expect(labSavings([on, off], [a, { ...b, ...patch }]).size).toBe(0)
  }
})

it('averages matched pairs without substituting estimated money for actual cost', () => {
  const values = labSavings([on, off], [a, b, { ...a, attempt: 2 },
    { ...b, attempt: 2, result: { inputTokens: 100, costUsd: 0.09, costEstimated: true } }])
  expect(values.get('tool-x')).toEqual({ experimentId: 'exp', runs: 4, tokens: 20, costUsd: null })
})
