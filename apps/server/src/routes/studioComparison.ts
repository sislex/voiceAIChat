import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import { z } from 'zod'
import { labLane, type LabVariant, type LlmBillingSession, type StudioComparisonAction,
  type StudioComparisonBatch, type StudioTrial } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { Lab } from '../lab/runner.js'
import { transfer } from '../studio/transfer.js'
import type { checkLabSpec } from './lab.js'
import type { StudioLoader } from './studioExperiments.js'

const id = z.string().min(1).max(128)
const confirmedBudgetUsd = z.number().finite().nonnegative()
const tasks = z.array(z.record(z.string(), z.unknown())).min(1).max(60)
const planSchema = z.object({
  runId: id.optional(), examples: tasks, independent: tasks, dependentModeIds: z.array(id).max(20),
  targets: z.array(z.object({ provider: z.enum(['claude', 'codex']), model: z.string().trim().min(1).max(120),
    instructions: z.string().trim().min(1).max(20000).optional() }).strict()).min(1).max(6)
}).strict()
const action = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), plan: planSchema, confirmedBudgetUsd }).strict(),
  z.object({ action: z.literal('advance'), comparisonId: id, confirmedBudgetUsd }).strict(),
  z.object({ action: z.literal('recover'), comparisonId: id, confirmStrong: z.literal(true), confirmedBudgetUsd }).strict(),
  z.object({ action: z.literal('publish'), comparisonId: id, variantId: id }).strict(),
  z.object({ action: z.literal('rollback') }).strict(),
  z.object({ action: z.literal('cancel'), comparisonId: id }).strict()
])
const missing = (reply: FastifyReply) => reply.code(404).send({ error: 'not_found' })

