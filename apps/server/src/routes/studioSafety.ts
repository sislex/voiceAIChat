import type { FastifyReply, FastifyRequest } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import { z } from 'zod'
import type { StudioSafetyAction, StudioSafetyReport } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { digest } from '../turnSnapshots.js'
import { collectItems, type CatalogOptions } from '../studio/itemSources.js'
import { composition } from '../studio/itemComposition.js'
import { sourceOf } from '../studio/itemVersions.js'
import { learningReview } from '../studio/learningReview.js'
import { affectedItems, blocked, regressionActions, safetyState } from '../studio/safety.js'
import { attempt, ownedAttempt } from './studioLearning.js'

const version = z.string().regex(/^\d+$/).max(16)
const action = z.discriminatedUnion('action', [
  z.object({ action: z.literal('quarantine'), version, failure: attempt.optional() }).strict(),
  z.object({ action: z.literal('verify'), version, evidence: attempt }).strict(),
  z.object({ action: z.literal('approve'), version }).strict()
])

export async function studioSafetyRoute(db: VoiceChatDb, opts: CatalogOptions, req: FastifyRequest,
  reply: FastifyReply, id: string, now = Date.now) {
  const missing = () => reply.code(404).send({ error: 'item_not_found' })
  const conflict = () => reply.code(409).send({ error: 'safety_conflict' })
  const user = uid(req)
  if ((await db.identity.getUser(user))?.role !== 'admin') return missing()
  const catalog = await collectItems(db, user, req.user?.account?.tenantId, undefined, opts)
  const row = catalog?.item(id)
  if (!catalog || !row) return missing()
  const { mode, group, builtin } = sourceOf(catalog, id)
  if (!builtin && !(mode && ['shared', 'mode', 'modeText'].includes(group))) return missing()
  const usageId = catalog.body(id)?.usageId
  const { state, save } = await safetyState(db)
  const affected = affectedItems(catalog, id)
  const ref = (item: typeof row) => ({ itemId: item.id, version: item.version })
  if (req.method === 'POST') {
    const input = action.safeParse(req.body)
    if (!input.success) return reply.code(400).send({ error: 'invalid_request' })
    const body = input.data satisfies StudioSafetyAction
    if (body.version !== row.version) return conflict()
    const issue = state.incidents.find(i => i.itemId === id && !i.replacement)
    const evidence = body.action === 'verify' ? body.evidence : body.action === 'quarantine' ? body.failure : undefined
    let review, inputHash: string | undefined, checksHash: string | undefined
    let actions: ReturnType<typeof regressionActions> = []
    if (evidence) {
      const owned = await ownedAttempt(db, req, evidence)
      if (!owned) return missing()
      const { before } = owned.snapshot
      const p = before.parameters
      if (mode && (p.sharedModeId !== mode.id || String(p.sharedModeVersion) !== row.version)) return conflict()
      if (usageId && (!before.blocks.some(b => b.itemIds.includes(usageId)) ||
        !before.items.some(item => item.id === usageId && (!builtin || item.revision === row.version)))) return conflict()
      inputHash = typeof p.studioInputHash === 'string' ? p.studioInputHash : undefined
      if (!inputHash) return conflict()
      actions = regressionActions(owned.snapshot.after)
      const lab = await db.chat.studioLabEvidence(user, evidence.conversationId)
      if (lab) checksHash = digest(JSON.stringify(lab.checks))
      review = learningReview(owned.ref, owned.snapshot, lab)
    }
    if (body.action === 'quarantine') {
      if (issue || review?.status === 'confirmed') return conflict()
      const failure = !review ? 'moderator' : review.reason === 'unsupported_claim' ? 'unsupported_claim'
        : review.reason === 'failed_check' || review.reason === 'conflict' ? 'failed_check' : 'incomplete'
      state.incidents.push({ ...ref(row), modeId: mode?.id, usageId, inputHash,
        checksHash, regression: { expected: 'confirmed', actions, failure }, openedAt: now(), responsible: user,
        reason: 'moderator', protocol: [] })
    } else {
      if (!issue || Number(row.version) <= Number(issue.version)) return conflict()
      const others = state.incidents.filter(i => i !== issue)
      const graphs = affected.map(item => composition(catalog, item.id, user))
      const graph = digest(JSON.stringify(graphs))
      const dependenciesPassed = graphs.every(g => !blocked(catalog, g.id, others) &&
        !g.cycles.length && !g.conflicts.length && g.dependencies.every(d =>
          d.status === 'ok' || (!d.required && d.status === 'disabled')))
      let passed = dependenciesPassed
      if (body.action === 'verify') {
        passed &&= review?.status === 'confirmed' && (!issue.inputHash || issue.inputHash === inputHash)
        passed &&= issue.regression.actions.every(action => actions.includes(action)) &&
          (!issue.checksHash || issue.checksHash === checksHash)
        issue.checkedGraph = passed ? graph : undefined
      } else {
        const last = issue.protocol.at(-1)
        if (!dependenciesPassed || issue.checkedGraph !== graph || !last?.passed ||
          last.action !== 'verify' || last.version !== row.version) return conflict()
        issue.replacement = ref(row)
      }
      issue.protocol.push({ action: body.action, version: row.version, by: user, at: now(), passed, dependenciesPassed })
    }
    if (!await save(mode?.id)) return conflict()
  }
  return { ...ref(row), blocked: blocked(catalog, id, state.incidents),
    affected: affected.map(ref), scenarios: affected.filter(i => i.type === 'scenario').map(ref),
    incidents: state.incidents.filter(i => i.itemId === id).map(
      ({ inputHash, checksHash, checkedGraph, modeId, usageId, ...report }) => report)
  } satisfies StudioSafetyReport
}
