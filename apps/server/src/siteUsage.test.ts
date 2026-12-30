import { afterEach, beforeEach, expect, it } from 'vitest'
import { VoiceChatDb } from './db/database.js'
import { SiteUsage, siteUsageOptions } from './siteUsage.js'

const DAY = 86_400_000
let db: VoiceChatDb
let stored: Array<Record<string, unknown>>
let down = false
beforeEach(async () => {
  db = new VoiceChatDb(':memory:'); stored = []; down = false
  await db.identity.createUser('ann', 'Usage-fixture-2026!', 'developer')
  const { id } = await db.chat.createConversation('ann', 'Private title')
  await db.chat.addMessage('ann', id, 'u0', 'Private question', '12:00')
  for (const costUsd of [0.2, 0.3]) await db.chat.addMessage('ann', id, 'ai', 'Private answer', '12:01', 'claude', { model: 'opus', inputTokens: 10, outputTokens: 4, costUsd } as never)
})
afterEach(async () => { await db.close() })

/** Stand-in for the shared service: stores absolute rows and answers as `main`. */
const service = (): SiteUsage => new SiteUsage(db, { url: 'http://usage.test', token: () => 'secret', fetchImpl: (async (url: URL, init: RequestInit) => {
  if (down) return new Response('{}', { status: 503 })
  expect((init.headers as Record<string, string>).authorization).toBe('Bearer secret')
  const body = JSON.parse(String(init.body))
  if (!url.pathname.endsWith('/report')) {
    for (const row of body.rows) stored = [...stored.filter(item => JSON.stringify([item.user, item.day, item.model]) !== JSON.stringify([row.user, row.day, row.model])), row]
    return Response.json({ accepted: body.rows.length })
  }
  const other = { user: 'ann', day: 0, engine: 'codex', model: 'gpt', messages: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, costUsd: 1, costFromPrices: 0 }
  const rows = [...stored.map(row => ({ ...row, site: 'main', account: 'home' })), { ...other, site: 'sislexa.by', account: 'home' }, { ...other, user: 'visitor', site: 'sislexa.by', account: 'public' }]
  return Response.json({ site: 'main', rows: rows.filter(row => !body.users || body.users.includes(String((row as Record<string, unknown>).user))) })
}) as typeof fetch })

it('sends daily sums without texts and does not double them', async () => {
  const usage = service()
  await usage.sync(); await usage.sync()
  expect(stored).toHaveLength(1)
  expect(stored[0]).toMatchObject({ user: 'ann', engine: 'claude', model: 'opus', messages: 2, inputTokens: 20, outputTokens: 8, costUsd: 0.5 })
  expect(Number(stored[0]!.day) % DAY).toBe(0)
  expect(JSON.stringify(stored)).not.toContain('Private')
})
it('adds the account over the sites and lists people of other sites', async () => {
  const usage = service()
  await usage.sync()
  const sites = (await usage.forUser('ann'))!
  expect(sites.map(item => [item.site, item.current, item.totals.costUsd])).toEqual([['main', true, 0.5], ['sislexa.by', false, 1]])
  expect(sites[0]!.byModel).toMatchObject([{ model: 'opus', messages: 2 }])
  expect((await usage.others()).map(item => [item.user, item.account])).toEqual([['ann', 'home'], ['visitor', 'public']])
})
it('keeps the own report when the service is down', async () => {
  down = true
  await service().sync()
  expect(await service().forUser('ann')).toBeUndefined()
  expect(await db.settings.getAppConfig('siteUsage.backfilled')).toBeNull()
})
it('is off without an address and a token', () => {
  expect(siteUsageOptions({})).toBeUndefined()
  expect(siteUsageOptions({ VC_SITE_USAGE_URL: 'http://x' })).toBeUndefined()
  expect(siteUsageOptions({ VC_SITE_USAGE_URL: 'http://x', VC_SITE_USAGE_TOKEN: 't' })?.token()).toBe('t')
})
