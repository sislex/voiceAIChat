import { createHash, randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import { conversationOperatorAllowed } from '../sharedModes/access.js'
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
    && (body.attachments === undefined || Array.isArray(body.attachments) && body.attachments.every(identifier)
      && new Set(body.attachments).size === body.attachments.length)
    && (body.execTarget == null || identifier(body.execTarget))
    && (body.answerQuestionId === undefined || identifier(body.answerQuestionId))
    && (body.queueOnly === undefined || typeof body.queueOnly === 'boolean')
}

interface Dependencies {
  db: VoiceChatDb
  uploads: UploadStore
  turns: ReturnType<typeof createTurnManager>
  httpsProxy?: string[]
  session(req: FastifyRequest): LlmBillingSession | undefined
  publish(userId: string, conversationId: string, message: Message): Promise<void>
}

export async function isChatHttps(req: FastifyRequest, proxies: readonly string[] = []): Promise<boolean> {
  const socket = req.raw.socket
  if ('encrypted' in socket && socket.encrypted === true) return true
  const peer = socket.remoteAddress
  if (!peer || !isIP(peer) || req.headers['x-forwarded-proto'] !== 'https') return false

  // Compare parsed addresses, including IPv4-mapped IPv6 sockets. Never use X-Forwarded-For.
  const source = new BlockList()
  source.addAddress(peer, isIP(peer) === 6 ? 'ipv6' : 'ipv4')
  const matches = (ip: string) => source.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4')
  if (proxies.some(value => isIP(value) && matches(value))) return true
  const names = proxies.filter(value => !isIP(value))
  const results = await Promise.all(names.map(async name => {
    try {
      return (await lookup(name, { all: true })).some(({ address }) => matches(address))
    } catch {
      return false
    }
  }))
  return results.some(Boolean)
}

