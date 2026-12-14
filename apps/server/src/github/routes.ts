import type { FastifyInstance, FastifyReply } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import { REST } from '@voicechat/shared'
import { z } from 'zod'
import { GithubError } from './security.js'
import type { GithubService } from './service.js'

export const githubTokenSchema = z.string().min(1).max(4096).regex(/^\S+$/)
export const githubModeSchema = z.enum(['sislexa', 'own'])
export const githubDefaultsSchema = z.object({
  visibility: z.enum(['public', 'private']).default('public'), owner: githubModeSchema.default('sislexa'),
  template: z.string().min(1).max(100).default('html'), machineId: z.string().min(1).max(256).optional(), pages: z.boolean().default(false),
}).strict()
export function registerGithubRoutes(app: FastifyInstance, service: GithubService): void {
  const handle = async (reply: FastifyReply, operation: () => Promise<unknown>) => {
    reply.header('cache-control', 'no-store')
    try { return await operation() }
    catch (error) {
      if (error instanceof z.ZodError) return reply.code(400).send({ error: 'invalid_github_request' })
      if (error instanceof GithubError) return reply.code(error.statusCode).send({ error: error.code, code: error.code })
      const status = (error as { statusCode?: number })?.statusCode
      return reply.code(status === 403 ? 403 : 500).send({ error: status === 403 ? 'machine_forbidden' : 'github_unavailable' })
    }
  }
  app.get(REST.githubAccess, (req, reply) => handle(reply, () => service.getAccess(uid(req))))
  app.put(REST.githubAccess, (req, reply) => handle(reply, () => service.setAccess(uid(req),
    z.object({ mode: githubModeSchema, token: githubTokenSchema.optional() }).strict().parse(req.body))))
  app.delete(REST.githubAccess, (req, reply) => handle(reply, () => service.deleteAccess(uid(req))))
  app.post(REST.githubAccessVerify, (req, reply) => handle(reply, () => service.verifyAccess(uid(req),
    ...(({ token, mode }) => [token, mode] as const)(z.object({ token: githubTokenSchema.optional(), mode: githubModeSchema.optional() }).strict().parse(req.body ?? {})))))
  app.get(REST.makeProjectDefaults, (req, reply) => handle(reply, () => service.defaults(uid(req))))
  app.put(REST.makeProjectDefaults, (req, reply) => handle(reply, () => service.setDefaults(uid(req), githubDefaultsSchema.parse(req.body))))
}
