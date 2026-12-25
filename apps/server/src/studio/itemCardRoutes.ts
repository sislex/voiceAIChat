import type { FastifyReply, FastifyRequest } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import { z } from 'zod'
import type { StudioItemDraft } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { collectItems, type CatalogOptions } from './itemSources.js'
import { composition } from './itemComposition.js'
import { preview } from './itemPreview.js'
import { itemVersions, sourceOf, versionDiff } from './itemVersions.js'
import { commitChange, draftKey, prepareChange, readDraft } from './itemDrafts.js'

import { itemResults, evidenceQuery } from './itemResults.js'
import { itemUsage } from './itemUsage.js'
import { checkCondition, conditionRequest } from './itemConditions.js'
import { revisionCatalog, pinnedComposition, toolPins } from './itemPins.js'

const key = z.string().min(1).max(512)
const rev = z.union([key, z.number().int().nonnegative()]).transform(String)
const base = z.object({ mode: key.optional() }).strict()
const date = z.coerce.number().int().min(0).max(8640000000000000)
const usage = base.extend({ from: date.optional(), to: date.optional(), revision: rev.optional() })
const results = base.extend({ revision: rev.optional(), page: z.coerce.number().int().min(1).max(10000000).default(1) })
const compare = base.extend({ revision: rev.optional(), conversationId: key.optional(), turnId: key.optional(),
  attempt: z.coerce.number().int().positive().optional() })
const diff = base.extend({ from: rev, to: rev })
const draft = z.object({ text: z.string().max(1000000), comment: z.string().max(1000).default(''),
  expectedRevision: rev.optional() }).strict()
const publish = z.object({ expectedRevision: rev }).strict()
const rollback = z.object({ revision: rev, expectedRevision: rev.optional() }).strict()

