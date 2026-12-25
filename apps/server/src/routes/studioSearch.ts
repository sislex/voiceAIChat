import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { STUDIO_ITEM_TYPES, STUDIO_SEARCH_ENVIRONMENTS, STUDIO_SEARCH_PATH, STUDIO_SEARCH_TOOLS,
  type StudioSearchDetails, type StudioSearchStats, type StudioSearchResult } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { collectItems, type CatalogOptions } from '../studio/itemSources.js'
import { itemId } from '../studio/items.js'
import { cartHistory, cartRights } from '../studio/firstCart.js'
import { cartId } from '../studio/scenarios.js'
import { inspectCandidate, rankSearch, searchEnvironment } from '../studio/search.js'
import { organizations } from './studioSkills.js'

import { STUDIO_SEARCH_BENCHMARK_MAX, STUDIO_SEARCH_BENCHMARK_PATH } from '@voicechat/shared'
import { benchmarkSearch } from '../studio/searchBenchmark.js'

const benchmark = z.object({ size: z.number().int().min(30).max(STUDIO_SEARCH_BENCHMARK_MAX) }).strict()
const key = z.string().trim().min(1).max(512)
const scope = z.object({ environment: z.enum(STUDIO_SEARCH_ENVIRONMENTS).optional(),
  mode: key.optional(), projectId: key.optional(), model: key.optional() }).strict()
const search = scope.extend({ q: key, type: z.enum(STUDIO_ITEM_TYPES).optional(),
  productId: key.optional(), storeId: key.optional(), minQuality: z.number().min(0).max(1).optional(),
  maxCostUsd: z.number().nonnegative().optional(), limit: z.number().int().min(1).max(20).optional() })
const lookup = scope.extend({ id: key, version: key.optional() })
const rpc = z.object({ jsonrpc: z.literal('2.0'), id: z.union([z.number(), key]).optional(),
  method: key, params: z.unknown().optional() })
const call = z.object({ name: z.enum(STUDIO_SEARCH_TOOLS), arguments: z.unknown() }).strict()
const tools = STUDIO_SEARCH_TOOLS.map(name => ({ name, description: 'Read Studio catalog: ' + name,
  inputSchema: z.toJSONSchema(name === 'search' ? search : lookup, { io: 'input' }),
  annotations: { readOnlyHint: true, destructiveHint: false } }))

