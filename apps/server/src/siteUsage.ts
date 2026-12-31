// Shared statistics of installations with shared accounts (Identity docs/home-accounts.md). Every
// installation sends its daily sums to one service and shows the sum over all sites. Only numbers
// leave the installation: no texts, titles or conversation ids.
import { readFileSync } from 'node:fs'
import type { SiteUserUsage, UsageByModel, UsageBySite, UsageTotals } from '@voicechat/shared'
import type { VoiceChatDb } from './db/database.js'

const DAY = 86_400_000
const EVERY = 5 * 60_000
const HISTORY_DAYS = 90
const CHUNK = 1000
const BACKFILLED = 'siteUsage.backfilled'
type Row = Pick<UsageTotals, 'messages' | 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'costUsd'> & { costFromPrices: number; user: string; day: number; engine: string; model: string; site: string; account: 'home' | 'public' }

export interface SiteUsageOptions { url: string; token: () => string; fetchImpl?: typeof fetch; now?: () => number; log?: (error: unknown) => void }

/** Undefined unless the installation takes part: `VC_SITE_USAGE_URL` with a token or a token file. */
export function siteUsageOptions(env: NodeJS.ProcessEnv): SiteUsageOptions | undefined {
  const url = env.VC_SITE_USAGE_URL?.trim(), file = env.VC_SITE_USAGE_TOKEN_FILE?.trim(), token = env.VC_SITE_USAGE_TOKEN?.trim()
  return url && (file || token) ? { url, token: () => file ? readFileSync(file, 'utf8').trim() : token! } : undefined
}

const empty = (): UsageTotals & { costFromPrices: number } => ({ messages: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: 0, costFromPrices: 0 })
const add = (totals: UsageTotals, row: UsageTotals): void => {
  for (const key of ['messages', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'costUsd', 'costFromPrices'] as const) totals[key] = (totals[key] ?? 0) + (row[key] ?? 0)
}

export class SiteUsage {
  private timer?: NodeJS.Timeout
  private running?: Promise<void>
  constructor(private readonly db: Pick<VoiceChatDb, 'chat' | 'settings'>, private readonly options: SiteUsageOptions) {}

  start(): void {
    this.timer = setInterval(() => void this.sync(), EVERY)
    this.timer.unref()
    void this.sync()
  }
  async stop(): Promise<void> { clearInterval(this.timer); await this.running }

  /** Failures keep the statistics late, never the chat: the next run sends the same absolute sums. */
  sync(): Promise<void> {
    return this.running ??= this.push().catch(error => this.options.log?.(error)).finally(() => { this.running = undefined })
  }

  private async push(): Promise<void> {
    const today = Math.floor(this.now() / DAY) * DAY
    await this.pushDays(today - DAY, today + DAY)
    if (await this.db.settings.getAppConfig(BACKFILLED)) return
    // One day per query, so the history never holds the database for long.
    for (let day = today - 2 * DAY; day > today - HISTORY_DAYS * DAY; day -= DAY) await this.pushDays(day, day + DAY)
    await this.db.settings.setAppConfig(BACKFILLED, '1')
  }
  private async pushDays(from: number, to: number): Promise<void> {
    const rows = await this.db.chat.dailyUsage(from, to)
    for (let i = 0; i < rows.length; i += CHUNK) await this.call('/internal/v1/site-usage', { rows: rows.slice(i, i + CHUNK) })
  }

  /** The same account over all sites, at most five minutes old; undefined when the service does not answer. */
  async forUser(user: string, from?: number, to?: number): Promise<UsageBySite[] | undefined> {
    try {
      const { site, rows } = await this.report([user], from, to)
      const sites = new Map<string, UsageBySite>([[site, { site, current: true, totals: empty(), byModel: [] }]])
      for (const row of rows) {
        const entry = sites.get(row.site) ?? { site: row.site, current: false, totals: empty(), byModel: [] }
        sites.set(row.site, entry)
        add(entry.totals, row)
        let model: UsageByModel | undefined = entry.byModel.find(item => item.model === row.model)
        if (!model) entry.byModel.push(model = { model: row.model, ...empty() })
        add(model, row)
      }
      return [...sites.values()]
    } catch (error) { this.options.log?.(error); return undefined }
  }

  /** People of the other installations; only the main installation receives everybody. */
  async others(from?: number, to?: number): Promise<SiteUserUsage[]> {
    const { site, rows } = await this.report(undefined, from, to)
    const people = new Map<string, SiteUserUsage>()
    for (const row of rows) {
      if (row.site === site) continue
      const key = JSON.stringify([row.site, row.account, row.user])
      const entry = people.get(key) ?? { site: row.site, user: row.user, account: row.account, totals: empty() }
      people.set(key, entry)
      add(entry.totals, row)
    }
    return [...people.values()]
  }

  private report(users: string[] | undefined, from = 0, to = this.now()): Promise<{ site: string; rows: Row[] }> {
    return this.call('/internal/v1/site-usage/report', { ...(users ? { users } : {}), from, to })
  }
  private now(): number { return (this.options.now ?? Date.now)() }
  private async call<T>(path: string, body: unknown): Promise<T> {
    const response = await (this.options.fetchImpl ?? fetch)(new URL(path, this.options.url), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { authorization: 'Bearer ' + this.options.token(), 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (!response.ok) throw Error('Shared usage service HTTP ' + response.status)
    return response.json() as Promise<T>
  }
}
