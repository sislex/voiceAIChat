import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { LAB_LIMITS, analyzeLabRuns, summarizeLabRuns, type LabExperimentSpec, type LlmBillingSession } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { Lab } from '../lab/runner.js'

const id = z.string().trim().min(1).max(60).regex(/^[\w.:-]+$/)
const words = z.array(z.string().trim().min(1).max(300)).min(1).max(40)
const check = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('contains'), values: words }),
  z.object({ kind: z.literal('not_contains'), values: words }),
  // The pattern is compiled the way the check runs it, so a broken one fails here and not as a failed run.
  z.object({ kind: z.literal('regex'), pattern: z.string().min(1).max(500).refine(pattern => {
    try { new RegExp(pattern, 'iu'); return true } catch { return false }
  }, 'invalid regular expression') }),
  z.object({ kind: z.literal('tools_called'), values: words }),
  z.object({ kind: z.literal('tools_ordered'), values: words }),
  z.object({ kind: z.literal('tools_forbidden'), values: words }),
  z.object({ kind: z.literal('max_tool_calls'), value: z.number().int().min(0).max(1000) })
])
export const labSpecSchema = z.object({
  name: z.string().trim().min(1).max(80),
  projectId: z.string().min(1).max(200).nullable(),
  tasks: z.array(z.object({
    id, title: z.string().trim().min(1).max(120), prompt: z.string().min(1).max(LAB_LIMITS.promptChars),
    checks: z.array(check).max(12), timeoutSeconds: z.number().int().min(10).max(3600).optional(), writes: z.boolean().optional()
  }).strict()).min(1).max(LAB_LIMITS.tasks),
  variants: z.array(z.object({
    id, title: z.string().trim().max(80).optional(), provider: z.enum(['claude', 'codex']), model: z.string().trim().min(1).max(120),
    assistantMode: z.enum(['chat', 'workspace', 'operator']),
    execTarget: z.string().min(1).max(128).regex(/^[\w-]+$/).optional(),
    disabledContext: z.array(z.string().min(1).max(200)).max(300).optional(),
    extraInstructions: z.string().max(20_000).optional()
  }).strict()).min(1).max(LAB_LIMITS.variants),
  repeats: z.number().int().min(1).max(LAB_LIMITS.repeats).optional(),
  keepConversations: z.boolean().optional(),
  localParallel: z.number().int().min(1).max(16).optional(),
  rehearsal: z.boolean().optional()
}).strict()

/**
 * Instruction laboratory API: start an experiment, watch its runs, read a run log, compare
 * variants. An experiment belongs to the user who started it and spends that user's model budget.
 */
export function registerLabRoutes(app: FastifyInstance, db: VoiceChatDb, lab: Lab,
  billingSession?: (req: FastifyRequest) => LlmBillingSession | undefined): void {
  const view = async (userId: string, experimentId: string) => {
    const experiment = await db.chat.getLabExperiment(userId, experimentId)
    if (!experiment) return null
    const runs = await db.chat.listLabRuns(experimentId)
    return { experiment, runs, summary: summarizeLabRuns(experiment.spec.variants, runs), analysis: analyzeLabRuns(experiment.spec, runs) }
  }

  app.post<{ Body: unknown }>('/api/lab/experiments', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
    const parsed = labSpecSchema.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_experiment', detail: parsed.error.issues.slice(0, 5).map(issue => `${issue.path.join('.')}: ${issue.message}`) })
    const spec = parsed.data as LabExperimentSpec
    const unique = (items: Array<{ id: string }>) => new Set(items.map(item => item.id)).size === items.length
    if (!unique(spec.tasks) || !unique(spec.variants)) return reply.code(400).send({ error: 'duplicate_id' })
    if (spec.tasks.length * spec.variants.length * (spec.repeats ?? 1) > LAB_LIMITS.runs) return reply.code(400).send({ error: 'too_many_runs', limit: LAB_LIMITS.runs })
    const userId = uid(req)
    if (spec.projectId && !await db.projects.isProjectMember(userId, spec.projectId)) return reply.code(403).send({ error: 'project_not_available' })
    if (spec.variants.some(variant => variant.assistantMode === 'operator')) {
      if ((await db.identity.getUser(userId))?.role !== 'admin') return reply.code(403).send({ error: 'operator_mode_admin_only' })
      if (!spec.projectId) return reply.code(400).send({ error: 'operator_mode_needs_project' })
    }
    const experiment = await lab.start(userId, spec, billingSession?.(req))
    return reply.code(201).send(await view(userId, experiment.id))
  })

  app.get('/api/lab/experiments', async (req) => {
    const experiments = await db.chat.listLabExperiments(uid(req))
    return { experiments: experiments.map(experiment => ({
      id: experiment.id, name: experiment.spec.name, status: experiment.status, createdAt: experiment.createdAt, finishedAt: experiment.finishedAt,
      tasks: experiment.spec.tasks.length, variants: experiment.spec.variants.map(variant => variant.id)
    })) }
  })

  app.get<{ Params: { id: string } }>('/api/lab/experiments/:id', async (req, reply) =>
    await view(uid(req), req.params.id) ?? reply.code(404).send({ error: 'not found' }))

  app.post<{ Params: { id: string } }>('/api/lab/experiments/:id/cancel', async (req, reply) =>
    await lab.cancel(uid(req), req.params.id) ? await view(uid(req), req.params.id) : reply.code(404).send({ error: 'not found' }))

  /** The full log of one run: every message of its conversation with the tool activity of each turn. */
  app.get<{ Params: { id: string; runId: string } }>('/api/lab/experiments/:id/runs/:runId/log', async (req, reply) => {
    const userId = uid(req)
    const found = await view(userId, req.params.id)
    const run = found?.runs.find(item => item.id === req.params.runId)
    if (!found || !run) return reply.code(404).send({ error: 'not found' })
    const messages = run.conversationId ? await db.chat.listMessages(userId, run.conversationId) : []
    return {
      run,
      messages: await Promise.all(messages.map(async message => {
        const service = message.role === 'ai' && run.conversationId ? await db.chat.messageServiceData(userId, run.conversationId, message.id) : null
        return {
          id: message.id, role: message.role, text: message.text, createdAt: message.createdAt,
          activity: (service?.activity ?? []).map(entry => ({
            kind: entry.kind, tool: entry.tool ?? null, summary: entry.summary, detail: entry.detail ? entry.detail.slice(0, 4000) : undefined
          }))
        }
      }))
    }
  })
}
