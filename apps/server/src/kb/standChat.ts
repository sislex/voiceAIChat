import type { FastifyInstance } from 'fastify'
import { STAND_CHAT_PATH } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'

export function registerStandChat(app: FastifyInstance, db: VoiceChatDb, authorized: (header?: string) => boolean) {
  app.get<{ Querystring: { id?: string; query?: string } }>(STAND_CHAT_PATH, async (req, reply) => {
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') ||
        !authorized(req.headers.authorization)) return reply.code(403).send({ error: 'forbidden' })
    const { id, query } = req.query
    if (!id) return { conversations: await db.chat.standConversations(String(query ?? '').slice(0, 256)) }
    const owner = await db.chat.conversationOwner(id)
    if (!owner) return reply.code(404).send({ error: 'conversation_not_found' })
    const page = await db.chat.pageMessages(owner, id, 30)
    if (!page) return reply.code(404).send({ error: 'conversation_not_found' })
    const { messages } = page
    return { id, messages: messages.map(({ id, role, text, time }) => ({ id, role, text, time })) }
  })
}
