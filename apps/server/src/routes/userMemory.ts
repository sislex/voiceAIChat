import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { MEMORY_FACTS_PATH, MEMORY_SCOPES } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'

const id = z.string().trim().min(1).max(256)
const text = z.string().trim().min(1).max(4096)
const create = z.object({
  scope: z.enum(MEMORY_SCOPES), category: id, text,
  projectId: id.optional(), conversationId: id.optional(), taskId: id.optional(),
  expiresAt: z.number().int().positive().safe().optional(),
  source: z.object({
    kind: z.enum(['user_stated', 'derived', 'imported']),
    conversationId: id.optional(), messageId: id.optional()
  }).strict().optional(),
  derivedFromId: id.optional()
}).strict()
const correct = z.object({ text, expectedRevision: z.number().int().positive() }).strict()
const filter = z.object({
  scope: z.union([z.enum(MEMORY_SCOPES), z.literal('')]).optional(),
  category: z.string().max(256).optional(), q: z.string().max(4096).optional()
})

type ById = { Params: { id: string } }
const invalid = (reply: FastifyReply) => reply.code(400).send({ error: 'Invalid memory request' })
const missing = (reply: FastifyReply) => reply.code(404).send({ error: 'Memory fact not found' })

export function registerUserMemoryRoutes(app: FastifyInstance, db: VoiceChatDb): void {
  const path = MEMORY_FACTS_PATH
  const item = path + '/:id'
  app.get(path, async (req, reply) => {
    const query = filter.safeParse(req.query)
    if (!query.success) return invalid(reply)
    return await db.memory.list(uid(req), query.data)
  })
  app.get<ById>(item, async (req, reply) =>
    await db.memory.get(uid(req), req.params.id) ?? missing(reply))
  app.post(path, async (req, reply) => {
    const body = create.safeParse(req.body)
    if (!body.success) return invalid(reply)
    const result = await db.memory.create(uid(req), body.data)
    return result ? reply.code(201).send(result) : missing(reply)
  })
  app.put<ById>(item, async (req, reply) => {
    const body = correct.safeParse(req.body)
    if (!body.success) return invalid(reply)
    const result = await db.memory.correct(uid(req), req.params.id, body.data)
    if (result === 'conflict') return reply.code(409).send({ error: 'Memory revision conflict' })
    return result ?? missing(reply)
  })
  app.delete<ById>(item, async (req, reply) =>
    await db.memory.forget(uid(req), req.params.id) ?? missing(reply))
}
