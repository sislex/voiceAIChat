import { randomUUID } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import {
  STUDIO_PLAN_STATUSES, STUDIO_REMARK_STATUSES, type StudioPlanImport, type StudioPlanRemark,
  type StudioPlanTaskUpdate, type StudioPlanVersions, type StudioPlanRemarks
} from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { findTask, readSnapshot, replaceSections, type PlanSnapshot } from '../studio/plan.js'

const title = z.string().trim().min(1)
const number = z.string().regex(/^[1-9]\d*\.[1-9]\d*$/)
const version = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const status = z.enum(STUDIO_PLAN_STATUSES)
const task = z.object({
  number, title, status, server: z.string(), ui: z.string(), check: z.string(), evidence: z.string()
}).strict()
const section = z.object({ number: version.min(1), title, tasks: z.array(task) }).strict()
const planImport: z.ZodType<StudioPlanImport> = z.union([
  z.object({ sections: z.array(section), expectedVersion: version.optional() }).strict(),
  z.object({ restoreVersion: version.min(1), expectedVersion: version }).strict()
])
const update: z.ZodType<StudioPlanTaskUpdate> = z.object({
  expectedVersion: version, status: status.optional(), evidence: z.string().optional()
}).strict().refine(value => value.status !== undefined || value.evidence !== undefined)
const text = z.string().trim().min(1).max(10000)
const createRemark = z.object({ text }).strict()
const editRemark = z.object({ text: text.optional(), status: z.enum(STUDIO_REMARK_STATUSES).optional() })
  .strict().refine(value => value.text !== undefined || value.status !== undefined)

const invalid = (reply: FastifyReply) => reply.code(400).send({ error: 'invalid_plan_request' })
const missing = (reply: FastifyReply) => reply.code(404).send({ error: 'not_found' })
const conflict = (reply: FastifyReply) => reply.code(409).send({ error: 'version_conflict' })

async function preHandler(req: FastifyRequest, reply: FastifyReply) {
  reply.header('Cache-Control', 'private, no-store')
  if (!req.user || req.user.mustChangePassword) return reply.code(401).send()
  const read = req.method === 'GET' || req.method === 'HEAD'
  if (req.user.role !== 'admin' && !(read && req.user.role === 'developer')) return missing(reply)
}

type TaskRoute = { Params: { number: string } }

export function registerStudioPlan(app: FastifyInstance, db: VoiceChatDb) {
  const root = '/api/studio/plan'
  const taskPath = root + '/tasks/:number'
  const remarksPath = taskPath + '/remarks'
  const latest = async () => readSnapshot((await db.settings.studioPlanSnapshots(true))[0])

  async function save(req: FastifyRequest, reply: FastifyReply, snapshot: PlanSnapshot, remark?: StudioPlanRemark) {
    const plan = { ...snapshot.plan, version: snapshot.plan.version + 1, author: uid(req), updatedAt: Date.now() }
    const saved = await db.settings.appendStudioPlan(plan.version, JSON.stringify({ ...snapshot, plan }))
    if (!saved) return conflict(reply)
    return remark ?? plan
  }

  app.get(root, { preHandler }, async () => (await latest()).plan)
  app.get(root + '/versions', { preHandler }, async (): Promise<StudioPlanVersions> => {
    const rows = await db.settings.studioPlanSnapshots(false)
    return { versions: rows.map(raw => readSnapshot(raw).plan) }
  })

  app.post(root + '/import', { preHandler }, async (req, reply) => {
    const parsed = planImport.safeParse(req.body)
    if (!parsed.success) return invalid(reply)
    const input = parsed.data
    const current = await latest()
    if (input.expectedVersion !== undefined && input.expectedVersion !== current.plan.version) return conflict(reply)
    let next: PlanSnapshot | null
    if ('restoreVersion' in input) {
      const archived = await db.settings.studioPlanVersion(input.restoreVersion)
      if (!archived) return missing(reply)
      next = replaceSections(current, readSnapshot(archived).plan.sections, true)
    } else {
      next = replaceSections(current, input.sections, false)
    }
    if (!next) return invalid(reply)
    return save(req, reply, next)
  })

  app.put<TaskRoute>(taskPath, { preHandler }, async (req, reply) => {
    const parsed = update.safeParse(req.body)
    if (!parsed.success) return invalid(reply)
    const current = await latest()
    const target = findTask(current.plan, req.params.number)
    if (!target) return missing(reply)
    const { expectedVersion, ...changes } = parsed.data
    if (expectedVersion !== current.plan.version) return conflict(reply)
    Object.assign(target, changes)
    return save(req, reply, current)
  })

  app.get<TaskRoute>(remarksPath, { preHandler }, async (req, reply) => {
    const current = await latest()
    if (!findTask(current.plan, req.params.number)) return missing(reply)
    return { remarks: current.remarks[req.params.number] ?? [] } satisfies StudioPlanRemarks
  })

  app.post<TaskRoute>(remarksPath, { preHandler }, async (req, reply) => {
    const parsed = createRemark.safeParse(req.body)
    if (!parsed.success) return invalid(reply)
    const current = await latest()
    if (!findTask(current.plan, req.params.number)) return missing(reply)
    const now = Date.now()
    const remark: StudioPlanRemark = {
      id: randomUUID(), text: parsed.data.text, status: 'open', author: uid(req),
      createdAt: now, updatedAt: now, updatedBy: uid(req)
    }
    const remarks = current.remarks[req.params.number] ??= []
    remarks.push(remark)
    return save(req, reply, current, remark)
  })

  app.patch<{ Params: { number: string; id: string } }>(remarksPath + '/:id', { preHandler }, async (req, reply) => {
    const parsed = editRemark.safeParse(req.body)
    if (!parsed.success) return invalid(reply)
    const current = await latest()
    if (!findTask(current.plan, req.params.number)) return missing(reply)
    const remark = current.remarks[req.params.number]?.find(item => item.id === req.params.id)
    if (!remark) return missing(reply)
    Object.assign(remark, parsed.data, { updatedBy: uid(req), updatedAt: Date.now() })
    return save(req, reply, current, remark)
  })
}
