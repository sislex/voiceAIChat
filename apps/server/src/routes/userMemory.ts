import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { requireAdmin, uid } from '@sislexa/identity/server/users/auth'
import { MEMORY_CONSENTS_PATH, MEMORY_SETTINGS_PATH, MEMORY_RETENTION_PATH, MEMORY_FACTS_PATH, MEMORY_SCOPES } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { userMemoryEnabled } from '../userMemory.js'

const id = z.string().trim().min(1).max(256)
const text = z.string().trim().min(1).max(4096)
const duration = z.number().int().positive().max(1000 * 60 * 60 * 24 * 365 * 1000)
const settings = z.object({
  useMemory: z.boolean(), recordMemory: z.boolean(),
  excludedCategories: z.array(id).max(256),
  categoryRetentionMs: z.record(id, duration)
}).partial().strict()
const grant = z.object({
  factId: id, recipientProjectId: id, revision: z.number().int().positive().safe(),
  fields: z.array(z.enum(['text', 'category'])).min(1).max(2)
    .refine(fields => fields.includes('text') && new Set(fields).size === fields.length),
  expiresAt: z.number().int().positive().safe()
}).strict()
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
  const effective = (value: import('@voicechat/shared').MemorySettings) =>
    userMemoryEnabled() ? value : { ...value, useMemory: false, recordMemory: false }
  app.get(MEMORY_SETTINGS_PATH, async req => effective(await db.settings.memorySettings(uid(req))))
  app.patch(MEMORY_SETTINGS_PATH, async (req, reply) => {
    const body = settings.safeParse(req.body)
    if (!body.success) return invalid(reply)
    return effective(await db.settings.patchMemorySettings(uid(req), body.data))
  })
  const admin = { preHandler: requireAdmin }
  app.get(MEMORY_RETENTION_PATH, admin, async () => await db.settings.memoryRetention())
  app.put(MEMORY_RETENTION_PATH, admin, async (req, reply) => {
    const body = z.object({ maxRetentionMs: duration.nullable() }).strict().safeParse(req.body)
    if (!body.success) return invalid(reply)
    return await db.settings.setMemoryRetention(body.data)
  })
  const consent = MEMORY_CONSENTS_PATH + '/:id'
  app.get(MEMORY_CONSENTS_PATH, async req => await db.memory.consents(uid(req)))
  app.post(MEMORY_CONSENTS_PATH, async (req, reply) => {
    const body = grant.safeParse(req.body)
    if (!body.success) return invalid(reply)
    const result = await db.memory.grant(uid(req), body.data)
    return result ? reply.code(201).send(result) : missing(reply)
  })
  app.get<ById>(consent, async (req, reply) =>
    await db.memory.consent(uid(req), req.params.id) ?? missing(reply))
  app.delete<ById>(consent, async (req, reply) =>
    await db.memory.revoke(uid(req), req.params.id) ?? missing(reply))
  app.post<ById>(consent + '/publish', async (req, reply) =>
    await db.memory.publish(uid(req), req.params.id) ?? missing(reply))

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
