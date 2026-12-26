import type { FastifyReply } from 'fastify'
import { z } from 'zod'
import type { StudioCartDecision, StudioCartRequest } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { cartRights, firstCart } from '../studio/firstCart.js'

export const firstCartFields = {
  firstTask: z.boolean().optional(), remember: z.boolean().optional()
}

export function invalidRemember({ remember, firstTask, operationId }: StudioCartRequest) {
  return remember !== undefined && (!firstTask || !operationId)
}

export function firstCartContext(capabilities: readonly string[], version: number | undefined,
  provider: boolean) {
  return { rights: cartRights(capabilities, version), provider }
}

export async function finishFirstCart(db: VoiceChatDb, userId: string, tenantId: string | undefined,
  input: StudioCartRequest, result: StudioCartDecision, context: ReturnType<typeof firstCartContext>,
  started: number, reply: FastifyReply) {
  const { provider, rights } = context
  if (!input.firstTask) return result
  return await firstCart(db, userId, tenantId, input, result, provider, started, rights)
    ?? reply.code(409).send({ error: 'cart_offer_unavailable' })
}
