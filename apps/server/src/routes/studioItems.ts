import { registerStudioSearch } from './studioSearch.js'
import { registerStudioLibrary } from './studioLibrary.js'
import { studioSafetyRoute } from './studioSafety.js'
import { studioTrustRoute } from './studioTrust.js'
import { registerStudioScenarios } from './studioScenarios.js'
import { summarizeScenarios } from '../studio/scenarioLibrary.js'
import { itemCardRoute } from '../studio/itemCardRoutes.js'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { STUDIO_ITEM_SOURCES, STUDIO_ITEM_TYPES, type UsageCounters } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { collectItems, type CatalogOptions } from '../studio/itemSources.js'

const key = z.string().min(1).max(512)
const detailQuery = z.object({ mode: key.optional() }).strict()
const filters = detailQuery.extend({
  scenarioView: z.enum(['favorites', 'mine']).optional(),
  q: z.string().trim().max(512).optional(),
  type: z.enum(STUDIO_ITEM_TYPES).optional(),
  source: z.enum(STUDIO_ITEM_SOURCES).optional(),
  scope: key.optional(), owner: key.optional(),
  editable: z.enum(['true', 'false']).transform(value => value === 'true').optional(),
  sort: z.enum(['name', 'type', 'source', 'createdAt', 'updatedAt']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).max(10000000).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional()
})

export function registerStudioItems(app: FastifyInstance, db: VoiceChatDb, opts: CatalogOptions = {}) {
  const root = '/api/studio/items'
  async function preHandler(req: FastifyRequest, reply: FastifyReply) {
    reply.header('Cache-Control', 'private, no-store')
    if (!req.user || req.user.mustChangePassword) return reply.code(401).send()
  }
  const missing = (reply: FastifyReply) => reply.code(404).send({ error: 'item_not_found' })
  registerStudioSearch(app, db, opts)
  const library = registerStudioLibrary(app, db, opts, preHandler)
  registerStudioScenarios(app, db, opts, preHandler)
  app.get(root + '/inventory', { preHandler }, async (req, reply) => {
    const query = detailQuery.safeParse(req.query)
    if (!query.success) return reply.code(400).send({ error: 'invalid_filters' })
    const catalog = await collectItems(db, uid(req), req.user?.account?.tenantId, query.data.mode, opts)
    return catalog ? (await library(req, catalog)).inventory() : missing(reply)
  })
  app.get(root, { preHandler }, async (req, reply) => {
    const query = filters.safeParse(req.query)
    if (!query.success) return reply.code(400).send({ error: 'invalid_filters' })
    const catalog = await collectItems(db, uid(req), req.user?.account?.tenantId, query.data.mode, opts)
    if (!catalog) return missing(reply)
    const enrich = (rows: ReturnType<typeof catalog.scenarios>) =>
      summarizeScenarios(db, uid(req), req.user?.account?.tenantId, catalog, rows)
    if (query.data.scenarioView) await enrich(catalog.scenarios())
    await library(req, catalog, !!query.data.q && !query.data.mode)
    const page = catalog.list(query.data)
    if (!query.data.scenarioView) await enrich(page.items)
    return page
  })

  function card(req: FastifyRequest<{ Params: { '*': string } }>, reply: FastifyReply) {
    const path = req.params['*']
    const safety = /^([^/]+)\/safety$/.exec(path)
    if (safety && req.method !== 'PUT') return studioSafetyRoute(db, opts, req, reply, safety[1]!)
    const match = /^([^/]+)\/trust$/.exec(path)
    if (match && req.method !== 'POST') return studioTrustRoute(db, opts, req, reply, match[1]!)
    return itemCardRoute(db, opts, req, reply, path)
  }

  // Composite IDs can exceed the router's default parameter length.
  app.route<{ Params: { '*': string } }>({
    method: ['PUT', 'POST'], url: root + '/*', preHandler,
    handler: card
  })
  app.get<{ Params: { '*': string } }>(root + '/*', { preHandler }, async (req, reply) => {
    if (req.params['*'].includes('/')) return card(req, reply)
    const query = detailQuery.safeParse(req.query)
    if (!query.success) return reply.code(400).send({ error: 'invalid_filters' })
    const userId = uid(req)
    const catalog = await collectItems(db, userId, req.user?.account?.tenantId, query.data.mode, opts)
    if (!catalog) return missing(reply)
    await library(req, catalog)
    const detail = await catalog.detail(req.params['*'], async (itemId): Promise<UsageCounters | null> => {
      const now = Date.now()
      const report = await db.chat.studioUsageReport(userId, {
        scope: 'work', from: now - 30 * 86400000, to: now, itemId
      }, now)
      const row = report.items.find(item => item.itemId === itemId)
      if (!row) return null
      const { attached, sent, invoked, completed, failed, uniqueTurns, lastUsedAt, sentBytes } = row
      return { attached, sent, invoked, completed, failed, uniqueTurns, lastUsedAt, sentBytes }
    })
    if (detail) await summarizeScenarios(db, userId, req.user?.account?.tenantId, catalog, [detail])
    return detail ?? missing(reply)
  })
}
