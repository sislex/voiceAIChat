import {
  estimateCostUsd, planRunStatus, ROLE_LIMITS, type PlanRunState, type PlanStage,
  type PlanStageState, type TurnPlan, type WorkerResult
} from '@voicechat/shared'
import { redact } from '../operator/operatorMcp.js'
import type { TurnBudget } from '../turnRecovery.js'

type Answer = Extract<WorkerResult, { kind: 'result' }>
type Input = { value: string } | { missing: true }
export type StageRequest = Pick<PlanStage, 'task' | 'constraints' | 'result'> & {
  inputs: Input[]
  allowSplit: boolean
}
type Context = {
  signal: AbortSignal
  model: string
  access: PlanStage['access']
  stage: PlanStage
  path: string
  parentId?: string
  depth: number
  titles: string[]
  execution: PlanExecution
}
type Runner = (request: StageRequest, context: Context) => Promise<(WorkerResult | { kind: 'error'; error: string }) & { costUsd?: number }>

export interface PlanExecution {
  state: PlanRunState
  // Keep full answers and subplans out of public progress snapshots.
  answers: Map<string, Answer>
  splits: Map<string, TurnPlan>
}

export interface ExecuteOptions {
  plan: TurnPlan
  sourceMessageId: string
  model: string
  /** Turn integration counts actual client sends and records usage through TurnStages.
   * Standalone callbacks represent one unmetered call each. */
  metered?: boolean
  runStage: Runner
  assemble: Runner
  budget: TurnBudget
  materialTruncated?: boolean
  parallel?: number
  workspace?: Pick<Awaited<ReturnType<import('./workspace.js').PlanWorkspace['open']>>, 'head' | 'commitStage' | 'paths' | 'reset'>
  previous?: PlanExecution
  skip?: readonly string[]
  onChange?: (state: PlanRunState, execution: PlanExecution) => void
}

interface Job {
  stage: PlanStage
  state: PlanStageState
  depth: number
  children?: string[]
}

function estimate(request: StageRequest, model: string, average: number) {
  const inputTokens = Math.ceil(JSON.stringify(request).length / 3)
  // Cold start assumes a short answer. Use a fallback price for uncatalogued models.
  const baseline = estimateCostUsd(model, { inputTokens, outputTokens: 512 }) ?? (inputTokens + 512) / 100_000
  return Math.max(baseline, average)
}

const normalized = (task: string) => task.trim().replace(/\s+/g, ' ').toLowerCase()

