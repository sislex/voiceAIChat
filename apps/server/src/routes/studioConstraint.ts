import type { FastifyReply } from 'fastify'

export function studioConstraint(reply: FastifyReply, error: unknown, subject: 'skill' | 'knowledge' | 'correction') {
  const code = error instanceof Error && 'code' in error ? String(error.code) : ''
  if (!code.startsWith('SQLITE_CONSTRAINT') && !/^23[A-Z0-9]{3}$/.test(code)) throw error
  const reference = code === '23503' || code === 'SQLITE_CONSTRAINT_FOREIGNKEY'
  const target = { knowledge: 'project', skill: 'skill source', correction: 'message' }[subject]
  return reply.code(409).send({
    error: subject + (reference ? '_reference_conflict' : '_constraint_conflict'),
    message: reference ? `The referenced ${target} is no longer available. Refresh and try again.`
      : `The ${subject} revision conflicts with stored data. Refresh and check your changes.`
  })
}
