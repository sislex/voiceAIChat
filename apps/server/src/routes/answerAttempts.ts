import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { buildTurnTrace, parseModeCapabilities, type AnswerAttempt, type AnswerAttemptMode, type AnswerAttempts, type AnswerFiles, type LabExperimentSpec, type LabVariant,
  type LlmBillingSession, type Message, type ModeCapabilities, type TurnTrace } from '@voicechat/shared'
import { uid } from '@sislexa/identity/server/users/auth'
import type { VoiceChatDb } from '../db/database.js'
import { rolesUnavailable, type Lab } from '../lab/runner.js'
import { redact } from '../operator/operatorMcp.js'
import { taskFromConversation } from '../turnActions.js'
import type { checkLabSpec } from './lab.js'

const body = z.object({
  variants: z.array(z.object({
    mode: z.enum(['normal', 'direct', 'roles', 'hybrid1', 'hybrid2']), provider: z.enum(['claude', 'codex']).optional(), model: z.string().trim().min(1).max(120).optional()
  }).strict()).min(1).max(6),
  confirmedBudgetUsd: z.number().finite().nonnegative().optional()
}).strict()
const TITLES: Record<AnswerAttemptMode, string> = { normal: 'Обычный', direct: 'Быстрая правка', roles: 'С ролями', hybrid1: 'Гибридный 1', hybrid2: 'Гибридный 2' }
const TIMEOUT_SECONDS = 900

/** The user message that an answer belongs to; the answer itself carries the id of its turn. */
function requestOf(messages: Message[], turnId: string): { request: Message; answer: Message } | null {
  const index = messages.findIndex(message => message.role === 'ai' && message.meta?.turnId === turnId)
  if (index < 0) return null
  const answer = messages[index]!
  const request = messages.find(message => message.id === answer.meta?.sourceMessageId && message.role !== 'ai')
    ?? messages.slice(0, index).filter(message => message.role !== 'ai').at(-1)
  return request ? { request, answer } : null
}

