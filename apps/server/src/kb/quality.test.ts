import { expect, it } from 'vitest'
import { kbQuality, missReason, type KbQualityRow } from './quality.js'

let id = 0
const row = (patch: Partial<KbQualityRow>): KbQualityRow => ({ id: String(++id), conversationId: 'c', turnId: 't', projectId: 'p', source: 'tool_search',
  status: 'delivered', query: 'q' + id, tokens: 10, durationMs: 100, createdAt: Date.UTC(2027, 0, 1) + id, documents: [], ...patch })
const document = (...documents: string[]) => row({ source: 'tool_document', documents })

it('reads the outcome of a search from the next request of its turn', () => {
  const report = kbQuality([
    row({ turnId: 'a', documents: ['x', 'y'] }), { ...document('y'), turnId: 'a' },
    row({ turnId: 'b', documents: ['x'] }), { ...document('z'), turnId: 'b' },
    row({ turnId: 'c', query: 'первый', documents: ['x'] }), row({ turnId: 'c', query: 'второй', documents: ['x'] }),
    row({ turnId: 'd', status: 'empty', query: 'siteTariffs' })
  ], 0, 1)
  expect(report.totals.outcomes).toEqual({ opened: 1, wrong: 1, repeated: 1, unknown: 1, not_found: 1 })
  expect(report.totals.positions).toEqual({ first: 0, top4: 1, lower: 0 })
  expect(report.totals.misses.identifier).toBe(1)
  expect(report.failures.map(item => item.outcome).sort()).toEqual(['not_found', 'repeated', 'wrong'])
  expect(report.days).toEqual([expect.objectContaining({ day: '2027-01-01', searches: 5, notFound: 1, wrong: 1, repeated: 1 })])
})
it('measures the time of each kind of request and counts the automatic context', () => {
  const report = kbQuality([
    row({ durationMs: 2500 }), row({ durationMs: 50 }),
    row({ source: 'auto', turnId: 't', durationMs: 400 }), row({ source: 'auto', turnId: 'quiet', status: 'empty', durationMs: 600 })
  ], 0, 1)
  expect(report.timing).toEqual({ search: { count: 2, medianMs: 2500, p90Ms: 2500 }, document: { count: 0, medianMs: 0, p90Ms: 0 }, automatic: { count: 2, medianMs: 600, p90Ms: 600 } })
  expect(report.automatic).toMatchObject({ count: 2, delivered: 1, searchedAnyway: 1 })
  expect(kbQuality([], 0, 1).totals.searches).toBe(0)
})
it('names why nothing was found', () => {
  expect(missReason('siteTariffs', 'p')).toBe('identifier')
  expect(missReason('apps/server лимит', 'p')).toBe('identifier')
  expect(missReason('тарифы', 'p')).toBe('one_word')
  expect(missReason('как поменять цену', null)).toBe('no_project')
  expect(missReason('как поменять цену', 'p')).toBe('no_match')
})
