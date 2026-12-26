import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { STUDIO_CART_PATH, type StudioCartDecision, type StudioCartGap, type StudioCartRequest } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { collectItems, type CatalogOptions } from '../studio/itemSources.js'
import type { Catalog } from '../studio/items.js'
import type { CartProvider } from '../studio/cartExecution.js'
import { clarify } from '../studio/cartPlan.js'
import { selectCart } from '../studio/cartSelection.js'
import { cartId as id, cartUser } from './studioCartShared.js'

export const cartSearch = z.object({
  query: id, tabId: id, selectionId: id.optional(),
  feedback: z.union([
    z.object({ version: z.number().int().nonnegative(), rollback: z.literal(true) }).strict(),
    z.object({ version: z.number().int().nonnegative(), labels: z.object({ store: id, preview: id }).strict() }).strict()
  ]).optional()
}).strict().optional()

export function invalidSearch({ search, firstTask, operationId }: StudioCartRequest) {
  return !!search && (!!firstTask || !!operationId !== !!search.selectionId || (!!operationId && !!search.feedback))
}

export function registerStudioCartSearch(app: FastifyInstance, db: VoiceChatDb, opts: CatalogOptions) {
  const gaps = new WeakMap<FastifyRequest, StudioCartGap>()
  app.get<{ Params: { gapId: string } }>(STUDIO_CART_PATH + '/gaps/:gapId', {
    preHandler: async (req, reply) => {
      const actor = cartUser(req, reply)
      if (!actor) return reply
      const missing = () => reply.code(404).send({ error: 'gap_not_found' })
      const { gapId } = req.params
      if (!/^[a-f0-9]{64}$/.test(gapId)) return missing()
      const raw = await db.settings.getAppConfig('studio.cart.gap.' + gapId)
      if (!raw) return missing()
      const gap = JSON.parse(raw)
      const user = uid(req), tenant = actor.account?.tenantId
      if (gap.user !== user || gap.tenant !== tenant) return missing()
      if (gap.projectId && !await db.projects.isProjectMember(user, gap.projectId)) return missing()
      const catalog = await collectItems(db, user, tenant, gap.mode, { ...opts, searchProject: gap.projectId ?? null })
      if (!catalog) return missing()
      gaps.set(req, { gapId, target: gap.target, action: gap.action, createdAt: gap.createdAt })
    }
  }, async req => gaps.get(req)!)
}

export async function prepareCartSearch(db: VoiceChatDb, userId: string, tenantId: string | undefined,
  catalog: Catalog, input: StudioCartRequest, plan: StudioCartDecision, provider?: CartProvider) {
  if (!input.search) return
  const { projectId } = input
  const denied = (error: string) => ({ code: 403, body: { error } })
  const modeRow = catalog.item('mode:shared:' + encodeURIComponent(input.mode ?? ''))
  if (modeRow?.source === 'project' && !modeRow.projectIds?.includes(projectId ?? ''))
    return denied('cart_mode_unavailable')
  if (plan.status === 'clarify') return
  if (provider) {
    const scope = { userId, tenantId, operationId: input.operationId ?? input.search.tabId }
    const cart = plan.target === 'edit' ? await provider.project(scope, plan.projectId!)
      : plan.target === 'store' ? await provider.store(scope) : await provider.sandbox(scope, projectId)
    if (!cart) return denied('cart_context_unavailable')
    const known = 'hasProduct' in cart ? await cart.hasProduct(plan.productId) : await cart.quantity(plan.productId) !== null
    if (!known) return { code: 200, body: clarify('product') }
  }
  const selected = await selectCart(db, userId, tenantId, catalog, input, plan)
  if (selected === 'component_unavailable') return denied(selected)
  if (typeof selected === 'string') return {
    code: selected === 'invalid_feedback' ? 422 : 409, body: { error: selected, target: plan.target }
  }
  if (selected.status === 'catalog_gap') return { code: 200, body: selected }
  plan.search = selected
}
