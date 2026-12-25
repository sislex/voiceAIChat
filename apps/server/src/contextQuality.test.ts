import { expect, it } from 'vitest'
import type { SnapshotBlock, TurnStage } from '@voicechat/shared'
import { ContextCalls } from './contextCalls.js'
import { contextQuality } from './contextQuality.js'
import { buildStageSnapshot } from './turnStageSnapshots.js'

const stage: TurnStage = {
  conversationId: 'c', turnId: 't', stageId: 'model', attempt: 1, ordinal: 1, kind: 'model',
  startedAt: 1, durationMs: 1, status: 'completed', errorReason: null, toolName: null,
  provider: 'claude', model: 'claude-sonnet', inputTokens: 60, cacheCreationTokens: 30,
  cacheReadTokens: 10, outputTokens: 3, inputBytes: 120, outputBytes: null
}

function analyze(bytes: number, history: number, invoked: number, duplicate = false) {
  const block: SnapshotBlock = { itemIds: ['skill-a'], field: 'system', offset: 0, bytes, title: 'private' }
  const blocks: SnapshotBlock[] = [block, { ...block, itemIds: [], group: 'history', field: 'prompt', bytes: history }]
  if (duplicate) blocks.push({ ...block, offset: bytes, itemIds: ['skill-b'] })
  const snapshot = buildStageSnapshot(stage, { blocks, system: 'x'.repeat(bytes * 2), input: 'private' })
  return contextQuality('t', [{ stage, attempt: null, snapshot }], new Map([['skill-a', invoked]]))
}

it('uses strict thresholds, observed counters and equal content within one call', () => {
  expect(analyze(40, 320000, 0).suggestions).toEqual([])
  expect(analyze(44, 80, 1).suggestions).toEqual([])
  const result = analyze(44, 320004, 0, true)
  expect(result.suggestions).toEqual([
    { kind: 'unused', itemId: 'skill-a', estimatedSavingsTokens: 11, call: 1 },
    { kind: 'duplicate', itemId: 'skill-b', estimatedSavingsTokens: 11, call: 1 },
    { kind: 'history', itemId: 'history', estimatedSavingsTokens: 1, call: 1 }
  ])
  expect(result.task).toMatchObject({ costUsd: null, costReason: 'provider_not_reported' })
  expect(JSON.stringify(result)).not.toContain('private')
})

it('splits cumulative usage without counting output updates or inconsistent final samples', () => {
  const capture = new ContextCalls()
  capture.observe({ inputTokens: 10, outputTokens: 1 }, true)
  capture.observe({ inputTokens: 10, outputTokens: 5 }, true)
  const final = { inputTokens: 14, outputTokens: 8, cacheReadTokens: 10, contextInputTokens: 14 }
  capture.observe(final, true)
  expect(capture.finish(final).calls).toMatchObject([
    { inputTokens: 10, outputTokens: 5 }, { inputTokens: 4, outputTokens: 3, cacheReadTokens: 10 }
  ])
  expect(capture.finish({ ...final, contextInputTokens: 20 }).calls).toBeUndefined()
  capture.observe({ claudeSessionCostUsd: 4 }, true)
  expect(capture.finish().missingBaseline).toBe(true)
})