export function registerStudioSearch(app: FastifyInstance, db: VoiceChatDb, opts: CatalogOptions) {
  let running = false
  app.post(STUDIO_SEARCH_BENCHMARK_PATH, { bodyLimit: 1024, preHandler: async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    if (!req.user || req.user.mustChangePassword) return reply.code(401).send()
    if (req.user.role !== 'admin') return reply.code(403).send({ error: 'forbidden' })
  } }, async (req, reply) => {
    const input = benchmark.safeParse(req.body).data
    if (!input) return reply.code(400).send({ error: 'invalid_request' })
    if (running) return reply.code(409).send({ error: 'benchmark_running' })
    running = true
    try { return await benchmarkSearch(input.size) }
    finally { running = false }
  })
  const results = new WeakMap<FastifyRequest, unknown>()
  function prepare(mcp: boolean) {
    return async (req: FastifyRequest, reply: FastifyReply) => {
      reply.header('Cache-Control', 'private, no-store')
      if (!req.user || req.user.mustChangePassword) return reply.code(401).send()
      const envelope = mcp ? rpc.safeParse(req.body).data : undefined
      const base = { jsonrpc: '2.0', id: envelope?.id ?? null }
      function fail(status: number) {
        const message = status === 404 ? 'item_not_found' : 'invalid_request'
        return mcp ? reply.send({ ...base, error: { code: status === 404 ? -32004 : -32602, message } })
          : reply.code(status).send({ error: message })
      }
      if (mcp) {
        if (!envelope) return fail(400)
        if (envelope.method === 'initialize') return reply.send({ ...base, result: {
          protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'studio-search', version: '1' } } })
        if (envelope.method === 'notifications/initialized') return reply.code(202).send()
        if (envelope.method === 'tools/list') return reply.send({ ...base, result: { tools } })
        if (envelope.method !== 'tools/call') return fail(400)
      }
      const tool = mcp ? call.safeParse(envelope?.params).data : { name: 'search', arguments: req.body }
      if (!tool) return fail(400)
      const input = (tool.name === 'search' ? search : lookup).safeParse(tool.arguments).data
      if (!input) return fail(400)
      const user = uid(req)
      const tenant = req.user.account?.tenantId
      const grants = req.user.account?.capabilities ?? []
      let projectGrants = grants
      if (input.projectId) {
        const demo = opts.studioCart?.demoProjects
        if (demo?.ids.includes(input.projectId)) {
          if (tenant !== demo.tenant) return fail(404)
          // The minimal stand filters disabled apps out of the session.
          projectGrants = (await db.identity.getAccountAccess(user, tenant))?.capabilities ?? []
        }
        if (!projectGrants.includes('projects.use') || !await db.projects.isProjectMember(user, input.projectId))
          return fail(404)
      }
      const environment = input.environment ?? (input.mode === 'make' ? 'preview'
        : 'q' in input ? searchEnvironment(input.q) : 'workspace')
      const mode = input.mode ?? 'workspace'
      const catalog = await collectItems(db, user, tenant, mode, { ...opts, searchProject: input.projectId ?? null })
      if (!catalog) return fail(404)
      const canReadEditHistory = environment !== 'development' || !!input.projectId &&
        projectGrants.includes('make.use') && await db.projects.isProjectOwner(user, input.projectId)
      const selected = catalog.modeSources.get(mode)?.mode
      const orgs = organizations()
      const published = orgs.includes(tenant ?? '') ? await db.kb.studioSkills('library', orgs, null) : []
      const library = new Map(published.filter(s => s.state === 'published' && s.aggregates).map(skill => {
        const { goal, input, output, tools, conditions } = skill.method
        const id = catalog.add({ id: itemId('skill', 'library', skill.id), type: 'skill', source: 'shared',
          name: goal + ' ' + input, description: [output, ...tools, ...conditions].join(' '),
          version: String(skill.version), createdAt: skill.createdAt })
        return [id, skill]
      }))
      function finish(data: StudioSearchDetails | StudioSearchResult) {
        results.set(req, mcp ? { ...base, result: { content: [{ type: 'text', text: JSON.stringify(data) }] } } : data)
      }
      const candidates = []
      const enabled = new Set(catalog.links('contextBlock:instructions'))
      const rows = catalog.list({ pageSize: catalog.inventory().total }).items
      for (const row of rows) {
        if (!['skill', 'scenario', 'tool', 'instruction'].includes(row.type)) continue
        if ('id' in input && input.id !== row.id || 'type' in input && input.type && row.type !== input.type) continue
        if (row.type === 'instruction' && row.id.startsWith('instruction:personal:') && !enabled.has(row.id)) continue
        if (row.source === 'project' && (!input.projectId || !row.projectIds?.includes(input.projectId))) continue
        if (selected && row.id.split(':')[1] === 'mode' && row.id.split(':')[2] !== encodeURIComponent(mode)) continue
        const skill = library.get(row.id)
        const details = inspectCandidate(catalog, row, user, environment, input.model, skill)
        if ('id' in input) {
          const ref = { id: row.id, version: row.version }
          if (input.version && input.version !== row.version) details.conflicts.push('version_mismatch')
          if (tool.name === 'access') return finish({ ...ref, accessible: true })
          if (tool.name === 'compatibility') return finish({ ...ref, compatible: !details.conflicts.length, conflicts: details.conflicts })
          if (details.conflicts.length) return fail(404)
          const { effect, conditions, inputs, tools, dependencies, examples } = details
          if (tool.name === 'examples') return finish({ ...ref, examples })
          if (tool.name === 'dependencies') return finish({ ...ref, inputs, tools, dependencies, effect })
          return finish({ ...ref, effect, conditions })
        }
        if (details.conflicts.length) continue
        let stats: StudioSearchStats = { attempts: 0, verified: 0, lastUsedAt: null, costUsd: null, latencyMs: null }
        if (skill) {
          const { trials, quality, costUsd } = skill.metrics
          stats = { ...stats, attempts: trials, verified: Math.round((quality ?? 0) * trials), costUsd, lastUsedAt: skill.createdAt }
        }
        if (row.id === cartId && canReadEditHistory) {
          const target = environment === 'development' ? 'edit' : environment === 'preview' ? 'preview' : 'store'
          stats = await cartHistory(db, user, tenant, target, input, cartRights(grants, selected?.version))
            ?? { ...stats, costUsd: 0 }
        }
        candidates.push({ row, details, stats })
      }
      if (!('q' in input)) return fail(404)
      const limit = mcp ? Math.min(input.limit ?? 5, 5) : input.limit
      return finish(await rankSearch({ ...input, limit }, environment, candidates, opts.semanticScores))
    }
  }
  for (const mcp of [false, true]) {
    app.post(STUDIO_SEARCH_PATH + (mcp ? '/mcp' : ''), { preHandler: prepare(mcp), bodyLimit: 16384 },
      async req => results.get(req))
  }
}
