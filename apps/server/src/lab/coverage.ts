import type { FastifyInstance } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import { z } from 'zod'
import type { LabAffectedResponse, LabCoverage, LabCoverageCheck, LabCoverageDetail, LabCoverageRow,
  LabStatusCounts } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { checkCatalog } from './checkCatalog.js'
import { targetId } from './checkSchema.js'
import { aggregateStatus, checkStatus } from './checkStatus.js'

const query = z.object({
  scope: z.enum(['item', 'mode', 'stage', 'scenario']).default('item'),
  limit: z.coerce.number().int().min(1).max(100).default(10)
})
const revision = z.union([z.number().int().nonnegative(), z.string().min(1).max(200)]).transform(String)
const change = z.object({ itemId: targetId, fromRevision: revision, toRevision: revision }).strict()
const counts = (): LabStatusCounts => ({ passed: 0, failed: 0, stale: 0, missing: 0 })

async function coverage(db: VoiceChatDb, userId: string, options?: z.infer<typeof query>) {
  const [catalog, runs] = await Promise.all([checkCatalog(db, userId), db.chat.labCoverageRuns(userId)])
  const current = new Map(Array.from(catalog, ([id, entry]) => [id, entry.revision]))
  const latest = new Map<string, LabCoverageCheck[]>()
  const seen = new Set<string>()
  const trend: LabCoverage['trend'] = []
  for (const { run, spec, checks } of runs) {
    const task = spec.tasks.find(t => t.id === run.taskId)
    const variant = spec.variants.find(v => v.id === run.variantId)
    if (!task || !variant) continue
    const point = counts()
    for (const [position, last] of checks.entries()) {
      if (last.kind !== 'technical' && run.status !== 'passed' && run.status !== 'failed') continue
      const index = last.index ?? position
      const expected = task.checks[index]
      if (!expected) continue
      const itemId = 'itemId' in expected ? expected.itemId : variant.sharedModeId ?? 'stage:model'
      const item = catalog.get(itemId)
      if (!item || (options && options.scope !== item.scope)) continue
      const status = checkStatus(last, current)
      point[status]++
      // Repeating the same case supersedes its older verdict, including across experiments.
      const key = JSON.stringify([spec.projectId, task.id, task.prompt, task.history, variant, index, expected])
      if (seen.has(key)) continue
      seen.add(key)
      const list = latest.get(itemId) ?? []
      list.push({ itemId, experimentId: run.experimentId, runId: run.id, taskId: task.id,
        variantId: variant.id, index, expected, last, status })
      latest.set(itemId, list)
    }
    if (options && trend.length < options.limit && run.finishedAt != null && Object.values(point).some(Boolean))
      trend.push({ runId: run.id, finishedAt: run.finishedAt, counts: point })
  }
  function row(itemId: string): LabCoverageRow {
    const { scope, revision } = catalog.get(itemId)!
    return { itemId, scope, revision, status: aggregateStatus((latest.get(itemId) ?? []).map(c => c.status)) }
  }
  return { latest, catalog, row, trend }
}

export function registerCoverage(app: FastifyInstance, db: VoiceChatDb) {
  app.get('/api/lab/coverage', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const parsed = query.safeParse(req.query)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_coverage_query' })
    const { scope } = parsed.data
    const { catalog, row, trend } = await coverage(db, uid(req), parsed.data)
    const summary: LabCoverage = { scope, counts: counts(), items: [], gaps: [], trend }
    for (const [id, item] of catalog) {
      if (item.scope !== scope) continue
      const entry = row(id)
      summary.items.push(entry)
      summary.counts[entry.status]++
      if (entry.status === 'missing') summary.gaps.push(id)
    }
    return summary
  })
  app.get<{ Params: { itemId: string } }>('/api/lab/coverage/:itemId', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const { itemId } = req.params
    const { catalog, row, latest } = await coverage(db, uid(req))
    if (!catalog.has(itemId)) return reply.code(404).send({ error: 'not_found' })
    return { ...row(itemId), checks: latest.get(itemId) ?? [] } satisfies LabCoverageDetail
  })
  app.post('/api/lab/coverage/affected', async (req, reply) => {
    const parsed = change.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_revision_change' })
    const { itemId, fromRevision, toRevision } = parsed.data
    const { catalog, latest } = await coverage(db, uid(req))
    if (!catalog.has(itemId)) return reply.code(404).send({ error: 'not_found' })
    const affected = fromRevision === toRevision ? [] : [...latest.values()].flat()
      .filter(c => c.last.revisions?.[itemId] === fromRevision)
    return { affected } satisfies LabAffectedResponse
  })
}
