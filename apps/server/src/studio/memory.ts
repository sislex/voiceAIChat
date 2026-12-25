import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import {
  STUDIO_MEMORY, type StudioFingerprint, type StudioMemoryChange,
  type StudioMemoryResult, type StudioRecheckReport
} from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { checkCost, exclusiveRecheck, type RecheckOptions } from './freshness.js'

const change = z.object({
  action: z.enum(['archive', 'revoke', 'delete', 'restore']),
  expectedRevision: z.number().int().positive().safe()
}).strict()

async function restore(db: VoiceChatDb, options: RecheckOptions, user: string, id: string,
  expected: number): Promise<StudioMemoryResult | null> {
  const candidate = await db.memory.candidate(user, id)
  if (!candidate?.token) return null
  const { fact, previous, parent, token } = candidate
  const result: StudioMemoryResult = { id, revision: fact.revision, state: 'archived', changed: [] }
  if (expected !== fact.revision) return { ...result, reason: 'conflict' }
  const target: StudioFingerprint = { itemId: 'memory:' + id, revision: String(expected), dependencies: [] }
  if (fact.derivedFromId) {
    const dep = { kind: 'item' as const, id: 'memory:' + fact.derivedFromId }
    if (previous !== parent) result.changed = [{ ...dep, hash: String(previous), currentHash: parent === null ? null : String(parent) }]
    if (parent !== null) target.dependencies.push({ ...dep, hash: String(parent) })
  }
  if (!candidate.allowed) return { ...result, reason: 'dependency_missing' }
  if (!options.execute) return { ...result, reason: 'tests_unavailable' }
  const now = options.now ?? Date.now
  const day = 86_400_000
  const remaining = (options.dailyBudgetUsd ?? 0) - await db.freshness.spent(Math.floor(now() / day) * day)
  if (!Number.isFinite(remaining) || remaining <= 0) return { ...result, reason: 'budget_exhausted' }
  const outcome = await options.execute(target, remaining, fact)
  if (outcome === 'budget_exhausted') return { ...result, reason: outcome }
  checkCost(outcome.costUsd, remaining)
  const report: StudioRecheckReport = {
    itemId: 'memory:' + id, revision: String(expected), trigger: 'change', checkedAt: now(),
    result: outcome.result, costUsd: outcome.costUsd
  }
  const saved = await db.memory.finishCheck(user, id, token, parent, report)
  if (saved === null) return null
  if (!saved) return { ...result, report, reason: 'conflict' }
  return outcome.result === 'passed' ? { ...result, report, state: 'active' } : { ...result, report, reason: 'failed' }
}

export function registerStudioMemory(app: FastifyInstance, db: VoiceChatDb, options: RecheckOptions = {}) {
  app.get(STUDIO_MEMORY, async req => await db.memory.held(uid(req)))
  app.post<{ Params: { id: string } }>(STUDIO_MEMORY + '/:id', async (req, reply) => {
    const parsed = change.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_change' })
    const { action, expectedRevision }: StudioMemoryChange = parsed.data
    const user = uid(req)
    const { id } = req.params
    const missing = () => reply.code(404).send({ error: 'not_found' })
    if (action === 'restore') {
      const result = await exclusiveRecheck(db, () => restore(db, options, user, id, expectedRevision))
      if (!result) return missing()
      return reply.code(result.reason ? 409 : 200).send(result)
    }
    const saved = action === 'delete' ? await db.memory.forget(user, id, expectedRevision)
      : await db.memory.hold(user, id, expectedRevision, action === 'archive' ? 'archived' : 'revoked')
    if (!saved) return missing()
    if (saved === 'conflict') return reply.code(409).send({ error: 'conflict' })
    return 'affected' in saved ? { id, state: 'forgotten', revision: expectedRevision } : saved
  })
}
