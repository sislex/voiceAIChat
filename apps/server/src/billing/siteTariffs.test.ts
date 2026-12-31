import Fastify from 'fastify'
import { expect, it, vi, onTestFinished } from 'vitest'
import { REST, type SiteTariffBalance } from '@voicechat/shared'
import { VoiceChatDb } from '../db/database.js'
import { createTurnManager } from '../turns.js'
import type { LlmStreamHandlers } from '../claude/types.js'
import { registerSiteTariffs, siteRules } from './siteTariffs.js'

const rules = siteRules({ SISLEXA_SITE_TARIFFS: '1' })!
const qwen = 'qwen-4-35b-a3b-direct'
const inkling = 'inkling-2-mini-direct'
it('ignores even invalid settings until explicitly enabled', () => {
  expect(siteRules({ SISLEXA_SITE_RULES: '!' })).toBeUndefined()
  // Compose passes unset variables as empty strings.
  expect(siteRules({ SISLEXA_SITE_TARIFFS: '1', SISLEXA_SITE_RULES: '' })).toEqual(rules)
  expect(() => siteRules({ SISLEXA_SITE_TARIFFS: '1', SISLEXA_SITE_RULES: '{"lifetime":-1}' })).toThrow()
})

async function fixture(overrides: Partial<typeof rules> = {}) {
  const db = new VoiceChatDb(':memory:')
  const app = Fastify()
  onTestFinished(async () => { await app.close(); await db.close() })
  await db.identity.createUser('alice', '', 'admin')
  await db.identity.createUser('bob', '', 'developer')
  app.addHook('preHandler', async req => {
    if (req.headers.guest) return
    Object.assign(req, { user: { name: 'alice', role: req.headers.role ?? 'admin' } })
  })
  let now = Date.parse('2027-01-31T20:59:59Z')
  const siteTariffs = registerSiteTariffs(app, db, { ...rules, localRequests: 1, ...overrides },
    ['haiku', 'sonnet', 'opus', qwen, inkling].map(model => ({ provider: 'claude', model })), () => now)
  const get = async () => (await app.inject(REST.meSiteTariff + '?user=bob')).json<SiteTariffBalance>()
  app.put(REST.sessionTariffAssignments + '/alice', async () => db.identity.assignUserTariff('alice','site-pro'))
  await app.ready()
  const post = (action: string, eventId = action, extras = {}) => app.inject({
    method: 'POST', url: REST.adminSiteTariffs, payload: { login: 'alice', action, eventId, ...extras }
  })
  const stats = async () => (await app.inject(REST.adminSiteTariffs)).json().unaccountedTurns
  return { db, app, siteTariffs, get, post, stats, tick(ms: number) { now += ms } }
}


const DAY = 86400000
it('captures Identity assignment before the first balance read and estimates per-model replies', async () => {
  const { get, app, tick } = await fixture({ averages: { haiku: 10000, sonnet: 100000 } })
  expect((await get()).estimatedReplies).toMatchObject({ haiku: 5, sonnet: 1 })
  await app.inject({ method:'PUT', url:REST.sessionTariffAssignments + '/alice' })
  tick(DAY)
  expect(await get()).toMatchObject({ plan:'pro', monthlyResetAt: Date.parse('2027-02-28T20:59:59Z'),
    estimatedReplies: { sonnet: 100 } })
})

it('reports the plan storage limit once per change, on expiry, and again after a failure', async () => {
  const { get, post, tick, siteTariffs } = await fixture()
  const sent: Array<[string, number | null]> = []
  let fail = false
  siteTariffs.connectStorage(async (login, quota) => { sent.push([login, quota]); if (fail) throw Error('offline') })
  await get(); await get()
  expect(sent).toEqual([['alice', null]])
  fail = true
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect((await post('trial')).statusCode).toBe(200)
  await vi.waitFor(() => expect(warn).toHaveBeenCalled())
  warn.mockRestore()
  fail = false
  await get(); await get()
  expect(sent.slice(1)).toEqual([['alice', 2 * 1024 ** 3], ['alice', 2 * 1024 ** 3]])
  tick(40 * DAY)
  expect(await get()).toMatchObject({ plan: 'free' })
  expect(sent.at(-1)).toEqual(['alice', null])
})

