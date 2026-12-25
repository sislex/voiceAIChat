import { expect, it } from 'vitest'
import { summarizeStudioUsage, type UsageStage } from './studioUsage.js'

const query = { scope: 'work', from: 0, to: 100 } as const
const base: UsageStage = {
  turnId: 'one', stageId: 'assembly', kind: 'assembly', attempt: 1, startedAt: 1,
  status: 'completed', attachedJson: '["mcp-kb-search","mcp-kb-document","skill-test"]',
  blocksJson: null, toolsJson: null, skillJson: null, expiresAt: null, toolName: null
}
const model: UsageStage = { ...base, stageId: 'model', kind: 'model', expiresAt: 101,
  blocksJson: '[{"itemIds":["instruction-x","instruction-x"],"bytes":7}]',
  toolsJson: '["mcp__kb__search","mcp__kb__document"]' }
const call: UsageStage = { ...base, stageId: 'first', kind: 'tool', toolName: 'mcp__kb__search' }

it('counts deliveries once, distinct calls twice and configuration once per turn', () => {
  const stages = [base, model, call, { ...call, stageId: 'second', startedAt: 9 },
    { ...model, attempt: 2 }, { ...base, attempt: 2 }]
  const result = summarizeStudioUsage(query, stages, 100)
  expect(summarizeStudioUsage(query, [...stages, ...stages], 100)).toEqual(result)
  expect(result.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ itemId: 'mcp-kb-search', uniqueTurns: 1, attached: 1, sent: 1,
      invoked: 2, completed: 2, failed: 0, lastUsedAt: 9 }),
    expect.objectContaining({ itemId: 'mcp-kb-document', attached: 1, sent: 1, invoked: 0 }),
    expect.objectContaining({ itemId: 'skill-test', attached: 1, sent: 0, invoked: 0 }),
    expect.objectContaining({ itemId: 'instruction-x', attached: 0, sent: 1, sentBytes: 14 })
  ]))
})

it('counts errors independently and excludes expired model data without losing calls', () => {
  const result = summarizeStudioUsage(query, [base, { ...model, expiresAt: 100 },
    { ...call, status: 'error' }, { ...model, turnId: 'two' }], 100)
  expect(result).toMatchObject({ totalTurns: 2, coverage: 0.5, attachedCoverage: 0.5 })
  expect(result.items.find(r => r.itemId === 'mcp-kb-search')).toMatchObject({
    uniqueTurns: 2, invoked: 1, failed: 1, completed: 0, sent: 1
  })
})

it('attributes a Skill call to its configured skill and keeps coverage independent of kind', () => {
  const result = summarizeStudioUsage({ ...query, kind: 'skill' }, [base, model,
    { ...call, toolName: 'Skill', skillJson: '{"skill":"test"}', expiresAt: 101 }], 100)
  expect(result.coverage).toBe(1)
  expect(result.items).toEqual([expect.objectContaining({ itemId: 'skill-test', invoked: 1, completed: 1 })])
})
