import { expect, it } from 'vitest'
import { estimateCostUsd, USAGE_SORTS, type StudioUsageRow, type UsageItem } from '@voicechat/shared'
import { summarizeStudioUsage, type UsageStage } from './studioUsage.js'
import { assignStats, metrics, sortUsage, turnStats } from './studioUsageMetrics.js'
import { DAY, mergeUsage, usageReport, usageWindow } from './studioUsageDaily.js'

const stage: UsageStage = { turnId: 't', stageId: 'm', attempt: 1, startedAt: 5, kind: 'model',
  toolName: null, status: 'completed', inputTokens: 100, outputTokens: 20, inputBytes: 40,
  cacheReadTokens: 0, cacheCreationTokens: 0,
  durationMs: 10, model: 'no-such-price', attachedJson: null, expiresAt: 500,
  toolsJson: null, skillJson: null, blocksJson: JSON.stringify([
    { itemIds: ['tool-a', 'skill-b'], itemBytes: [1, 3], bytes: 32 }, { itemIds: [], bytes: 8 }
  ]) }
const query = { scope: 'work', from: 0, to: 200 } as const
const items = summarizeStudioUsage(query, [stage], 100).items
const { stats } = turnStats([stage], 0)

it('counts Codex routing, Claude summaries and the primary Claude response once', () => {
  const primary = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheCreationTokens: 0 }
  const routing = { inputTokens: 2, outputTokens: 10, cacheReadTokens: 8000, cacheCreationTokens: 40 }
  const main = { ...stage, model: 'sonnet' }
  const dispatcher = { ...stage, ...routing, kind: 'dispatcher' as const, model: 'gpt-5.4' }
  const summary = { ...stage, kind: 'summary' as const, model: 'haiku', costUsd: 0.004 }
  const calls = [dispatcher, summary, main]
  const other = estimateCostUsd(dispatcher.model, routing)! + summary.costUsd
  const total = { inputTokens: 202, outputTokens: 50, cacheReadTokens: 8000, cacheCreationTokens: 40 }
  const price = estimateCostUsd(main.model, primary)! + other
  for (const meta of [{ ...primary, costUsd: 1 }, { costUsd: 1 }, { ...total, costUsd: 1 + other }]) {
    const result = turnStats(calls, 0, meta)
    expect(result.stats).toMatchObject(total)
    expect(result.stats.costUsd).toBeCloseTo(1 + other, 10)
    expect(result.stats.estimatedCostUsd).toBeCloseTo(price, 10)
    expect(result.requestBytes).toBe(40)
  }
  expect(turnStats(calls, 0, { costUsd: price }).stats.costUsd).toBe(price)
  expect(turnStats([main], 0, { costUsd: 1 }).stats).toMatchObject({ ...primary, costUsd: 1,
    estimatedCostUsd: estimateCostUsd(main.model, primary) })
})

it('splits shared blocks by bytes and caps the total attribution at turn input', () => {
  const rows = assignStats(items, stats, 40, 1)
  expect(Object.fromEntries(rows.map(r => [r.itemId, [r.sentBytes, r.stats?.share]])))
    .toEqual({ 'tool-a': [8, 20], 'skill-b': [24, 60], _unattributed: [8, 20] })
  expect(assignStats(items, stats, 10, 1).reduce((n, r) => n + r.stats!.share!, 0)).toBe(100)
  expect(assignStats(items, stats, 80, 1).reduce((n, r) => n + r.stats!.share!, 0)).toBe(50)
  expect(stats.estimatedCostUsd).toBeNull()
})

it('counts whole turns once and preserves weighted means through daily rollups', () => {
  const turns = ['none', 'failed', 'unconfirmed'].map((claimCheck, i) => {
    const data = turnStats([{ ...stage, claimCheck }], 0, { inputTokens: 100 + i, durationMs: 3 * i, costUsd: i })
    return { ...data, at: i, total: 1, covered: 1, configured: 1, items: assignStats(items, data.stats, 40, 1) }
  })
  const window = usageWindow(query, 0, 100)
  const report = usageReport(window, [mergeUsage(0, turns.slice(0, 2)), turns[2]!])
  expect(report).toEqual(usageReport(window, turns))
  expect(report.totals).toEqual({ inputTokens: 303, outputTokens: 60,
    cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 3, estimatedCostUsd: null })
  for (const row of report.items) expect(row).toMatchObject({ successRate: 1 / 3, avgDurationMs: 3,
    avgInputTokens: 101, avgOutputTokens: 20, confirmedSavings: null })
  expect(turnStats([{ ...stage, status: 'error' }], 0).stats.successes).toBe(0)
})

const base: UsageItem = { itemId: 'tool-a', kind: 'tool', uniqueTurns: 1, lastUsedAt: 0, sent: 0,
  sentBytes: 0, attached: 1, invoked: 0, completed: 0, failed: 0 }
it('distinguishes idle and unused deliveries and respects all threshold boundaries', () => {
  const flags = (patch: Partial<UsageItem>, total = 20) => metrics({ ...base, ...patch }, total, 30 * DAY).signals
  expect(flags({})).toMatchObject({ idle: true, sentNeverInvoked: false, needsRecheck: true, rare: true })
  expect(flags({ sent: 1, kind: 'skill' })).toMatchObject({ idle: false, sentNeverInvoked: true })
  expect(flags({ sent: 1, kind: 'instruction' }).sentNeverInvoked).toBe(false)
  expect(flags({ invoked: 2, failed: 2 }).failing).toBe(false)
  expect(flags({ invoked: 3, failed: 1 }).failing).toBe(true)
  expect(flags({ invoked: 10, failed: 3 }).failing).toBe(false)
  expect(flags({ uniqueTurns: 2 }, 19).rare).toBe(false)
  expect(flags({ uniqueTurns: 3 }).rare).toBe(false)
  expect(metrics(base, 20, 30 * DAY, { firstAt: 0, appliedAt: 1 }).signals.needsRecheck).toBe(false)
})

