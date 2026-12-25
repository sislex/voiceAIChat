import { expect, it } from 'vitest'
import type { LabRun } from '@voicechat/shared'
import { retryRun } from './admission.js'

it('retains independent technical checks without carrying the previous answer into a retry', () => {
  const run: LabRun = {
    id: 'original', experimentId: 'exp', taskId: 'task', variantId: 'variant', attempt: 2,
    status: 'failed', conversationId: 'chat', startedAt: 10, finishedAt: 20,
    result: { machineId: 'machine', answer: 'old', checks: [{ kind: 'claims', passed: false, detail: 'unconfirmed' }] }
  }
  const retry = retryRun(run, 30)
  expect(retry).toMatchObject({ status: 'queued', conversationId: null, attempt: 2 })
  expect(retry.result).toEqual({ queuedAt: 30, retryOf: run.id, machineId: 'machine', checks: run.result.checks })
  expect(retry.result.checks?.[0]).not.toBe(run.result.checks?.[0])
})
