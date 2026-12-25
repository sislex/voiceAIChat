import { createHash } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import { z } from 'zod'
import {
  labQuality, STUDIO_GOALS, type LlmBillingSession, type StudioExperimentPolicy, type StudioExperimentView,
  type StudioTrial, type StudioTrialResult, type TurnStage
} from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { Lab } from '../lab/runner.js'
import { demoExperimentKey } from '../lab/demoSource.js'
import { estimateLab } from '../lab/estimate.js'
import { replayInput } from '../lab/stageReplay.js'
import { differences, measure } from '../studio/experiments.js'
import { diagnose, singleChange, stageMetrics, verifyDependents } from '../studio/stageOptimization.js'
import { comparison } from '../studio/comparison.js'
import { registerStudioComparison } from './studioComparison.js'
import { registerStudioTrials } from './studioOptimization.js'
import type { checkLabSpec } from './lab.js'

const root = '/api/studio/experiments'
const policy = z.object({
  baselineId: z.string().regex(/^[\w-]{1,100}$/), goal: z.enum(STUDIO_GOALS),
  minQuality: z.number().min(0).max(1), maxAttempts: z.number().int().min(1).max(100),
  budgetUsd: z.number().finite().nonnegative()
}).strict()

interface Journal {
  policy: StudioExperimentPolicy
  trials: StudioTrial[]
  published?: StudioExperimentView['published']
  previousEditions?: StudioExperimentView['previousEditions']
  turns: Record<string, string>
}

function prefix(req: FastifyRequest) {
  const scope = JSON.stringify([uid(req), req.user?.account?.tenantId])
  return 'studio.experiments.v1.' + createHash('sha256').update(scope).digest('hex') + '.'
}

async function readRunSet(db: VoiceChatDb, user: string, id: string, threshold: number) {
  const experiment = await db.chat.getLabExperiment(user, id)
  if (!experiment) return null
  return measure(experiment, await db.chat.listLabRuns(id), threshold)
}

async function load(db: VoiceChatDb, req: FastifyRequest, id: string) {
  const user = uid(req)
  const key = prefix(req) + id
  const raw = await db.settings.getAppConfig(key)
  if (!raw) return null
  const journal = JSON.parse(raw) as Journal
  const { minQuality, budgetUsd, maxAttempts } = journal.policy
  const baseline = await readRunSet(db, user, id, minQuality)
  if (!baseline) return null
  const stages = new Map<string, TurnStage[]>()
  for (const run of baseline.runs) {
    const turnId = journal.turns[run.id]
    if (!run.conversationId || !turnId) continue
    const history = await db.chat.turnStages(user, run.conversationId, turnId)
    if (history) stages.set(run.id, history.stages)
  }
  const diagnoses = baseline.runs.flatMap(run => diagnose(run, baseline.runs, stages.get(run.id) ?? []))
  const trials: StudioTrialResult[] = []
  let spent = 0
  for (const trial of journal.trials) {
    const current = await readRunSet(db, user, trial.experimentId, minQuality)
    if (!current) return null
    spent += current.experiment.status === 'finished' ? current.metrics.costUsd ?? trial.reservedUsd
      : Math.max(current.metrics.costUsd ?? 0, trial.reservedUsd)
    const result = { ...trial, ...current, delta: differences(baseline.metrics, current.metrics) }
    const original = baseline.runs.find(r => r.id === trial.runId)
    if (original && (trial.phase === 'stage' || trial.phase === 'dependents')) {
      const history = stages.get(original.id) ?? []
      const target = history.find(s => s.stageId === trial.source?.stageId && s.attempt === trial.source.attempt &&
        s.turnId === trial.source.turnId)
      if (trial.phase === 'stage') {
        result.delta = differences(target ? stageMetrics(target) : {}, current.metrics)
      } else {
        const conversation = current.runs[0]?.conversationId
        const repeated = conversation && await db.chat.turnStages(user, conversation)
        const dependencies = target ? verifyDependents(history, target, repeated ? repeated.stages : []) : []
        result.delta = differences(measure(baseline.experiment, [original], minQuality).metrics, current.metrics)
        trials.push({ ...result, dependencies, meetsQuality: current.meetsQuality && !!target &&
          dependencies.every(d => d.status === 'completed') })
        continue
      }
    }
    trials.push(result)
  }
  const attempts = trials.filter(t => {
    const { evaluated, infrastructure } = labQuality(t.runs)
    return t.experiment.status !== 'finished' || evaluated > 0 || !infrastructure
  }).length
  const view: StudioExperimentView = { ...journal.policy, baseline, trials, diagnoses,
    remainingAttempts: Math.max(0, maxAttempts - attempts), remainingUsd: Math.max(0, budgetUsd - spent) }
  view.comparisons = trials.filter(t => t.comparison?.plan).map(t => comparison(view, t.experimentId))
  view.published = journal.published ?? { experimentId: id, variant: baseline.experiment.spec.variants[0]! }
  view.previousEditions = journal.previousEditions ?? []
  return { view, journal, raw, key }
}

