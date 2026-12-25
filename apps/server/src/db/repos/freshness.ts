import type { StudioFreshnessDependency, StudioFingerprint, StudioRecheckReport } from '@voicechat/shared'
import { BaseRepo } from './base.js'

interface Version {
  item_id: string
  revision: string
  verified_at: number
  failed: number
  pending: 'change' | 'schedule' | null
  reason: 'budget_exhausted' | null
  last_change: string | null
}

export class FreshnessRepo extends BaseRepo {
  async versions(itemId?: string) {
    return await this.sql.all<Version>(`SELECT * FROM studio_fingerprints
      ${itemId === undefined ? '' : 'WHERE item_id = ?'} ORDER BY verified_at DESC, revision DESC`,
    itemId === undefined ? [] : [itemId])
  }

  async dependencies(itemId: string, revision: string) {
    return await this.sql.all<StudioFreshnessDependency>(
      'SELECT kind, source_id AS id, hash FROM studio_dependencies WHERE item_id = ? AND revision = ? ORDER BY kind, source_id',
      [itemId, revision])
  }

  async schemaHash(id: string) {
    return (await this.sql.get<{ hash: string }>('SELECT hash FROM studio_schema_hashes WHERE name = ?', [id]))?.hash
  }

  async observeSchemas(schemas: StudioFreshnessDependency[]) {
    if (!schemas.length) return
    const known = new Map((await this.sql.all<{ name: string; hash: string }>(
      'SELECT name, hash FROM studio_schema_hashes')).map(row => [row.name, row.hash]))
    const changes = schemas.filter(source => known.get(source.id) !== source.hash)
    if (!changes.length) return
    await this.sql.transaction(async () => {
      for (const { id, hash } of changes) {
        const updated = await this.sql.run(`INSERT INTO studio_schema_hashes (name, hash) VALUES (?, ?)
          ON CONFLICT(name) DO UPDATE SET hash = excluded.hash WHERE studio_schema_hashes.hash <> excluded.hash`, [id, hash])
        if (updated.changes) await this.changed('tool_schema', id, hash)
      }
    })
  }

  async changed(kind: StudioFreshnessDependency['kind'], id: string, hash: string | null) {
    await this.sql.run(`UPDATE studio_fingerprints SET pending = 'change', last_change = ?
      WHERE (item_id, revision) IN (SELECT item_id, revision FROM studio_dependencies
        WHERE kind = ? AND source_id = ? AND hash <> ?)`, [this.newId(), kind, id, hash ?? ''])
  }

  async enqueue(itemId: string, revision: string, trigger: 'schedule' | 'change') {
    await this.sql.run('UPDATE studio_fingerprints SET pending = ? WHERE item_id = ? AND revision = ? AND pending IS NULL',
      [trigger, itemId, revision])
  }

  async exhausted() {
    await this.sql.run("UPDATE studio_fingerprints SET reason = 'budget_exhausted' WHERE pending IS NOT NULL")
  }

  async spent(since: number) {
    const row = await this.sql.get<{ total: number }>(
      "SELECT COALESCE(SUM(cost_usd), 0) AS total FROM studio_rechecks WHERE verified_at >= ? AND cause <> 'lab'", [since])
    return Number(row?.total ?? 0)
  }

  async reports(itemId: string, revision: string) {
    return await this.sql.all<StudioRecheckReport>(`SELECT item_id AS "itemId", revision, verified_at AS "checkedAt",
      cause AS "trigger", result, cost_usd AS "costUsd" FROM studio_rechecks
      WHERE item_id = ? AND revision = ? ORDER BY verified_at DESC`, [itemId, revision])
  }

  async eraseMemory(id: string) {
    // Keep anonymous spend so forgetting a fact cannot replenish the daily budget.
    await this.sql.run("UPDATE studio_rechecks SET item_id = '', revision = '' WHERE item_id = ?", ['memory:' + id])
  }

  async appendReport(report: StudioRecheckReport) {
    const { itemId, revision, checkedAt, trigger, result, costUsd } = report
    await this.sql.run(`INSERT INTO studio_rechecks (id, item_id, revision, verified_at, cause, result, cost_usd)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, [this.newId(), itemId, revision, checkedAt, trigger, result, costUsd])
  }

  async record(fingerprint: StudioFingerprint, report: StudioRecheckReport, change: string | null) {
    const { itemId, revision, checkedAt, result } = report
    await this.sql.transaction(async () => {
      await this.appendReport(report)
      // A source event during execution must survive completion of the older check.
      const saved = await this.sql.run(`INSERT INTO studio_fingerprints (item_id, revision, verified_at, failed)
        VALUES (?, ?, ?, ?) ON CONFLICT(item_id, revision) DO UPDATE SET
          verified_at = excluded.verified_at, failed = excluded.failed, reason = NULL,
          pending = CASE WHEN COALESCE(studio_fingerprints.last_change, '') = ? THEN NULL ELSE 'change' END
        WHERE excluded.verified_at >= studio_fingerprints.verified_at`,
      [itemId, revision, checkedAt, result === 'failed' ? 1 : 0, change ?? ''])
      if (!saved.changes || result === 'failed') return
      await this.sql.run('DELETE FROM studio_dependencies WHERE item_id = ? AND revision = ?', [itemId, revision])
      for (const dep of fingerprint.dependencies) {
        await this.sql.run(`INSERT INTO studio_dependencies (item_id, revision, kind, source_id, hash)
          VALUES (?, ?, ?, ?, ?)`, [itemId, revision, dep.kind, dep.id, dep.hash])
      }
    })
  }
}
