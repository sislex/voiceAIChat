import { studioConstraint } from './studioConstraint.js'
import type { FastifyInstance } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import { z } from 'zod'
import type { VoiceChatDb } from '../db/database.js'
import { experience } from '../studio/experience.js'

const id = z.string().min(1).max(256)
const correction = z.object({ conversationId: id, messageId: id, turnId: id, attempt: z.number().int().nonnegative() }).strict()

export function registerStudioExperience(app: FastifyInstance, db: VoiceChatDb) {
  const root = '/api/studio/experience'
  app.get<{ Params: { conversationId: string } }>(root + '/:conversationId', async (req, reply) => {
    const { conversationId } = req.params
    const data = await db.chat.studioObservations(uid(req), conversationId)
    if (!data) return reply.code(404).send({ error: 'not_found' })
    reply.header('Cache-Control', 'private, no-store')
    return experience(conversationId, data.rows, data.corrections, Number(process.env.VC_STUDIO_ANALYSIS_CASES ?? 0), data.check)
  })
  app.post(root + '/corrections', async (req, reply) => {
    const input = correction.safeParse(req.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid_request' })
    try {
      if (!await db.chat.linkStudioCorrection(uid(req), input.data)) return reply.code(404).send({ error: 'not_found' })
    } catch (error) {
      return studioConstraint(reply, error, 'correction')
    }
    return { ok: true }
  })
}