it('resets Sonnet on local Monday, counts it against lifetime and never banks unused weeks', async () => {
  const { get, db, siteTariffs: t, tick } = await fixture()
  await db.identity.setUserEmail('alice', 'alice@example.org')
  expect((await get()).weeklySonnet).toEqual({ remaining: 1, resetsAt: Date.parse('2027-01-31T21:00Z') })
  expect(await t.checkChatLimits('alice', 'claude-sonnet-5', 'w')).toBeUndefined()
  await t.settle('w', .1)
  expect((await get()).weeklySonnet.remaining).toBe(0)
  expect((await get()).poolRemainingMicroUsd).toBe(500000)
  tick(1000)
  expect((await get()).weeklySonnet.remaining).toBe(1)
  tick(120 * DAY)
  expect(await get()).toMatchObject({ weeklySonnet: { remaining: 1 }, dailyRemainingMicroUsd: 50000, poolRemainingMicroUsd: 500000 })
  await t.checkChatLimits('alice', 'sonnet', 'w2')
  await t.settle('w2', 9.6)
  expect(await t.checkChatLimits('alice', 'haiku', 'h')).toMatch(/Личный/)
  expect(await t.checkChatLimits('alice', qwen, 'q')).toBeUndefined()
})

it('expires a trial on the clamped anniversary and guards retries and competing events', async () => {
  const { get, post, tick } = await fixture()
  const results = await Promise.all([post('trial'), post('trial', 'second')])
  expect(results.map(r => r.statusCode).sort()).toEqual([200,409])
  const id = results[0].statusCode === 200 ? 'trial' : 'second'
  expect((await post('trial', id)).json()).toEqual({ applied: false })
  expect((await post('cancel', id)).statusCode).toBe(409)
  tick(28 * DAY - 1)
  expect(await get()).toMatchObject({ plan: 'start', poolRemainingMicroUsd: 6000000,
    period: { kind: 'trial', endsAt: Date.parse('2027-02-28T20:59:59Z') } })
  tick(1)
  expect(await get()).toMatchObject({ plan: 'free', period: null })
  expect((await post('trial','third')).statusCode).toBe(409)
})

it('extends without refilling, preserves original month anchor, resets on change and cancels', async () => {
  const { get, post, tick, siteTariffs: t } = await fixture()
  await post('activate', 'a', { plan: 'start', endsAt: Date.parse('2027-03-01') })
  await t.checkChatLimits('alice','sonnet','s')
  await t.settle('s',1)
  const endsAt = Date.parse('2027-05-01')
  expect((await post('extend','b',{ endsAt })).statusCode).toBe(200)
  tick(1000)
  expect((await get()).poolRemainingMicroUsd).toBe(2000000)
  tick(28 * DAY - 1000)
  expect(await get()).toMatchObject({ poolRemainingMicroUsd: 3000000, monthlyResetAt: Date.parse('2027-03-31T20:59:59Z') })
  expect(await t.checkChatLimits('alice','opus','o')).toMatch(/не входит/)
  await post('activate','c',{ plan: 'pro', endsAt })
  expect(await t.checkChatLimits('alice','opus','p')).toBeUndefined()
  await t.settle('p',3)
  expect((await get()).poolRemainingMicroUsd).toBe(7000000)
  await post('activate','d',{ plan: 'max', endsAt })
  expect((await get()).poolRemainingMicroUsd).toBe(35000000)
  await post('cancel')
  expect((await get()).plan).toBe('free')
})