export function registerHttpTurns(app: FastifyInstance, deps: Dependencies) {
  const { db, turns, uploads } = deps
  const secure = (req: FastifyRequest) => isChatHttps(req, deps.httpsProxy)

  app.get<{ Params: { id: string; turnId: string }; Querystring: { after?: string; waitMs?: string } }>(
    REST.conversationTurn(':id', ':turnId').replaceAll('%3A', ':'), async (req, reply) => {
      reply.header('Cache-Control', 'no-store')
      if (!await secure(req)) return reply.code(403).send({ error: 'https_required' })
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

  type Params = { id: string; turnId: string }
  const cancelling = new Map<string, Promise<void>>()
  app.post<{ Params: Params }>(
    REST.cancelConversationTurn(':id', ':turnId').replaceAll('%3A', ':'), async (req, reply) => {
      reply.header('Cache-Control', 'no-store')
      if (!await secure(req)) return reply.code(403).send({ error: 'https_required' })
      const userId = uid(req)
      const { id: conversationId, turnId } = req.params
      const conversation = await db.chat.getConversation(userId, conversationId)
      if (!conversation || conversation.tenantId && conversation.tenantId !== req.user?.account?.tenantId)
        return reply.code(404).send({ error: 'conversation_not_found' })

      const key = JSON.stringify([userId, conversationId, turnId])
      let stop = cancelling.get(key)
      if (!stop) {
        stop = turns.cancelActive(userId, conversationId, turnId).finally(() => cancelling.delete(key))
        cancelling.set(key, stop)
      }
      await stop
      const state = await turnState(db, turns.progress, userId, conversationId, turnId)
      if (!state) return reply.code(404).send({ error: 'turn_not_found' })
      if (state.status !== 'cancelled') return reply.code(409).send({ error: 'turn_not_active' })
      return state
    })

  // Wait for the winning request's durable outcome. Form answers also serialize
  // across keys because the winner can close the question during admission.
  const admissions = new Map<string, Promise<void>>()
  async function serialize(key: string, admit: () => Promise<unknown>) {
    const previous = admissions.get(key)
    let release!: () => void
    const done = new Promise<void>(resolve => { release = resolve })
    admissions.set(key, done)
    try {
      await previous
      return await admit()
    } finally {
      release()
      if (admissions.get(key) === done) admissions.delete(key)
    }
  }

  const unconfirmed = { error: 'turn_start_unconfirmed', message: 'Не удалось подтвердить запуск хода.' }
  type Failure = { error: string; message: string }
  const failureStatus = (failure: Failure) =>
    ['turn_start_failed', 'turn_start_unconfirmed'].includes(failure.error) ? 500 : 422
  type Submission = { Params: { id: string; turnId?: string }; Body: HttpTurnRequest }
  async function submit(req: FastifyRequest<Submission>, reply: FastifyReply, urgent = false) {
    if (!await secure(req)) return reply.code(403).send({ error: 'https_required' })
    const userId = uid(req)
    const { id: conversationId, turnId } = req.params
    const conversation = await db.chat.getConversation(userId, conversationId)
    const tenantId = req.user?.account?.tenantId
    if (!conversation || conversation.tenantId && conversation.tenantId !== tenantId)
      return reply.code(404).send({ error: 'conversation_not_found' })
    if (urgent && (conversation.assistantMode !== 'operator' || !await conversationOperatorAllowed(db, userId, conversation)))
      return reply.code(403).send({ error: 'operator_access_denied' })
    if (!valid(req.body) || (req.body.answerQuestionId && req.body.queueOnly) ||
        (urgent ? !turnId || Object.keys(req.body).length !== 1 : turnId && !req.body.answerQuestionId))
      return reply.code(400).send({ error: 'invalid_turn' })

    const key = req.headers['idempotency-key']
    if (typeof key !== 'string' || key.includes(',') || !/^[!-~]{1,200}$/.test(key))
      return reply.code(400).send({ error: 'invalid_idempotency_key' })
    const keyHash = hash(key)
    let interruption: ReturnType<typeof turns.interruptOperator>
    async function admit() {
      const { text, attachments = [], execTarget, answerQuestionId, queueOnly = false } = req.body
      const bodyHash = hash(JSON.stringify({ turnId, text, attachments, execTarget, answerQuestionId, queueOnly }))
      const lookup = () => db.chat.httpTurn(userId, conversationId, keyHash)
      async function replay(row: NonNullable<Awaited<ReturnType<typeof lookup>>>) {
        if (row.body_hash !== bodyHash) return reply.code(409).send({ error: 'idempotency_conflict' })
        const receipt = { conversationId, messageId: row.message_id, turnId: row.turn_id }
        if (row.rejection) {
          const failure: Failure = JSON.parse(row.rejection)
          return reply.code(failureStatus(failure)).send({ ...receipt, ...failure })
        }
        // A crash can happen on either side of dispatch. Never resubmit ambiguous
        // work. Older receipts and interrupted writes can still have durable evidence.
        if (!row.confirmed) {
          const stored = await db.chat.storedTurn(userId, conversationId, row.turn_id)
          if (!stored?.answer && !stored?.receipt?.status && !stored?.stages.length)
            return reply.code(500).send({ ...receipt, ...unconfirmed })
        }
        return reply.code(202).send(receipt)
      }
      const existing = await lookup()
      if (existing) return replay(existing)

      if (answerQuestionId) {
        if (turnId && !await db.chat.storedTurn(userId, conversationId, turnId))
          return reply.code(404).send({ error: 'turn_not_found' })
        const pending = await db.chat.pendingUserInput(userId, conversationId)
        if (!pending || pending.id !== answerQuestionId || (turnId && pending.meta?.turnId !== turnId))
          return reply.code(409).send({ error: 'question_not_pending' })
        if ((await db.chat.listQueuedTurns(userId, conversationId)).length ||
            turns.active(userId).some(t => t.conversationId === conversationId))
          return reply.code(409).send({ error: 'conversation_busy' })
      }

      const files: MessageAttachment[] = []
      for (const uploadId of attachments) {
        const file = uploads.get(uploadId)
        if (!file || file.ownerId !== userId || file.tenantId && file.tenantId !== tenantId ||
            file.conversationId !== conversationId)
          return reply.code(404).send({ error: 'attachment_not_found' })
        const { path, name, mimeType, size, agentId, storage } = file
        files.push({ uploadId, path, name, mimeType, size, agentId, storage,
          ...(storage && { origin: 'attached', thumbnailAvailable: storage.thumbnailAvailable }) })
      }
      if (urgent && turnId) {
        try {
          interruption = turns.interruptOperator(userId, conversationId, turnId)
        } catch (err) {
          req.log.error({ err, conversationId, turnId }, 'Operator interruption failed')
          return reply.code(500).send({ error: 'turn_interrupt_failed' })
        }
        if (!interruption) {
          if (!await db.chat.storedTurn(userId, conversationId, turnId))
            return reply.code(404).send({ error: 'turn_not_found' })
          return reply.code(409).send({ error: 'turn_not_active' })
        }
      }
      const receipt = { conversationId, messageId: randomUUID(), turnId: interruption?.resumeTurn.turnId ?? randomUUID() }
      const message = await db.chat.reserveHttpTurn(userId, receipt, keyHash, bodyHash, text,
        new Date().toTimeString().slice(0, 5), execTarget, files.length ? files : undefined)
      if (!message) {
        const winner = await lookup()
        if (!winner) return reply.code(404).send({ error: 'conversation_not_found' })
        return replay(winner)
      }

      const failed = { error: 'turn_start_failed', message: 'Ошибка при запуске хода.' }
      let rejection: Failure | undefined
      let confirmed = false
      let accept!: () => void
      const admitted = new Promise<void>(resolve => { accept = resolve })
      try {
        const execution = turns.start({
          userId, conversationId, messageId: receipt.messageId, reservedTurnId: receipt.turnId,
          segments: [{ speakerId: 1, text }], attachments, execTarget, answerQuestionId, queueOnly,
          ...(interruption && { fromQueue: true, resumeTurn: interruption.resumeTurn, execTarget: interruption.execTarget }),
          billingSession: deps.session(req),
          async onStartAccepted() {
            try {
              await db.chat.finishHttpAdmission(userId, conversationId, keyHash, null)
            } catch (err) {
              rejection = failed
              req.log.error({ err, ...receipt }, 'HTTP turn confirmation failed')
              throw err
            }
            confirmed = true
            accept()
          },
          onStartRejected(error, message) {
            if (!confirmed) rejection ??= { error, message }
          }
        })
        void execution.catch(err => {
          if (confirmed) req.log.error({ err, ...receipt }, 'HTTP turn execution failed')
        })
        // A return without acceptance (including a deduplicated delivery) fails closed.
        await Promise.race([admitted, execution])
      } catch (err) {
        req.log.error({ err, ...receipt }, 'HTTP turn admission failed')
        rejection ??= failed
      }
      if (!confirmed) {
        rejection ??= unconfirmed
        await db.chat.finishHttpAdmission(userId, conversationId, keyHash, JSON.stringify(rejection))
      }
      // Hidden queue entries are announced by TurnManager when dispatched.
      if (await db.chat.getMessage(userId, conversationId, message.id))
        await deps.publish(userId, conversationId, message)
      if (rejection) return reply.code(failureStatus(rejection)).send({ ...receipt, ...rejection })
      return reply.code(202).send(receipt)
    }
    return serialize(JSON.stringify([userId, conversationId, key]), async () => {
      try {
        return await (req.body.answerQuestionId ? serialize(JSON.stringify([userId, conversationId]), admit) : admit())
      } finally {
        interruption?.release()
      }
    })
  }

  app.post<Submission>(REST.conversationTurns(':id').replace('%3Aid', ':id'), submit)
  app.post<Submission>(REST.urgentConversationTurn(':id', ':turnId').replaceAll('%3A', ':'), (req, reply) => submit(req, reply, true))
  app.post<Submission>(REST.answerConversationTurn(':id', ':turnId').replaceAll('%3A', ':'), submit)
}
