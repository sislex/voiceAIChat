import { registerModePairRoutes } from './modePairs.js'
import { studioChecks } from '../lab/checkSchema.js'
import { checkCatalog } from '../lab/checkCatalog.js'
import { registerCoverage } from '../lab/coverage.js'
import { blockOrderIssues } from '@voicechat/shared'
import { taskFromConversation } from '../turnActions.js'
import { redact } from '../operator/operatorMcp.js'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { LAB_MODELS, labModelMatches, LAB_LIMITS, labLane, analyzeLabRuns, parseModeCapabilities, sharedModeAvailable, summarizeLabRuns, type LabExperimentSpec, type LlmBillingSession } from '@voicechat/shared'
import { sharedModeViewer } from '../sharedModes/access.js'
import type { VoiceChatDb } from '../db/database.js'
import { compareStageReplays, replayInput } from '../lab/stageReplay.js'
import { registerLabJournal } from '../lab/journal.js'
import { labQuality } from '@voicechat/shared'
import { estimateLab } from '../lab/estimate.js'
import { registerStudioExperiments } from './studioExperiments.js'
import { registerAnswerAttempts } from './answerAttempts.js'
import { registerLabAcceptanceRoutes } from './labAcceptance.js'
import { rolesUnavailable, type Lab } from '../lab/runner.js'

const id = z.string().trim().min(1).max(60).regex(/^[\w.:-]+$/)
const words = z.array(z.string().trim().min(1).max(300)).min(1).max(40)
const check = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('contains'), values: words }),
  z.object({ kind: z.literal('not_contains'), values: words }),
  // The pattern is compiled the way the check runs it, so a broken one fails here and not as a failed run.
  z.object({ kind: z.literal('regex'), pattern: z.string().min(1).max(500).refine(pattern => {
    try { new RegExp(pattern, 'iu'); return true } catch { return false }
  }, 'invalid regular expression') }),
  z.object({ kind: z.literal('tool_result'), tool: words.element, contains: words.element.optional() }).strict(),
  z.object({ kind: z.literal('tools_called'), values: words }),
  z.object({ kind: z.literal('tools_ordered'), values: words }),
  z.object({ kind: z.literal('tools_forbidden'), values: words }),
  z.object({ kind: z.literal('claims') }),
  z.object({ kind: z.literal('max_tool_calls'), value: z.number().int().min(0).max(1000) })
])
export const labSpecSchema = z.object({
  name: z.string().trim().min(1).max(80),
  projectId: z.string().min(1).max(200).nullable(),
  tasks: z.array(z.object({
    id, title: z.string().trim().min(1).max(120), prompt: z.string().min(1).max(LAB_LIMITS.promptChars),
    truncated: z.boolean().optional(), expectedResult: z.string().optional(),
    history: z.array(z.object({
      role: z.enum(['user', 'ai']), text: z.string().min(1).max(LAB_LIMITS.historyMessageChars)
    }).strict()).max(LAB_LIMITS.historyMessages).optional(),
    checks: z.array(studioChecks(check)).max(12), timeoutSeconds: z.number().int().min(10).max(3600).optional(), writes: z.boolean().optional()
  }).strict()).min(1).max(LAB_LIMITS.tasks),
  variants: z.array(z.object({
    id, title: z.string().trim().max(80).optional(), provider: z.enum(['claude', 'codex']), model: z.string().trim().min(1).max(120),
    processing: z.enum(['normal', 'roles', 'dispatcher']).optional(),
    assistantMode: z.enum(['chat', 'workspace', 'operator']),
    sharedModeId: z.string().min(1).max(128).regex(/^[\w:.-]+$/).optional(),
    execTarget: z.string().min(1).max(128).regex(/^[\w-]+$/).optional(),
    disabledContext: z.array(z.string().min(1).max(200)).max(300).optional(),
    extraInstructions: z.string().max(20_000).optional(),
    capabilities: z.unknown().optional()
  }).strict()).min(1).max(LAB_LIMITS.variants),
  repeats: z.number().int().min(1).max(LAB_LIMITS.repeats).optional(),
  keepConversations: z.boolean().optional(),
  localParallel: z.number().int().min(1).max(16).optional(),
  budgetUsd: z.number().finite().nonnegative().optional(),
  localFirst: z.boolean().default(true),
  rehearsal: z.boolean().optional()
}).strict()