it('uses daily, weekly, expiring gift, verified gift then monthly balance and only refunds residue', async () => {
  const { get, post, db, siteTariffs: t } = await fixture()
  await db.identity.setUserEmail('alice','alice@example.org')
  expect((await post('gift','g',{ plan:'pro' })).json()).toEqual({ applied:true })
  expect((await post('gift','g',{ plan:'pro' })).json()).toEqual({ applied:false })
  expect((await post('gift','g2',{ plan:'max' })).statusCode).toBe(409)
  await t.checkChatLimits('alice','haiku','h')
  await t.settle('h',.15)
  await t.settle('h',.15)
  await t.checkChatLimits('alice','sonnet','w')
  await t.settle('w',.2)
  expect((await get()).gifts.map(g=>g.remainingMicroUsd)).toEqual([9900000,500000])
  await db.identity.assignUserTariff('alice','site-pro')
  await t.checkChatLimits('alice','opus','o')
  await t.settle('o',1)
  await db.identity.assignUserTariff('alice','site-max')
  expect((await get()).gifts[0]?.remainingMicroUsd).toBe(8900000)
  await post('refund')
  expect((await get()).gifts.map(g=>g.remainingMicroUsd)).toEqual([500000])
  await t.checkChatLimits('alice','sonnet','s')
  await t.settle('s',1)
  expect((await get()).poolRemainingMicroUsd).toBe(34500000)
})

it('expires Max gift at 60 days, preserves previous spend and restricts admin operations', async () => {
  const { get, post, app, tick, siteTariffs: t } = await fixture()
  const list = (await app.inject({url: REST.siteTariffs, headers: {guest:'1'}})).json()
  expect(list.map((p: {annualMicroUsd:number|null})=>p.annualMicroUsd)).toEqual([null,null,150000000,490000000])
  expect(JSON.stringify(list)).not.toContain('alice')
  expect((await app.inject({method:'POST',url:REST.adminSiteTariffs,headers:{role:'developer'}})).statusCode).toBe(403)
  await post('gift','g',{plan:'max'})
  await post('trial')
  await t.checkChatLimits('alice','sonnet','s')
  await t.settle('s',1)
  expect((await get()).poolRemainingMicroUsd).toBe(6000000)
  tick(60*DAY-1)
  expect((await get()).gifts[0]?.remainingMicroUsd).toBe(19000000)
  tick(1)
  expect((await get()).gifts).toEqual([])
})

it('recovers missing prices on restart and respects custom Identity plans', async () => {
  const { siteTariffs:t, stats, db } = await fixture()
  const warning = vi.spyOn(console,'warn').mockImplementation(()=>{})
  onTestFinished(()=>{ warning.mockRestore() })
  const plans = await db.identity.listTariffPlans()
  const standard = plans.find(p=>p.id==='standard')!
  const pro = plans.find(p=>p.id==='site-pro')!
  expect(pro.capabilities).toEqual(standard.capabilities)
  await db.identity.saveTariffPlan({id:pro.id,name:'Custom',capabilities:['chat.use'],expectedRevision:pro.revision})
  await t.checkChatLimits('alice','haiku','a')
  await t.checkChatLimits('bob','haiku','b')
  await t.settle('b',null)
  expect(await stats()).toBe(1)
  const restarted = Fastify()
  registerSiteTariffs(restarted, db, rules)
  await restarted.ready()
  await restarted.close()
  expect(await stats()).toBe(2)
  expect(warning).toHaveBeenCalledTimes(2)
  expect((await db.identity.listTariffPlans()).find(p=>p.id===pro.id)?.name).toBe('Custom')
  await t.settle('a',.01)
  await t.settle('b',0)
  expect(await stats()).toBe(0)
})

