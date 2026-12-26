import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { STUDIO_VARIABLE_NAME, STUDIO_VARIABLE_SCOPES, STUDIO_VARIABLES, type StudioVariableContext } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { StoredVariable } from '../db/repos/studioVariables.js'
import { describeVariable, encryptStudioSecret, studioSecretKey, StudioVariables } from '../studio/variables.js'

const id = z.string().min(1).max(128).regex(/^[^\0]+$/)
const context = z.object({
  scope: z.enum(STUDIO_VARIABLE_SCOPES), projectId: id.optional(), modeId: id.optional()
}).strict()
const fields = context.extend({
  name: z.string().regex(STUDIO_VARIABLE_NAME),
  kind: z.enum(['variable', 'secret']),
  value: z.string().max(4000).regex(/^[^\0]*$/),
  description: z.string().max(240).regex(/^[^\0]*$/).optional()
})
const version = z.number().int().min(1).max(2147483646)
const create = fields.extend({ expectedVersion: z.number().int().nonnegative() })
const update = fields.partial().extend({ expectedVersion: version })
const deletion = z.object({ expectedVersion: version.optional() }).strict()
const invalid = (reply: FastifyReply) => reply.code(400).send({ error: 'invalid_request' })
const conflict = (reply: FastifyReply) => reply.code(409).send({ error: 'version_conflict' })
const forbidden = (reply: FastifyReply) => reply.code(403).send({ error: 'forbidden' })
const writer = (req: FastifyRequest) => ({ admin: req.user?.role === 'admin' })

function scopeOwner(user: string, { scope, projectId, modeId }: StudioVariableContext) {
  if ((scope === 'project') !== !!projectId || (scope === 'mode') !== !!modeId) return null
  return projectId ?? modeId ?? (scope === 'personal' ? user : 'system')
}

export function registerStudioVariables(app: FastifyInstance, db: VoiceChatDb) {
  const access = new StudioVariables(db)
  const root = STUDIO_VARIABLES
  const path = root + '/:id'
  // Parser errors can include excerpts of malformed JSON.
  const options = {
    errorHandler(error: { statusCode?: number }, _req: FastifyRequest, reply: FastifyReply) {
      const status = error.statusCode ?? (error instanceof SyntaxError || reply.statusCode === 400 ? 400 : 500)
      return reply.code(status).send({ error: status >= 500 ? 'storage_error' : 'invalid_request' })
    }
  }

  async function save(reply: FastifyReply, row: StoredVariable, value?: string) {
    if (row.kind === 'secret') {
      const key = studioSecretKey()
      if (!key) return reply.code(503).send({ error: 'Configure VC_STUDIO_SECRET_KEY with 64 hexadecimal characters' })
      if (value === '') return invalid(reply)
      if (value !== undefined) row.content = encryptStudioSecret(row, value, key)
    } else if (value !== undefined) row.content = value
    if (!await db.studioVariables.save(row)) return conflict(reply)
    return describeVariable(row)
  }

  app.get(root, options, async (req, reply) => {
    const input = context.safeParse(req.query)
    if (!input.success) return invalid(reply)
    const owner = scopeOwner(uid(req), input.data)
    if (!owner) return invalid(reply)
    const { scope } = input.data
    if (!await access.allowed(uid(req), scope, owner)) return forbidden(reply)
    return { items: (await db.studioVariables.list(scope, owner)).map(describeVariable) }
  })

  app.post(root, options, async (req, reply) => {
    const input = create.safeParse(req.body)
    if (!input.success) return invalid(reply)
    const user = uid(req)
    const owner = scopeOwner(user, input.data)
    if (!owner) return invalid(reply)
    const { scope, kind, name, description, expectedVersion, value } = input.data
    if (!await access.allowed(user, scope, owner, writer(req))) return forbidden(reply)
    if (expectedVersion !== 0) return conflict(reply)
    return save(reply, { id: randomUUID(), scope, owner, name, kind, description: description ?? '',
      content: '', updated_by: user, updated_at: Date.now(), version: 1 }, value)
  })

  app.route<{ Params: { id: string } }>({
    ...options, method: ['PUT', 'DELETE'], url: path,
    async handler(req, reply) {
      const remove = req.method === 'DELETE'
      const input = remove ? deletion.safeParse(req.body ?? {}) : update.safeParse(req.body)
      if (!input.success || !id.safeParse(req.params.id).success) return invalid(reply)
      const row = await db.studioVariables.get(req.params.id)
      const user = uid(req)
      if (!row || !await access.allowed(user, row.scope, row.owner, writer(req))) return forbidden(reply)
      if (input.data.expectedVersion !== undefined && input.data.expectedVersion !== row.version) return conflict(reply)
      const next = { ...row, updated_by: user, updated_at: Date.now(), version: row.version + 1 }
      if (remove) {
        if (!await db.studioVariables.save(next, true)) return conflict(reply)
        return reply.code(204).send()
      }
      const patch: Partial<z.infer<typeof update>> = input.data
      if ((patch.scope && patch.scope !== row.scope) || (patch.kind && patch.kind !== row.kind)
        || (patch.name && patch.name !== row.name)
        || (patch.projectId && (row.scope !== 'project' || patch.projectId !== row.owner))
        || (patch.modeId && (row.scope !== 'mode' || patch.modeId !== row.owner))) return invalid(reply)
      if (row.kind === 'variable' && patch.value === undefined && !await access.allowed(user, row.scope, row.owner)) {
        if (!await db.studioVariables.save({ ...next, description: patch.description ?? row.description })) return conflict(reply)
        return reply.code(204).send()
      }
      return save(reply, { ...next, description: patch.description ?? row.description }, patch.value)
    }
  })
}
