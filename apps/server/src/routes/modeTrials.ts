import type { FastifyInstance } from 'fastify'
import { requireAdmin } from '@sislexa/identity/server/users/auth'
import { parseTrialSettings, summarizeTrials, type ProcessingMode } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { comparableTrial, type ModeTrials } from '../lab/modeTrials.js'

const DAY_MS = 86_400_000

/** Statistics of the background comparison of modes and its settings; for the administrator only. */
export function registerModeTrials(app: FastifyInstance, db: VoiceChatDb, trials: ModeTrials, rolesEnabled: boolean): void {
  const path = '/api/admin/mode-trials'
  app.get<{ Querystring: { days?: string; release?: string } }>(path, { preHandler: requireAdmin }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const days = Number(req.query.days ?? 30)
    if (!Number.isInteger(days) || days < 1 || days > 366) return reply.code(400).send({ error: 'invalid_period' })
    const now = Date.now()
    const all = (await db.chat.listModeTrials(now - days * DAY_MS)).map(comparableTrial)
    const rows = req.query.release ? all.filter(trial => trial.release === req.query.release) : all
    const modes: ProcessingMode[] = rolesEnabled ? ['normal', 'roles', 'dispatcher'] : ['normal']
    return { settings: await trials.settings(), modes, releases: [...new Set(all.map(trial => trial.release))], spentTodayUsd: await db.chat.modeTrialSpend(now - now % DAY_MS),
      summary: summarizeTrials(rows), trials: rows.slice(0, 200) }
  })
  app.put<{ Body: unknown }>(path + '/settings', { preHandler: requireAdmin }, async (req, reply) => {
    const settings = parseTrialSettings(req.body)
    if (!settings) return reply.code(400).send({ error: 'invalid_settings' })
    if (!rolesEnabled && (settings.enabled || settings.defaultProcessing !== 'normal')) return reply.code(422).send({ error: 'roles_unavailable' })
    await trials.save(settings)
    return { settings }
  })
}