export function registerStudioComparison(app: FastifyInstance, root: string, db: VoiceChatDb, lab: Lab,
  billing: ((req: FastifyRequest) => LlmBillingSession | undefined) | undefined, check: typeof checkLabSpec,
  load: StudioLoader) {
  const path = root + '/:id'
  app.get<{ Params: { id: string; run: string } }>(path + '/transfer/:run', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const state = await load(db, req, req.params.id)
    const run = state?.view.baseline.runs.find(r => r.id === req.params.run)
    if (!state || !run) return missing(reply)
    return await transfer(db, uid(req), state.view.baseline, run) ??
      reply.code(409).send({ error: 'verified_actions_required' })
  })

  app.post<{ Params: { id: string } }>(path + '/comparisons', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const state = await load(db, req, req.params.id)
    if (!state) return missing(reply)
    const { journal, view, key, raw } = state
    const user = uid(req)
    const parsed = action.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_comparison' })
    const input = parsed.data
    const conflict = (error: string) => reply.code(409).send({ error })
    const current = 'comparisonId' in input ? view.comparisons!.find(c => c.comparisonId === input.comparisonId) : undefined
    if ('comparisonId' in input && !current) return missing(reply)
    const active = view.trials.find(t => t.experiment.status === 'running')
    if (input.action === 'cancel') {
      if (!active || active.comparison?.comparisonId !== input.comparisonId) return conflict('not_running')
      return { cancelled: await lab.cancel(user, active.experimentId) }
    }
    if (active) return conflict('busy')
    const batches = current ? view.trials.filter(t => t.comparison?.comparisonId === current.comparisonId) : []
    const pins = batches[0]?.comparison?.modes ?? []
    for (const pin of pins) {
      const [mode] = await db.settings.personalModes(user, pin.id)
      if (!mode || mode.archived) return missing(reply)
      if (mode.version !== pin.version) return conflict('mode_changed')
      for (const batch of batches.filter(t => t.comparison?.modeId === pin.id)) {
        if (batch.runs.some(r => r.status === 'passed' && (r.result.modeSnapshot?.id !== pin.id ||
            r.result.modeSnapshot.version !== pin.version))) return conflict('mode_changed')
      }
    }
    if (input.action === 'publish' || input.action === 'rollback') {
      const history = view.previousEditions!
      if (input.action === 'publish') {
        const candidate = current!.candidates.find(c => c.variant.id === input.variantId)
        if (!candidate) return missing(reply)
        if (current!.winnerId !== input.variantId) return conflict('verification_required')
        if (view.published!.experimentId === input.comparisonId) return conflict('already_published')
        history.push(view.published!)
        journal.published = { experimentId: input.comparisonId, variant: candidate.variant }
      } else {
        const previous = history.pop()
        if (!previous) return conflict('no_previous_edition')
        journal.published = previous
      }
      journal.previousEditions = history
      if (!await db.settings.compareStudioExperiment(key, raw, JSON.stringify(journal))) return conflict('busy')
      return journal.published
    }

    if (view.remainingAttempts <= 0) return conflict('attempt_limit')
    const { spec } = view.baseline.experiment
    const base = spec.variants[0]!
    const request = input as StudioComparisonAction
    let meta: Omit<StudioComparisonBatch, 'comparisonId'>
    let variants: LabVariant[]
    let tasks = spec.tasks
    let repeats = spec.repeats
    if (request.action === 'start') {
      const { plan } = request
      const run = view.baseline.runs.find(r => r.id === plan.runId)
      if (plan.runId && !run) return missing(reply)
      const skill = run && await transfer(db, user, view.baseline, run)
      if (!skill && (run || plan.targets.some(t => !t.instructions))) return conflict('verified_actions_required')
      const modes = []
      for (const id of plan.dependentModeIds) {
        const [mode] = await db.settings.personalModes(user, id)
        if (!mode || mode.archived || mode.assistantMode !== 'chat') return missing(reply)
        modes.push({ id, version: mode.version })
      }
      if (new Set(plan.dependentModeIds).size !== plan.dependentModeIds.length ||
          plan.targets.some(t => t.model === base.model)) return conflict('invalid_targets')
      variants = plan.targets.flatMap(({ provider, model, instructions }, i) => {
        const plain = { ...base, provider, model, id: 'plain-' + i, title: model }
        const text = instructions ?? skill!.instructions[labLane(plain) === 'gemma' ? 'local' : 'small']
        return [plain, { ...plain, id: 'skill-' + i, extraInstructions: [base.extraInstructions, text].filter(Boolean).join('\n') }]
      })
      const prompts = new Set(spec.tasks.map(t => t.prompt.trim().replace(/\s+/g, ' ').toLowerCase()))
      for (const examples of [plan.examples, plan.independent]) {
        const validation = await check(db, user, { ...spec, tasks: examples, variants }, 'validate')
        if ('error' in validation) return reply.code(validation.status).send(validation.error)
        for (const t of validation.spec.tasks) {
          const prompt = t.prompt.trim().replace(/\s+/g, ' ').toLowerCase()
          if (!prompt || prompts.has(prompt) || !t.checks.some(c => c.kind !== 'technical' && c.kind !== 'claims'))
            return conflict('independent_checks_required')
          prompts.add(prompt)
        }
      }
      tasks = plan.examples
      meta = { phase: 'examples', plan, modes }
    } else {
      const first = batches[0]!
      const last = batches.at(-1)!
      const plan = first.comparison!.plan!
      variants = first.experiment.spec.variants
      if (request.action === 'recover') {
        const failed = last.runs.filter(r => r.status === 'failed')
        if (!plan.runId || last.experiment.status !== 'finished' || !failed.length || last.comparison!.phase === 'recovery' ||
            last.comparison!.phase === 'suite') return conflict('recovery_not_needed')
        tasks = last.experiment.spec.tasks.filter(t => failed.some(r => r.taskId === t.id))
        variants = [base]
        repeats = 1
        meta = { phase: 'recovery', recoveryOf: last.experimentId, modeId: last.comparison!.modeId }
      } else {
        const phase = current!.next
        if (!phase) return conflict('not_ready')
        const index = batches.filter(t => t.comparison?.phase === 'mode').length
        meta = { phase, modeId: phase === 'mode' ? plan.dependentModeIds[index] : undefined }
        if (phase === 'independent' || phase === 'mode') tasks = plan.independent
      }
      if (meta.modeId) {
        variants = variants.map(v => ({ ...v, sharedModeId: meta.modeId, capabilities: undefined }))
      }
    }
    const checked = await check(db, user, { ...spec, variants, tasks, repeats, localFirst: false,
      budgetUsd: Math.min(view.remainingUsd, request.confirmedBudgetUsd), confirmedBudgetUsd: request.confirmedBudgetUsd })
    if ('error' in checked) return reply.code(checked.status).send(checked.error)
    const reservedUsd = checked.estimate.maxCostUsd
    if (reservedUsd > view.remainingUsd) return conflict('budget_exhausted')
    const trial = (experimentId: string): StudioTrial => ({
      phase: 'comparison', experimentId, reservedUsd,
      comparison: { ...meta, comparisonId: current?.comparisonId ?? experimentId }
    })
    try {
      const experiment = await lab.start(user, checked.spec, billing?.(req), undefined, {
        key, previous: raw,
        next: trialId => JSON.stringify({ ...journal, trials: [...journal.trials, trial(trialId)] })
      })
      return reply.code(201).send(trial(experiment.id))
    } catch (error) {
      if (error instanceof Error && error.message === 'studio_trial_conflict') return conflict('busy')
      throw error
    }
  })
}
