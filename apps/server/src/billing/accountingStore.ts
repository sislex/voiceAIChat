import { createRequire } from 'node:module'
import type { DatabaseSync as SqliteDatabase } from 'node:sqlite'
import type { BillingReservation, BillingReservationInput, BillingUsageEvidence, BillingTokenPrices } from '@sislexa/sdk'
import type { LlmBillingSession } from '@voicechat/shared'

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
export interface AccountingJob {
  providerProxy?: boolean
  modelApi?: boolean
  modelApiRunId?: string
  createdAt?: number
  application?: import('@voicechat/shared').ChatApplicationAttribution
  id: string
  login: string
  session: LlmBillingSession | { userId: string; tenantId: string; delegationId: string }
  originModuleId: string
  input: BillingReservationInput
  target: { kind: 'claude' | 'codex'; baseUrl: string; engineId?: string }
  model: string
  prices?: BillingTokenPrices
  reservation?: BillingReservation
  state: 'admitting' | 'reserved' | 'claiming' | 'dispatching' | 'settling' | 'done'
  settlement?: { eventId: string; actualMicroUsd: number; usage?: BillingUsageEvidence }
}

/** Delivery outbox only. Billing remains the spending authority. No bearer or prompt is stored. */
export class AccountingStore {
  private db: SqliteDatabase
  constructor(filename: string, now: () => number = Date.now) {
    this.db = new DatabaseSync(filename)
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=10000;
      CREATE TABLE IF NOT EXISTS chat_accounting_outbox (id TEXT PRIMARY KEY, state TEXT NOT NULL, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chat_accounting_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`)
    this.db.prepare("INSERT OR IGNORE INTO chat_accounting_meta VALUES ('settleSince', ?)").run(String(now()))
    this.settleSince = Number(this.db.prepare("SELECT value FROM chat_accounting_meta WHERE key='settleSince'").get()!.value)
  }
  /**
   * Moment this deployment started settling receipts bound to the master runner token. Records that were
   * dispatched earlier could never settle; they are closed without a charge instead of billing users in arrears.
   */
  readonly settleSince: number
  predatesSettlement(job: AccountingJob): boolean {
    return (job.createdAt ?? job.input.expiresAt - 60_000) < this.settleSince
  }
  close(): void { this.db.close() }
  save(job: AccountingJob): void {
    this.db.prepare(`INSERT INTO chat_accounting_outbox VALUES (?,?,?) ON CONFLICT(id)
      DO UPDATE SET state=excluded.state, value=excluded.value`).run(job.id, job.state, JSON.stringify(job))
  }
  get(id: string): AccountingJob | undefined {
    const row = this.db.prepare('SELECT value FROM chat_accounting_outbox WHERE id=?').get(id)
    return row ? JSON.parse(String(row.value)) as AccountingJob : undefined
  }
  modelUsage(login: string, from = 0, to = Date.now()) {
    const rows = this.db.prepare("SELECT value FROM chat_accounting_outbox").all()
    const totals = new Map<string, { sid: string; tenantId: string; actualMicroUsd: number; requests: number }>()
    for (const row of rows) {
      const job = JSON.parse(String(row.value)) as AccountingJob
      if (!job.modelApi || job.login !== login || job.state !== 'done' || !job.settlement || !('sid' in job.session)
        || (job.createdAt ?? 0) < from || (job.createdAt ?? 0) > to) continue
      const { sid, tenantId } = job.session
      const key = JSON.stringify([sid, tenantId])
      const item = totals.get(key) ?? { sid, tenantId, actualMicroUsd: 0, requests: 0 }
      item.actualMicroUsd += job.settlement.actualMicroUsd
      item.requests++
      totals.set(key, item)
    }
    return [...totals.values()]
  }
  /** The accounting record of a model API run, by its public run id. */
  modelRun(runId: string): AccountingJob | undefined {
    const row = this.db.prepare("SELECT value FROM chat_accounting_outbox WHERE json_extract(value, '$.modelApiRunId') = ? LIMIT 1").get(runId)
    return row ? JSON.parse(String(row.value)) as AccountingJob : undefined
  }
  pending(): AccountingJob[] {
    return this.db.prepare("SELECT value FROM chat_accounting_outbox WHERE state!='done'").all()
      .map(row => JSON.parse(String(row.value)) as AccountingJob)
  }
}
