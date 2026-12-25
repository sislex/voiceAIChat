import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { STUDIO_CART_PATH, type StudioCartRequest } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { collectItems, type CatalogOptions } from '../studio/itemSources.js'
import { registerStudioReleases } from './studioReleases.js'
import { assign, conflict, readRelease, revision, selection, transition } from '../studio/releases.js'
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
  registerStudioReleases(app, db)
  app.post(STUDIO_CART_PATH, { bodyLimit: 8192 }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    if (!req.user || req.user.mustChangePassword) return reply.code(401).send()
    const parsed = request.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_cart_context' })
    const input: StudioCartRequest = parsed.data
    const userId = uid(req)
    const tenantId = req.user.account?.tenantId
    const denied = (error: string) => reply.code(403).send({ error })
    const release = input.mode ? await readRelease(db, input.mode) : null
    const current = release && input.mode ? await db.settings.getSharedMode(input.mode) : null
    const pinned = current && release ? await revision(db, current, selection(release, userId).version) : null
    if (release && !pinned) conflict('incompatible_version')
    const catalog = await collectItems(db, userId, tenantId, input.mode, opts, pinned ?? undefined)
    if (!catalog) return denied('cart_mode_unavailable')
    const plan = planCart(input, catalog)
    if (plan.status === 'clarify') return plan
    if (plan.projectId) {
      const demo = opts.studioCart?.demoProjects
      const simulated = demo?.ids.includes(plan.projectId) ? demo : undefined
      if ((simulated && tenantId !== simulated.tenant) || !await db.projects.isProjectMember(userId, plan.projectId))
        return denied('cart_project_unavailable')
      // The minimal deployment filters disabled apps from the session. Only the
      // seeded shop simulations can use the team's original Identity grants.
      const account = simulated ? await db.identity.getAccountAccess(userId, tenantId) : req.user.account
      if (!account?.capabilities.includes('projects.use')) return denied('cart_projects_disabled')
      if (plan.target === 'edit') {
        if (!account.capabilities.includes('make.use')) return denied('cart_edit_disabled')
        if (!await db.projects.isProjectOwner(userId, plan.projectId)) return denied('cart_edit_requires_owner')
      }
    }
    if (pinned) plan.releaseVersion = pinned.version
    if (!input.operationId) return plan
    const mode = catalog.modeSources.get(input.mode ?? '')?.mode.assistantMode ?? input.mode
    if (mode === 'chat' || opts.chatTextOnly) return denied('cart_text_only')
    if (!opts.studioCart) return reply.code(503).send({ error: 'cart_execution_disabled' })
    const jobId = input.operationId
    if (current && pinned) await assign(db, current, userId, jobId, pinned.version)
    const start = Date.now()
    let error = true
    try {
      const result = await executeCart(opts.studioCart, { userId, tenantId, operationId: jobId }, plan)
      error = result?.status !== 'verified'
      return result ?? denied('cart_context_unavailable')
    } finally {
      // The cart provider has no metered model call. Never retry a side effect to record metrics.
      if (current) await transition(db, current, { action: 'result', jobId,
        result: { error, durationMs: Date.now() - start, costUsd: 0, isolationViolation: false } })
    }
  })
}
