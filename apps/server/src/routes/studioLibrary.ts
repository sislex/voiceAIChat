import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { STUDIO_ITEM_TYPES, type StudioLibraryAction } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { StudioIndex } from '../db/studioSearch.js'
import { collectItems, type CatalogOptions } from '../studio/itemSources.js'
import type { Catalog } from '../studio/items.js'
import { applyLibrary, archiveReview, compatible, contract, inspectGraph, libraryState, measure } from '../studio/library.js'

const id = z.string().min(1).max(512)
const ref = z.object({ id, version: id }).strict()
const limit = z.number().int().min(1).max(5000)
const input = z.union([
  z.object({ action: z.enum(['preview', 'merge']), source: ref, target: ref }).strict(),
  z.object({ action: z.literal('protect'), id, critical: z.boolean(), pinned: z.boolean() }).strict(),
  z.object({ action: z.enum(['archive', 'restore']), item: ref }).strict(),
  z.object({ action: z.literal('links'), id, links: z.array(z.object({ target: ref, type: z.enum(STUDIO_ITEM_TYPES) })).max(50) }).strict(),
  z.object({ action: z.literal('replace'), id, previous: id, target: ref }).strict(),
  z.object({ action: z.literal('check'), remove: id.optional() }).strict(),
  z.object({ action: z.enum(['start', 'step', 'cancel']), limit: limit.optional() }).strict(),
  z.object({ action: z.literal('measure'), scope: id, cursor: id.nullable(), quota: limit }).strict()
])

export function registerStudioLibrary(app: FastifyInstance, db: VoiceChatDb, opts: CatalogOptions,
  auth: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) {
  const root = '/api/studio/library'
  const indexes = new Map<string, StudioIndex>()
  const scope = (req: FastifyRequest) => JSON.stringify([uid(req), req.user?.account?.tenantId])
  app.addHook('onClose', async () => { for (const index of indexes.values()) index.close() })

  function getIndex(key: string) {
    let index = indexes.get(key)
    if (!index) {
      if (indexes.size >= 16) {
        const oldest = indexes.keys().next().value!
        indexes.get(oldest)!.close()
        indexes.delete(oldest)
      }
      index = new StudioIndex()
    }
    indexes.delete(key)
    indexes.set(key, index)
    return index
  }

  async function load(req: FastifyRequest, reply: FastifyReply) {
    await auth(req, reply)
    if (reply.sent) return
    const catalog = await collectItems(db, uid(req), req.user?.account?.tenantId, undefined, opts)
    if (!catalog) return reply.code(403).send()
    const parsed = req.method === 'POST' ? input.safeParse(req.body) : undefined
    if (parsed && !parsed.success) return reply.code(400).send({ error: 'invalid_action' })
    const action: StudioLibraryAction | undefined = parsed?.data
    const ids = !action ? [] : 'source' in action ? [action.source.id, action.target.id] :
      'item' in action ? [action.item.id] : 'id' in action ? [action.id] :
      action.action === 'check' && action.remove ? [action.remove] : []
    if (ids.some(key => !catalog.item(key))) return reply.code(404).send({ error: 'item_not_found' })
    if (action?.action !== 'preview' && action?.action !== 'check' &&
      ids.some(key => !catalog.item(key)?.editable)) return reply.code(403).send({ error: 'read_only' })
    contexts.set(req, { catalog, action })
  }
  const contexts = new WeakMap<FastifyRequest, { catalog: Catalog; action?: StudioLibraryAction }>()
  app.route({ method: ['GET', 'POST'], url: root, preHandler: load, async handler(req, reply) {
    const { catalog: c, action } = contexts.get(req)!
    const key = scope(req)
    const raw = await db.settings.studioLibrary(key)
    const state = libraryState(raw)
    const conflict = () => reply.code(409).send({ error: 'library_conflict' })
    const save = async (result: unknown) =>
      await db.settings.saveStudioLibrary(key, raw, JSON.stringify(state)) ? result : conflict()
    const review = async () => {
      const now = Date.now()
      const report = await db.chat.studioUsageReport(uid(req), { scope: 'work', from: now - 30 * 86400000, to: now }, now)
      return archiveReview(c, state, await db.chat.studioActiveModes(uid(req)),
        new Map(report.items.map(r => [r.itemId, r.lastUsedAt ?? 0])), now)
    }
    const update = (operation: 'start' | 'step' | 'cancel' | 'status', count = 0) => {
      applyLibrary(c, state)
      return getIndex(key).update(c.all(), id => c.body(id)?.text, operation, count)
    }
    if (!action) {
      const archive = await review()
      const issues = inspectGraph(c, state.links)
      const links = state.links.filter(l => c.item(l.from))
      return { archive, issues, links, jobs: state.jobs, index: update('status') }
    }
    switch (action.action) {
      case 'preview':
      case 'merge': {
        const { source, target } = action
        const a = c.item(source.id)!, b = c.item(target.id)!
        const allowed = a.version === source.version && b.version === target.version && compatible(c, a, b)
          && !state.merges.some(m => m.source.id === a.id || m.target.id === a.id || m.source.id === b.id)
          && !state.archived.some(r => r.id === a.id || r.id === b.id)
        const result = { allowed, source: a, target: b, redirects: [{ source, target }],
          incoming: [...c.all()].filter(row => c.links(row.id).includes(a.id)).map(row => row.id) }
        if (action.action === 'preview') return result
        if (!allowed) return conflict()
        state.merges.push({ source, target })
        return save(result)
      }
      case 'protect': {
        const { id, pinned, critical } = action
        state.flags = state.flags.filter(f => f.id !== id)
        state.flags.push({ id, pinned, critical })
        return save({ archive: await review() })
      }
      case 'archive':
      case 'restore': {
        const { item } = action
        const row = (await review()).find(r => r.id === item.id && r.version === item.version)
        if (!row || (action.action === 'archive' ? !row.eligible : !row.archived)) return conflict()
        state.archived = state.archived.filter(r => r.id !== item.id)
        if (action.action === 'archive') state.archived.push(item)
        return save({ archive: await review() })
      }
      case 'replace': {
        const link = state.links.find(l => l.from === action.id && l.target.id === action.previous)
        const next = c.item(action.target.id)
        if (!link || !next || next.type !== link.type || next.version !== action.target.version) return conflict()
        const previous = c.item(link.target.id)
        if (previous && contract(c, previous) !== contract(c, next)) return conflict()
        link.target = action.target
        const issues = inspectGraph(c, state.links)
        if (issues.some(issue => issue.kind === 'cycle')) return conflict()
        return save({ issues })
      }
      case 'check': return { issues: inspectGraph(c, state.links, action.remove) }
      case 'links': {
        const { id, links } = action
        state.links = state.links.filter(l => l.from !== id).concat(links.map(l => ({ ...l, from: id })))
        return save({ issues: inspectGraph(c, state.links) })
      }
      case 'measure': {
        if (![...c.all()].some(row => row.scope === action.scope)) return reply.code(404).send()
        return save(measure(c, state, action.scope, action.cursor, action.quota))
      }
      default: return update(action.action, action.limit ?? (action.action === 'step' ? 1000 : 0))
    }
  } })

  return async (req: FastifyRequest, c: Catalog, search = false) => {
    const key = scope(req)
    applyLibrary(c, libraryState(await db.settings.studioLibrary(key)))
    if (search) {
      c.index = getIndex(key)
      c.index.update(c.all(), id => c.body(id)?.text, 'status')
    }
    return c
  }
}