/**
 * Instruction laboratory API: start an experiment, watch its runs, read a run log, compare
 * variants. An experiment belongs to the user who started it and spends that user's model budget.
 */
/** An experiment with its runs, ranking and analysis; null when it is not the user's. */
export async function labExperimentView(db: VoiceChatDb, userId: string, experimentId: string) {
  const experiment = await db.chat.getLabExperiment(userId, experimentId)
  if (!experiment) return null
  const runs = await db.chat.listLabRuns(experimentId)
  return { experiment, runs, quality: labQuality(runs), summary: summarizeLabRuns(experiment.spec.variants, runs), analysis: analyzeLabRuns(experiment.spec, runs) }
}

/** Checks a spec the way the REST route does; the operator tool starts experiments through the same rules. */
export async function checkLabSpec(db: VoiceChatDb, userId: string, body: unknown, purpose: 'start' | 'validate' | 'replay' = 'start', rolesEnabled = false):
  Promise<{ spec: LabExperimentSpec; estimate: ReturnType<typeof estimateLab> } | { status: number; error: Record<string, unknown> }> {
  const parsed = labSpecSchema.extend({ confirmedBudgetUsd: z.number().finite().nonnegative().optional() }).safeParse(body)
  if (!parsed.success) return { status: 400, error: { error: 'invalid_experiment', detail: parsed.error.issues.slice(0, 5).map(issue => `${issue.path.join('.')}: ${issue.message}`) } }
  const { confirmedBudgetUsd, ...data } = parsed.data
  const spec = data as LabExperimentSpec
  if (!rolesEnabled && spec.variants.some(v => v.processing && v.processing !== 'normal'))
    return { status: 422, error: { error: 'roles_unavailable', detail: [rolesUnavailable] } }
  const unique = (items: Array<{ id: string }>) => new Set(items.map(item => item.id)).size === items.length
  if (!unique(spec.tasks) || !unique(spec.variants)) return { status: 400, error: { error: 'duplicate_id' } }
  if (spec.tasks.length * spec.variants.length * (spec.repeats ?? 1) > LAB_LIMITS.runs) return { status: 400, error: { error: 'too_many_runs', limit: LAB_LIMITS.runs } }
  if (spec.projectId && !await db.projects.isProjectMember(userId, spec.projectId)) return { status: 403, error: { error: 'project_not_available' } }
  // Local runner IDs also appear in the price catalog, outside the chat menu.
  const local = (await db.llm.listModelPrices()).filter(({ provider, model }) =>
    (provider === 'claude' || provider === 'codex') && labLane({ provider, model }) === 'gemma')
  // A draft of capabilities is checked like the mode editor checks it and stored clean.
  for (const variant of spec.variants) {
    const catalog = [...new Set([...LAB_MODELS[variant.provider],
      ...local.filter(row => row.provider === variant.provider).map(row => row.model)])]
    const matches = labModelMatches(variant.provider, variant.model, catalog)
    if (matches.length !== 1) {
      const choices = matches.length ? matches : catalog
      return { status: 422, error: { error: matches.length ? 'ambiguous_model' : 'unknown_model',
        variantId: variant.id, model: variant.model, choices, detail: ['Choose a full model ID: ' + choices.join(', ')] } }
    }
    variant.model = matches[0]!
    if (variant.capabilities === undefined) continue
    const order = variant.capabilities?.blockOrder
    if (order !== undefined) {
      const issues = blockOrderIssues(order)
      if (issues.length) return { status: 422, error: { error: 'invalid_block_order', variantId: variant.id, issues } }
    }
    const draft = parseModeCapabilities(variant.capabilities)
    if (!draft.ok) return { status: 400, error: { error: 'invalid_capabilities', variantId: variant.id, detail: draft.error } }
    variant.capabilities = draft.value
  }
  // A variant under a shared mode runs in the assistant mode of that mode, whatever the form sent.
  const viewer = spec.variants.some(variant => variant.sharedModeId) ? await sharedModeViewer(db, userId) : null
  for (const variant of spec.variants) {
    if (!variant.sharedModeId) continue
    const mode = await db.settings.getSharedMode(variant.sharedModeId)
    if (!mode || !sharedModeAvailable(mode, viewer!)) return { status: 400, error: { error: 'shared_mode_not_available', variantId: variant.id } }
    if (mode.assistantMode !== 'chat' && mode.assistantMode !== 'workspace' && mode.assistantMode !== 'operator')
      return { status: 400, error: { error: 'shared_mode_not_supported', variantId: variant.id } }
    if (mode.blockOrder) variant.baseOrder = mode.blockOrder
    variant.assistantMode = mode.assistantMode
  }
  if (spec.variants.some(variant => variant.assistantMode === 'operator')) {
    if ((await db.identity.getUser(userId))?.role !== 'admin') return { status: 403, error: { error: 'operator_mode_admin_only' } }
    if (!spec.projectId) return { status: 400, error: { error: 'operator_mode_needs_project' } }
  }
  const targets = spec.tasks.flatMap(t => t.checks.flatMap(c => 'itemId' in c ? [c.itemId, ...c.dependencies ?? []] : []))
  if (targets.length) {
    const catalog = await checkCatalog(db, userId)
    if (targets.some(id => !catalog.has(id))) return { status: 400, error: { error: 'unknown_check_item' } }
  }
  const history = spec.variants.some(variant => labLane(variant) !== 'gemma')
    ? await db.chat.recentLabCosts(userId) : []
  const estimate = estimateLab(spec, history)
  if (purpose === 'start' && estimate.paidRuns && (confirmedBudgetUsd == null || confirmedBudgetUsd < estimate.maxCostUsd))
    return { status: 409, error: { error: 'budget_not_confirmed', estimate } }
  return { spec, estimate }
}

