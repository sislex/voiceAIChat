import type { FastifyInstance } from 'fastify'
import { REST, STUDIO_EXPENSE_KINDS } from '@voicechat/shared'
import { z } from 'zod'
import { studioEconomics } from '../studio/economics.js'

const id = z.string().trim().min(1).max(128)
const count = z.number().int().nonnegative().max(1_000_000_000)
const money = z.number().nonnegative().max(1_000_000_000).refine(value =>
  Math.abs(Math.round(value * 100) / 100 - value) < 1e-9)
const attempts = z.array(z.object({
  durationMs: count, tokens: count, calls: count, costRub: money.nullable(), passed: z.boolean()
}).strict()).min(1).max(100).refine(rows => rows.slice(0, -1).every(row => !row.passed))
const pair = z.object({
  testId: id, model: id, tariffId: id.nullable(), criteriaId: id, mandatory: z.boolean(),
  withoutSkill: attempts, withSkill: attempts
}).strict()
const expense = z.object({ componentId: id, kind: z.enum(STUDIO_EXPENSE_KINDS), rub: money }).strict()
const period = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), runs: count,
  expenses: z.array(expense).max(1000).refine(rows => {
    const seen = new Map<string, z.infer<typeof expense>>()
    for (const row of rows) {
      const prior = seen.get(row.componentId)
      if (prior && (prior.kind !== row.kind || prior.rub !== row.rub)) return false
      seen.set(row.componentId, row)
    }
    return true
  })
}).strict()
const item = z.object({
  itemId: id, pairs: z.array(pair).min(1).max(2000),
  forecast: z.array(period).max(600).refine(rows => new Set(rows.map(r => r.month)).size === rows.length)
}).strict()
const schema = z.object({
  items: z.array(item).max(100).refine(rows => new Set(rows.map(r => r.itemId)).size === rows.length),
  events: z.array(z.object({ taskId: id, route: z.enum(['program', 'small', 'strong', 'fallback']) }).strict()).max(20000)
}).strict()

export function registerStudioEconomics(app: FastifyInstance) {
  app.post(REST.studioEconomics, {
    async preHandler(req, reply) {
      if (!req.user || req.user.mustChangePassword) return reply.code(401).send()
    }
  }, async (req, reply) => {
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_economics' })
    const report = studioEconomics(parsed.data)
    if (report.items.some(i => i.forecast.periods.some(p =>
      [p.grossRub, p.netRub, p.cumulativeRub].some(v => v !== null && Math.abs(v) >= Number.MAX_SAFE_INTEGER / 100)
    ))) return reply.code(400).send({ error: 'economics_overflow' })
    return report
  })
}
