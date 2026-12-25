import { expect, it } from 'vitest'
import { DAY, usageReport, usageWindow, type UsageBucket } from './studioUsageDaily.js'

const now = Date.parse('2026-12-25T18:00:00Z')
const midnight = Date.parse('2026-12-25T17:00:00Z')
const itemId = 'mcp-history'
const filters = { scope: 'work', tz: 'Asia/Bangkok', itemId } as const

function turn(at: number, invoked = 1): UsageBucket {
  return { at, total: 1, covered: 1, configured: 1,
    items: [{ itemId, kind: 'tool', invoked, completed: invoked, failed: 0,
      attached: 1, sent: 1, uniqueTurns: 1, sentBytes: 9, lastUsedAt: at }] }
}

it('splits Bangkok midnight and calculates both changes against the preceding local day', () => {
  const window = usageWindow({ ...filters, period: 'today' }, midnight - 1, now)
  expect(window.query.from).toBe(midnight)
  const report = usageReport(window, [turn(midnight - 1, 2), turn(midnight), turn(now, 2)])
  expect(report.items[0]).toMatchObject({ uniqueTurns: 2, avgPerDay: 3,
    previous: { uniqueTurns: 1, invoked: 2, sent: 1 }, change: { invoked: 0.5, sent: 1 } })
  expect(report.series).toEqual([{ day: '2026-12-26', sent: 2, invoked: 3, completed: 3, failed: 0 }])
})

it('keeps unknown days distinct from tracked inactivity and includes all dates', () => {
  const first = midnight - 2 * DAY
  const report = usageReport(usageWindow({ ...filters, period: '7d' }, first, now), [turn(first), turn(now, 2)])
  expect(report.series?.map(p => p.invoked)).toEqual([null, null, null, null, 1, 0, 2])
  expect(report.items[0]).toMatchObject({ previous: null, change: null, avgPerDay: 1 })
  const all = usageReport(usageWindow({ ...filters, period: 'all' }, first, now), [turn(first), turn(now)])
  expect(all.series).toHaveLength(3)
  expect(all.items[0]).toMatchObject({ previous: null, change: null })
})

it('reports a tracked zero baseline without dividing by zero', () => {
  const report = usageReport(usageWindow({ ...filters, period: 'today' }, midnight - 2 * DAY, now), [turn(now)])
  expect(report.items[0]).toMatchObject({ previous: { invoked: 0, sent: 0, lastUsedAt: null },
    change: { invoked: null, sent: null } })
})

it('uses calendar days across a DST transition and honors explicit bounds', () => {
  const date = Date.parse('2026-03-08T12:00:00Z')
  const window = usageWindow({ ...filters, tz: 'America/New_York', period: 'today' }, null, date)
  expect(window.query.to - window.query.from).toBe(23 * 3600000)
  expect(window.query.from - window.prior).toBe(DAY)
  expect(usageWindow({ ...filters, period: '90d', from: 10, to: 30 }, null, now).query)
    .toMatchObject({ from: 10, to: 30 })
})
