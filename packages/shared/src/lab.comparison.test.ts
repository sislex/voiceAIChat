import { DEFAULT_BLOCK_ORDER } from './blockOrder'
import { expect, it } from 'vitest'
import { EMPTY_CAPABILITIES } from './capabilities'
import { analyzeLabRuns, summarizeLabRuns, type LabRun, type LabVariant } from './lab'

const base: LabVariant = { id: 'base', provider: 'claude', model: 'a', assistantMode: 'chat' }

it('compares ordinary variants to the saved family baseline or reference', () => {
  const variants = [base, { ...base, id: 'draft', capabilities: EMPTY_CAPABILITIES },
    { ...base, id: 'other', model: 'b' }, { ...base, id: 'both', model: 'c', capabilities: EMPTY_CAPABILITIES },
    { ...base, id: 'same' }]
  expect(analyzeLabRuns({ variants }, []).comparisons?.map(c => [c.baselineId, c.difference, c.comparable])).toEqual([
    ['base', 'none', true], ['base', 'capabilities', true], ['base', 'model', true],
    ['base', 'both', false], ['base', 'none', true]
  ])
})

it('counts priced errors and repeated attempts, then breaks equal costs by time', () => {
  const run = (variantId: string, costUsd: number, durationMs: number, status: LabRun['status'] = 'passed'): LabRun => ({
    id: variantId + status, experimentId: 'e', taskId: 't', variantId, attempt: 1, status,
    startedAt: null, finishedAt: null, conversationId: null, result: { costUsd, durationMs }
  })
  const summary = summarizeLabRuns(['a', 'b', 'c'].map(id => ({ id })), [
    run('a', 0.1, 1), run('a', 0.2, 1, 'error'), run('a', 0.1, 1, 'failed'), run('b', 0.3, 10), run('c', 0.3, 5)
  ])
  expect(summary.map(v => [v.rank, v.totalCostUsd])).toEqual([[3, 0.4], [2, 0.3], [1, 0.3]])
})

it('compares permutations under the same model', () => {
  const variants = [DEFAULT_BLOCK_ORDER, ['rules', 'project', 'knowledge', ...DEFAULT_BLOCK_ORDER.slice(3)] as const]
    .map((blockOrder, i) => ({ ...base, id: String(i), capabilities: { ...EMPTY_CAPABILITIES, blockOrder } }))
  expect(analyzeLabRuns({ variants }, []).comparisons).toContainEqual(expect.objectContaining({
    orderChanged: true, capabilitiesChanged: true, comparable: true, difference: 'capabilities'
  }))
})
