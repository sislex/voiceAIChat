import type { FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'

export const cartId = z.string().trim().min(1).max(256)

export function cartUser(req: FastifyRequest, reply: FastifyReply) {
  reply.header('Cache-Control', 'private, no-store')
  if (req.user && !req.user.mustChangePassword) return req.user
  reply.code(401).send()
}
