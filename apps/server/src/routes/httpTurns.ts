import { createHash, randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import { turnState, waitForTurn } from './httpTurnState.js'
import { HTTP_TURN_MAX_WAIT_MS, REST, type HttpTurnRequest, type LlmBillingSession, type Message, type MessageAttachment } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { createTurnManager } from '../turns.js'
import type { UploadStore } from '../uploads.js'

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const identifier = (value: unknown) => typeof value === 'string' && !!value.trim()
function valid(body: HttpTurnRequest) {
  return body && typeof body.text === 'string' && (body.text.trim() || body.attachments?.length)
    && Object.keys(body).every(k => ['text', 'attachments', 'execTarget', 'answerQuestionId', 'queueOnly'].includes(k))
    && (body.attachments === undefined || Array.isArray(body.attachments) && body.attachments.every(identifier))
    && (body.execTarget == null || identifier(body.execTarget))
    && (body.answerQuestionId === undefined || identifier(body.answerQuestionId))
    && (body.queueOnly === undefined || typeof body.queueOnly === 'boolean')
}

interface Dependencies {
  db: VoiceChatDb
  uploads: UploadStore
  turns: ReturnType<typeof createTurnManager>
  httpsProxy?: string
  session(req: FastifyRequest): LlmBillingSession | undefined
  publish(userId: string, conversationId: string, message: Message): Promise<void>
}

export function registerHttpTurns(app: FastifyInstance, deps: Dependencies) {
  const { db, turns, uploads } = deps
  function secure(req: FastifyRequest) {
    return req.protocol === 'https' || (deps.httpsProxy && req.raw.socket.remoteAddress === deps.httpsProxy
      && req.headers['x-forwarded-proto'] === 'https')
  }

  app.get<{ Params: { id: string; turnId: string }; Querystring: { after?: string; waitMs?: string } }>(
    REST.conversationTurn(':id', ':turnId').replaceAll('%3A', ':'), async (req, reply) => {
      reply.header('Cache-Control', 'no-store')
      if (!secure(req)) return reply.code(403).send({ error: 'https_required' })
      const userId = uid(req)
      const { id: conversationId, turnId } = req.params
      const conversation = await db.chat.getConversation(userId, conversationId)
      if (!conversation || conversation.tenantId && conversation.tenantId !== req.user?.account?.tenantId)
        return reply.code(404).send({ error: 'conversation_not_found' })

      const { after, waitMs = '0' } = req.query
      if (typeof waitMs !== 'string' || !/^\d+$/.test(waitMs) || Number(waitMs) > HTTP_TURN_MAX_WAIT_MS ||
          (after !== undefined && (typeof after !== 'string' || !/^[a-f0-9]{64}$/.test(after))) ||
          (Number(waitMs) > 0 && !after)) return reply.code(400).send({ error: 'invalid_wait' })
      const read = () => turnState(db, turns.progress, userId, conversationId, turnId)
      const state = after && Number(waitMs)
        ? await waitForTurn(turns.progress, userId, conversationId, turnId, reply.raw, read, after, Number(waitMs))
        : await read()
      if (reply.raw.destroyed) return reply.hijack()
      if (!state) return reply.code(404).send({ error: 'turn_not_found' })
      return state
    })

  app.post<{ Params: { id: string }; Body: HttpTurnRequest }>(
    REST.conversationTurns(':id').replace('%3Aid', ':id'), async (req, reply) => {
      if (!secure(req)) return reply.code(403).send({ error: 'https_required' })
      const userId = uid(req)
      const conversationId = req.params.id
      const conversation = await db.chat.getConversation(userId, conversationId)
      const tenantId = req.user?.account?.tenantId
      if (!conversation || conversation.tenantId && conversation.tenantId !== tenantId)
        return reply.code(404).send({ error: 'conversation_not_found' })

      const key = req.headers['idempotency-key']
      if (typeof key !== 'string' || key.includes(',') || !/^[!-~]{1,200}$/.test(key))
        return reply.code(400).send({ error: 'invalid_idempotency_key' })
      if (!valid(req.body)) return reply.code(400).send({ error: 'invalid_turn' })
      const { text, attachments = [], execTarget, answerQuestionId, queueOnly = false } = req.body
      const keyHash = hash(key)
      const bodyHash = hash(JSON.stringify({ text, attachments, execTarget, answerQuestionId, queueOnly }))
      const lookup = () => db.chat.httpTurn(userId, conversationId, keyHash)
      function replay(row: NonNullable<Awaited<ReturnType<typeof lookup>>>) {
        if (row.body_hash !== bodyHash) return reply.code(409).send({ error: 'idempotency_conflict' })
        const receipt = { conversationId, messageId: row.message_id, turnId: row.turn_id }
        if (row.rejection) return reply.code(422).send({ ...receipt, ...JSON.parse(row.rejection) })
        return reply.code(202).send(receipt)
      }
      const existing = await lookup()
      if (existing) return replay(existing)

      const files: MessageAttachment[] = []
      for (const uploadId of attachments) {
        const file = uploads.get(uploadId)
        if (!file || file.ownerId !== userId || file.tenantId && file.tenantId !== tenantId ||
            file.conversationId && file.conversationId !== conversationId)
          return reply.code(404).send({ error: 'attachment_not_found' })
        const { path, name, mimeType, size } = file
        files.push({ uploadId, path, name, mimeType, size })
      }
      const receipt = { conversationId, messageId: randomUUID(), turnId: randomUUID() }
      const message = await db.chat.reserveHttpTurn(userId, receipt, keyHash, bodyHash, text,
        new Date().toTimeString().slice(0, 5), execTarget, files.length ? files : undefined)
      if (!message) {
        const winner = await lookup()
        if (!winner) return reply.code(404).send({ error: 'conversation_not_found' })
        return replay(winner)
      }

      let rejection: { error: string; message: string } | undefined
      await turns.start({
        userId, conversationId, messageId: receipt.messageId, reservedTurnId: receipt.turnId,
        segments: [{ speakerId: 1, text }], attachments, execTarget, answerQuestionId, queueOnly,
        billingSession: deps.session(req),
        onStartRejected(error, message) { rejection = { error, message } }
      })
      if (rejection) await db.chat.rejectHttpTurn(userId, conversationId, keyHash, JSON.stringify(rejection))
      // Hidden queue entries are announced by TurnManager when dispatched.
      if (await db.chat.getMessage(userId, conversationId, message.id))
        await deps.publish(userId, conversationId, message)
      if (rejection) return reply.code(422).send({ ...receipt, ...rejection })
      return reply.code(202).send(receipt)
    })
}
