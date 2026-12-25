import type { FastifyInstance } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import { z } from 'zod'
import { labLane, labOutcome, type LabRunPage, type LabRunQuery } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { Lab } from './runner.js'

const timestamp = z.union([z.coerce.number().int().nonnegative().safe(), z.string().datetime({ offset: true }).transform(Date.parse)])
const query = z.object({
  experimentId: z.string().min(1).optional(),
  lane: z.enum(['claude', 'codex', 'gemma']).optional(),
  status: z.enum(['queued', 'running', 'passed', 'failed', 'error', 'cancelled', 'skipped']).optional(),
  from: timestamp.optional(), to: timestamp.optional(),
  page: z.coerce.number().int().positive().max(1_000_000_000).default(1),
  pageSize: z.coerce.number().int().positive().max(600).default(50)
}).refine(q => q.from == null || q.to == null || q.from <= q.to)

export function registerLabJournal(app: FastifyInstance, db: VoiceChatDb, lab: Lab) {
  app.get('/api/lab/runs', async (req, reply) => {
    const parsed = query.safeParse(req.query)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_run_query' })
    return readLabJournal(db, lab, uid(req), parsed.data)
  })
}

export async function readLabJournal(db: VoiceChatDb, lab: Lab, userId: string, filter: LabRunQuery): Promise<LabRunPage> {
  const { rows, total } = await db.chat.labRunPage(userId, filter)
  const waiting = new Map(Object.values(lab.queue(userId).lanes).flatMap(lane =>
    lane.queued.map(item => [item.runId, item.reason] as const)))
  const now = Date.now()
  const runs = rows.map(({ run, spec, createdAt }) => {
    const { result, source, ...fields } = run
    const variant = spec.variants.find(item => item.id === run.variantId)!
    const queuedAt = result.queuedAt ?? createdAt
    const target = result.machineId ?? variant.execTarget
    return {
      ...fields, experimentName: spec.name, taskTitle: spec.tasks.find(item => item.id === run.taskId)?.title ?? run.taskId,
      variantTitle: variant.title ?? variant.id, model: variant.model, lane: labLane(variant),
      machineId: target && target !== 'none' ? target : null, queuedAt,
      queueMs: Math.max(0, (run.startedAt ?? run.finishedAt ?? now) - queuedAt),
      durationMs: result.durationMs ?? (run.startedAt == null ? 0 : Math.max(0, (run.finishedAt ?? now) - run.startedAt)),
      costUsd: result.costUsd ?? null, costEstimated: !!result.costEstimated,
      outcome: labOutcome(run), reason: waiting.get(run.id) ?? result.reason ?? result.error ?? null,
      retryOf: result.retryOf ?? null
    }
  })
  return { runs, total, page: filter.page, pageSize: filter.pageSize }
}