export async function executePlan(options: ExecuteOptions): Promise<PlanExecution> {
  const { budget, model, previous, sourceMessageId, parallel = 3 } = options
  if (!Number.isInteger(parallel) || parallel < 1) throw Error('Invalid parallel limit')
  const signal = budget.cancellation.signal
  const state: PlanRunState = { sourceMessageId, status: 'running', stages: [], runs: 0, costUsd: 0 }
  const emit = () => {
    if (options.metered) state.runs = budget.roleRuns.count()
    options.onChange?.(structuredClone(state), { state, answers, splits })
  }
  const jobs = new Map<string, Job>()
  const skip = new Set(options.skip)
  const answers = new Map<string, Answer>()
  const splits = new Map<string, TurnPlan>()
  const prior = new Map(previous?.state.stages.map(s => [s.id, s]))
  const copy = options.workspace
  let writing = false
  let unsafe = false
  // Checks may leave build output or stray edits; they must not enter the next writer's commit.
  let dirty = false
  const queue = new Set<Job>()
  const active = new Set<Promise<void>>()
  let priced = 0
  let spent = 0

  function addPlan(plan: TurnPlan, parent?: Job) {
    const path = (id: string) => parent ? parent.state.id + '/' + id : id
    const depth = (parent?.depth ?? 0) + 1
    if (plan.stages.some(s => s.id.includes('/') || (s.browser && s.access !== 'read') || (s.access !== 'read' &&
        (s.access !== 'write' || !copy || parent && parent.stage.access !== 'write')) ||
        (parent && (normalized(s.task) === normalized(parent.stage.task) ||
          (s.material === 'request' && parent.stage.material !== 'request'))))) {
      throw Error('Invalid stage')
    }
    if (parent) {
      parent.children = plan.stages.map(s => path(s.id))
      splits.set(parent.state.id, plan)
    }
    for (const stage of plan.stages) {
      const id = path(stage.id)
      const answer = previous?.answers.get(id)
      const snapshot: PlanStageState = {
        id, parentId: parent?.state.id, title: stage.title, needs: stage.needs.map(path),
        status: 'waiting', attempt: prior.get(id)?.attempt ?? 0
      }
      if (copy) snapshot.access = stage.access
      if (stage.material && prior.get(id)?.materialTruncated && (answer || previous?.splits.has(id)))
        snapshot.materialTruncated = true
      const job: Job = { stage, state: snapshot, depth }
      jobs.set(id, job)
      state.stages.push(snapshot)
      if (skip.has(id)) snapshot.status = 'skipped'
      else if (answer) {
        answers.set(id, answer)
        snapshot.status = 'done'
        snapshot.summary = answer.summary
        const checkedCommit = prior.get(id)?.checkedCommit
        if (checkedCommit) snapshot.checkedCommit = checkedCommit
        const change = prior.get(id)?.change
        if (change) snapshot.change = change
        const split = previous?.splits.get(id)
        if (copy && split) addPlan(split, job)
      } else {
        const split = previous?.splits.get(id)
        if (split) addPlan(split, job)
      }
    }
  }

  function input(id: string): Input {
    const answer = answers.get(id)
    return answer ? { value: answer.output } : { missing: true }
  }

  function apply(job: Job, response: WorkerResult, allowSplit: boolean) {
    const s = job.state
    if (response.kind === 'result') {
      answers.set(s.id, { kind: 'result', summary: response.summary, output: response.output })
      s.status = 'done'
      s.summary = response.summary
    } else if (response.kind === 'needs_input') {
      s.status = 'needs_input'
      s.missing = response.missing
    } else {
      if (!allowSplit) throw Error('Split forbidden')
      addPlan(response.plan, job)
      s.status = 'waiting'
    }
  }

  async function run(job: Job, request: StageRequest, key: string) {
    const s = job.state
    s.status = 'running'
    if (!job.children && job.stage.material && options.materialTruncated) s.materialTruncated = true
    s.startedAt = Date.now()
    s.attempt++
    if (!options.metered) state.runs++
    emit()
    const writer = !job.children && job.stage.access === 'write' ? copy : undefined
    const before = writer?.head
    let cost: number | undefined
    try {
      signal.throwIfAborted()
      if (copy && dirty && (writer || job.stage.browser)) {
        await copy.reset()
        dirty = false
      }
      const invoke = job.children ? options.assemble : options.runStage
      const response = await invoke(request, {
        model, signal, access: job.children ? 'read' : job.stage.access, stage: job.stage, depth: job.depth, path: s.id, parentId: s.parentId,
        titles: (job.children ?? s.needs).map(id => jobs.get(id)!.stage.title),
        execution: { state, answers, splits }
      })
      cost = response.costUsd
      if (copy && job.stage.browser && response.kind === 'result' && !budget.stopped) {
        s.checkedCommit = copy.head
        response.output += '\nПроверен коммит ' + copy.head
      }
      if (writer && response.kind === 'result' && !budget.stopped) {
        const change = await writer.commitStage({ stageId: s.id, title: s.title })
        if (change) {
          const paths = await writer.paths()
          response.output += '\nВерсия: ' + change.commit + ', изменено файлов: ' + change.files + '\n' + paths.join('\n')
          s.change = change
        }
      }
      if (response.kind === 'error') {
        s.status = 'error'
        s.error = redact(response.error).slice(0, 2048)
      } else if (!budget.stopped) apply(job, response, request.allowSplit)
    } catch {
      s.status = 'error'
      s.error = 'Не удалось выполнить этап'
    } finally {
      if (copy && !writer && !job.children) dirty = true
      if (writer && (!answers.has(s.id) || budget.stopped)) {
        delete s.change
        try { await writer.reset(before) }
        catch {
          unsafe = true
          s.status = 'error'
          s.error = 'Не удалось восстановить рабочую копию плана'
        }
      }
      budget.settle(key, options.metered ? undefined : cost)
      if (cost != null) {
        priced++
        spent += cost
        state.costUsd = spent
        s.costUsd = (s.costUsd ?? 0) + cost
      }
      if (budget.stopped) {
        s.status = 'cancelled'
        delete s.error
      }
      s.durationMs = Date.now() - s.startedAt
      emit()
    }
  }

  // Split parents re-enter the same queue for assembly, freeing their slots for children.
  addPlan(options.plan)
  if (options.metered) budget.roleRuns.observe(emit)
  emit()
  let exhausted = false
  do {
    exhausted = false
    if (!copy) queue.clear()
    for (const job of jobs.values()) {
      if (job.state.status === 'waiting' &&
          (job.children ?? job.state.needs).every(id => answers.has(id) || skip.has(id))) queue.add(job)
    }
    // Writers and browser checks need a stable copy and exclusive access to the turn browser.
    for (const job of queue) {
      if (budget.stopped || unsafe || writing || active.size >= parallel) break
      const { stage, state: s, children } = job
      const exclusive = !children && (stage.access === 'write' || !!stage.browser)
      if (exclusive && active.size) break
      const dependencies = children ?? s.needs
      const request: StageRequest = {
        task: stage.task, constraints: [...stage.constraints], result: structuredClone(stage.result),
        inputs: dependencies.map(input), allowSplit: !children && !stage.browser && job.depth < ROLE_LIMITS.maxDepth
      }
      const key = 'role:' + crypto.randomUUID()
      const amount = estimate(request, model, priced ? spent / priced : 0)
      if (budget.limit() || !budget.reserve(key, amount)) {
        exhausted = true
        continue
      }
      if (options.metered ? budget.roleRuns.count() >= ROLE_LIMITS.maxRuns - 1 : !budget.roleRuns.take(1)) {
        budget.settle(key)
        exhausted = true
        break
      }
      queue.delete(job)
      writing = exclusive
      const pending = run(job, request, key).finally(() => {
        if (exclusive) writing = false
        active.delete(pending)
      })
      active.add(pending)
    }
    if (!active.size) break
    await Promise.race(active)
  } while (true)

  if (options.metered) budget.roleRuns.observe()
  if (unsafe) throw Error('Не удалось восстановить рабочую копию плана')
  if (budget.stopped) {
    for (const s of state.stages) if (s.status === 'waiting') s.status = 'cancelled'
    state.status = 'cancelled'
  } else {
    state.status = exhausted || budget.limit() ? 'budget_exhausted' : planRunStatus(state.stages)
  }
  emit()
  return { state, answers, splits }
}
