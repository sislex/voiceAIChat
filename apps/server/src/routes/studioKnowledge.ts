import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import type { StudioKnowledgeRevision, StudioKnowledgeTransfer, StudioKnowledgeWrite } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { canPublish, describeKnowledge, selectKnowledge, type KnowledgeViewer } from '../studio/knowledge.js'

const key = z.string().trim().min(1).max(128)
const term = key.regex(/[\p{L}\p{N}]/u)
const context = z.object({ projectId: key.optional() }).strict()
const search = context.extend({ q: z.string().max(512).optional(), task: z.string().trim().min(1).max(32000).optional(),
  explicitKeys: z.array(key).max(100).optional() })
const version = z.number().int().min(1).max(2147483646)
const transfer = context.extend({ scope: z.enum(['project', 'system']), expectedVersion: version })
const write = context.extend({
  id: key.optional(), expectedVersion: version.or(z.literal(0)), scope: z.enum(['personal', 'project', 'system']),
  key, goal: term, conditions: z.array(term).max(20), text: z.string().trim().min(1).max(2000),
  source: key, evidence: z.array(z.string().trim().min(1).max(512)).max(20), enabled: z.boolean()
})
const missing = { error: 'not_found' }
const invalid = { error: 'invalid_request' }
const conflict = { error: 'version_conflict' }

export function registerStudioKnowledge(app: FastifyInstance, db: VoiceChatDb) {
  const root = '/api/studio/knowledge'
  async function save(reply: FastifyReply, view: KnowledgeViewer, row: StudioKnowledgeRevision) {
    try {
      if (!await db.kb.appendStudioKnowledge(row)) return reply.code(409).send(conflict)
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : ''
      if (code === '23503' || code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
        return reply.code(409).send({ error: 'knowledge_reference_conflict', message: 'The referenced project is no longer available. Refresh and try again.' })
      }
      if (code.startsWith('SQLITE_CONSTRAINT') || /^23[A-Z0-9]{3}$/.test(code)) {
        return reply.code(409).send({ error: 'knowledge_constraint_conflict', message: 'The knowledge revision conflicts with stored data. Refresh and check your changes.' })
      }
      throw error
    }
    return describeKnowledge(view, row)
  }

  async function viewer(req: FastifyRequest, projectId?: string) {
    const user = uid(req)
    if (projectId && !await db.projects.isActiveProjectMember(user, projectId)) return null
    return { user, admin: req.user?.role === 'admin', projectId: projectId ?? null,
      projectOwner: !!projectId && await db.projects.isProjectOwner(user, projectId) }
  }

  app.post(root + '/search', async (req, reply) => {
    const parsed = search.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send(invalid)
    const view = await viewer(req, parsed.data.projectId)
    if (!view) return reply.code(404).send(missing)
    const rows = await db.kb.studioKnowledge(view.user, view.projectId)
    if (!rows) return reply.code(404).send(missing)
    return { items: selectKnowledge(rows, parsed.data).map(row => describeKnowledge(view, row)) }
  })

  app.get<{ Params: { id: string } }>(root + '/:id', async (req, reply) => {
    const parsed = context.safeParse(req.query)
    if (!parsed.success) return reply.code(400).send(invalid)
    const view = await viewer(req, parsed.data.projectId)
    const rows = view && await db.kb.studioKnowledge(view.user, view.projectId, req.params.id, true)
    if (!view || !rows?.length) return reply.code(404).send(missing)
    return reply.header('Cache-Control', 'private, no-store').send({ items: rows.map(row => describeKnowledge(view, row)) })
  })

  app.post(root, async (req, reply) => {
    const parsed = write.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send(invalid)
    const { id, expectedVersion, projectId, scope, ...content }: StudioKnowledgeWrite = parsed.data
    if (!!id !== !!expectedVersion || (scope === 'project' && !projectId) || (scope === 'system' && projectId)) return reply.code(400).send(invalid)
    const view = await viewer(req, projectId)
    if (!view || !canPublish(view, scope)) return reply.code(404).send(missing)
    const prior = id ? (await db.kb.studioKnowledge(view.user, view.projectId, id))?.[0] : undefined
    if (id && (!prior || prior.scope !== scope || !describeKnowledge(view, prior).editable)) return reply.code(404).send(missing)
    const row: StudioKnowledgeRevision = { ...content, id: id ?? randomUUID(), scope, projectId: scope === 'project' ? view.projectId : null,
      version: expectedVersion + 1, owner: prior?.owner ?? view.user, author: view.user, createdAt: Date.now() }
    return save(reply, view, row)
  })

  // Publish only the selected personal revision. Private history stays private.
  app.post<{ Params: { id: string } }>(root + '/:id/transfer', async (req, reply) => {
    const parsed = transfer.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send(invalid)
    const { expectedVersion, projectId, scope }: StudioKnowledgeTransfer = parsed.data
    if ((scope === 'project') !== !!projectId) return reply.code(400).send(invalid)
    const view = await viewer(req, projectId)
    if (!view || !canPublish(view, scope)) return reply.code(404).send(missing)
    const source = (await db.kb.studioKnowledge(view.user, null, req.params.id))?.[0]
    if (!source || source.scope !== 'personal') return reply.code(404).send(missing)
    if (source.version !== expectedVersion) return reply.code(409).send(conflict)
    const row = { ...source, scope, projectId: view.projectId, id: randomUUID(), version: 1, createdAt: Date.now() }
    return save(reply, view, row)
  })
}
