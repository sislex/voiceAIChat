import { selectCart } from '../studio/cartSelection.js'
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { STUDIO_CART_PATH, type StudioCartGap, type StudioCartRequest } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { collectItems, type CatalogOptions } from '../studio/itemSources.js'
import { registerStudioAutonomy } from './studioAutonomy.js'
import { cartRestriction } from '../studio/autonomy.js'
import { registerStudioReleases } from './studioReleases.js'
import { assign, conflict, readRelease, revision, selection, transition } from '../studio/releases.js'
import { clarify, planCart } from '../studio/cartPlan.js'
import { cartRights, firstCart } from '../studio/firstCart.js'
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
  type Context = { input: StudioCartRequest; plan: ReturnType<typeof planCart>; provider: boolean; started: number;
    rights: string; current: Awaited<ReturnType<VoiceChatDb['settings']['getSharedMode']>> }
  const contexts = new WeakMap<FastifyRequest, Context>()

  registerStudioAutonomy(app, db, opts)
  registerStudioReleases(app, db)
  const gaps = new WeakMap<FastifyRequest, StudioCartGap>()
  app.get<{ Params: { gapId: string } }>(STUDIO_CART_PATH + '/gaps/:gapId', {
    preHandler: async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      if (!req.user || req.user.mustChangePassword) return reply.code(401).send()
      const missing = () => reply.code(404).send({ error: 'gap_not_found' })
      const { gapId } = req.params
      if (!/^[a-f0-9]{64}$/.test(gapId)) return missing()
      const raw = await db.settings.getAppConfig('studio.cart.gap.' + gapId)
      if (!raw) return missing()
      const gap = JSON.parse(raw)
      const user = uid(req), tenant = req.user.account?.tenantId
      if (gap.user !== user || gap.tenant !== tenant) return missing()
      if (gap.projectId && !await db.projects.isProjectMember(user, gap.projectId)) return missing()
      const catalog = await collectItems(db, user, tenant, gap.mode, { ...opts, searchProject: gap.projectId ?? null })
      if (!catalog) return missing()
      gaps.set(req, { gapId, target: gap.target, action: gap.action, createdAt: gap.createdAt })
    }
  }, async req => gaps.get(req)!)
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
    if (input.operationId) {
      const denial = await cartRestriction(db, { userId, tenantId }, input.projectId)
      if (denial) return denied(denial)
    }
    const release = input.mode ? await readRelease(db, input.mode) : null
    const current = release && input.mode ? await db.settings.getSharedMode(input.mode) : null
    const pinned = current && release ? await revision(db, current, selection(release, userId).version) : null
    if (release && !pinned) conflict('incompatible_version')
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
      const account = simulated ? await db.identity.getAccountAccess(userId, tenantId) : req.user.account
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
    const rights = cartRights(req.user.account?.capabilities ?? [], catalog.modeSources.get(input.mode ?? '')?.mode.version)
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
    contexts.set(req, { input, plan, rights, provider: !textOnly && !!opts.studioCart, started, current })
  }

  app.post(STUDIO_CART_PATH, { bodyLimit: 8192, preHandler }, async (req, reply) => {
    const { input, plan, provider, started, rights, current } = contexts.get(req)!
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
        // The cart provider has no metered model call. Never retry a side effect to record metrics.
        if (current) await transition(db, current, { action: 'result', jobId,
          result: { error, durationMs: Date.now() - started, costUsd: 0, isolationViolation: false } })
      }
    }
    if (!input.firstTask) return result
    return await firstCart(db, userId, tenantId, input, result, provider, started, rights)
      ?? reply.code(409).send({ error: 'cart_offer_unavailable' })
  })
}
