import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { sharedModeAvailable, STUDIO_RELEASES, type SharedMode } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { operatorModeAllowed, sharedModeViewer } from '../sharedModes/access.js'
import { assign, conflict, launch, readRelease, revision, selection, transition } from '../studio/releases.js'
import { cartId as id, cartUser } from './studioCartShared.js'

const count = z.number().int().positive().safe()
const amount = z.number().finite().nonnegative()
const plan = z.object({
  version: count, previousVersion: count, disable: z.enum(['rollback', 'close']),
  audience: z.array(id).nonempty(), control: z.array(id).nonempty(),
  internalCount: count, pilotCount: count, minSample: count,
  limits: z.object({ errorRate: amount.max(1), durationMs: amount, costUsd: amount }).strict()
}).strict().refine(p => p.version > p.previousVersion && p.internalCount <= p.pilotCount &&
  p.pilotCount <= p.audience.length && new Set([...p.control, ...p.audience]).size === p.control.length + p.audience.length)
const job = z.object({ jobId: z.string().uuid() }).strict()
const command = z.discriminatedUnion('action', [
  z.object({ action: z.literal('expand') }).strict(),
  z.object({ action: z.literal('rollback') }).strict(),
  z.object({ action: z.literal('resume'), version: count, experimentId: id, variantId: id }).strict(),
  job.extend({ action: z.literal('isolation') }),
  job.extend({ action: z.literal('result'), result: z.object({
    error: z.boolean(), isolationViolation: z.boolean(), durationMs: amount, costUsd: amount
  }).strict() })
])

type Route = { Params: { modeId: string } }
type Request = FastifyRequest<Route> & { releaseMode?: SharedMode }

export async function resolveCartRelease(db: VoiceChatDb, userId: string, mode?: string) {
  const release = mode ? await readRelease(db, mode) : null
  const current = release && mode ? await db.settings.getSharedMode(mode) : null
  const pinned = current && release ? await revision(db, current, selection(release, userId).version) : null
  if (release && !pinned) conflict('incompatible_version')
  return { current, pinned }
}

export async function recordCartResult(db: VoiceChatDb, current: SharedMode, jobId: string, error: boolean, started: number) {
  // The cart provider has no metered model call. Never retry a side effect to record metrics.
  await transition(db, current, { action: 'result', jobId,
    result: { error, durationMs: Date.now() - started, costUsd: 0, isolationViolation: false } })
}

export function registerStudioReleases(app: FastifyInstance, db: VoiceChatDb) {
  const path = STUDIO_RELEASES + '/:modeId'
  const guard = (manage: boolean) => async (req: Request, reply: FastifyReply) => {
    if (!cartUser(req, reply)) return reply
    const viewer = await sharedModeViewer(db, uid(req))
    const mode = await db.settings.getSharedMode(req.params.modeId)
    if (!viewer.active || !mode || mode.archived || !sharedModeAvailable(mode, viewer) ||
      (mode.assistantMode === 'operator' && !await operatorModeAllowed(db, mode, viewer)) ||
      (manage && (!viewer.systemAdmin || mode.createdBy !== viewer.userId))) return reply.code(403).send()
    req.releaseMode = mode
  }
  const admin = { preHandler: guard(true), bodyLimit: 65536 }
  app.get<Route>(path, admin, async (req: Request, reply) =>
    await readRelease(db, req.params.modeId) ?? reply.code(404).send())
  app.post<Route>(path, admin, async (req: Request, reply) => {
    const input = plan.safeParse(req.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid_plan' })
    return reply.code(201).send(await launch(db, req.releaseMode!, input.data))
  })
  app.post<Route>(path + '/jobs', { preHandler: guard(false) }, async (req: Request, reply) => {
    const input = job.safeParse(req.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid_job' })
    return (await assign(db, req.releaseMode!, uid(req), input.data.jobId)).job
  })
  app.post<Route>(path + '/actions', admin, async (req: Request, reply) => {
    const input = command.safeParse(req.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid_action' })
    const release = await transition(db, req.releaseMode!, input.data)
    if (input.data.action === 'resume' && release.status !== 'active') reply.code(409)
    return release
  })
}
