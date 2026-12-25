import { expect, it } from 'vitest'
import type { TurnStage } from '@voicechat/shared'
import { VoiceChatDb } from './database.js'
import { PG_SCHEMA } from './schemaPg.js'

it('includes the stage key and lookup index in PostgreSQL bootstrap', () => {
  expect(PG_SCHEMA.tables.find(sql => sql.includes('EXISTS turn_stages (')))
    .toContain('PRIMARY KEY (turn_id, stage_id, attempt)')
  expect(PG_SCHEMA.sql).toContain('idx_turn_stages_latest')
})

it('deduplicates delivery, retains retries and orders turns by their own start', async () => {
  const db = new VoiceChatDb(':memory:')
  try {
    await db.identity.createUser('alice', '', 'admin')
    const { id } = await db.chat.createConversation('alice', 'Stages')
    const row: TurnStage = {
      conversationId: id, turnId: 'old', stageId: 'summary-1', attempt: 1, ordinal: 1,
      kind: 'summary', startedAt: 300, durationMs: 42, provider: 'claude', model: 'haiku',
      status: 'error', errorReason: 'timeout', inputTokens: 7, outputTokens: null,
      inputBytes: 39, outputBytes: null, toolName: null
    }
    await db.chat.recordTurnStage({ ...row, turnId: 'new', startedAt: 200 }, 200)
    await db.chat.recordTurnStage(row, 100)
    await db.chat.recordTurnStage(row, 100)
    const retry: TurnStage = { ...row, attempt: 2, ordinal: 2, status: 'completed', errorReason: null }
    await db.chat.recordTurnStage(retry, 100)
    expect(await db.chat.turnStages('alice', id, 'old')).toEqual({ turnId: 'old', stages: [row, retry] })
    expect((await db.chat.turnStages('alice', id))?.turnId).toBe('new')
    expect(await db.chat.turnStages('bob', id)).toBeNull()
    const model: TurnStage = {
      ...retry, kind: 'model', stageId: 'model', attempt: 1, claimCheck: 'unconfirmed',
      claims: [{ text: 'Added', actionClass: 'create', verdict: 'unconfirmed' }]
    }
    await db.chat.recordTurnStage(model, 100)
    expect((await db.chat.turnStages('alice', id, 'old'))?.stages).toContainEqual(model)
  } finally { await db.close() }
})
