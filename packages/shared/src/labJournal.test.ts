import { expect, it } from 'vitest'
import { analyzeLabRuns, summarizeLabRuns, type LabRun, type LabVariant } from './lab'
import { labQuality } from './labJournal'

it('ranks by solved fraction and compares only matched answers', () => {
  const base: LabVariant = { id: 'a', provider: 'claude', model: 'sonnet', assistantMode: 'chat' }
  const variants = [base, { ...base, id: 'b', extraInstructions: 'hint' }]
  const run = (variantId: string, attempt: number, status: LabRun['status']): LabRun => ({
    id: variantId + attempt, experimentId: 'e', taskId: 'task', variantId, attempt,
    status, conversationId: null, startedAt: null, finishedAt: null, result: {}
  })
  const runs = [run('a', 1, 'passed'), run('a', 2, 'passed'), run('a', 3, 'failed'),
    run('b', 1, 'passed'), run('b', 2, 'error'), run('b', 3, 'cancelled'), run('b', 4, 'skipped')]
  expect(labQuality(runs)).toEqual({ solved: 3, failedSolution: 1, infrastructure: 1, evaluated: 4, solvedRate: 0.75 })
  expect(summarizeLabRuns(variants, runs)[1]).toMatchObject({ rank: 1, infrastructure: 1, solvedRate: 1 })
  expect(analyzeLabRuns({ variants }, runs).transfer[0]).toMatchObject({ verdict: 'no_effect', passedDelta: 0, lostTasks: [] })
})
