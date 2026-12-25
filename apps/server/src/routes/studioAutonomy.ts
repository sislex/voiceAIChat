import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { STUDIO_AUTONOMY_PATH as path, studioActions } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { autonomyCommand, autonomyState } from '../studio/autonomy.js'
import type { CartProvider } from '../studio/cartExecution.js'

const id = z.string().min(1).max(128)
const number = z.number().int().nonnegative().safe()
const level = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)])
const action = z.enum(studioActions)
const policy = z.object({
  level, scenarioLevel: level.optional(), deny: z.array(action).max(5).optional(),
  expiresAt: number.optional(), budgetCents: number.optional()
}).strict()
const terms = z.object({
  store: id, productId: id, quantity: number.positive(), amountCents: number.positive()
}).strict()
const goal = terms.extend({
  projectId: id.optional(), trigger: z.enum(['request', 'chain', 'event', 'schedule']),
  steps: z.array(action).min(1).max(20), requestedAdd: z.boolean(),
  expiresAt: number, budgetCents: number
}).refine(g => (g.trigger !== 'request' || g.steps.length === 1)
  && (!g.steps.includes('add') || g.quantity === 1)
  && g.steps.every((step, i) => step !== 'pay' || g.steps[i - 1] === 'order'))
const operationId = z.string().uuid()
const command = z.union([
  z.object({ operationId, action: z.literal('start'), goal }).strict(),
  z.object({ operationId, action: z.literal('stop') }).strict(),
  z.object({ operationId, action: z.enum(['confirm', 'step']), index: number, step: action, terms }).strict()
])
const query = z.object({ projectId: id.optional() }).strict()

export function registerStudioAutonomy(app: FastifyInstance, db: VoiceChatDb,
  opts: { studioCart?: CartProvider; chatTextOnly?: boolean }) {
  app.register(async routes => {
    routes.addHook('preHandler', async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      if (!req.user || req.user.mustChangePassword) return reply.code(401).send()
      const actor = { userId: uid(req), tenantId: req.user.account?.tenantId }
      const parsed = query.safeParse(req.query)
      if (!parsed.success) return reply.code(400).send()
      let project = parsed.data.projectId
      if (req.method === 'POST') {
        const input = command.safeParse(req.body)
        if (!input.success || project) return reply.code(400).send({ error: 'invalid_command' })
        const cmd = input.data
        if (cmd.action === 'stop') return
        if (cmd.action === 'start') project = cmd.goal.projectId
        else {
          const { state } = await autonomyState(db, actor)
          const operation = state.operations.find(row => row.operationId === cmd.operationId)
          if (!operation) return reply.code(404).send()
          project = operation.goal.projectId
        }
      }
      if (!project) return
      const demo = opts.studioCart?.demoProjects
      const simulated = demo?.ids.includes(project)
      const account = simulated ? await db.identity.getAccountAccess(actor.userId, actor.tenantId) : req.user.account
      if ((simulated && actor.tenantId !== demo?.tenant) || !account?.capabilities.includes('projects.use') ||
          !await db.projects.isProjectMember(actor.userId, project) ||
          (req.method === 'PUT' && !await db.projects.isProjectOwner(actor.userId, project))) {
        return reply.code(403).send({ error: 'project_unavailable' })
      }
    })
    routes.get(path, async req => {
      const { state } = await autonomyState(db, { userId: uid(req), tenantId: req.user?.account?.tenantId },
        query.parse(req.query).projectId)
      return state
    })
    routes.put(path, async (req, reply) => {
      const input = policy.safeParse(req.body)
      if (!input.success) return reply.code(400).send({ error: 'invalid_policy' })
      const { state, save } = await autonomyState(db, { userId: uid(req), tenantId: req.user?.account?.tenantId },
        query.parse(req.query).projectId)
      state.policy = input.data
      state.revision++
      return await save() ? state : reply.code(409).send({ error: 'conflict' })
    })
    routes.post(path, { bodyLimit: 8192 }, async (req, reply) => {
      const result = await autonomyCommand(db, { userId: uid(req), tenantId: req.user?.account?.tenantId },
        command.parse(req.body), opts.studioCart?.commerce, !!opts.chatTextOnly)
      return 'error' in result ? reply.code(409).send(result) : result
    })
  })
}