it('orders every mode and restricts savings to candidates', () => {
  function row(itemId: string, patch: Partial<UsageItem>, costUsd: number, share: number): StudioUsageRow {
    const item = { ...base, itemId, ...patch }
    return { ...item, ...metrics({ ...item, stats: { ...stats, costUsd, share, itemCostEstimateUsd: share / 1000,
      successes: Number(itemId === 'good') } }, 20, 0), avgPerDay: 0, previous: null, change: null }
  }
  const rows = [row('good', { invoked: 10, uniqueTurns: 8 }, 1, 100),
    row('bad', { invoked: 3, failed: 2, uniqueTurns: 3 }, 5, 90),
    row('idle', {}, 0, 0), row('sent', { sent: 1, uniqueTurns: 2 }, 2, 20)]
  expect(USAGE_SORTS.map(sort => sortUsage([...rows], sort)[0]?.itemId))
    .toEqual(['good', 'good', 'good', 'bad', 'idle', 'idle', 'sent'])
})

it('allocates the entire cached request without inflating uncached totals', () => {
  const data = turnStats([{ ...stage, inputTokens: 2, cacheReadTokens: 1900, cacheCreationTokens: 98 }], 0)
  const rows = assignStats(items, data.stats, 40, 1)
  expect(rows.reduce((n, row) => n + row.stats!.share!, 0)).toBe(2000)
  expect(metrics(rows.find(r => r.itemId === 'tool-a')!, 1, 100)).toMatchObject({
    inputTokens: 2, cacheReadTokens: 1900, cacheCreationTokens: 98,
    sentTokensEstimate: 400, estimatedFromBytes: false
  })
})

it('uses bytes only for unknown cache usage and carries the flag through mixed daily totals', () => {
  const item = { ...base, sent: 1, sentBytes: 4096 }
  const turns = [null, 0].map((cache, at) => {
    const data = turnStats([{ ...stage, inputTokens: 2, cacheReadTokens: cache, cacheCreationTokens: cache }], at)
    return { ...data, at, total: 1, covered: 1, configured: 1, items: assignStats([item], data.stats, 8192, 1) }
  })
  const window = usageWindow(query, 0, 100)
  const unknown = usageReport(window, [turns[0]!])
  expect(unknown.totals).toMatchObject({ inputTokens: 2, cacheReadTokens: null, cacheCreationTokens: null })
  expect(unknown.items[0]).toMatchObject({ sentTokensEstimate: 1024, estimatedFromBytes: true })
  expect(usageReport(window, [turns[1]!]).items[0]).toMatchObject({ sentTokensEstimate: 1, estimatedFromBytes: false })
  const report = usageReport(window, [mergeUsage(0, turns)])
  expect(report.items[0]).toMatchObject({ sentTokensEstimate: 1025, estimatedFromBytes: true })
  expect(report.totals).toMatchObject({ inputTokens: 4, cacheReadTokens: 0, cacheCreationTokens: 0 })
})

it('prices the cached input share before rollup and excludes output from item cost', () => {
  const data = turnStats([stage], 0, { model: 'sonnet', resolvedModel: 'sonnet',
    inputTokens: 50, cacheReadTokens: 50, outputTokens: 100, costUsd: 1 })
  const rows = assignStats(items, data.stats, 40, 1)
  const bucket = { ...data, at: 0, total: 1, covered: 1, configured: 1, items: rows }
  const report = usageReport(usageWindow({ ...query, sort: 'cost' }, 0, 100), [mergeUsage(0, [bucket, bucket])])
  expect(report.items[0]?.itemId).toBe('skill-b')
  expect(report.items[0]?.turnsCostUsd).toBe(2)
  expect(report.items[0]?.turnsEstimatedCostUsd).toBeCloseTo(2 * 1105e-6, 10)
  expect(report.items[0]?.itemCostEstimateUsd).toBeCloseTo(2 * 105e-6 * 0.6, 10)
  expect(report.items[0]).not.toHaveProperty('costUsd')
  expect(report.items[0]).not.toHaveProperty('estimatedCostUsd')
  expect(report.totals.costUsd).toBe(2)
})

it('counts role calls once whether the planner or the main model answers', () => {
  const role = { ...stage, inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.1 }
  const dispatcher = { ...role, kind: 'dispatcher' as const, outcome: 'forwarded' as const }
  const planner = { ...role, kind: 'planner' as const, outcome: 'answered' as const }
  const meta = { inputTokens: 20, outputTokens: 4, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.2 }
  expect(turnStats([dispatcher, planner], 0, meta)).toMatchObject({ status: 'completed',
    stats: { inputTokens: 20, outputTokens: 4, costUsd: 0.2, successes: 1 } })
  const total = { ...meta, inputTokens: 120, outputTokens: 24, costUsd: 1.2 }
  const main = { ...role, kind: 'model' as const, inputTokens: 100, outputTokens: 20, costUsd: 1 }
  expect(turnStats([dispatcher, { ...planner, outcome: 'planned' as const }, main], 0, total).stats)
    .toMatchObject({ inputTokens: 120, outputTokens: 24, costUsd: 1.2 })
})
