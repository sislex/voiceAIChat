import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { choosePair, summarizePairs, type ModePairInput } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { redact } from '../operator/operatorMcp.js'
import { uid } from '@sislexa/identity/server/users/auth'

const text = (max: number) => z.string().trim().min(1).max(max)
const amount = z.number().nonnegative()
const winner = z.enum(['normal', 'roles', 'none'])
const stage = z.object({
  purpose: z.enum(['dispatch', 'search', 'edit', 'read_for_edit', 'check', 'read_for_fix', 'fix', 'page', 'answer']), source: z.enum(['log', 'stage']),
  model: text(100).optional(), reasoning: text(40).optional(), durationMs: amount, calls: amount, errors: amount.optional(), outputBytes: amount.optional(),
  costUsd: amount.optional(), inputTokens: amount.optional(), cacheReadTokens: amount.optional(), outputTokens: amount.optional()
}).strict()
const variant = z.object({
  mode: z.enum(['normal', 'roles']), stand: z.enum(['a', 'b']), model: text(100), conversationId: text(100).optional(), turnId: text(100).optional(),
  costUsd: amount.nullable(), durationMs: amount.nullable(), files: amount, newErrors: amount.nullable(), firstTry: z.boolean().optional(),
  error: z.string().max(2_000).optional(), stages: z.array(stage).max(60)
}).strict()
const input = z.object({
  conversationId: text(100).optional(), task: text(20_000), kind: text(60).optional(), baseline: z.record(z.string().max(100), z.string().max(100)).optional(),
  variants: z.tuple([variant, variant]).refine(([a, b]) => a.mode !== b.mode && a.stand !== b.stand, 'variants must differ in mode and stand'),
  judge: z.object({ winner, reason: z.string().max(2_000) }).strict().optional()
}).strict()
const choice = z.object({ winner, reason: z.string().max(2_000).default('') }).strict()

/** Paired runs of one request: the records, the choice of a person and the summary by mode, stage and model. */
export function registerModePairRoutes(app: FastifyInstance, db: VoiceChatDb): void {
  app.get('/api/lab/pairs', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const pairs = await db.chat.listModePairs(uid(req))
    return { pairs, summary: summarizePairs(pairs) }
  })

  app.post<{ Body: unknown }>('/api/lab/pairs', { bodyLimit: 512 * 1024 }, async (req, reply) => {
    const parsed = input.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_pair', message: parsed.error.issues[0]?.message })
    const { judge, ...pair } = redact(parsed.data) as ModePairInput
    if (pair.conversationId && !await db.chat.ownsConversation(uid(req), pair.conversationId)) return reply.code(404).send({ error: 'not_found' })
    return reply.code(201).send(await db.chat.addModePair(uid(req), { ...pair, auto: choosePair({ variants: pair.variants, judge }, Date.now()) }))
  })

  app.post<{ Params: { id: string }; Body: unknown }>('/api/lab/pairs/:id/choice', async (req, reply) => {
    const parsed = choice.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_choice' })
    if (!await db.chat.chooseModePair(uid(req), req.params.id, parsed.data.winner, redact(parsed.data.reason))) return reply.code(404).send({ error: 'not_found' })
    return { ok: true }
  })
}
