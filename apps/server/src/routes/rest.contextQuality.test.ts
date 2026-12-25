import { expect, it } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import type { ContextQualityResponse, SnapshotBlock, TurnStage } from '@voicechat/shared'
import { buildStageSnapshot } from '../turnStageSnapshots.js'
import { setupRestHarness } from './restHarness.js'

const harness = setupRestHarness()

it('scopes the report to the owner, sums retries and counts shared input only once in composition', async () => {
  const { db, U, SECRET, inj, app } = harness
  const { id } = await db.chat.createConversation(U, 'Context')
  await db.identity.createUser('outsider', 'password', 'developer')
  const token = signToken({ name: 'outsider', role: 'developer' }, SECRET)
  const url = '/api/conversations/' + id + '/turns/t/context-quality'
  const now = Date.now()
  const blocks: SnapshotBlock[] = [
    { field: 'system', offset: 0, bytes: 80, title: 'private', itemIds: ['skill-a'] },
    { field: 'prompt', offset: 0, bytes: 40, title: 'private', itemIds: [], group: 'history' }
  ]
  for (const attempt of [1, 2, 3]) {
    const row: TurnStage = {
      conversationId: id, turnId: 't', stageId: 'model', kind: 'model', ordinal: 1, attempt,
      startedAt: now, durationMs: 1, status: 'completed', errorReason: null, toolName: null,
      model: 'claude-sonnet', provider: 'claude', inputTokens: 80, outputTokens: 4,
      cacheReadTokens: attempt === 1 ? 0 : 20, cacheCreationTokens: attempt === 1 ? 20 : 0,
      inputBytes: 120, outputBytes: null
    }
    await db.chat.recordTurnStage(row, now)
    await db.chat.recordStageSnapshot(buildStageSnapshot(row, {
      blocks, system: 'я'.repeat(40), input: 'p'.repeat(40)
    })!, 100000)
    await db.chat.beginTurnSnapshot(id, 't', attempt, { before: {
      provider: 'claude', model: 'claude-sonnet', parameters: { historyMessages: 2 },
      coreVersion: '1', items: [], attachedItemIds: [], tools: [], orderRevision: '1', blocks,
      history: { count: 8, lastMessageId: null, hash: 'abc' }, files: [], redacted: false, truncated: false
    } })
    await db.chat.finishTurnSnapshot(id, 't', attempt, {
      response: 'private', calls: [], changes: [], workspaceComplete: true, events: [row],
      metrics: attempt === 3 ? {} : { costUsd: attempt / 10 }, context: { missingBaseline: attempt === 3 },
      resolvedModel: null, reportedTools: null, status: 'completed', reason: null, redacted: false, truncated: false
    })
    const response = await inj({ method: 'GET', url })
    expect(response.statusCode).toBe(200)
    expect(response.body).not.toContain('private')
    const { task, perCall, suggestions } = response.json() as ContextQualityResponse
    expect(task.callCount).toBe(attempt)
    expect(task.costUsd).toBe([0.1, 0.3, null][attempt - 1])
    expect(task.costReason).toBe(attempt === 3 ? 'missing_baseline' : null)
    for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'totalInputTokens'] as const) {
      expect(task[key]).toBe(perCall.reduce((n, c) => n + c[key]!, 0))
    }
    expect(task).toMatchObject({ totalTokens: attempt * 104, cacheReadTokens: (attempt - 1) * 20,
      cacheCreationTokens: 20, composition: { uniqueBytes: 120, uniqueEstimatedTokens: 30,
        repeatedEstimatedTokens: attempt * 30 } })
    expect(perCall[0]).toMatchObject({ windowShare: 0.0005, reserveTokens: 199900, unattributed: 0.7,
      history: { messageCount: 2, bytes: 40, share: 0.1 },
      blocks: [{ bytes: 80, estimatedTokens: 20, estimatedFromBytes: true, share: 0.2 }] })
    expect(suggestions.some(s => s.kind === 'duplicate')).toBe(false)
  }
  expect((await app.inject({ method: 'GET', url, headers: { authorization: 'Bearer ' + token } })).statusCode).toBe(404)
  expect((await inj({ method: 'GET', url: url.replace('/t/', '/missing/') })).statusCode).toBe(404)
})
