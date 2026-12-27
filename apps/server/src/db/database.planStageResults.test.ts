import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { stageSnapshotLimits } from '../config.js'
import { VoiceChatDb } from './database.js'
import type { PlanStageResult } from './planStageResults.js'

for (const engine of ['sqlite', 'postgres']) {
  it.skipIf(engine === 'postgres' && !process.env.VC_TEST_DB_URL)(
    `upgrades existing history, protects and reuses plan results (${engine})`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'plan-results-'))
      const file = join(dir, 'db.sqlite')
      const postgres = engine === 'postgres'
        ? { url: process.env.VC_TEST_DB_URL!, schema: 'results_' + randomUUID().replaceAll('-', '') }
        : undefined
      let db = new VoiceChatDb(file, postgres ? { postgres } : {})
      try {
        await db.ready
        await db.identity.createUser('alice', '', 'admin')
        await db.identity.createUser('bob', '', 'developer')
        const { id } = await db.chat.createConversation('alice', 'Plan')
        const message = await db.chat.addMessage('alice', id, 'ai', 'Answer', '10:00', 'claude', { turnId: 'old' })
        // Reopen a populated database without the new table.
        await db['sql'].exec('DROP TABLE plan_stage_results')
        await db.close()
        db = new VoiceChatDb(file, postgres ? { postgres: { ...postgres, dropSchemaOnClose: true } } : {})
        await db.ready
        const { chat } = db
        expect(await chat.hasMessage('alice', id, message.id)).toBe(true)
        const row: PlanStageResult = {
          conversationId: id, turnId: 'old', stageId: 'a/b', attempt: 1, type: 'text', status: 'done',
          summary: 'brief', output: 'first', costUsd: 0.125, startedAt: Date.now(), durationMs: 42
        }
        const read = (turn = 'old') => chat.planStageResults('alice', id, turn)
        expect(await chat.recordPlanStageResult('bob', row)).toBe(false)
        expect(await chat.recordPlanStageResult('alice', row)).toBe(true)
        expect(await chat.recordPlanStageResult('alice', row)).toBe(false)
        const retry = { ...row, attempt: 2, output: 'second' }
        await chat.recordPlanStageResult('alice', retry)
        expect(await chat.planStageResults('bob', id, 'old')).toBeNull()
        expect(await chat.copyPlanStageResults('bob', id, 'old', 'new')).toBeNull()
        const secret = 'ghp_' + 's'.repeat(30)
        await chat.recordPlanStageResult('alice', { ...row, stageId: 'c' })
        await chat.recordPlanStageResult('alice', { ...retry, stageId: 'c', status: 'error',
          error: secret, missing: [secret], summary: secret, output: secret })
        await chat.recordPlanStageResult('alice', { ...row, stageId: 'd', output: '界'.repeat(stageSnapshotLimits().fieldBytes) })
        const rows = await read()
        expect(rows).toMatchObject([row, retry, { stageId: 'c' },
          { error: '<hidden>', missing: ['<hidden>'], output: '<hidden>', summary: '<hidden>' },
          { stageId: 'd', truncated: true }])
        expect(rows![4]!.output).not.toContain('�')
        expect(Buffer.byteLength(rows![4]!.output!)).toBeLessThanOrEqual(stageSnapshotLimits().fieldBytes)
        expect(await chat.copyPlanStageResults('alice', id, 'old', 'new', ['d'])).toBe(1)
        expect(await chat.planStageResults('alice', id, 'new', true)).toMatchObject([{ ...retry, turnId: 'new' }])
        await chat.deleteMessage('alice', id, message.id)
        expect(await read()).toEqual([])
        expect(await read('new')).toHaveLength(1)
        await chat.checkpointPlan('alice', id, 'pending', '{}', [], true)
        expect(await chat.pendingPlans()).toHaveLength(1)
        await chat.pruneStageSnapshots(Date.now() + stageSnapshotLimits().ttlMs)
        expect(await read('new')).toEqual([])
        await chat.recordPlanStageResult('alice', row)
        expect(await chat.pendingPlans()).toEqual([])
        await chat.checkpointPlan('alice', id, 'pending', '{}', [], true)
        await chat.deleteConversation('alice', id)
        expect(await db['sql'].all('SELECT * FROM plan_runs')).toEqual([])
        expect(await db['sql'].all('SELECT * FROM plan_stage_results')).toEqual([])
      } finally {
        await db.close()
        rmSync(dir, { recursive: true, force: true })
      }
    }, 60_000)
}
