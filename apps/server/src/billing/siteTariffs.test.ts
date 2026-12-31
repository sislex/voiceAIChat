import Fastify from 'fastify'
import { expect, it, onTestFinished } from 'vitest'
import { REST, type SiteTariffBalance } from '@voicechat/shared'
import { VoiceChatDb } from '../db/database.js'
import { createTurnManager } from '../turns.js'
import type { LlmStreamHandlers } from '../claude/types.js'
import { balances, registerSiteTariffs, siteRules } from './siteTariffs.js'

const rules = siteRules({ SISLEXA_SITE_TARIFFS: '1' })!
const qwen = 'qwen-4-35b-a3b-direct'
const inkling = 'inkling-2-mini-direct'
const day = '2027-01-01'
const usage = (cheap: number, strong: number, plan = 'free', date = day) => ({ day: date, plan, cheap, strong })

it('ignores even invalid settings until explicitly enabled', () => {
  expect(siteRules({ SISLEXA_SITE_RULES: '!' })).toBeUndefined()
  expect(() => siteRules({ SISLEXA_SITE_TARIFFS: '1', SISLEXA_SITE_RULES: '{"lifetime":-1}' })).toThrow()
})

it.each([['2027-01-30', 150000], ['2027-01-31', 50000], ['2027-03-31', 50000], ['2027-04-01', 0]] as const)(
  'uses non-accumulating daily limits on %s', (date, daily) => {
    expect(balances(rules, 'free', day, date, false, [], 0, false).remaining).toBe(daily)
  })

it('spills Haiku and Luna into the gift, then carries excess forward', () => {
  const state = balances(rules, 'free', day, day, true, [usage(170000, 30000)], 0, false)
  expect(state.remaining).toBe(0)
  expect(state.pool).toBe(450000)
  expect(state.reason('gpt-6-luna')).toBeUndefined()
  const spent = [usage(660000, 0)]
  expect(balances(rules, 'free', day, day, true, spent, 0, false).reason('haiku')).toMatch(/Дневной/)
  expect(balances(rules, 'free', day, '2027-01-02', true, spent, 0, false).remaining).toBe(140000)
})

it('counts distinct active days, including the third question day and never GET alone', () => {
  const rows = [usage(0, 0), usage(1, 0), usage(0, 500000, 'free', '2027-01-03')]
  const gift = (verified: boolean, asking: boolean) => balances(rules, 'free', day, '2027-01-06', verified, rows, 0, asking).pool
  expect(gift(false, true)).toBe(0)
  expect(gift(true, false)).toBe(0)
  expect(gift(true, true)).toBe(2000000)
})

it('uses strict lifetime admission with a configurable reserve', () => {
  const check = (amount: number, personReserve = rules.personReserve) =>
    balances({ ...rules, personReserve }, 'free', day, '2027-01-02', true, [usage(0, amount, 'free', '2026-12-01')], 0, false)
  const before = balances({ ...rules, verifiedGift: 10000000 }, 'free', day, day, true, [usage(0, 9699999)], 0, false)
  expect(before.reason('sonnet')).toBeUndefined()
  expect(check(9700000).reason('haiku')).toMatch(/Личный/)
  expect(check(10000000, 0).reason('sonnet')).toMatch(/Личный/)
  for (const id of [qwen, inkling]) expect(check(10000000).reason(id)).toBeUndefined()
})

it('restricts strong models, shares monthly spend between paid plans and carries over only debt', () => {
  const state = (plan: 'start' | 'pro' | 'max', today = day) =>
    balances(rules, plan, day, today, false, [usage(50000, 3020000, 'start')], rules.siteMonthly, false)
  expect(state('start').reason('gpt-6.1-terra')).toMatch(/Месячный/)
  expect(state('start').reason('opus[1m]')).toMatch(/не входит/)
  expect(state('start', '2027-02-01').pool).toBe(2980000)
  expect(state('pro').pool).toBe(6980000)
  expect(state('pro').reason('claude-opus-5-6[1m]')).toBeUndefined()
  expect(state('pro').reason('gpt-6.2-sol')).toBeUndefined()
  expect(state('pro').reason('fable')).toMatch(/не входит/)
  expect(state('max').pool).toBe(31980000)
  expect(state('max').reason('fable')).toBeUndefined()
})

