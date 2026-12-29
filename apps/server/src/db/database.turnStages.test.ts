import { expect, it } from 'vitest'
import type { TurnStage } from '@voicechat/shared'
import { VoiceChatDb } from './database.js'
import { PG_SCHEMA, postgresColumnUpgradePlan } from './schemaPg.js'

it('includes the stage key and lookup index in PostgreSQL bootstrap', () => {
  expect(PG_SCHEMA.tables.find(sql => sql.includes('EXISTS turn_stages (')))
    .toContain('PRIMARY KEY (turn_id, stage_id, attempt)')
  expect(PG_SCHEMA.sql).toContain('idx_turn_stages_latest')
  expect(PG_SCHEMA.sql).toContain('attached_item_ids_json')
  const table = PG_SCHEMA.tables.find(sql => sql.includes('EXISTS turn_stages ('))
  expect(PG_SCHEMA.sql).toMatch(/processing\s+TEXT NOT NULL DEFAULT 'normal'/i)
  expect(table).toContain('parent_stage_id')
  expect(table).toContain('cache_read_tokens')
  expect(table).toContain('cache_creation_tokens')
  expect(PG_SCHEMA.sql).toContain('idx_lab_runs_conversation')
})

it('upgrades existing PostgreSQL conversation and stage tables', () => {
  const missing = new Set(['conversations.processing', ...['parent_stage_id', 'depth', 'title', 'mode_name', 'outcome']
    .map(name => 'turn_stages.' + name)])
  const existing = PG_SCHEMA.columns.filter(c => !missing.has(c.table + '.' + c.name))
    .map(c => ({ table_name: c.table, column_name: c.name }))
  const upgrade = postgresColumnUpgradePlan(PG_SCHEMA.columns, existing)
  expect(upgrade.keys).toEqual(missing)
  expect(upgrade.sql).toContain("processing TEXT NOT NULL DEFAULT 'normal'")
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
    expect(await db.chat.turnStages('alice', id, 'old')).toEqual({ turnId: 'old', limits: null, stages: [{ ...row, recovery: null }, { ...retry, recovery: null }] })
    expect((await db.chat.turnStages('alice', id))?.turnId).toBe('new')
    expect(await db.chat.turnStages('bob', id)).toBeNull()
    const worker: TurnStage = { ...retry, turnId: 'roles', kind: 'worker', stageId: 'work',
      parentStageId: 'plan', depth: 1, title: 'Review', modeName: 'Read', outcome: 'done',
      request: { instructions: 'a1b2c3d4', instructionBytes: 1500, history: false, userMessage: true, answerFormat: true } }
    await db.chat.recordTurnStage(worker, 50)
    expect((await db.chat.turnStages('alice', id, 'roles'))?.stages).toEqual([{ ...worker, recovery: null }])
    const model: TurnStage = {
      ...retry, kind: 'model', stageId: 'model', attempt: 1, claimCheck: 'unconfirmed',
      cacheReadTokens: 1024, cacheCreationTokens: 0,
      claims: [{ text: 'Added', actionClass: 'create', verdict: 'unconfirmed' }]
    }
    const assembly: TurnStage = { ...retry, kind: 'assembly', stageId: 'assembly', attempt: 1,
      attachedItemIds: ['mcp-kb-search', 'skill-test'] }
    await db.chat.recordTurnStage(assembly, 100)
    await db.chat.recordTurnStage({ ...assembly, attachedItemIds: [] }, 100)
    expect((await db.chat.turnStages('alice', id, 'old'))?.stages).toContainEqual({ ...assembly, recovery: null })
    const query = { scope: 'work', from: 100, to: 200 } as const
    expect(await db.chat.studioUsageStages('bob', query, 400)).toEqual([])
    const records = await db.chat.studioUsageStages('alice', query, 400)
    expect(records.map(stage => stage.turnId)).toEqual(['old', 'old', 'old'])
    expect(records.find(stage => stage.kind === 'assembly')?.attachedJson).toBe(JSON.stringify(assembly.attachedItemIds))
    const dispatcher: TurnStage = { ...row, kind: 'dispatcher', stageId: 'dispatcher', outputTokens: 3,
      cacheReadTokens: 7000, cacheCreationTokens: 23, costUsd: 0.002 }
    await db.chat.recordTurnStage(dispatcher, 100)
    expect((await db.chat.turnStages('alice', id, 'old'))?.stages).toContainEqual({ ...dispatcher, recovery: null })
    expect((await db.chat.studioUsageStages('alice', query, 400)).find(s => s.kind === 'dispatcher'))
      .toMatchObject({ inputTokens: 7, outputTokens: 3, cacheReadTokens: 7000, cacheCreationTokens: 23, costUsd: 0.002 })
    await db.chat.recordTurnStage(model, 100)
    await db.chat.recordTurnStage({ ...model, attempt: 2, costUsd: 0.125 }, 100)
    const result = await db.chat.turnStages('alice', id, 'old')
    expect(result?.stages).toContainEqual({ ...model, recovery: null })
    expect(result?.stages).toContainEqual({ ...model, attempt: 2, costUsd: 0.125, recovery: null })
  } finally { await db.close() }
})

it('requires both experiment and source ownership when loading replay costs', async () => {
  const db = new VoiceChatDb(':memory:')
  try {
    await db.identity.createUser('alice', '', 'admin')
    await db.identity.createUser('bob', '', 'developer')
    const { id } = await db.chat.createConversation('alice', 'Source')
    const source = { conversationId: id, turnId: 'original', stageId: 'model', attempt: 1 }
    await db.chat.recordTurnStage({ ...source, kind: 'model', ordinal: 1, startedAt: 1, durationMs: 2,
      status: 'completed', errorReason: null, model: 'sonnet', provider: 'claude', toolName: null,
      inputBytes: 3, outputBytes: 2, inputTokens: 1, outputTokens: 1 }, 1)
    for (const owner of ['alice', 'bob']) {
      const experiment = await db.chat.createLabExperiment(owner, {
        name: 'Replay', projectId: null, rehearsal: true,
        tasks: [{ id: 't', title: 'Task', prompt: 'Replay', checks: [] }],
        variants: [{ id: 'v', provider: 'claude', model: 'sonnet', assistantMode: 'chat' }]
      }, [{ taskId: 't', variantId: 'v', attempt: 1, source }])
      const [run] = await db.chat.listLabRuns(experiment.id)
      await db.chat.updateLabRun(run!.id, { status: 'error', result: { costUsd: 0.2, claimCheck: 'failed', answer: owner } })
    }
    expect(await db.chat.turnReplayMetrics('bob', id, 'original')).toEqual([])
    expect(await db.chat.turnReplayMetrics('alice', id, 'original')).toEqual([{ costUsd: 0.2, durationMs: null }])
    expect(await db.chat.stageReplayRuns('bob', id, 'original', 'model')).toEqual([])
    expect(await db.chat.stageReplayRuns('alice', id, 'original', 'model')).toMatchObject([
      { run: { status: 'error', result: { costUsd: 0.2, claimCheck: 'failed', answer: 'alice' } }, variant: { model: 'sonnet' } }
    ])
  } finally {
    db.close()
  }
})