export function registerLabRoutes(app: FastifyInstance, db: VoiceChatDb, lab: Lab,
  billingSession?: (req: FastifyRequest) => LlmBillingSession | undefined): void {
  registerLabAcceptanceRoutes(app, db)
  registerCoverage(app, db)
  registerLabJournal(app, db, lab)
  const check: typeof checkLabSpec = (database, user, body, purpose) =>
    checkLabSpec(database, user, body, purpose, lab.rolesEnabled)
  registerStudioExperiments(app, db, lab, billingSession, check)
  registerAnswerAttempts(app, db, lab, check, billingSession)
  const view = (userId: string, experimentId: string) => labExperimentView(db, userId, experimentId)

  type Params = { id: string; turnId: string; stageId: string }
  const stagePath = '/api/conversations/:id/turns/:turnId/stages/:stageId'
  const replayBody = z.object({
    provider: z.enum(['claude', 'codex']).optional(), model: z.string().trim().min(1).max(120).optional(),
    draft: z.unknown().optional()
  }).strict()

  app.post<{ Params: Params; Body: unknown; Querystring: { attempt?: string } }>(
    stagePath + '/replay', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const userId = uid(req)
      const { id, turnId, stageId } = req.params
      const history = await db.chat.turnStages(userId, id, turnId)
      if (!history) return reply.code(404).send({ error: 'not_found' })
      const parsed = replayBody.safeParse(req.body ?? {})
      const attempt = req.query.attempt === undefined ? undefined : Number(req.query.attempt)
      if (!parsed.success || (attempt !== undefined && (!Number.isSafeInteger(attempt) || attempt < 1))) {
        return reply.code(400).send({ error: 'invalid_replay' })
      }
      const stage = history.stages.filter(s => s.stageId === stageId && (attempt === undefined || s.attempt === attempt))
        .sort((a, b) => b.attempt - a.attempt)[0]
      const conflict = (code: import('@voicechat/shared').StageReplayReason) => reply.code(409).send({ error: code, code })
      if (!stage) return conflict('missing')
      if (stage.kind !== 'model') return conflict('not_model')
      const source = { conversationId: id, turnId, stageId, attempt: stage.attempt }
      const snapshot = await db.chat.replaySnapshot(userId, source)
      const input = replayInput(snapshot)
      if (typeof input === 'string') return conflict(input)
      const { provider, model, draft } = parsed.data
      // The persisted spec contains only a label. The runner resolves the source again on admission.
      const checked = await checkLabSpec(db, userId, {
        name: 'Stage replay', projectId: null, rehearsal: true,
        tasks: [{ id: 'replay', title: 'Model', prompt: 'Stage replay', checks: [] }],
        variants: [{ id: 'replay', provider: provider ?? stage.provider, model: model ?? stage.model,
          assistantMode: 'chat', capabilities: draft }]
      }, 'replay')
      if ('error' in checked) return reply.code(checked.status).send(checked.error)
      // A draft that leaves both rendered fields intact is the original configuration.
      const variant = checked.spec.variants[0]!
      if (variant.capabilities) {
        const rendered = replayInput(snapshot, variant.capabilities)
        if (typeof rendered === 'string') return conflict(rendered)
        if (input.blockOrder) variant.baseOrder = input.blockOrder
        if (rendered.system === input.system && rendered.prompt === input.prompt &&
            JSON.stringify(rendered.blockOrder) === JSON.stringify(input.blockOrder)) {
          delete variant.capabilities
        }
      }
      const experiment = await lab.start(userId, checked.spec, billingSession?.(req), source)
      const [run] = await db.chat.listLabRuns(experiment.id)
      if (!run) throw Error('missing_replay_run')
      return reply.code(201).send({ experimentId: experiment.id, run } satisfies import('@voicechat/shared').StageReplayResponse)
    })

  app.get<{ Params: Params; Querystring: { attempt?: string } }>(stagePath + '/comparison', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const userId = uid(req)
    const { id, turnId, stageId } = req.params
    const history = await db.chat.turnStages(userId, id, turnId)
    if (!history) return reply.code(404).send({ error: 'not_found' })
    const attempt = req.query.attempt === undefined ? undefined : Number(req.query.attempt)
    if (attempt !== undefined && (!Number.isSafeInteger(attempt) || attempt < 1)) {
      return reply.code(400).send({ error: 'invalid_attempt' })
    }
    const stage = history.stages.filter(s => s.stageId === stageId && (attempt === undefined || s.attempt === attempt))
      .sort((a, b) => b.attempt - a.attempt)[0]
    if (!stage) return reply.code(404).send({ error: 'not_found' })
    if (stage.kind !== 'model') return reply.code(409).send({ error: 'not_model' })
    const entries = await db.chat.stageReplayRuns(userId, id, turnId, stageId)
    return compareStageReplays(stage, attempt === undefined ? entries : entries.filter(e => e.run.source?.attempt === attempt))
  })

  app.get<{ Params: Params }>(stagePath + '/replays', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const userId = uid(req)
    const { id, turnId, stageId } = req.params
    if (!await db.chat.ownsConversation(userId, id)) return reply.code(404).send({ error: 'not_found' })
    return { replays: await db.chat.stageReplays(userId, id, turnId, stageId) } satisfies import('@voicechat/shared').StageReplaysResponse
  })

  const sourceId = z.string().min(1).max(200)
  const taskSource = z.object({ conversationId: sourceId, messageId: sourceId }).strict()
  app.post<{ Body: unknown }>('/api/lab/tasks/from-conversation', async (req, reply) => {
    const parsed = taskSource.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_source' })
    const { conversationId, messageId } = parsed.data
    const task = await taskFromConversation(db, uid(req), conversationId, messageId)
    if (typeof task === 'string') return reply.code(task === 'not_found' ? 404 : 400).send({ error: task })
    return task
  })

  registerModePairRoutes(app, db)

  app.get('/api/lab/queue', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    return lab.queue(uid(req))
  })

  app.post<{ Body: unknown }>('/api/lab/experiments/validate', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
    const checked = await check(db, uid(req), req.body, 'validate')
    if ('error' in checked) return reply.code(checked.status).send(checked.error)
    return { estimate: checked.estimate, variants: checked.spec.variants }
  })

  app.post<{ Body: unknown }>('/api/lab/experiments', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
    const userId = uid(req)
    const checked = await check(db, userId, req.body)
    if ('error' in checked) return reply.code(checked.status).send(checked.error)
    const experiment = await lab.start(userId, checked.spec, billingSession?.(req))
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
    return redact({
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
    })
  })
}
