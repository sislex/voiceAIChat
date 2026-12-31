import { randomUUID } from 'node:crypto'
import { requireAdmin } from '@sislexa/identity/server/users/auth'
import { DEFAULT_TARIFF_ID } from '@sislexa/identity/contracts/accountAccess'
import type { FastifyInstance } from 'fastify'
import { CLAUDE_MODELS, CODEX_MODELS, REST, isModelAllowedForUser, modelChosen,
  type SiteTariffEvent, type SiteTariffOffer, type SitePlan, type SiteTariffBalance } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { ChatModelPolicy } from '../chatModelPolicy.js'

// All monetary settings and ledger entries use integer micro-USD.
const defaults = {
  timeZone: 'Europe/Minsk', freeDaily: 50000, paidDaily: 50000,
  verifiedGift: 500000, weeklySonnet: 1, trial: 6000000, trialMonths: 1,
  proGift: 10000000, maxGift: 20000000, giftDays: 60,
  freePrice: 0, startPrice: 5000000, proPrice: 15000000, maxPrice: 49000000,
  proYear: 150000000, maxYear: 490000000,
  freeStorage: 104857600, startStorage: 2 * 1024 ** 3, proStorage: 20 * 1024 ** 3, maxStorage: 100 * 1024 ** 3,
  cheapAverage: 5000, strongAverage: 50000, averages: {} as Record<string, number>,
  lifetime: 10000000, personReserve: 300000, siteMonthly: 100000000,
  start: 3000000, pro: 10000000, max: 35000000,
  dailyReserve: 0, poolReserve: 0, siteReserve: 0,
  localRequests: 10, localWindowMs: 60000
}
type Rules = typeof defaults
export function siteRules(env: NodeJS.ProcessEnv): Rules | undefined {
  if (env.SISLEXA_SITE_TARIFFS !== '1') return
  const overrides = JSON.parse(env.SISLEXA_SITE_RULES || '{}')
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) throw Error('Invalid SISLEXA_SITE_RULES')
  for (const [key, value] of Object.entries(overrides)) {
    if (key === 'averages' && value && typeof value === 'object' && !Array.isArray(value) &&
      Object.values(value).every(n => Number.isSafeInteger(n) && n > 0)) continue
    if (key === 'averages' || !Object.hasOwn(defaults, key) || (key === 'timeZone' ? typeof value !== 'string'
      : typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) throw Error('Invalid site rule ' + key)
  }
  const rules: Rules = { ...defaults, ...overrides }
  new Intl.DateTimeFormat('sv-SE', { timeZone: rules.timeZone })
  if (!rules.localWindowMs || !rules.trialMonths || !rules.cheapAverage || !rules.strongAverage) throw Error('Invalid site window')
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
  const clock = new Intl.DateTimeFormat('sv-SE', { timeZone, hourCycle: 'h23',
    hour: '2-digit', minute: '2-digit', second: '2-digit' })
  const local = (ms: number) => Date.parse(day(ms) + 'T' + clock.format(ms) + 'Z') + ms % 1000
  // Always derive anniversaries from the original date, including Jan 31 -> Feb 28 -> Mar 31.
  function anniversary(start: number, months: number) {
    if (!months) return start
    const date = new Date(local(start)), dom = date.getUTCDate()
    date.setUTCMonth(date.getUTCMonth() + months + 1, 0)
    date.setUTCDate(Math.min(dom, date.getUTCDate()))
    const target = date.getTime()
    const first = target + start - local(start)
    const adjusted = first + target - local(first)
    return local(adjusted) < target ? Math.max(first, adjusted) : adjusted
  }
  function month(start: number, at: number) {
    const index = (ms: number) => {
      const d = new Date(local(ms))
      return d.getUTCFullYear() * 12 + d.getUTCMonth()
    }
    let n = index(at) - index(start)
    if (anniversary(start, n) > at) n--
    return { from: anniversary(start, n), until: anniversary(start, n + 1) }
  }
  function monday(today: string, offset = 0) {
    const days = (new Date(today).getUTCDay() + 6) % 7
    return new Date(Date.parse(today) + (offset - days) * DAY).toISOString().slice(0, 10)
  }
  return { day, midnight, anniversary, month, monday }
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

const names = { free: 'Бесплатный', start: 'Старт', pro: 'Про', max: 'Макс' }
const paid = ['start', 'pro', 'max'] as const
const sonnet = (model: string) => /^(claude-)?sonnet(?:-|$)/.test(model)
type Period = NonNullable<SiteTariffBalance['period']> & { plan: Exclude<SitePlan, 'free'>; revision: number }
type Account = {
  identity: SitePlan
  period?: Period
  tried?: boolean
  gift?: { amount: number; expiresAt: number; refunded?: boolean }
}
const conflict = (message: string) => Object.assign(Error(message), { statusCode: 409 })

async function initialize(db: VoiceChatDb) {
  const plans = await db.identity.listTariffPlans()
  const standard = plans.find(p => p.id === DEFAULT_TARIFF_ID)
  if (!standard) throw Error('Missing standard Identity plan')
  for (const plan of paid) {
    const id = 'site-' + plan
    if (plans.some(p => p.id === id)) continue
    try {
      await db.identity.saveTariffPlan({ id, name: names[plan], capabilities: standard.capabilities })
    } catch (error) {
      if (!(await db.identity.listTariffPlans()).some(p => p.id === id)) throw error
    }
  }
  const recovered = await db.chat.recoverSiteTurns()
  if (recovered) console.warn('[site-tariffs] unaccounted turns on startup', recovered)
}

function accounts(db: VoiceChatDb, rules: Rules, dates: ReturnType<typeof calendar>) {
  // The unique per-person revision serializes competing grants, including across processes.
  return async function resolve(login: string, at: number, event?: SiteTariffEvent, actor = 'identity') {
    const access = await db.identity.getAccountAccess(login)
    if (!access) throw Object.assign(Error('account_not_found'), { statusCode: 404 })
    const identity = paid.find(p => access.tariff.id === 'site-' + p) ?? 'free'
    const request = JSON.stringify(event ?? { identity }, event ? ['login','eventId','action','plan','endsAt'] : ['identity'])
    for (;;) {
      const row = await db.chat.siteEvent(login)
      const revision = Number(row?.revision ?? 0) + 1
      const state: Account = row ? JSON.parse(row.state_json) : { identity: 'free' }
      if (event) {
        const prior = await db.chat.siteEvent(login, event.eventId)
        if (prior) {
          if (prior.user_id !== login || prior.request_json !== request) throw conflict('event_conflict')
          return { state, applied: false }
        }
      }
      const changed = identity !== state.identity
      if (changed) {
        state.identity = identity
        state.period = identity === 'free' ? undefined : { plan: identity, kind: 'paid', startsAt: at, endsAt: null, revision }
      }
      if (state.period?.endsAt != null && state.period.endsAt <= at) delete state.period
      if (!event && !changed) return { state, applied: false }
      switch (event?.action) {
        case 'trial':
          if (state.tried || state.period) throw conflict('trial_unavailable')
          state.tried = true
          state.period = { plan: 'start', kind: 'trial', startsAt: at,
            endsAt: dates.anniversary(at, rules.trialMonths), revision }
          break
        case 'activate':
          if (!paid.includes(event.plan) || !validEnd(event.endsAt, at)) throw conflict('invalid_period')
          if (state.period?.kind === 'paid' && state.period.plan === event.plan) throw conflict('use_extend')
          state.period = { plan: event.plan, kind: 'paid', startsAt: at, endsAt: event.endsAt, revision }
          break
        case 'extend':
          if (!state.period || !validEnd(event.endsAt, state.period.endsAt ?? at)) throw conflict('invalid_extension')
          state.period.endsAt = event.endsAt
          break
        case 'cancel':
          if (!state.period) throw conflict('inactive_period')
          delete state.period
          break
        case 'gift':
          if (state.gift || (event.plan !== 'pro' && event.plan !== 'max')) throw conflict('gift_unavailable')
          state.gift = { amount: rules[`${event.plan}Gift`], expiresAt: at + rules.giftDays * DAY }
          break
        case 'refund':
          if (!state.gift || state.gift.refunded) throw conflict('gift_unavailable')
          state.gift.refunded = true
          break
        default:
          if (event) throw Object.assign(Error('invalid_event'), { statusCode: 400 })
      }
      if (await db.chat.appendSiteEvent(login, revision, event?.eventId ?? randomUUID(), actor, at, request, JSON.stringify(state))) {
        return { state, applied: true }
      }
    }
  }
}
function validEnd(end: number, after: number) {
  return Number.isSafeInteger(end) && end > after && Number.isFinite(new Date(end).getTime())
}

type Usage = Awaited<ReturnType<VoiceChatDb['chat']['siteUsage']>>
function balances(r: Rules, account: Account, verified: boolean, at: number, rows: Usage,
  siteSpent: number, dates: ReturnType<typeof calendar>) {
  const { period, gift } = account
  const plan: SitePlan = period?.plan ?? 'free', free = plan === 'free'
  const today = dates.day(at), monday = dates.monday(today)
  const month = period && dates.month(period.startsAt, at)
  const key = period ? [period.kind, period.revision, month!.from].join('/') : 'free'
  const payment = !!gift && !gift.refunded && at < gift.expiresAt
  let paidGift = gift?.amount ?? 0, emailGift = r.verifiedGift
  let weekly = free ? r.weeklySonnet : 0, lifetime = 0
  let currentDay = '', currentKey = '', remaining = 0, monthly = 0, debt = 0

  function advance(day: string, allowance: string, tier: SitePlan) {
    if (day !== currentDay) {
      currentDay = day
      remaining = tier === 'free' ? r.freeDaily : r.paidDaily
      const repay = Math.min(remaining, debt)
      remaining -= repay
      debt -= repay
    }
    if (currentKey !== allowance) {
      currentKey = allowance
      monthly = tier === 'free' ? 0 : allowance.startsWith('trial/') ? r.trial : r[tier]
      const repay = Math.min(monthly, debt)
      monthly -= repay
      debt -= repay
    }
  }

  for (const row of rows) {
    const tier = row.plan as SitePlan
    // Legacy rows predate stamped periods and use calendar months.
    const legacy = tier === 'free' ? 'free' : tier + row.day.slice(0, 7)
    advance(row.day, row.allowance_key || legacy, tier)
    let cost = Number(row.cost_micro)
    if (tier === 'free') lifetime += cost
    if (row.bucket === 'weekly') {
      if (free && row.day >= monday) weekly = Math.max(0, weekly - 1)
      continue
    }
    if (row.bucket === 'cheap') {
      const used = Math.min(remaining, cost)
      remaining -= used
      cost -= used
    }
    // Eligibility is frozen at admission so expiry and refunds cannot reprice older turns.
    if (row.payment_gift) {
      const used = Math.min(paidGift, cost)
      paidGift -= used
      cost -= used
    }
    if (row.verified_gift && row.bucket === 'strong') {
      const used = Math.min(emailGift, cost)
      emailGift -= used
      cost -= used
    }
    const used = Math.min(monthly, cost)
    monthly -= used
    debt += cost - used
  }
  advance(today, key, plan)
  const gifts: SiteTariffBalance['gifts'] = []
  if (payment) gifts.push({ kind: 'payment', remainingMicroUsd: paidGift, expiresAt: gift.expiresAt })
  if (verified) gifts.push({ kind: 'verified', remainingMicroUsd: emailGift, expiresAt: null })
  const budget = (model: string) => monthly + (payment ? paidGift : 0) +
    (verified && bucket(model) === 'strong' ? emailGift : 0)
  const pool = free ? budget('sonnet') : monthly
  const reason = (model: string) => {
    if (bucket(model) === 'local') return
    if (!included(plan, model)) return 'Модель не входит в тариф. Выберите другую модель или смените тариф.'
    if (free && lifetime >= r.lifetime - r.personReserve) return 'Личный предел бесплатного тарифа исчерпан. Перейдите на платный тариф или выберите Qwen или Inkling.'
    if (free && siteSpent >= r.siteMonthly - r.siteReserve) return 'Месячный предел сайта для бесплатного тарифа исчерпан. Выберите Qwen или Inkling либо дождитесь нового месяца.'
    if (sonnet(model) && weekly || budget(model) > r.poolReserve || bucket(model) === 'cheap' && remaining > r.dailyReserve) return
    if (bucket(model) === 'cheap') return 'Дневной лимит исчерпан. Выберите Qwen или Inkling или проверьте остаток завтра.'
    // Name only what answers right now: the daily limit may still cover the cheap models.
    const others = remaining > r.dailyReserve || budget('haiku') > r.poolReserve ? 'Haiku, Luna, Qwen или Inkling' : 'Qwen или Inkling'
    if (!free) return `Месячный запас исчерпан. Выберите ${others} либо дождитесь нового периода.`
    if (!verified) return `Подтвердите почту в профиле: за это даётся подарок на сильные модели. Сейчас доступны ${others}.`
    return `${sonnet(model) ? 'Бесплатный ответ этой недели и подарок использованы' : 'Подарок на сильные модели использован'}. Выберите ${others} либо смените тариф.`
  }
  function estimate(model: string) {
    if (bucket(model) === 'local') return null
    if (reason(model)) return 0
    const cheap = bucket(model) === 'cheap'
    const average = r.averages[model] ?? (cheap ? r.cheapAverage : r.strongAverage)
    const cap = free ? Math.min(r.lifetime - r.personReserve - lifetime, r.siteMonthly - r.siteReserve - siteSpent) : Infinity
    const money = Math.max(0, budget(model) - r.poolReserve) + (cheap ? Math.max(0, remaining - r.dailyReserve) : 0)
    return (sonnet(model) ? weekly : 0) + Math.floor(Math.min(cap, money) / average)
  }
  return { plan: plan as SitePlan, key, payment, verified, remaining, pool, gifts, reason, weekly, estimate,
    reset: month && Math.min(month.until, period?.endsAt ?? Infinity) }
}

export function registerSiteTariffs(app: FastifyInstance, db: VoiceChatDb, rules: Rules, models?: ChatModelPolicy, now = Date.now) {
  const dates = calendar(rules.timeZone)
  const { day, midnight } = dates
  const resolveAccount = accounts(db, rules, dates)
  type SendQuota = (login: string, quotaBytes: number | null, revision: number) => Promise<void>
  let sendQuota: SendQuota | undefined
  const reported = new Map<string, number | null>()
  // Storage holds the plan limit of every site. Reads repeat it after a restart, an expiry or a failure;
  // an unavailable Storage never blocks a chat.
  function reportQuota(login: string, plan: SitePlan, at: number) {
    const quota = plan === 'free' ? null : rules[`${plan}Storage`]
    if (!sendQuota || reported.get(login) === quota) return
    reported.set(login, quota)
    void sendQuota(login, quota, at).catch(error => {
      if (reported.get(login) === quota) reported.delete(login)
      console.warn('[site-tariffs] storage limit not sent', error instanceof Error ? error.message : error)
    })
  }
  const resolve: typeof resolveAccount = async (login, at, event, actor) => {
    const result = await resolveAccount(login, at, event, actor)
    reportQuota(login, result.state.period?.plan ?? 'free', at)
    return result
  }
  app.addHook('onReady', async () => { await initialize(db) })
  const catalog = models ?? [
    ...CLAUDE_MODELS.map(m => ({ provider: 'claude' as const, model: m.id })),
    ...CODEX_MODELS.map(m => ({ provider: 'codex' as const, model: m.id }))
  ]
  // Identity exposes the current assignment but omits its timestamp. Capture changes
  // through both the local route and the managed Identity proxy before replying.
  app.addHook('onSend', async (req, reply, payload) => {
    const prefix = REST.sessionTariffAssignments + '/'
    if (req.method === 'PUT' && reply.statusCode === 200 && req.url.startsWith(prefix)) {
      const login = decodeURIComponent(req.url.slice(prefix.length).split('?')[0]!)
      await resolve(login, now())
    }
    return payload
  })
  const publicModels = catalog.filter(({ model }) => modelChosen(model))
  app.get(REST.siteTariffs, async () => (['free', ...paid] as const).map((plan): SiteTariffOffer => ({
    plan, name: names[plan], monthlyMicroUsd: rules[`${plan}Price`],
    annualMicroUsd: plan === 'pro' || plan === 'max' ? rules[`${plan}Year`] : null,
    storageBytes: rules[`${plan}Storage`],
    models: publicModels.filter(({ model }) => included(plan, model)).map(({ provider, model }) => ({ provider, model })),
    dailyMicroUsd: plan === 'free' ? rules.freeDaily : rules.paidDaily,
    poolMicroUsd: plan === 'free' ? 0 : rules[plan],
    giftMicroUsd: plan === 'free' ? rules.verifiedGift : plan === 'start' ? 0 : rules[`${plan}Gift`],
    giftDays: plan === 'pro' || plan === 'max' ? rules.giftDays : null,
    weeklySonnet: plan === 'free' ? rules.weeklySonnet : 0,
    trialMicroUsd: plan === 'start' ? rules.trial : null
  })))
  app.get(REST.adminSiteTariffs, { preHandler: requireAdmin }, async (_, reply) => {
    reply.header('cache-control', 'no-store')
    return { unaccountedTurns: await db.chat.unaccountedSiteTurns() }
  })
  app.post<{ Body: SiteTariffEvent }>(REST.adminSiteTariffs, { preHandler: requireAdmin, bodyLimit: 4096 }, async (req, reply) => {
    const event = req.body
    if (typeof event?.login !== 'string' || !event.login.trim() || typeof event.eventId !== 'string' || !event.eventId.trim()) {
      return reply.code(400).send({ error: 'invalid_event' })
    }
    const { applied } = await resolve(event.login, now(), event, req.user!.name)
    return { applied }
  })

  async function read(login: string, at: number) {
    const { state } = await resolve(login, at)
    const today = day(at), plan = state.period?.plan ?? 'free'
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
    const total = spent + Math.max(0, last - rules.siteMonthly)
    return { ...balances(rules, state, !!account.email, at, rows, total, dates), nextMonth, period: state.period }
  }
  const rateLimited = async (login: string, at: number) =>
    await db.chat.recentLocalTurns(login, at - rules.localWindowMs) >= rules.localRequests

  app.get(REST.meSiteTariff, async (req, reply) => {
    reply.header('cache-control', 'no-store')
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' })
    const login = req.user.name, at = now(), today = day(at)
    const [state, access, limited] = await Promise.all([
      read(login, at), db.identity.getUserLlmAccess(login), rateLimited(login, at)
    ])
    const { plan, period } = state
    const models = publicModels.filter(({ provider, model }) => isModelAllowedForUser(access, provider, model) && included(plan, model))
    return {
      period: period ? { kind: period.kind, startsAt: period.startsAt, endsAt: period.endsAt } : null,
      gifts: state.gifts,
      weeklySonnet: { remaining: state.weekly, resetsAt: midnight(dates.monday(today, 7)) },
      estimatedReplies: Object.fromEntries(models.map(({ model }) => [model, state.estimate(model)])),
      plan, dailyRemainingMicroUsd: state.remaining, poolRemainingMicroUsd: state.pool,
      poolKind: plan === 'free' ? 'gift' : 'monthly',
      dailyResetAt: midnight(new Date(Date.parse(today) + DAY).toISOString().slice(0, 10)),
      monthlyResetAt: state.reset ?? midnight(state.nextMonth),
      availableModels: models.filter(({ model }) => !state.reason(model) && !(limited && bucket(model) === 'local'))
    } satisfies SiteTariffBalance
  })

  return {
    connectStorage(send: SendQuota) { sendQuota = send },
    isLocal: (model: string) => bucket(model) === 'local',
    async checkChatLimits(login: string, model: string, turnId: string) {
      const at = now(), today = day(at), kind = bucket(model)
      if (kind === 'local') {
        if (await rateLimited(login, at)) return 'Слишком много запросов к локальным моделям. Повторите позже.'
        const { state } = await resolve(login, at)
        await db.chat.admitSiteTurn(turnId, login, at, today, state.period?.plan ?? 'free', kind, '', false, false)
        return
      }
      const state = await read(login, at)
      const reason = state.reason(model)
      if (reason) return reason
      const charge = sonnet(model) && state.weekly ? 'weekly' : kind
      await db.chat.admitSiteTurn(turnId, login, at, today, state.plan, charge, state.key, state.payment, state.verified)
    },
    async settle(turnId: string, usd: number | null) {
      const micro = usd != null && usd >= 0 ? Math.round(usd * 1000000) : null
      if (await db.chat.settleSiteTurn(turnId, Number.isSafeInteger(micro) ? micro : null)) {
        console.warn('[site-tariffs] unaccounted turn', turnId)
      }
    }
  }
}
