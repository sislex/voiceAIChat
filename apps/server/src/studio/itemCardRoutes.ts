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

const key = z.string().min(1).max(512)
const rev = z.union([key, z.number().int().nonnegative()]).transform(String)
const base = z.object({ mode: key.optional() }).strict()
const compare = base.extend({ conversationId: key.optional(), turnId: key.optional(),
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
  if (!id || extra !== undefined || (sub !== undefined && (action !== 'versions' || !sub))) return missing()
  const method = req.method === 'HEAD' ? 'GET' : req.method
  if (method === 'GET' ? !['composition', 'versions'].includes(action) :
    method === 'PUT' ? action !== 'draft' : method !== 'POST' || !['publish', 'rollback'].includes(action)) return missing()
  const query = (action === 'composition' ? compare : sub === 'diff' ? diff : base).safeParse(req.query)
  if (!query.success) return invalid()
  const user = uid(req), tenant = req.user?.account?.tenantId
  const catalog = await collectItems(db, user, tenant, query.data.mode, opts)
  if (!catalog?.item(id)) return missing()
  const source = sourceOf(catalog, id)

  if (action === 'composition') {
    const { conversationId, turnId, attempt } = compare.parse(req.query)
    if ((turnId || attempt) && !(conversationId && turnId && attempt)) return invalid()
    const conversation = conversationId ? await db.chat.getConversation(user, conversationId) : null
    if (conversationId && (!conversation || conversation.tenantId && conversation.tenantId !== tenant)) return missing()
    let snapshot
    if (conversation && conversationId && turnId && attempt) {
      snapshot = await db.chat.turnSnapshot(user, conversationId, turnId, attempt)
      if (source.mode && snapshot?.before.parameters.sharedModeId === undefined &&
          conversation.sharedModeId !== source.mode.id) snapshot = null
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
    if (history.editable) history.draft = readDraft(await db.settings.getAppConfig(storage))
    return history
  }
  if (!history.editable) return reply.code(403).send({ error: history.reason ?? 'read_only' })
  const current = history.currentRevision
  if (action === 'draft') {
    const input = draft.safeParse(req.body)
    if (!input.success) return invalid()
    const { text, comment, expectedRevision } = input.data
    if (expectedRevision !== undefined && expectedRevision !== current) return conflict()
    if (!prepareChange(source, text)) return reply.code(422).send({ error: 'invalid_content' })
    const value: StudioItemDraft = { text, comment, baseRevision: current, updatedAt: Date.now() }
    await db.settings.setAppConfig(storage, JSON.stringify(value))
    return value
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
  const revision = await commitChange(db, source, current, change, user, comment)
  if (!revision) return conflict()
  if (raw) await db.settings.clearStudioDraft(storage, raw)
  return { id, revision }
}
