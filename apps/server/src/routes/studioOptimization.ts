import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { StudioTrialRequest } from '@voicechat/shared'

const id = z.string().min(1).max(200)
const confirmedBudgetUsd = z.number().finite().nonnegative()
const source = z.object({ conversationId: id, turnId: id, stageId: id, attempt: z.number().int().positive() }).strict()

export function registerStudioTrials(app: FastifyInstance, root: string,
  launch: (req: FastifyRequest, reply: FastifyReply, id: string, input: StudioTrialRequest) => Promise<unknown>) {
  // checkLabSpec performs the full variant and capability validation before execution.
  const variant = z.record(z.string(), z.unknown())
  const request = z.discriminatedUnion('phase', [
    z.object({ phase: z.literal('manual'), variant, confirmedBudgetUsd }).strict(),
    z.object({ phase: z.literal('stage'), runId: id, source, variant, confirmedBudgetUsd }).strict(),
    z.object({ phase: z.literal('dependents'), previousId: id, confirmedBudgetUsd }).strict(),
    z.object({ phase: z.literal('full'), previousId: id, confirmedBudgetUsd }).strict()
  ])
  app.post<{ Params: { id: string } }>(root + '/:id/trials', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const parsed = request.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_trial' })
    return launch(req, reply, req.params.id, parsed.data as StudioTrialRequest)
  })
}
