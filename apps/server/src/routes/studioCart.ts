import { selectCart } from '../studio/cartSelection.js'
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { STUDIO_CART_PATH, type StudioCartRequest } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { collectItems, type CatalogOptions } from '../studio/itemSources.js'
import { clarify, planCart } from '../studio/cartPlan.js'
import { firstCart } from '../studio/firstCart.js'
import { executeCart, type CartProvider } from '../studio/cartExecution.js'

const id = z.string().trim().min(1).max(256)
const surface = z.enum(['store', 'preview'])
const evidence = z.object({
  target: z.enum(['store', 'preview', 'edit']).optional(), productId: id.optional()
}).strict().optional()
const request = z.object({
  search: z.object({
    query: id, tabId: id, selectionId: id.optional(),
    feedback: z.union([
      z.object({ version: z.number().int().nonnegative(), rollback: z.literal(true) }).strict(),
      z.object({ version: z.number().int().nonnegative(), labels: z.object({ store: id, preview: id }).strict() }).strict()
    ]).optional()
  }).strict().optional(),
  goal: evidence, task: evidence, dialogue: evidence,
  page: z.enum(['store', 'preview', 'make']).optional(), mode: id.optional(),
  selection: z.object({ productId: id, surface: surface.optional() }).strict().optional(),
  firstTask: z.boolean().optional(), remember: z.boolean().optional(),
  projectId: id.optional(), operationId: z.string().uuid().optional()
}).strict()

export function registerStudioCart(app: FastifyInstance, db: VoiceChatDb,
  opts: CatalogOptions & { studioCart?: CartProvider }) {
  type Context = { input: StudioCartRequest; plan: ReturnType<typeof planCart>; provider: boolean; started: number }
  const contexts = new WeakMap<FastifyRequest, Context>()
  async function preHandler(req: FastifyRequest, reply: FastifyReply) {
    const started = Date.now()
    reply.header('Cache-Control', 'private, no-store')
    if (!req.user || req.user.mustChangePassword) return reply.code(401).send()
    const parsed = request.safeParse(req.body)
    if (!parsed.success || (parsed.data.remember !== undefined && (!parsed.data.firstTask || !parsed.data.operationId))) return reply.code(400).send({ error: 'invalid_cart_context' })
    const input: StudioCartRequest = parsed.data
    if (input.search && (input.firstTask || !!input.operationId !== !!input.search.selectionId ||
      (input.operationId && input.search.feedback))) return reply.code(400).send({ error: 'invalid_search' })
    const userId = uid(req)
    const tenantId = req.user.account?.tenantId
    const denied = (error: string) => reply.code(403).send({ error })
    const catalog = await collectItems(db, userId, tenantId, input.mode, opts)
    if (!catalog) return denied('cart_mode_unavailable')
    const plan = planCart(input, catalog)
    const projectId = input.search ? input.projectId : plan.status !== 'clarify' ? plan.projectId : undefined
    if (projectId) {
      const demo = opts.studioCart?.demoProjects
      const simulated = demo?.ids.includes(projectId) ? demo : undefined
      if ((simulated && tenantId !== simulated.tenant) || !await db.projects.isProjectMember(userId, projectId))
        return denied('cart_project_unavailable')
      // The minimal deployment filters disabled apps from the session. Only the
      // seeded shop simulations can use the team's original Identity grants.
      const account = simulated ? await db.identity.getAccountAccess(userId, tenantId) : req.user.account
      if (!account?.capabilities.includes('projects.use')) return denied('cart_projects_disabled')
      if (plan.status === 'clarify' ? input.search && input.goal?.target === 'edit' : plan.target === 'edit') {
        if (!account.capabilities.includes('make.use')) return denied('cart_edit_disabled')
        if (!await db.projects.isProjectOwner(userId, projectId)) return denied('cart_edit_requires_owner')
      }
    }
    const mode = catalog.modeSources.get(input.mode ?? '')?.mode.assistantMode ?? input.mode
    const textOnly = mode === 'chat' || !!opts.chatTextOnly
    if (textOnly && (input.search || (input.operationId && input.remember === undefined && plan.status !== 'clarify')))
      return denied('cart_text_only')
    if (input.search) {
      const modeRow = catalog.item('mode:shared:' + encodeURIComponent(input.mode ?? ''))
      if (modeRow?.source === 'project' && !modeRow.projectIds?.includes(projectId ?? ''))
        return denied('cart_mode_unavailable')
      if (plan.status !== 'clarify') {
        const provider = opts.studioCart
        if (provider) {
          const scope = { userId, tenantId, operationId: input.operationId ?? input.search.tabId }
          const cart = plan.target === 'edit' ? await provider.project(scope, plan.projectId!)
            : plan.target === 'store' ? await provider.store(scope) : await provider.sandbox(scope, projectId)
          if (!cart) return denied('cart_context_unavailable')
          const known = 'hasProduct' in cart ? await cart.hasProduct(plan.productId) : await cart.quantity(plan.productId) !== null
          if (!known) return reply.send(clarify('product'))
        }
        const selected = await selectCart(db, userId, tenantId, catalog, input, plan)
        if (selected === 'component_unavailable') return denied(selected)
        if (typeof selected === 'string') return reply.code(selected === 'invalid_feedback' ? 422 : 409)
          .send({ error: selected, target: plan.target })
        if (selected.status === 'catalog_gap') return reply.send(selected)
        plan.search = selected
      }
    }
    contexts.set(req, { input, plan, provider: !textOnly && !!opts.studioCart, started })
  }

  app.post(STUDIO_CART_PATH, { bodyLimit: 8192, preHandler }, async (req, reply) => {
    const { input, plan, provider, started } = contexts.get(req)!
    const userId = uid(req)
    const tenantId = req.user?.account?.tenantId
    let result = plan
    if (input.operationId && input.remember === undefined && plan.status !== 'clarify') {
      if (!opts.studioCart) return reply.code(503).send({ error: 'cart_execution_disabled' })
      // Keep component text out of provider retry caches.
      const { search, ...action } = plan
      const executed = await executeCart(opts.studioCart, { userId, tenantId, operationId: input.operationId }, action)
      if (!executed) return reply.code(403).send({ error: 'cart_context_unavailable' })
      result = search && executed.status !== 'clarify' ? { ...executed, stages: plan.stages, search } : executed
    }
    if (!input.firstTask) return result
    return await firstCart(db, userId, tenantId, input, result, provider, started)
      ?? reply.code(409).send({ error: 'cart_offer_unavailable' })
  })
}
