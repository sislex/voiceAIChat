import type { FastifyInstance, FastifyRequest } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import { z } from 'zod'
import type { VoiceChatDb } from '../db/database.js'
import { learningSummary } from '../studio/learningSources.js'
import { learningReview } from '../studio/learningReview.js'

export const attempt = z.object({
  conversationId: z.string().min(1),
  turnId: z.string().min(1),
  attempt: z.coerce.number().int().positive().max(2147483647)
}).strict()

export async function ownedAttempt(db: VoiceChatDb, req: FastifyRequest, input: unknown = req.params) {
  const parsed = attempt.safeParse(input)
  if (!parsed.success) return null
  const user = uid(req)
  const ref = parsed.data
  const conversation = await db.chat.getConversation(user, ref.conversationId)
  if (!conversation || (conversation.tenantId && conversation.tenantId !== req.user?.account?.tenantId)) return null
  if (conversation.projectId && !await db.projects.isProjectMember(user, conversation.projectId)) return null
  const snapshot = await db.chat.turnSnapshot(user, ref.conversationId, ref.turnId, ref.attempt)
  return snapshot ? { ref, snapshot, user } : null
}

export function registerStudioLearning(app: FastifyInstance, db: VoiceChatDb) {
  const root = '/api/studio/learning/:conversationId/:turnId/:attempt'
  for (const action of ['sources', 'review']) {
    app.get(root + '/' + action, async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      if (!req.user || req.user.mustChangePassword) return reply.code(401).send()
      const data = await ownedAttempt(db, req)
      if (!data) return reply.code(404).send({ error: 'not_found' })
      const { ref, snapshot, user } = data
      if (action === 'sources') return learningSummary(ref, snapshot)
      return learningReview(ref, snapshot, await db.chat.studioLabEvidence(user, ref.conversationId))
    })
  }
}
