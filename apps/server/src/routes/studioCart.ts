import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { STUDIO_CART_PATH, type StudioCartRequest } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { collectItems, type CatalogOptions } from '../studio/itemSources.js'
import { registerStudioAutonomy } from './studioAutonomy.js'
import { cartRestriction } from '../studio/autonomy.js'
import { assign } from '../studio/releases.js'
import { registerStudioReleases, resolveCartRelease, recordCartResult } from './studioReleases.js'
import { planCart } from '../studio/cartPlan.js'
import { executeCart, type CartProvider } from '../studio/cartExecution.js'
import { cartId as id, cartUser } from './studioCartShared.js'
import { cartSearch, invalidSearch, prepareCartSearch, registerStudioCartSearch } from './studioCartSearch.js'
import { finishFirstCart, firstCartContext, firstCartFields, invalidRemember } from './studioFirstCart.js'

const surface = z.enum(['store', 'preview'])
const evidence = z.object({
  target: z.enum(['store', 'preview', 'edit']).optional(), productId: id.optional()
}).strict().optional()
const request = z.object({
  search: cartSearch,
  goal: evidence, task: evidence, dialogue: evidence,
  page: z.enum(['store', 'preview', 'make']).optional(), mode: id.optional(),
  selection: z.object({ productId: id, surface: surface.optional() }).strict().optional(),
  ...firstCartFields,
  projectId: id.optional(), operationId: z.string().uuid().optional()
}).strict()

export function registerStudioCart(app: FastifyInstance, db: VoiceChatDb,
  opts: CatalogOptions & { studioCart?: CartProvider }) {
  type Context = {
    input: StudioCartRequest
    plan: ReturnType<typeof planCart>
    started: number
    first: ReturnType<typeof firstCartContext>
    current: Awaited<ReturnType<VoiceChatDb['settings']['getSharedMode']>>
  }
  const contexts = new WeakMap<FastifyRequest, Context>()

  registerStudioAutonomy(app, db, opts)
  registerStudioReleases(app, db)
  registerStudioCartSearch(app, db, opts)

  async function preHandler(req: FastifyRequest, reply: FastifyReply) {
    const started = Date.now()
    const actor = cartUser(req, reply)
    if (!actor) return reply
    const parsed = request.safeParse(req.body)
    if (!parsed.success || invalidRemember(parsed.data)) return reply.code(400).send({ error: 'invalid_cart_context' })
    const input: StudioCartRequest = parsed.data
    if (invalidSearch(input)) return reply.code(400).send({ error: 'invalid_search' })
    const userId = uid(req)
    const tenantId = actor.account?.tenantId
    const denied = (error: string) => reply.code(403).send({ error })
    if (input.operationId) {
      const denial = await cartRestriction(db, { userId, tenantId }, input.projectId)
      if (denial) return denied(denial)
    }
    const { current, pinned } = await resolveCartRelease(db, userId, input.mode)
    const catalog = await collectItems(db, userId, tenantId, input.mode, opts, pinned ?? undefined)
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
      const account = simulated ? await db.identity.getAccountAccess(userId, tenantId) : actor.account
      if (!account?.capabilities.includes('projects.use')) return denied('cart_projects_disabled')
      if (plan.status === 'clarify' ? input.search && input.goal?.target === 'edit' : plan.target === 'edit') {
        if (!account.capabilities.includes('make.use')) return denied('cart_edit_disabled')
        if (!await db.projects.isProjectOwner(userId, projectId)) return denied('cart_edit_requires_owner')
      }
    }
    if (pinned && plan.status !== 'clarify') plan.releaseVersion = pinned.version
    const mode = catalog.modeSources.get(input.mode ?? '')?.mode.assistantMode ?? input.mode
    const textOnly = mode === 'chat' || !!opts.chatTextOnly
    if (textOnly && (input.search || (input.operationId && input.remember === undefined && plan.status !== 'clarify')))
      return denied('cart_text_only')
    const first = firstCartContext(actor.account?.capabilities ?? [], catalog.modeSources.get(input.mode ?? '')?.mode.version,
      !textOnly && !!opts.studioCart)
    if (input.search) {
      const response = await prepareCartSearch(db, userId, tenantId, catalog, input, plan, opts.studioCart)
      if (response) return reply.code(response.code).send(response.body)
    }
    contexts.set(req, { input, plan, first, started, current })
  }

  app.post(STUDIO_CART_PATH, { bodyLimit: 8192, preHandler }, async (req, reply) => {
    const { input, plan, first, started, current } = contexts.get(req)!
    const userId = uid(req)
    const tenantId = req.user?.account?.tenantId
    let result = plan
    if (input.operationId && input.remember === undefined && plan.status !== 'clarify') {
      if (!opts.studioCart) return reply.code(503).send({ error: 'cart_execution_disabled' })
      const jobId = input.operationId
      if (current) await assign(db, current, userId, jobId, plan.releaseVersion)
      let error = true
      try {
        // Keep component text out of provider retry caches.
        const { search, ...action } = plan
        const executed = await executeCart(opts.studioCart, { userId, tenantId, operationId: jobId }, action)
        if (!executed) return reply.code(403).send({ error: 'cart_context_unavailable' })
        error = executed.status !== 'verified'
        result = search && executed.status !== 'clarify' ? { ...executed, stages: plan.stages, search } : executed
      } finally {
        if (current) await recordCartResult(db, current, jobId, error, started)
      }
    }
    return finishFirstCart(db, userId, tenantId, input, result, first, started, reply)
  })
}
