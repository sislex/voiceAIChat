import { buildStageSnapshot } from '../turnStageSnapshots.js'
import { stageSnapshotLimits } from '../config.js'
import { expect, it } from 'vitest'
import type { TurnStage } from '@voicechat/shared'
import { VoiceChatDb } from './database.js'
import { PG_SCHEMA } from './schemaPg.js'


it('includes the stage foreign key and expiry index in PostgreSQL', () => {
  expect(PG_SCHEMA.sql).toContain('turn_stage_snapshots')
  expect(PG_SCHEMA.sql).toContain('idx_stage_snapshots_expiry')
})

it('protects stored data, retains retries, evicts oldest first and deletes expired rows', async () => {
  const db = new VoiceChatDb(':memory:')
  try {
    await db.identity.createUser('alice', '', 'admin')
    const { id } = await db.chat.createConversation('alice', 'Stages')
    const row: TurnStage = {
      conversationId: id, turnId: 'old', stageId: 'tool-1', attempt: 1, ordinal: 1,
      kind: 'tool', startedAt: 300, durationMs: 42, provider: 'claude', model: 'haiku',
      status: 'error', errorReason: 'timeout', inputTokens: 7, outputTokens: null,
      inputBytes: 39, outputBytes: null, toolName: null
    }
    const limits = { ...stageSnapshotLimits(), ttlMs: 100 }
    const secret = 'ghp_' + 's'.repeat(30)
    const snapshot = (attempt: number) => buildStageSnapshot({ ...row, attempt },
      { input: secret, output: 'ok' }, limits, 1000 + attempt)!
    const quota = Buffer.byteLength(JSON.stringify(snapshot(1))) * 2
    const get = (attempt?: number, now = 1010) =>
      db.chat.stageSnapshot('alice', id, row.turnId, row.stageId, attempt, now)
    for (const attempt of [1, 2, 3]) {
      await db.chat.recordTurnStage({ ...row, attempt }, 100)
      await db.chat.recordStageSnapshot(snapshot(attempt), quota)
      await db.chat.recordStageSnapshot(snapshot(attempt), quota)
      expect((await get())?.attempt).toBe(attempt)
    }
    expect(await get(1)).toBeNull()
    expect(await get(2)).toMatchObject({ redacted: true, arguments: { value: '<hidden>' } })
    expect(JSON.stringify(await get())).not.toContain(secret)
    expect(await get(3, 1103)).toBeNull()
    // Rewind the clock to prove physical deletion.
    expect(await get()).toBeNull()
  } finally { await db.close() }
})