// Reuse the catalog wildcard for IDs longer than Fastify's parameter limit.
export async function itemCardRoute(db: VoiceChatDb, opts: CatalogOptions, req: FastifyRequest,
  reply: FastifyReply, path: string) {
  const [id, action, sub, extra] = path.split('/')
  const missing = () => reply.code(404).send({ error: 'item_not_found' })
  const invalid = () => reply.code(400).send({ error: 'invalid_request' })
  const conflict = () => reply.code(409).send({ error: 'revision_conflict' })
  const checking = action === 'condition' && sub === 'check'
  if (!id || extra !== undefined || (!checking && sub !== undefined && (action !== 'versions' || !sub))) return missing()
  const method = req.method === 'HEAD' ? 'GET' : req.method
  if (method === 'GET' ? !['composition', 'versions', 'results', 'usage'].includes(action) :
    method === 'PUT' ? action !== 'draft' : method !== 'POST' || (!checking && !['publish', 'rollback'].includes(action))) return missing()
  const schema = action === 'composition' ? compare : action === 'usage' ? usage :
    action === 'results' ? results : sub === 'diff' ? diff : base
  const query = schema.safeParse(req.query)
  if (!query.success) return invalid()
  const user = uid(req), tenant = req.user?.account?.tenantId
  const catalog = await collectItems(db, user, tenant, query.data.mode, opts)
  if (!catalog?.item(id)) return missing()
  const source = sourceOf(catalog, id)

  if (checking) {
    const body = conditionRequest.safeParse(req.body)
    if (!body.success) return invalid()
    const rule = source.type === 'instruction' && source.group === 'mode'
      ? source.set?.instructions.find(x => x.id === source.child) : undefined
    const result = checkCondition(rule?.condition, body.data.context)
    if (result.status === 'invalid') return reply.code(422).send(result)
    return { id, ...result }
  }

  if (action === 'usage' || action === 'results') {
    const stats = action === 'usage' ? usage.parse(req.query) : undefined
    const page = action === 'results' ? results.parse(req.query) : undefined
    const history = await itemVersions(db, catalog, id)
    const revision = page ? page.revision ?? history.currentRevision : stats?.revision
    const version = history.versions.find(v => v.revision === revision)
    if (revision && !version) return missing()
    const to = stats?.to ?? Date.now() + 1
    const from = stats?.from ?? (page ? 0 : Math.max(0, to - 30 * 86400000))
    if (from >= to || (stats && to - from > 3660 * 86400000)) return invalid()
    const q = evidenceQuery(catalog, id, user, tenant, from, to, revision, version?.hash)
    if (page) return await itemResults(db, id, { ...q, revision: revision! }, page.page)
    const graph = revision && source.group === 'mode' ? await revisionCatalog(db, catalog, id, revision) : catalog
    return graph ? await itemUsage(db, graph, id, q) : missing()
  }

  if (action === 'composition') {
    const { conversationId, turnId, attempt, revision } = compare.parse(req.query)
    if ((turnId || attempt) && !(conversationId && turnId && attempt)) return invalid()
    const conversation = conversationId ? await db.chat.getConversation(user, conversationId) : null
    if (conversationId && (!conversation || conversation.tenantId && conversation.tenantId !== tenant)) return missing()
    let snapshot
    if (conversation && conversationId && turnId && attempt) {
      snapshot = await db.chat.turnSnapshot(user, conversationId, turnId, attempt)
      if (source.mode && snapshot?.before.parameters.sharedModeId === undefined &&
          conversation.sharedModeId !== source.mode.id) snapshot = null
    }
    if (revision) {
      const graph = await revisionCatalog(db, catalog, id, revision)
      if (!graph) return missing()
      return { ...pinnedComposition(graph, id, user, revision),
        preview: await preview(db, user, graph, id, snapshot?.before, conversation, query.data.mode) }
    }
    const scoped = source.mode && source.mode.id !== query.data.mode
      ? await collectItems(db, user, tenant, source.mode.id, opts) : catalog
    if (!scoped?.item(id)) return missing()
    const visible = source.mode && query.data.mode ? await collectItems(db, user, tenant, undefined, opts) : catalog
    if (!visible?.item(id)) return missing()
    if (source.mode && visible.item(id)?.version !== scoped.item(id)?.version) return conflict()
    return { ...composition(visible, id, user, scoped, snapshot?.before),
      preview: await preview(db, user, scoped, id, snapshot?.before, conversation, query.data.mode) }
  }

  const history = await itemVersions(db, catalog, id)
  const find = (revision: string) => history.versions.find(row => row.revision === revision)
  const storage = draftKey(user, tenant, id)
  if (action === 'versions') {
    if (sub === 'diff') {
      const { from, to } = diff.parse(req.query)
      const left = find(from), right = find(to)
      return left && right ? versionDiff(left, right) : missing()
    }
    if (sub) return find(sub) ?? missing()
    if (history.editable) {
      const value = readDraft(await db.settings.getAppConfig(storage))
      if (value) history.draft = { ...value, editable: history.editable }
    }
    return history
  }
  const { editable, reason } = history
  if (!editable) return reply.code(403).send({ error: reason, editable, reason })
  const current = history.currentRevision
  if (action === 'draft') {
    const input = draft.safeParse(req.body)
    if (!input.success) return invalid()
    const { text, comment, expectedRevision } = input.data
    if (expectedRevision !== undefined && expectedRevision !== current) return conflict()
    if (!prepareChange(source, text)) return reply.code(422).send({ error: 'invalid_content' })
    const value: StudioItemDraft = { text, comment, baseRevision: current, updatedAt: Date.now() }
    await db.settings.setAppConfig(storage, JSON.stringify(value))
    return { ...value, editable }
  }

  let raw: string | null = null
  let text: string, comment: string
  if (action === 'publish') {
    const input = publish.safeParse(req.body)
    if (!input.success) return invalid()
    if (input.data.expectedRevision !== current) return conflict()
    raw = await db.settings.getAppConfig(storage)
    const value = readDraft(raw)
    if (!value) return reply.code(409).send({ error: 'draft_missing' })
    if (value.baseRevision !== current) return conflict()
    text = value.text
    comment = value.comment
  } else {
    const input = rollback.safeParse(req.body)
    if (!input.success) return invalid()
    if (input.data.expectedRevision !== undefined && input.data.expectedRevision !== current) return conflict()
    const previous = find(input.data.revision)
    if (!previous) return missing()
    text = previous.text
    comment = 'Rollback to ' + previous.revision
  }
  const change = prepareChange(source, text)
  if (!change) return reply.code(422).send({ error: 'invalid_content' })
  const revision = await commitChange(db, source, current, change, user, comment,
    change.mode ? toolPins(catalog, change.mode) : undefined)
  if (!revision) return conflict()
  if (raw) await db.settings.clearStudioDraft(storage, raw)
  return { id, revision, editable }
}
