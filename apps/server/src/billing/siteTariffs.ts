import type { FastifyInstance } from 'fastify'
import { CLAUDE_MODELS, CODEX_MODELS, REST, isModelAllowedForUser, modelChosen,
  type SitePlan, type SiteTariffBalance } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { ChatModelPolicy } from '../chatModelPolicy.js'

// All monetary settings and ledger entries use integer micro-USD.
const defaults = {
  timeZone: 'Europe/Minsk', initialDays: 30, reducedDays: 60,
  initialDaily: 150000, reducedDaily: 50000, paidDaily: 50000,
  verifiedGift: 500000, activeGift: 2000000, activeDays: 3,
  lifetime: 10000000, personReserve: 300000, siteMonthly: 100000000,
  start: 3000000, pro: 10000000, max: 35000000,
  dailyReserve: 0, poolReserve: 0, siteReserve: 0,
  localRequests: 10, localWindowMs: 60000
}
type Rules = typeof defaults
export function siteRules(env: NodeJS.ProcessEnv): Rules | undefined {
  if (env.SISLEXA_SITE_TARIFFS !== '1') return
  const overrides = JSON.parse(env.SISLEXA_SITE_RULES ?? '{}')
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) throw Error('Invalid SISLEXA_SITE_RULES')
  for (const [key, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(defaults, key) || (key === 'timeZone' ? typeof value !== 'string'
      : typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) throw Error('Invalid site rule ' + key)
  }
  const rules: Rules = { ...defaults, ...overrides }
  new Intl.DateTimeFormat('sv-SE', { timeZone: rules.timeZone })
  if (!rules.localWindowMs || !rules.activeDays) throw Error('Invalid site window')
  return rules
}

const DAY = 86400000
function calendar(timeZone: string) {
  const format = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  const day = (ms: number) => format.format(ms)
  // Find the actual midnight, including short and long DST days.
  function midnight(date: string) {
    let lo = Date.parse(date) - DAY, hi = lo + 2 * DAY
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (day(mid) < date) lo = mid
      else hi = mid
    }
    return hi
  }
  return { day, midnight }
}

