import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { hasProductCapability } from '@sislexa/identity/contracts/accountAccess'
import { STUDIO_CART_PATH, type StudioCartRequest } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { collectItems, type CatalogOptions } from '../studio/itemSources.js'
import { planCart } from '../studio/cartPlan.js'
import { executeCart, type CartProvider } from '../studio/cartExecution.js'

const id = z.string().trim().min(1).max(256)
const surface = z.enum(['store', 'preview'])
const evidence = z.object({
  target: z.enum(['store', 'preview', 'edit']).optional(), productId: id.optional()
}).strict().optional()
const request = z.object({
  goal: evidence, task: evidence, dialogue: evidence,
  page: z.enum(['store', 'preview', 'make']).optional(), mode: id.optional(),
  selection: z.object({ productId: id, surface: surface.optional() }).strict().optional(),
  projectId: id.optional(), operationId: z.string().uuid().optional()
}).strict()

export function registerStudioCart(app: FastifyInstance, db: VoiceChatDb,
  opts: CatalogOptions & { studioCart?: CartProvider }) {
  app.post(STUDIO_CART_PATH, { bodyLimit: 8192 }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    if (!req.user || req.user.mustChangePassword) return reply.code(401).send()
    const parsed = request.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_cart_context' })
    const input: StudioCartRequest = parsed.data
    const userId = uid(req)
    const tenantId = req.user.account?.tenantId
    const missing = () => reply.code(404).send({ error: 'not_found' })
    if (input.projectId) {
      if (!hasProductCapability(req.user.account, 'projects.use')
        || !await db.projects.isProjectMember(userId, input.projectId)) return missing()
      if (input.goal?.target === 'edit' && (!hasProductCapability(req.user.account, 'make.use')
        || !await db.projects.isProjectOwner(userId, input.projectId))) return missing()
    }
    const catalog = await collectItems(db, userId, tenantId, input.mode, opts)
    if (!catalog) return missing()
    const plan = planCart(input, catalog)
    if (plan.status === 'clarify' || !input.operationId) return plan
    const mode = catalog.modeSources.get(input.mode ?? '')?.mode.assistantMode ?? input.mode
    if (mode === 'chat' || opts.chatTextOnly) return missing()
    if (!opts.studioCart) return reply.code(503).send({ error: 'cart_execution_disabled' })
    return await executeCart(opts.studioCart, { userId, tenantId, operationId: input.operationId }, plan) ?? missing()
  })
}