it('meters actual costs once across retries, site exhaustion, midnight and Identity assignments', async () => {
  const { db, siteTariffs: t, get, tick } = await fixture({siteMonthly:100000})
  await db.identity.setUserEmail('alice', 'alice@example.org')
  expect(await t.checkChatLimits('alice', 'haiku', 'a')).toBeUndefined()
  await t.settle('a', 0.1)
  await t.settle('a', 0.1)
  await t.settle('a', null)
  const state = await get()
  expect(state).toMatchObject({ plan: 'free', dailyRemainingMicroUsd: 0, poolRemainingMicroUsd: 500000,
    dailyResetAt: Date.parse('2027-01-31T21:00:00Z'), monthlyResetAt: Date.parse('2027-01-31T21:00:00Z') })
  expect(state.availableModels.map(m => m.model)).toEqual([qwen, inkling])
  expect(await t.checkChatLimits('bob', 'haiku', 'b')).toMatch(/предел сайта/)
  expect(await t.checkChatLimits('bob', qwen, 'c')).toBeUndefined()
  await t.settle('c', 10)
  expect(await t.checkChatLimits('bob', inkling, 'd')).toMatch(/Слишком/)
  await db.identity.assignUserTariff('alice', 'site-start')
  expect((await get()).plan).toBe('start')
  expect(await t.checkChatLimits('alice', 'sonnet', 'e')).toBeUndefined()
  await t.settle('e', 1)
  expect((await get()).poolRemainingMicroUsd).toBe(2450000)
  tick(1000)
  expect((await get()).poolRemainingMicroUsd).toBe(2450000)
  expect(await t.checkChatLimits('bob', 'haiku', 'f')).toBeUndefined()
  tick(59000)
  expect(await t.checkChatLimits('bob', inkling, 'g')).toBeUndefined()
})

it.each(['roles','dispatcher'] as const)('runs direct with saved %s and records missing cost', async mode => {
  const { db, siteTariffs, get, stats } = await fixture()
  const { id } = await db.chat.createConversation('alice')
  await db.chat.setConversationExecTarget('alice', id, undefined, undefined, undefined, 'claude', 'haiku')
  await db.chat.setConversationProcessing('alice', id, mode)
  let call: LlmStreamHandlers | undefined
  const turns = createTurnManager({ db, rolesMode: true, rolesExecute: true, chatTextOnly: true, chatModelApi: true, siteTariffs,
    claude: { send(_, handlers) { call = handlers; return { cancel() {} } } } })
  await turns.start({ userId: 'alice', conversationId: id, segments: [{ speakerId: 1, text: 'test' }] })
  await call!.onDone('direct answer', {})
  await call!.onDone('late', { costUsd: 1 })
  await turns.idle()
  expect(await stats()).toBe(1)
  expect((await get()).dailyRemainingMicroUsd).toBe(50000)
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
  expect((await get()).dailyRemainingMicroUsd).toBe(0)
  await (await chat('haiku'))()
  expect(calls).toHaveLength(1)
  await (await chat(qwen))()
  expect(calls).toHaveLength(2)
  await calls[1]!.onDone('local', { costUsd: 1 })
  await turns.idle()
  expect((await get()).dailyRemainingMicroUsd).toBe(0)
})

it('names the way out that is open right now when strong models are refused', async () => {
  const { db, siteTariffs: t } = await fixture({ weeklySonnet: 0 })
  expect(await t.checkChatLimits('alice', 'sonnet', 'a')).toMatch(/Подтвердите почту.*Haiku, Luna, Qwen или Inkling/)
  await db.identity.setUserEmail('alice', 'alice@example.org')
  expect(await t.checkChatLimits('alice', 'sonnet', 'b')).toBeUndefined()
  await t.settle('b', .5)
  expect(await t.checkChatLimits('alice', 'sonnet', 'c')).toMatch(/использованы.*Haiku, Luna/)
  await t.checkChatLimits('alice', 'haiku', 'd')
  await t.settle('d', .05)
  const refusal = await t.checkChatLimits('alice', 'sonnet', 'e')
  expect(refusal).toMatch(/Выберите Qwen или Inkling/)
  expect(refusal).not.toMatch(/Haiku/)
})