function bucket(model: string) {
  if (/^(qwen|inkling)-/.test(model)) return 'local'
  return /^(claude-)?haiku(?:-|$)|-luna$/.test(model) ? 'cheap' : 'strong'
}
function included(plan: SitePlan, model: string) {
  return plan === 'free' || plan === 'max' || bucket(model) !== 'strong' ||
    /^(claude-)?sonnet(?:-|$)|-terra$/.test(model) ||
    plan === 'pro' && /^(claude-)?opus(?:-|\[|$)|-sol$/.test(model)
}

type Usage = Awaited<ReturnType<VoiceChatDb['chat']['siteUsage']>>
export function balances(r: Rules, plan: SitePlan, created: string, today: string, verified: boolean,
  rows: Usage, siteSpent: number, asking: boolean) {
  const free = plan === 'free'
  const active = new Set(rows.map(row => row.day))
  if (asking) active.add(today)
  const daily = (day: string) => {
    if (!free) return r.paidDaily
    const age = (Date.parse(day) - Date.parse(created)) / DAY
    return age < r.initialDays ? r.initialDaily : age < r.initialDays + r.reducedDays ? r.reducedDaily : 0
  }
  const gift = verified ? r.verifiedGift + (active.size >= r.activeDays ? r.activeGift : 0) : 0
  let lifetime = 0, remaining = daily(today), poolSpent = 0
  // Paid upgrades share one monthly spend. Keep only debt across month boundaries.
  let month = '', previousLimit = 0
  const days = new Map<string, {cheap: number; strong: number; limit: number}>()
  for (const row of rows) {
    if ((row.plan === 'free') !== free) continue
    const sum = days.get(row.day) ?? { cheap: 0, strong: 0, limit: 0 }
    if (row.plan === 'start' || row.plan === 'pro' || row.plan === 'max') sum.limit = r[row.plan]
    sum.cheap += Number(row.cheap)
    sum.strong += Number(row.strong)
    days.set(row.day, sum)
  }
  if (!days.has(today)) days.set(today, { cheap: 0, strong: 0, limit: free ? gift : r[plan] })
  for (const [day, usage] of days) {
    const next = day.slice(0, 7)
    if (!free && month && month !== next) poolSpent = Math.max(0, poolSpent - previousLimit)
    month = next
    previousLimit = free ? gift : usage.limit
    lifetime += usage.cheap + usage.strong
    // A negative balance consumes the next day's allowance before new requests.
    const debt = Math.min(daily(day), Math.max(0, poolSpent - previousLimit))
    poolSpent -= debt
    const left = daily(day) - debt - usage.cheap
    poolSpent += usage.strong + Math.max(0, -left)
    if (day === today) remaining = Math.max(0, left)
  }
  const pool = Math.max(0, (free ? gift : r[plan]) - poolSpent)
  const reason = (model: string) => {
    if (bucket(model) === 'local') return
    if (!included(plan, model)) return 'Модель не входит в тариф. Выберите другую модель или смените тариф.'
    if (free && lifetime >= r.lifetime - r.personReserve) return 'Личный предел бесплатного тарифа исчерпан. Перейдите на платный тариф или выберите Qwen или Inkling.'
    if (free && siteSpent >= r.siteMonthly - r.siteReserve) return 'Месячный предел сайта для бесплатного тарифа исчерпан. Выберите Qwen или Inkling либо дождитесь нового месяца.'
    if (pool > r.poolReserve || bucket(model) === 'cheap' && remaining > r.dailyReserve) return
    if (bucket(model) === 'cheap') return 'Дневной лимит исчерпан. Выберите Qwen или Inkling или проверьте остаток завтра.'
    return free ? 'Подарок недоступен или исчерпан. Выберите Qwen или Inkling либо смените тариф.'
      : 'Месячный запас исчерпан. Выберите Qwen или Inkling либо дождитесь нового месяца.'
  }
  return { remaining, pool, reason }
}

export function registerSiteTariffs(app: FastifyInstance, db: VoiceChatDb, rules: Rules, models?: ChatModelPolicy, now = Date.now) {
  const { day, midnight } = calendar(rules.timeZone)
  const catalog = models ?? [
    ...CLAUDE_MODELS.map(m => ({ provider: 'claude' as const, model: m.id })),
    ...CODEX_MODELS.map(m => ({ provider: 'codex' as const, model: m.id }))
  ]
  async function personal(login: string) {
    const access = await db.identity.getAccountAccess(login)
    if (!access) throw Error('account_not_found')
    const id = access.tariff.id
    return id === 'site-start' ? 'start' : id === 'site-pro' ? 'pro' : id === 'site-max' ? 'max' : 'free'
  }
  async function read(login: string, plan: SitePlan, today: string, asking: boolean) {
    const month = today.slice(0, 7) + '-01'
    const next = new Date(month)
    next.setUTCMonth(next.getUTCMonth() + 1)
    const nextMonth = next.toISOString().slice(0, 10)
    const previous = new Date(month)
    previous.setUTCMonth(previous.getUTCMonth() - 1)
    const [account, rows, spent, last] = await Promise.all([
      db.identity.getUser(login), db.chat.siteUsage(login),
      plan === 'free' ? db.chat.freeSiteSpend(month, nextMonth) : 0,
      plan === 'free' ? db.chat.freeSiteSpend(previous.toISOString().slice(0, 10), month) : 0
    ])
    if (!account) throw Error('user_not_found')
    // Identity binds the address on verification or confirmed email change.
    return { ...balances(rules, plan, day(account.createdAt), today, !!account.email, rows, spent + Math.max(0, last - rules.siteMonthly), asking), nextMonth }
  }
  const rateLimited = async (login: string, at: number) =>
    await db.chat.recentLocalTurns(login, at - rules.localWindowMs) >= rules.localRequests

  app.get(REST.meSiteTariff, async (req, reply) => {
    reply.header('cache-control', 'no-store')
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' })
    const login = req.user.name, at = now(), today = day(at)
    const plan = await personal(login)
    const [state, access, limited] = await Promise.all([
      read(login, plan, today, false), db.identity.getUserLlmAccess(login), rateLimited(login, at)
    ])
    return {
      plan, dailyRemainingMicroUsd: state.remaining, poolRemainingMicroUsd: state.pool,
      poolKind: plan === 'free' ? 'gift' : 'monthly',
      dailyResetAt: midnight(new Date(Date.parse(today) + DAY).toISOString().slice(0, 10)),
      monthlyResetAt: midnight(state.nextMonth),
      availableModels: catalog.filter(({ provider, model }) => modelChosen(model) &&
        isModelAllowedForUser(access, provider, model) && !state.reason(model) && !(limited && bucket(model) === 'local'))
    } satisfies SiteTariffBalance
  })

  return {
    isLocal: (model: string) => bucket(model) === 'local',
    async checkChatLimits(login: string, model: string, turnId: string) {
      const at = now(), today = day(at), kind = bucket(model)
      const plan = await personal(login)
      if (kind === 'local') {
        if (await rateLimited(login, at)) return 'Слишком много запросов к локальным моделям. Повторите позже.'
      } else {
        const reason = (await read(login, plan, today, true)).reason(model)
        if (reason) return reason
      }
      await db.chat.admitSiteTurn(turnId, login, at, today, plan, kind)
    },
    async settle(turnId: string, usd: number | null) {
      if (usd != null && usd > 0) await db.chat.settleSiteTurn(turnId, Math.round(usd * 1000000))
    }
  }
}
