import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { VoiceChatDb } from './database.js'
import { SCHEMA_SQL } from './schema.js'

it.skipIf(Boolean(process.env.VC_TEST_DB_URL))('upgrades legacy Studio runs and stages twice without losing results', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vc-studio-migration-'))
  const path = join(dir, 'legacy.sqlite')
  const sources = ['source_conversation_id', 'source_turn_id', 'source_stage_id', 'source_attempt']
  const stages = ['decision_json', 'attached_item_ids_json', 'cache_read_tokens', 'cache_creation_tokens', 'cost_usd']
  try {
    const old = new Database(path)
    try {
      old.exec(SCHEMA_SQL)
      for (const column of sources) old.exec('ALTER TABLE lab_runs DROP COLUMN ' + column)
      for (const column of stages) old.exec('ALTER TABLE turn_stages DROP COLUMN ' + column)
      old.exec(`INSERT INTO lab_runs(id,experiment_id,task_id,variant_id,attempt,status,result_json)
        VALUES ('old','experiment','task','variant',1,'passed','{"answer":"kept"}')`)
    } finally { old.close() }
    for (let pass = 0; pass < 2; pass++) {
      const db = new VoiceChatDb(path)
      try { await db.ready } finally { await db.close() }
      const check = new Database(path, { readonly: true })
      try {
        expect(check.prepare('SELECT * FROM lab_runs WHERE id = ?').get('old')).toMatchObject({
          status: 'passed', result_json: '{"answer":"kept"}', ...Object.fromEntries(sources.map(key => [key, null]))
        })
        expect(check.prepare('PRAGMA index_info(idx_lab_runs_source)').all().map(row => (row as { name: string }).name))
          .toEqual(sources)
        expect(check.prepare('PRAGMA table_info(turn_stages)').all().map(row => (row as { name: string }).name))
          .toEqual(expect.arrayContaining(stages))
      } finally { check.close() }
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
