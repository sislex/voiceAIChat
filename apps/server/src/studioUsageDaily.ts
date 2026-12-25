import type { StudioUsageQuery, StudioUsageResponse, UsageCounters } from '@voicechat/shared'
import { addStats, metrics, sortUsage, totals, type CountedItem, type UsageStats } from './studioUsageMetrics.js'
import { kindOf } from './studioUsage.js'

export const DAY = 86_400_000
export interface UsageBucket {
  at: number
  total: number
  covered: number
  configured: number
  items: CountedItem[]
  stats?: UsageStats
  model?: string
  requestBytes?: number | null
  claimCheck?: string | null
  status?: string
}

export function usageCalendar(tz: string) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric'
  })
  function ordinal(at: number) {
    const parts = format.formatToParts(at)
    const get = (type: string) => Number(parts.find(p => p.type === type)!.value)
    return Date.UTC(get('year'), get('month') - 1, get('day')) / DAY
  }
  // Find the first instant of the local date, including midnight offset changes.
  function start(day: number) {
    let lo = (day - 2) * DAY
    let hi = (day + 2) * DAY
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (ordinal(mid) < day) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  return { ordinal, start }
}

type Filters = Omit<StudioUsageQuery, 'from' | 'to'> & { from?: number; to?: number }

export function usageWindow(filters: Filters, first: number | null, now: number) {
  const { period, from, to, ...rest } = filters
  const calendar = usageCalendar(rest.tz ?? 'UTC')
  const named = from === undefined && to === undefined ? period : undefined
  const endDay = calendar.ordinal(now) + 1
  const end = named ? calendar.start(endDay) : to ?? now
  const begin = named === 'all' ? first ?? end :
    named ? calendar.start(endDay - (named === 'today' ? 1 : parseInt(named, 10))) :
    from ?? Math.max(0, end - 7 * DAY)
  const days = calendar.ordinal(end - 1) - calendar.ordinal(begin) + 1
  const prior = named === 'all' ? begin :
    named ? calendar.start(endDay - 2 * days) : begin - (end - begin)
  const query: StudioUsageQuery = { ...rest, ...(named ? { period: named } : {}), from: begin, to: end }
  return { query, calendar, prior, first, now }
}

function empty(): UsageCounters {
  return { attached: 0, sent: 0, invoked: 0, completed: 0, failed: 0,
    uniqueTurns: 0, lastUsedAt: null, sentBytes: 0 }
}

export function mergeUsage(at: number, buckets: UsageBucket[]): UsageBucket {
  const items = new Map<string, CountedItem>()
  let stats: UsageStats | undefined
  let total = 0, covered = 0, configured = 0
  for (const bucket of buckets) {
    stats = addStats(stats, bucket.stats)
    total += bucket.total
    covered += bucket.covered
    configured += bucket.configured
    for (const item of bucket.items) {
      const row = items.get(item.itemId)
      if (!row) {
        items.set(item.itemId, { ...item })
        continue
      }
      for (const key of ['attached', 'sent', 'invoked', 'completed', 'failed', 'uniqueTurns', 'sentBytes'] as const) {
        row[key] += item[key]
      }
      row.stats = addStats(row.stats, item.stats)
      if (item.lastUsedAt !== null) row.lastUsedAt = Math.max(row.lastUsedAt ?? 0, item.lastUsedAt)
    }
  }
  return { at, total, covered, configured, stats, items: [...items.values()] }
}

export function usageReport(window: ReturnType<typeof usageWindow>, buckets: UsageBucket[],
  activity = new Map<string, Pick<UsageStats, 'firstAt' | 'appliedAt'>>()): StudioUsageResponse {
  const { query, first, prior, calendar: { ordinal } } = window
  const { from, to, itemId, kind } = query
  const current = buckets.filter(b => b.at >= from && b.at < to)
  const result = mergeUsage(from, current)
  const history = first !== null && first < from && prior < from
  const previous = history ? mergeUsage(prior, buckets.filter(b => b.at >= prior && b.at < from)).items : []
  const before = new Map(previous.map(item => [item.itemId, item]))
  const rows = new Map(result.items.map(item => [item.itemId, item]))
  for (const id of itemId ? [itemId] : before.keys()) {
    if (!rows.has(id)) rows.set(id, { itemId: id, kind: kindOf(id), ...empty() })
  }
  const firstDay = first === null ? Infinity : ordinal(first)
  const last = ordinal(to - 1)
  const days = Math.max(1, last - Math.max(firstDay, ordinal(from)) + 1)
  const delta = (n: number, base: number) => base ? (n - base) / base : null
  const items = [...rows.values()].filter(row => (!kind || row.kind === kind) && (!itemId || row.itemId === itemId))
    .sort((a, b) => a.itemId.localeCompare(b.itemId)).map(row => {
      const old = before.get(row.itemId)
      const counters = history ? empty() : null
      if (old && counters) {
        for (const key of Object.keys(counters) as (keyof UsageCounters)[]) {
          if (key === 'lastUsedAt') counters.lastUsedAt = old.lastUsedAt
          else counters[key] = old[key]
        }
      }
      const { stats: _stats, ...item } = row
      return { ...item, ...(row.itemId.startsWith('builtin.') ? { source: 'builtin' as const } : {}), ...metrics(row, result.total, window.now, activity.get(row.itemId)), avgPerDay: row.invoked / days, previous: counters,
        change: counters ? { invoked: delta(row.invoked, counters.invoked), sent: delta(row.sent, counters.sent) } : null }
    })
  const response: StudioUsageResponse = { ...query, sort: query.sort ?? 'demand',
    items: sortUsage(items, query.sort), totals: totals(result.stats), totalTurns: result.total,
    coverage: result.covered / (result.total || 1), attachedCoverage: result.configured / (result.total || 1) }
  if (itemId) {
    const series = new Map<number, UsageCounters>()
    for (const bucket of current) {
      const row = bucket.items.find(item => item.itemId === itemId && (!kind || item.kind === kind))
      if (!row) continue
      const day = ordinal(bucket.at)
      const point = series.get(day) ?? empty()
      for (const key of ['sent', 'invoked', 'completed', 'failed'] as const) point[key] += row[key]
      series.set(day, point)
    }
    response.series = []
    for (let d = ordinal(from); from < to && d <= last; d++) {
      const point = series.get(d) ?? empty()
      const day = new Date(d * DAY).toISOString().slice(0, 10)
      response.series.push(d < firstDay ? { day, sent: null, invoked: null, completed: null, failed: null } :
        { day, sent: point.sent, invoked: point.invoked, completed: point.completed, failed: point.failed })
    }
  }
  return response
}
