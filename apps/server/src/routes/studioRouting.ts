import { uid } from '@sislexa/identity/server/users/auth'
import type { StudioRoutingRequest } from '@voicechat/shared'
import type { FastifyInstance } from 'fastify'
import type { VoiceChatDb } from '../db/database.js'
import { sharedModeViewer } from '../sharedModes/access.js'
import { studioDispatch } from '../studio/routing.js'

export function registerStudioRouting(app: FastifyInstance, db: VoiceChatDb) {
  app.post<{ Params: { id: string }; Body: StudioRoutingRequest }>('/api/shared-modes/:id/routing', async (req, reply) => {
    const viewer = await sharedModeViewer(db, uid(req))
    const mode = viewer.active ? await db.settings.getSharedMode(req.params.id) : null
    if (!mode || mode.createdBy !== viewer.userId || !mode.capabilities) return reply.code(404).send({ error: 'not found' })
    const text = req.body?.text
    if (typeof text !== 'string' || !text.trim() || text.length > 32000) return reply.code(422).send({ error: 'invalid_request' })
    return studioDispatch(db, viewer.userId, { id: mode.id, name: mode.name }, mode.capabilities, text)
  })
}
