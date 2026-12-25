import { randomUUID } from 'node:crypto'
import { uid } from '@sislexa/identity/server/users/auth'
import type { ScenarioExample, ScenarioRun, StudioScenarioAction } from '@voicechat/shared'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { VoiceChatDb } from '../db/database.js'
import { collectItems, type CatalogOptions } from '../studio/itemSources.js'
import { blocked, safetyState } from '../studio/safety.js'
import { readScenario } from '../studio/scenarioLibrary.js'
import { cartId, cartSteps, checkCart, library } from '../studio/scenarios.js'
import { recordedChecks } from './recordedChecks.js'
import { plan } from './studioChecks.js'

const key = z.string().min(1).max(128)
const content = z.string().min(1).max(16000).refine(value => !!value.trim())
const state = z.object({
  quantities: z.record(z.string().max(64), z.number().int().nonnegative()),
  totalCents: z.number().int()
}).strict()
const action = z.discriminatedUnion('action', [
  z.object({ action: z.literal('favorite'), favorite: z.boolean() }).strict(),
  z.object({ action: z.literal('save'), revision: key, input: content.optional(), expected: content.optional(),
    checks: plan.shape.steps.optional(), fromRunId: key.optional() }).strict(),
  z.object({ action: z.literal('draft'), exampleId: key, currentDraft: z.string() }).strict(),
  z.object({ action: z.literal('run'), revision: key, exampleId: key, mode: z.enum(['show', 'check']),
    evidence: z.union([
      z.object({ conversationId: plan.shape.id, marker: plan.shape.marker }).strict(),
      z.object({ observations: z.array(state).length(cartSteps.length) }).strict()
    ]) }).strict()
])

export function registerStudioScenarios(app: FastifyInstance, db: VoiceChatDb, opts: CatalogOptions,
  preHandler: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) {
  app.route<{ Params: { '*': string } }>({
    method: ['GET', 'POST'], url: '/api/studio/scenarios/*', preHandler, bodyLimit: 65536,
    async handler(req, reply) {
      const user = uid(req), tenant = req.user?.account?.tenantId
      const id = req.params['*']
      const missing = () => reply.code(404).send({ error: 'item_not_found' })
      const conflict = () => reply.code(409).send({ error: 'revision_conflict' })
      const invalid = () => reply.code(400).send({ error: 'invalid_request' })
      const catalog = await collectItems(db, user, tenant, undefined, opts)
      const row = catalog?.item(id)
      if (!catalog || row?.type !== 'scenario') return missing()
      const { key, raw, saved, scenario, revision } = await readScenario(db, user, tenant, catalog, row)
      const data = library(id, scenario, revision, saved)
      if (req.method === 'GET') return data
      const parsed = action.safeParse(req.body)
      if (!parsed.success) return invalid()
      const body = parsed.data satisfies StudioScenarioAction
      if ('revision' in body && body.revision !== revision) return conflict()
      async function persist(value: unknown) {
        const next = JSON.stringify(saved)
        if (Buffer.byteLength(next) > 1024 * 1024) return reply.code(413).send({ error: 'library_full' })
        return await db.settings.compareStudioConfig(key, raw, next) ? value : conflict()
      }
      if (body.action === 'favorite') {
        saved.favorite = body.favorite
        return persist({ favorite: body.favorite })
      }
      if (body.action === 'save') {
        const run = saved.runs.find(run => run.id === body.fromRunId)
        if (body.fromRunId && !run) return missing()
        const base = run?.example ?? data.examples[0]!
        if (id === cartId && (body.checks || body.expected)) return invalid()
        const example: ScenarioExample = {
          id: randomUUID(), source: 'personal', revision, fromRunId: run?.id,
          input: body.input ?? base.input, expected: body.expected ?? base.expected,
          checks: body.checks ?? base.checks
        }
        saved.examples.unshift(example)
        return persist(example)
      }
      const example = data.examples.find(entry => entry.id === body.exampleId)
      if (!example) return missing()
      if (body.action === 'draft') {
        if (body.currentDraft.length) return reply.code(409).send({ error: 'draft_not_empty' })
        return { draft: example.input }
      }
      if (example.revision !== revision) return conflict()
      if (blocked(catalog, id, (await safetyState(db)).state.incidents))
        return reply.code(409).send({ error: 'studio_quarantined' })
      const run = { id: randomUUID(), itemId: id, revision, example, exampleId: example.id,
        at: Date.now(), mode: body.mode }
      let result: ScenarioRun
      if (id === cartId) {
        if (!('observations' in body.evidence)) return invalid()
        result = { ...run, ...checkCart(body.evidence.observations) }
      } else {
        if (!('conversationId' in body.evidence)) return invalid()
        const checks = plan.shape.steps.safeParse(example.checks)
        if (!checks.success) return reply.code(422).send({ error: 'criteria_required' })
        const { conversationId, marker } = body.evidence
        const recorded = await recordedChecks(db, user, tenant, conversationId, marker, checks.data, example.input)
        if (recorded.status !== 200) return reply.code(recorded.status).send({ error: recorded.error })
        const { passed, results, model, messageId } = recorded.value
        result = { ...run, conversationId, passed, results, model, messageId }
      }
      saved.runs.unshift(result)
      return persist(result)
    }
  })
}
