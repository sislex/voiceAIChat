import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { USAGE_KINDS, USAGE_PERIODS, USAGE_SORTS } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { usageCalendar } from '../studioUsageDaily.js'

const day = 86_400_000
const timestamp = z.string().regex(/^\d+$/).transform(Number).refine(Number.isSafeInteger)
const filters = z.object({
  sort: z.enum(USAGE_SORTS).default('demand'),
  period: z.enum(USAGE_PERIODS).optional(),
  itemId: z.string().trim().min(1).max(2048).optional(),
  tz: z.string().max(128).refine(value => {
    if (!/^[A-Za-z]/.test(value)) return false
    try { usageCalendar(value); return true } catch { return false }
  }).default('UTC'),
  from: timestamp.optional(),
  to: timestamp.optional(),
  projectId: z.string().trim().min(1).max(256).optional(),
  kind: z.enum(USAGE_KINDS).optional(),
  scope: z.enum(['work', 'lab']).default('work')
}).strict()

export function registerStudioUsage(app: FastifyInstance, db: VoiceChatDb) {
  app.get('/api/studio/usage', async (req, reply) => {
    if (!req.user || req.user.mustChangePassword) return reply.code(401).send()
    const parsed = filters.safeParse(req.query)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_filters' })
    const now = Date.now()
    const to = parsed.data.to ?? now
    const from = parsed.data.from ?? Math.max(0, to - 7 * day)
    if (to > 253402300799999 || from >= to || to - from > 31 * day) return reply.code(400).send({ error: 'invalid_period' })
    return db.chat.studioUsageReport(uid(req), parsed.data, now)
  })
}