/** Takes one answer apart and repeats its request in other modes, every time in a separate conversation. */
export function registerAnswerAttempts(app: FastifyInstance, db: VoiceChatDb, lab: Lab, check: typeof checkLabSpec,
  billingSession?: (req: FastifyRequest) => LlmBillingSession | undefined): void {
  type Params = { id: string; turnId: string }
  const path = '/api/conversations/:id/turns/:turnId'

  async function trace(userId: string, conversationId: string, turnId?: string): Promise<TurnTrace | null> {
    const found = await db.chat.turnStages(userId, conversationId, turnId)
    if (!found?.turnId || !found.stages.length) return null
    const [messages, conversation] = await Promise.all([db.chat.listMessages(userId, conversationId), db.chat.getConversation(userId, conversationId)])
    const pair = requestOf(messages, found.turnId)
    const built = buildTurnTrace(conversationId, found.turnId, found.stages)
    return { ...built, ...(conversation && { title: conversation.title }), request: pair ? redact(pair.request.text) : null, model: pair?.answer.meta?.answeredBy?.model ?? pair?.answer.meta?.model ?? built.model }
  }

  async function source(userId: string, conversationId: string, turnId: string) {
    const conversation = await db.chat.getConversation(userId, conversationId)
    if (!conversation) return null
    const mode = conversation.sharedModeId ? await db.settings.getSharedMode(conversation.sharedModeId) : null
    const pair = requestOf(await db.chat.listMessages(userId, conversationId), turnId)
    return { conversation, pair, capabilities: mode?.capabilities as ModeCapabilities | undefined }
  }

  const usesFiles = (conversation: { assistantKind?: string | null }) => conversation.assistantKind === 'make' && !!lab.files
  const reasonAgainst = (mode: AnswerAttemptMode, capabilities: ModeCapabilities | undefined, files: boolean) =>
    mode === 'direct' && !files ? 'Быстрой правке нужны файлы проекта'
      : mode === 'roles' && !lab.rolesEnabled ? rolesUnavailable
      : (mode === 'hybrid1' || mode === 'hybrid2') && !capabilities ? 'У мода беседы нет навыков, из которых можно выбирать' : undefined

  app.get<{ Params: Params }>(path + '/trace', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    return await trace(uid(req), req.params.id, req.params.turnId === 'latest' ? undefined : req.params.turnId) ?? reply.code(404).send({ error: 'not_found' })
  })

  app.get<{ Params: Params }>(path + '/attempts', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const userId = uid(req), { id, turnId } = req.params
    const from = await source(userId, id, turnId)
    if (!from) return reply.code(404).send({ error: 'not_found' })
    const experiments = (await db.chat.listLabExperiments(userId)).filter(item => item.spec.answer?.conversationId === id && item.spec.answer.turnId === turnId)
    const attempts: AnswerAttempt[] = []
    for (const experiment of experiments.sort((a, b) => a.createdAt - b.createdAt)) for (const run of await db.chat.listLabRuns(experiment.id).then(runs =>
      // The laboratory repeats a failed start once by itself; only the repeat is shown.
      runs.filter(run => !runs.some(other => other.result.retryOf === run.id)))) {
      const variant = experiment.spec.variants.find(item => item.id === run.variantId)
      if (!variant) continue
      const finished = run.status !== 'queued' && run.status !== 'running'
      attempts.push({ id: run.id, experimentId: experiment.id, mode: variant.id.split('.')[0] as AnswerAttemptMode, provider: variant.provider, model: variant.model,
        status: run.status, error: run.result.error ?? null, ...(run.result.files && { files: run.result.files }), trace: finished && run.conversationId ? await trace(userId, run.conversationId) : null })
    }
    return {
      attempts, filesAvailable: from.conversation.assistantKind !== 'make' && !from.conversation.workspace,
      modes: (['normal', 'direct', 'roles', 'hybrid1', 'hybrid2'] as const).map(mode => ({ mode, reason: from.pair ? reasonAgainst(mode, from.capabilities, usesFiles(from.conversation)) ?? null : 'Просьба этого ответа не найдена' }))
    } satisfies AnswerAttempts
  })

  // Apart from the list, which is read every few seconds: this one asks the machine of the stand.
  app.get<{ Params: Params }>(path + '/files', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const userId = uid(req), { id, turnId } = req.params
    const from = await source(userId, id, turnId)
    if (!from) return reply.code(404).send({ error: 'not_found' })
    const found = usesFiles(from.conversation) ? await lab.files!.source(userId, id, turnId).catch(() => null) : null
    return { files: found && redact(found.files) } satisfies AnswerFiles
  })

  app.post<{ Params: Params; Body: unknown }>(path + '/attempts', async (req, reply) => {
    const parsed = body.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_attempt' })
    const userId = uid(req), { id, turnId } = req.params
    const from = await source(userId, id, turnId)
    if (!from) return reply.code(404).send({ error: 'not_found' })
    if (!from.pair) return reply.code(409).send({ error: 'no_request' })
    const task = await taskFromConversation(db, userId, id, from.pair.request.id)
    if (typeof task === 'string') return reply.code(400).send({ error: task })
    const original = (await db.chat.turnStages(userId, id, turnId))?.stages.find(stage => stage.kind === 'model' && stage.model)
    const { conversation, capabilities } = from
    const files = usesFiles(conversation) ? (await lab.files!.source(userId, id, turnId).catch(() => null))?.stand : undefined
    // An answer of a change has no ordinary model stage; the message knows who answered.
    const answered = from.pair.answer.meta?.answeredBy ?? original
    const variants: LabVariant[] = []
    for (const [index, wanted] of parsed.data.variants.entries()) {
      const reason = reasonAgainst(wanted.mode, capabilities, !!files)
      if (reason) return reply.code(422).send({ error: 'mode_unavailable', mode: wanted.mode, message: reason })
      const provider = wanted.provider ?? answered?.provider ?? conversation.llmProvider, model = wanted.model ?? answered?.model ?? conversation.llmModel
      if ((provider !== 'claude' && provider !== 'codex') || !model) return reply.code(422).send({ error: 'unknown_model' })
      const own = capabilities && parseModeCapabilities({ ...capabilities, dispatcher: { ...capabilities.dispatcher, enabled: wanted.mode === 'hybrid1' || wanted.mode === 'hybrid2', outline: wanted.mode === 'hybrid2' } })
      variants.push({ id: `${wanted.mode}.${index + 1}`, title: `${TITLES[wanted.mode]} · ${model}`.slice(0, 80), provider, model,
        processing: wanted.mode === 'roles' ? 'roles' : 'normal', 
        // The laboratory has no staged Make flow; without it such a conversation works as a workspace.
        assistantMode: (conversation.assistantMode as string | undefined) === 'make' ? 'workspace' : conversation.assistantMode ?? 'chat',
        ...(conversation.sharedModeId ? { sharedModeId: conversation.sharedModeId } : {}), ...(own?.ok ? { capabilities: own.value } : {}) })
    }
    const checked = await check(db, userId, { name: 'Разбор ответа', projectId: conversation.projectId ?? null, variants,
      tasks: [{ ...task, timeoutSeconds: TIMEOUT_SECONDS }], ...(parsed.data.confirmedBudgetUsd == null ? {} : { confirmedBudgetUsd: parsed.data.confirmedBudgetUsd }) })
    if ('error' in checked) return reply.code(checked.status).send(checked.error)
    const spec: LabExperimentSpec = { ...checked.spec, answer: { conversationId: id, turnId, ...(files && { files }) } }
    const experiment = await lab.start(userId, spec, billingSession?.(req))
    return reply.code(201).send({ experimentId: experiment.id })
  })
}
