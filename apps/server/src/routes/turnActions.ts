import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import type { OpenTurnInStudioResponse, SaveTurnRequest, SaveTurnResponse } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { redact } from '../operator/operatorMcp.js'
import { canDraft, taskFromConversation, turnActions, turnSource } from '../turnActions.js'

const id = z.string().trim().min(1).max(200)
const selection = z.object({ attempt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  stageId: id.optional() }).strict()
const query = selection.extend({
  attempt: z.string().regex(/^[1-9]\d*$/).transform(Number).refine(Number.isSafeInteger).optional(),
  targetModeId: id.optional()
})
const named = selection.extend({ name: z.string().trim().min(1).max(120) })
const save = z.union([
  named.extend({ kind: z.literal('test') }),
  named.extend({ kind: z.literal('reference'), taskId: id }),
  named.extend({ kind: z.enum(['skill', 'instruction', 'scenario']), targetModeId: id })
])

type Params = { id: string; turnId: string }
const path = '/api/conversations/:id/turns/:turnId/actions'

export function registerTurnActionRoutes(app: FastifyInstance, db: VoiceChatDb) {
  app.get<{ Params: Params }>(path, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const parsed = query.safeParse(req.query)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_selection' })
    const source = await turnSource(db, uid(req), req.params.id, req.params.turnId, parsed.data)
    return turnActions(db, uid(req), source, parsed.data.targetModeId)
  })

  app.post<{ Params: Params }>(path + '/open-in-studio', async (req, reply) => {
    const parsed = selection.safeParse(req.body === undefined ? {} : req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_selection' })
    const { id, turnId } = req.params
    const source = await turnSource(db, uid(req), id, turnId, parsed.data)
    if (typeof source === 'string') return reply.code(404).send({ error: source === 'not_owner' ? 'not_found' : 'snapshot_not_recorded' })
    const params = new URLSearchParams({ attempt: String(source.ref.attempt) })
    if (source.ref.stageId) params.set('stageId', source.ref.stageId)
    const href = `/api/conversations/${encodeURIComponent(id)}/turns/${encodeURIComponent(turnId)}/snapshot?${params}`
    return { href, snapshotRef: source.ref } satisfies OpenTurnInStudioResponse
  })

  app.post<{ Params: Params }>(path + '/save', async (req, reply) => {
    const parsed = save.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_save' })
    const request: SaveTurnRequest = parsed.data
    const { kind } = request
    const user = uid(req)
    const source = await turnSource(db, user, req.params.id, req.params.turnId, request)
    if (typeof source === 'string') return reply.code(404).send({ error: source === 'no_snapshot' ? 'snapshot_not_recorded' : source })
    const sourceRef = source.ref
    const name = redact(request.name)
    if (kind === 'test' || kind === 'reference') {
      if ((await db.identity.getUser(user))?.role !== 'admin') return reply.code(403).send({ error: 'not_admin' })
      if (!source.answer.trim()) return reply.code(409).send({ error: 'no_result' })
      const expectedResult = redact(source.answer)
      let taskId: string
      if (kind === 'test') {
        const task = source.messageId ? await taskFromConversation(db, user, sourceRef.conversationId, source.messageId) : 'not_found'
        if (typeof task === 'string') return reply.code(409).send({ error: task === 'prompt_too_long' ? task : 'no_user_message' })
        await db.chat.saveLabTask(user, { task: { ...task, title: name, expectedResult }, sourceRef, expectedSourceRef: sourceRef })
        taskId = task.id
      } else {
        taskId = request.taskId
        if (!await db.chat.setLabReference(user, taskId, expectedResult, sourceRef)) return reply.code(404).send({ error: 'task_not_found' })
      }
      return { kind, id: taskId, href: '/api/lab/tasks/' + encodeURIComponent(taskId), sourceRef } satisfies SaveTurnResponse
    }
    const { targetModeId } = request
    if (!await canDraft(db, user, targetModeId)) return reply.code(403).send({ error: 'no_editable_mode' })
    if (!source.text.trim()) return reply.code(409).send({ error: 'no_result' })
    const id = randomUUID()
    await db.chat.saveCapabilityDraft({ id, targetModeId, kind, name, text: redact(source.text), sourceRef })
    const href = `/api/shared-modes/${encodeURIComponent(targetModeId)}/capabilities/drafts/${id}`
    return { kind, id, href, sourceRef } satisfies SaveTurnResponse
  })

  app.get<{ Params: { taskId: string } }>('/api/lab/tasks/:taskId', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    if ((await db.identity.getUser(uid(req)))?.role !== 'admin') return reply.code(403).send({ error: 'not_admin' })
    return await db.chat.savedLabTask(uid(req), req.params.taskId) ?? reply.code(404).send({ error: 'task_not_found' })
  })

  app.get<{ Params: { id: string; draftId: string } }>('/api/shared-modes/:id/capabilities/drafts/:draftId', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const { id, draftId } = req.params
    if (!await canDraft(db, uid(req), id)) return reply.code(403).send({ error: 'no_editable_mode' })
    return await db.chat.capabilityDraft(id, draftId) ?? reply.code(404).send({ error: 'draft_not_found' })
  })
}