async function fixture() {
  const db = new VoiceChatDb(':memory:')
  const app = Fastify()
  onTestFinished(async () => { await app.close(); await db.close() })
  await db.identity.createUser('alice', '', 'admin')
  await db.identity.createUser('bob', '', 'developer')
  app.addHook('preHandler', async req => { Object.assign(req, { user: { name: 'alice' } }) })
  let now = Date.parse('2027-01-31T20:59:59Z')
  const siteTariffs = registerSiteTariffs(app, db, { ...rules, initialDays: 10000, siteMonthly: 100000, localRequests: 1 },
    ['haiku', 'sonnet', qwen, inkling].map(model => ({ provider: 'claude', model })), () => now)
  const get = async () => (await app.inject(REST.meSiteTariff + '?user=bob')).json<SiteTariffBalance>()
  return { db, siteTariffs, get, tick(ms: number) { now += ms } }
}

it('meters actual costs once across retries, site exhaustion, midnight and Identity assignments', async () => {
  const { db, siteTariffs: t, get, tick } = await fixture()
  await db.identity.setUserEmail('alice', 'alice@example.org')
  expect(await t.checkChatLimits('alice', 'haiku', 'a')).toBeUndefined()
  await t.settle('a', 0.1)
  await t.settle('a', 0.1)
  await t.settle('a', null)
  const state = await get()
  expect(state).toMatchObject({ plan: 'free', dailyRemainingMicroUsd: 50000, poolRemainingMicroUsd: 500000,
    dailyResetAt: Date.parse('2027-01-31T21:00:00Z'), monthlyResetAt: Date.parse('2027-01-31T21:00:00Z') })
  expect(state.availableModels.map(m => m.model)).toEqual([qwen, inkling])
  expect(await t.checkChatLimits('bob', 'haiku', 'b')).toMatch(/предел сайта/)
  expect(await t.checkChatLimits('bob', qwen, 'c')).toBeUndefined()
  await t.settle('c', 10)
  expect(await t.checkChatLimits('bob', inkling, 'd')).toMatch(/Слишком/)
  await db.identity.saveTariffPlan({ id: 'site-start', name: 'Старт', capabilities: ['chat.use'] })
  await db.identity.assignUserTariff('alice', 'site-start')
  expect((await get()).plan).toBe('start')
  expect(await t.checkChatLimits('alice', 'sonnet', 'e')).toBeUndefined()
  await t.settle('e', 1)
  expect((await get()).poolRemainingMicroUsd).toBe(2000000)
  tick(1000)
  expect((await get()).poolRemainingMicroUsd).toBe(3000000)
  expect(await t.checkChatLimits('bob', 'haiku', 'f')).toBeUndefined()
  tick(59000)
  expect(await t.checkChatLimits('bob', inkling, 'g')).toBeUndefined()
})

it('accepts a failed turn with no charge and ignores duplicate callbacks', async () => {
  const { db, siteTariffs, get } = await fixture()
  const { id } = await db.chat.createConversation('alice')
  await db.chat.setConversationExecTarget('alice', id, undefined, undefined, undefined, 'claude', 'haiku')
  let call: LlmStreamHandlers | undefined
  const turns = createTurnManager({ db, chatTextOnly: true, chatModelApi: true, siteTariffs,
    claude: { send(_, handlers) { call = handlers; return { cancel() {} } } } })
  await turns.start({ userId: 'alice', conversationId: id, segments: [{ speakerId: 1, text: 'test' }] })
  await call!.onError('invalid request')
  await call!.onDone('late', { costUsd: 1 })
  await turns.idle()
  expect((await get()).dailyRemainingMicroUsd).toBe(150000)
})

it('admits only one concurrent run and settles final usage before another paid turn', async () => {
  const { db, siteTariffs, get } = await fixture()
  const calls: LlmStreamHandlers[] = []
  const turns = createTurnManager({ db, chatTextOnly: true, chatModelApi: true, siteTariffs,
    claude: { send(_, handlers) { calls.push(handlers); return { cancel() {} } } } })
  async function chat(model: string) {
    const { id } = await db.chat.createConversation('alice')
    await db.chat.setConversationExecTarget('alice', id, undefined, undefined, undefined, 'claude', model)
    return () => turns.start({ userId: 'alice', conversationId: id, segments: [{ speakerId: 1, text: 'test' }] })
  }
  const a = await chat('haiku'), b = await chat('haiku')
  await Promise.all([a(), b()])
  expect(calls).toHaveLength(1)
  await calls[0]!.onDone('answer', { costUsd: 0.1 })
  await turns.idle()
  expect((await get()).dailyRemainingMicroUsd).toBe(50000)
  await (await chat('haiku'))()
  expect(calls).toHaveLength(1)
  await (await chat(qwen))()
  expect(calls).toHaveLength(2)
  await calls[1]!.onDone('local', { costUsd: 1 })
  await turns.idle()
  expect((await get()).dailyRemainingMicroUsd).toBe(50000)
})
