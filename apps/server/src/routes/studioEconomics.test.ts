import Fastify from 'fastify'
import { afterAll, expect, it } from 'vitest'
import { REST, type StudioEconomyRequest, type StudioEconomyReport } from '@voicechat/shared'
import { registerStudioEconomics } from './studioEconomics.js'

const app = Fastify()
app.addHook('preHandler', async req => {
  if (req.headers.authorization) req.user = { name: 'ann', role: 'admin' } as NonNullable<typeof req.user>
})
registerStudioEconomics(app)
afterAll(() => app.close())

const attempt = (costRub: number | null, passed = true) => ({ costRub, passed, durationMs: 20, tokens: 4, calls: 1 })
const pair = { testId: 'read', criteriaId: 'exact', mandatory: true, model: 'm', tariffId: 't',
  withoutSkill: [attempt(15)], withSkill: [attempt(1, false), attempt(2)] }
const expense = { componentId: 'shared', kind: 'creation' as const, rub: 20000 }
const item = { itemId: 'read', pairs: [pair], forecast: [
  { month: '2026-02', runs: 10000, expenses: [] },
  { month: '2026-01', runs: 0, expenses: [expense, expense] }
] }
const url = REST.studioEconomics
const post = (payload: object) => app.inject({ method: 'POST', url, payload, headers: { authorization: 'test' } })
async function report(items: StudioEconomyRequest['items'], events: StudioEconomyRequest['events'] = []) {
  const response = await post({ items, events })
  expect(response.statusCode).toBe(200)
  return response.json<StudioEconomyReport>()
}

it('19.1 counts failed and recovery work and leaves unknown prices unvalued', async () => {
  const { items } = await report([item, { ...item, itemId: 'unknown', pairs: [{ ...pair, tariffId: null }] }])
  expect(items[0]).toMatchObject({ actualSavingsRub: 12, savingsPerRunRub: 12, sampleSize: 1,
    withSkill: { costRub: 3, failures: 1, recoveries: 1, successRate: 1, calls: 2, durationMs: 40, tokens: 8 } })
  expect(items[1]).toMatchObject({ unknownTariff: true, actualSavingsRub: null, forecast: { netRub: null } })
  expect((await post({ items: [{ ...item, pairs: [{ ...pair, withSkill: [{ ...attempt(3), model: 'other' }] }] }],
    events: [] })).statusCode).toBe(400)
})

it('19.2 deduplicates shared costs and finds the first nonnegative month in time order', async () => {
  const { items } = await report([item])
  expect(items[0]!.forecast).toMatchObject({ paybackMonth: '2026-02', netRub: 100000, periods: [
    { expenses: { creation: 20000 }, cumulativeRub: -20000 },
    { grossRub: 120000, cumulativeRub: 100000 }
  ] })
  const month = { month: '2026-01', runs: 1, expenses: [{ ...expense, rub: 12 }] }
  expect((await report([{ ...item, forecast: [month] }])).items[0]!.forecast.paybackMonth).toBe('2026-01')
  expect((await post({ items: [{ ...item, forecast: [{ ...month, expenses: [...month.expenses, expense] }] }],
    events: [] })).statusCode).toBe(400)
})

it('19.3 separates observations from forecasts and excludes mandatory failures', async () => {
  const { items, rankings } = await report([item,
    { ...item, itemId: 'cheap', pairs: [{ ...pair, withSkill: [attempt(1, false)] }] },
    { ...item, itemId: 'loss', pairs: [{ ...pair, withSkill: [attempt(16)] }] }])
  expect(items[1]).toMatchObject({ actualSavingsRub: 14, qualityWarning: true, mandatoryFailed: true, recommended: false })
  expect(rankings).toEqual({ profitable: ['read'], unprofitable: ['loss'], promising: ['read'] })
})

it('19.4 counts unique tasks and separates fallback from complete replacements', async () => {
  const events: StudioEconomyRequest['events'] = Array.from({ length: 10 }, (_, i) =>
    ({ taskId: String(i), route: i < 2 ? 'program' : i < 6 ? 'small' : 'strong' }))
  events.push({ taskId: '5', route: 'fallback' }, { taskId: '1', route: 'program' }, { taskId: '3', route: 'program' })
  expect((await report([], events)).replacement).toEqual({
    tasks: 10, programPercent: 20, smallPercent: 30, fallbackTasks: 1, fallbackPercent: 10
  })
})

it('requires authentication before parsing measurements', async () => {
  expect((await app.inject({ method: 'POST', url, payload: {} })).statusCode).toBe(401)
})
