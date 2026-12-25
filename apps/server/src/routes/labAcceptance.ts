import { createHash } from 'node:crypto'
import { uid } from '@sislexa/identity/server/users/auth'
import {
  costPerSolvedTask, labLane, localShare,
  type LabAcceptance, type LabAcceptanceAttempt, type LabAcceptanceHistory, type LabExperiment
} from '@voicechat/shared'
import type { FastifyInstance } from 'fastify'
import type { VoiceChatDb } from '../db/database.js'

function specHash({ spec }: LabExperiment): string {
  const tasks = [...spec.tasks].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  // Ignore object insertion order, preserving sequence within history and ordered tool checks.
  const json = JSON.stringify(tasks, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value)
  return createHash('sha256').update(json).digest('hex')
}

async function acceptance(db: VoiceChatDb, experiment: LabExperiment, hash: string): Promise<LabAcceptance> {
  const { id, spec, createdAt } = experiment
  const variants = new Map(spec.variants.map(v => [v.id, v]))
  const byTask = new Map(spec.tasks.map(task => [task.id, new Array<LabAcceptanceAttempt>()]))
  for (const run of await db.chat.listLabRuns(id)) {
    const variant = variants.get(run.variantId)!
    const lane = labLane(variant)
    const resolved = run.result.model ?? variant.model
    byTask.get(run.taskId)!.push({
      lane, status: run.status, costUsd: run.result.costUsd,
      escalated: lane === 'gemma' && labLane({ provider: variant.provider, model: resolved }) !== 'gemma'
    })
  }
  const tasks = Array.from(byTask, ([taskId, attempts]) => ({ taskId, attempts }))
  return {
    experimentId: id, date: createdAt, specHash: hash, models: [...new Set(spec.variants.map(v => v.model))],
    localShare: localShare({ tasks }), costPerSolvedTask: costPerSolvedTask({ tasks })
  }
}

export function registerLabAcceptanceRoutes(app: FastifyInstance, db: VoiceChatDb): void {
  app.get<{ Params: { id: string } }>('/api/lab/experiments/:id/acceptance', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const userId = uid(req)
    const admin = (await db.identity.getUser(userId))?.role === 'admin'
    const [experiment] = await db.chat.labAcceptanceExperiments(userId, admin, { id: req.params.id })
    if (!experiment) return reply.code(404).send({ error: 'not found' })
    return acceptance(db, experiment, specHash(experiment))
  })

  app.get<{ Querystring: { specHash?: string } }>('/api/lab/acceptance/history', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const hash = req.query.specHash
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) {
      return reply.code(400).send({ error: 'invalid_spec_hash' })
    }
    const userId = uid(req)
    const admin = (await db.identity.getUser(userId))?.role === 'admin'
    const history: LabAcceptance[] = []
    let offset = 0
    while (true) {
      const page = await db.chat.labAcceptanceExperiments(userId, admin, { offset })
      if (!page.length) break
      for (const experiment of page) {
        if (specHash(experiment) === hash) history.push(await acceptance(db, experiment, hash))
      }
      offset += page.length
    }
    return { history } satisfies LabAcceptanceHistory
  })
}
