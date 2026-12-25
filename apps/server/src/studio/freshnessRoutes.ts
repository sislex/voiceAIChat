import type { FastifyInstance } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import { STUDIO_FRESHNESS, STUDIO_FRESHNESS_REPORTS } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { registry } from '../prompt/builtinRegistry.js'
import { registerStudioMemory } from './memory.js'
import { StudioFreshnessService, type RecheckOptions } from './freshness.js'

export function registerFreshness(app: FastifyInstance, db: VoiceChatDb, options: RecheckOptions = {}) {
  const settings = {
    daily: process.env.VC_STUDIO_RECHECK_DAILY === '1',
    dailyBudgetUsd: Number(process.env.VC_STUDIO_RECHECK_BUDGET_USD ?? 0),
    ...options
  }
  registerStudioMemory(app, db, { ...settings, execute: settings.memoryCheck ?? settings.execute })
  const service = new StudioFreshnessService(db, settings)
  if (settings.daily || settings.execute) {
    const tick = () => void service.run().catch(error => app.log.error(error, 'Studio recheck failed'))
    const timer = setInterval(tick, settings.execute ? 60_000 : 86_400_000)
    timer.unref()
    app.addHook('onReady', async () => { tick() })
    app.addHook('onClose', async () => { clearInterval(timer) })
  }

  for (const path of [STUDIO_FRESHNESS, STUDIO_FRESHNESS_REPORTS]) {
    app.get<{ Querystring: { itemId?: string; revision?: string } }>(path, async (req, reply) => {
      const { itemId, revision } = req.query
      if (typeof itemId !== 'string' || !itemId.trim() ||
          ((revision !== undefined || path === STUDIO_FRESHNESS_REPORTS) &&
            (typeof revision !== 'string' || !revision.trim()))) return reply.code(400).send({ error: 'invalid_query' })
      const user = uid(req)
      if ((await db.identity.getUser(user))?.role !== 'admin') {
        const mode = registry.has(itemId) ? null : await db.settings.getSharedMode(itemId)
        if (!mode || mode.builtin || mode.createdBy !== user) return reply.code(403).send({ error: 'forbidden' })
      }
      if (path === STUDIO_FRESHNESS_REPORTS) return { reports: await db.freshness.reports(itemId, revision!) }
      return await service.status(itemId, revision)
    })
  }
}