export type StudioLoader = typeof load

export function registerStudioExperiments(app: FastifyInstance, db: VoiceChatDb, lab: Lab,
  billing: ((req: FastifyRequest) => LlmBillingSession | undefined) | undefined, check: typeof checkLabSpec) {
  const missing = (reply: FastifyReply) => reply.code(404).send({ error: 'not_found' })
  app.get(root, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    return { baselineIds: await db.settings.studioExperimentKeys(prefix(req)) }
  })
  app.get<{ Params: { id: string } }>(root + '/:id', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    return (await load(db, req, req.params.id))?.view ?? missing(reply)
  })
  app.post(root, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const parsed = policy.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_policy' })
    const { baselineId, minQuality } = parsed.data
    const base = await readRunSet(db, uid(req), baselineId, minQuality)
    if (!base) return missing(reply)
    const { spec, status } = base.experiment
    if (status !== 'finished' || !base.runs.length || base.runs.some(r => r.source) ||
        spec.variants.length !== 1 || spec.projectId || spec.variants[0]!.sharedModeId ||
        spec.variants[0]!.assistantMode !== 'chat' || spec.tasks.some(t => !t.checks.length)) {
      return reply.code(409).send({ error: 'invalid_baseline' })
    }
    const turns: Record<string, string> = {}
    for (const run of base.runs) {
      if (!run.conversationId) continue
      const turnId = (await db.chat.turnStages(uid(req), run.conversationId))?.turnId
      if (turnId) turns[run.id] = turnId
    }
    const raw = JSON.stringify({ policy: parsed.data, trials: [], turns })
    if (!await db.settings.compareStudioExperiment(prefix(req) + baselineId, null, raw))
      return reply.code(409).send({ error: 'already_frozen' })
    return reply.code(201).send(parsed.data)
  })

  registerStudioComparison(app, root, db, lab, billing, check, load)
  registerStudioTrials(app, root, async (req, reply, id, input) => {
    const state = await load(db, req, id)
    if (!state) return missing(reply)
    const { journal, view, key, raw } = state
    const conflict = (error: string) => reply.code(409).send({ error })
    if (view.trials.some(t => t.experiment.status === 'running')) return conflict('busy')
    if (!view.remainingAttempts) return conflict('attempt_limit')
    const { spec } = view.baseline.experiment
    const base = spec.variants[0]!
    const phase = input.phase
    const previous = 'previousId' in input ? view.trials.find(t => t.experimentId === input.previousId) : undefined
    if ('previousId' in input) {
      if (!previous) return missing(reply)
      if (previous.phase !== (phase === 'full' ? 'dependents' : 'stage') || !previous.meetsQuality)
        return conflict('verification_required')
    }
    const runId = input.phase === 'stage' ? input.runId : previous?.runId
    const source = input.phase === 'stage' ? input.source : previous?.source
    const original = view.baseline.runs.find(r => r.id === runId)
    const variant = 'variant' in input ? input.variant : previous!.experiment.spec.variants[0]!
    if (phase === 'dependents' && base.capabilities && !variant.capabilities)
      variant.capabilities = base.capabilities
    if (variant.sharedModeId || variant.assistantMode !== 'chat' || variant.execTarget !== base.execTarget)
      return conflict('incompatible_variant')
    const focused = phase === 'stage' || phase === 'dependents'
    const tasks = focused ? spec.tasks.filter(t => t.id === original?.taskId) : spec.tasks
    const user = uid(req)
    const replay = phase === 'stage' ? source : undefined
    if (replay && !view.diagnoses.some(d => d.runId === runId && d.source.turnId === replay.turnId &&
      d.source.conversationId === replay.conversationId && d.source.stageId === replay.stageId &&
      d.source.attempt === replay.attempt)) return missing(reply)
    const demo = !!spec.rehearsal && view.baseline.experiment.id ===
      await db.settings.getAppConfig(demoExperimentKey(req.user?.account?.tenantId ?? ''))
    // The isolated model stage selects an action. Only the subsequent phases receive a read grant.
    const checked = await check(db, user, {
      ...spec, tasks: demo && replay ? tasks.map(task => ({ ...task,
        checks: [{ kind: 'regex', pattern: '^\\s*Read\\s* variants: [variant], repeats: focused ? 1 : spec.repeats,
      rehearsal: replay ? true : spec.rehearsal, budgetUsd: view.remainingUsd,
      confirmedBudgetUsd: input.confirmedBudgetUsd
    })
    if ('error' in checked) return reply.code(checked.status).send(checked.error)
    let reservedUsd = checked.estimate.maxCostUsd
    if (replay) {
      const next = checked.spec.variants[0]!
      if (!singleChange(base, next) || (next.execTarget && next.execTarget !== 'none')) return conflict('single_change_required')
      const snapshot = await db.chat.replaySnapshot(user, replay)
      const before = replayInput(snapshot)
      if (typeof before === 'string') return conflict(before)
      const after = next.model === base.model ? replayInput(snapshot, next.capabilities) : before
      if (typeof after === 'string') return conflict(after)
      if (next.model === base.model && after.system === before.system && after.prompt === before.prompt)
        return conflict('no_effect')
      // Model-only replay must preserve the rendered snapshot byte for byte.
      if (next.model !== base.model) delete next.capabilities
      const estimate = estimateLab({ ...checked.spec, tasks: [{ ...tasks[0]!, prompt: after.system + after.prompt }] })
      reservedUsd = Math.max(reservedUsd, estimate.maxCostUsd)
      if (reservedUsd > input.confirmedBudgetUsd) return reply.code(409).send({ error: 'budget_not_confirmed', estimate })
    }
    if (reservedUsd > view.remainingUsd) return conflict('budget_exhausted')
    const trial = (experimentId: string): StudioTrial => ({
      phase, runId, source, previousId: previous?.experimentId, experimentId, reservedUsd
    })
    try {
      const experiment = await lab.start(user, checked.spec, billing?.(req), replay, {
        key, previous: raw,
        demoSource: !!spec.rehearsal && !replay && view.baseline.experiment.id ===
          await db.settings.getAppConfig(demoExperimentKey(req.user?.account?.tenantId ?? '')),
        next: trialId => JSON.stringify({ ...journal, trials: [...journal.trials, trial(trialId)] })
      })
      return reply.code(201).send(trial(experiment.id))
    } catch (error) {
      if (error instanceof Error && error.message === 'studio_trial_conflict') return conflict('busy')
      throw error
    }
  })
}
 }] })) : tasks, variants: [variant], repeats: focused ? 1 : spec.repeats,
      rehearsal: replay ? true : spec.rehearsal, budgetUsd: view.remainingUsd,
      confirmedBudgetUsd: input.confirmedBudgetUsd
    })
    if ('error' in checked) return reply.code(checked.status).send(checked.error)
    let reservedUsd = checked.estimate.maxCostUsd
    if (replay) {
      const next = checked.spec.variants[0]!
      if (!singleChange(base, next) || (next.execTarget && next.execTarget !== 'none')) return conflict('single_change_required')
      const snapshot = await db.chat.replaySnapshot(user, replay)
      const before = replayInput(snapshot)
      if (typeof before === 'string') return conflict(before)
      const after = next.model === base.model ? replayInput(snapshot, next.capabilities) : before
      if (typeof after === 'string') return conflict(after)
      if (next.model === base.model && after.system === before.system && after.prompt === before.prompt)
        return conflict('no_effect')
      // Model-only replay must preserve the rendered snapshot byte for byte.
      if (next.model !== base.model) delete next.capabilities
      const estimate = estimateLab({ ...checked.spec, tasks: [{ ...tasks[0]!, prompt: after.system + after.prompt }] })
      reservedUsd = Math.max(reservedUsd, estimate.maxCostUsd)
      if (reservedUsd > input.confirmedBudgetUsd) return reply.code(409).send({ error: 'budget_not_confirmed', estimate })
    }
    if (reservedUsd > view.remainingUsd) return conflict('budget_exhausted')
    const trial = (experimentId: string): StudioTrial => ({
      phase, runId, source, previousId: previous?.experimentId, experimentId, reservedUsd
    })
    try {
      const experiment = await lab.start(user, checked.spec, billing?.(req), replay, {
        key, previous: raw,
        demoSource: !!spec.rehearsal && !replay && view.baseline.experiment.id ===
          await db.settings.getAppConfig(demoExperimentKey(req.user?.account?.tenantId ?? '')),
        next: trialId => JSON.stringify({ ...journal, trials: [...journal.trials, trial(trialId)] })
      })
      return reply.code(201).send(trial(experiment.id))
    } catch (error) {
      if (error instanceof Error && error.message === 'studio_trial_conflict') return conflict('busy')
      throw error
    }
  })
}
