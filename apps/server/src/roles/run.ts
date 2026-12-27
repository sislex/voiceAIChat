import {
  parseRolePlan, type PlanRunState, type TurnPlan, type TurnMeta, type LlmRequest
} from '@voicechat/shared'
import type { StartTurnRequest, TurnManagerDeps } from '../turns.js'
import { redact } from '../operator/operatorMcp.js'
import { addSpend, type RoleCallOptions, type RoleRoute, type Target } from './route.js'
import { executePlan, type PlanExecution } from './execute.js'
import { assemble } from './assemble.js'
import { runWorker } from './worker.js'

function validated(plan: unknown): TurnPlan | undefined {
  const parsed = parseRolePlan(JSON.stringify({ kind: 'plan', plan }))
  if (parsed.ok && parsed.value.kind === 'plan' && !parsed.value.plan.stages.some(s => s.id.includes('/')))
    return parsed.value.plan
}

type Source = { plan: TurnPlan; sourceMessageId: string; previous?: PlanExecution }
type Chat = TurnManagerDeps['db']['chat']

export async function savedPlan(deps: TurnManagerDeps, req: StartTurnRequest): Promise<Source | undefined> {
  const { userId, conversationId, runPlan } = req
  if (!deps.rolesMode || !deps.rolesExecute || !runPlan || req.answerWithModel || req.delegation ||
      req.labRun || req.fromQueue || typeof runPlan.messageId !== 'string') return
  const { messageId, retry = [], skip = [] } = runPlan
  if (![retry, skip].every(ids => Array.isArray(ids) && ids.every(id => typeof id === 'string'))) return
  const chat = deps.db.chat
  const message = await chat.getMessage(userId, conversationId, messageId)
  if (message?.role !== 'ai') return
  const state = message.meta?.planRun
  const original = !message.meta?.plan && state
    ? await chat.getMessage(userId, conversationId, state.sourceMessageId) : undefined
  const plan = validated(message.meta?.plan ?? (original?.role === 'ai' && original.meta?.plan))
  if (!plan) return
  const known = new Set(state?.stages.map(s => s.id) ?? plan.stages.map(s => s.id))
  if ([...retry, ...skip].some(id => !known.has(id)) || retry.some(id => skip.includes(id))) return
  const source: Source = { plan, sourceMessageId: messageId }
  if (!state || !message.meta?.turnId) return source

  const previous: PlanExecution = { state, answers: new Map(), splits: new Map() }
  const invalid = new Set([...retry, ...skip])
  // A changed input also invalidates its consumers and enclosing assemblies.
  for (const id of invalid) {
    for (const stage of state.stages) {
      if (stage.id === id && stage.parentId) invalid.add(stage.parentId)
      if (stage.needs.includes(id)) invalid.add(stage.id)
    }
  }
  const rows = await chat.planStageResults(userId, conversationId, message.meta.turnId)
  for (const row of rows ?? []) {
    if (!row.output || row.truncated) continue
    if (row.attempt === 0 && row.status === 'waiting') {
      try {
        const split = validated(JSON.parse(row.output))
        if (split) previous.splits.set(row.stageId, split)
      } catch { /* Regenerate a damaged subplan. */ }
    } else if (row.status === 'done' && !invalid.has(row.stageId) &&
        state.stages.some(s => s.id === row.stageId && s.status === 'done' && s.attempt === row.attempt)) {
      previous.answers.set(row.stageId, { kind: 'result', summary: row.summary ?? '', output: row.output })
    }
  }
  return { ...source, previous }
}

interface Options extends RoleCallOptions, Source {
  chat: Chat
  conversationId: string
  turnId: string
  text: string
  target: Target
  base: LlmRequest
  usage: TurnMeta
  parallel?: number
  workerIdleMs: number
  skip?: string[]
  mode?: Parameters<typeof runWorker>[0]['mode']
  mask: <T>(value: T) => T
  progress: (run: PlanRunState) => void
}

async function storeResults(options: Options, execution: PlanExecution) {
  const { chat, userId, conversationId, turnId, plan } = options
  const { state, answers, splits } = execution
  for (const stage of state.stages) {
    const { id: stageId, parentId, ...fields } = stage
    const spec = (parentId ? splits.get(parentId) : plan)?.stages.find(s => s.id === stageId.split('/').at(-1))
    if (!spec) continue
    const key = { conversationId, turnId, stageId, type: spec.result.type }
    // Attempt zero holds the private subplan independently of subsequent assembly attempts.
    const split = splits.get(stageId)
    if (split) await chat.recordPlanStageResult(userId, { ...key, attempt: 0, status: 'waiting',
      output: JSON.stringify(split) })
    if (stage.attempt) await chat.recordPlanStageResult(userId, { ...key, ...fields, output: answers.get(stageId)?.output })
  }
}

function outputs(execution: PlanExecution) {
  return new Map([...execution.answers].map(([id, answer]) => [id, answer.output]))
}

export async function runPlanTurn(options: Options): Promise<RoleRoute> {
  const { budget, stages, plan, target, usage, base, userId, mask, progress } = options
  const { model, provider } = target
  const safe = <T>(value: T) => mask(redact(value))
  const spend = (data: TurnMeta) => {
    addSpend(usage, data)
    options.onSpend?.({ ...usage })
  }
  budget.beginModel()
  const execution = await executePlan({
    ...options, model, metered: true,
    onChange: state => progress(safe({ ...state, status: 'running' })),
    async runStage(request, ctx) {
      const inputs = new Map<string, { title: string; output: string }>()
      request.inputs.forEach((input, i) => {
        if ('value' in input) inputs.set(ctx.stage.needs[i], { title: ctx.titles[i], output: input.value })
      })
      const worker = await runWorker({
        base: { ...base, userId }, provider, client: target.client, wrap: client => client,
        stage: ctx.stage, inputs, planStageId: ctx.path, depth: ctx.depth,
        parentStageId: ctx.parentId ? 'worker-' + ctx.parentId : 'planner',
        stages, budget, builtin: options.builtin, prices: options.prices, mode: options.mode,
        allowBrowser: false, idleMs: options.workerIdleMs
      })
      spend(worker.usage)
      const result = worker.ok ? worker.result : { kind: 'error' as const, error: worker.error }
      return { ...safe(result), costUsd: worker.usage.costUsd }
    },
    async assemble(_, ctx) {
      const local: TurnMeta = {}
      const checked = await assemble({ ...options, metered: true, usage: local, onSpend: undefined,
        run: ctx.execution.state, parent: { ...ctx.stage, id: ctx.path },
        plan: ctx.execution.splits.get(ctx.path)!, outputs: outputs(ctx.execution) })
      spend(local)
      return checked.complete
        ? { kind: 'result', output: safe(checked.answer), summary: safe(checked.answer.slice(0, 240)), costUsd: local.costUsd }
        : { kind: 'needs_input', missing: safe(checked.missing), costUsd: local.costUsd }
    }
  })
  const run = execution.state
  await storeResults(options, execution)
  const update = () => {
    run.runs = budget.roleRuns.count()
    progress(safe({ ...run, status: 'running' }))
  }
  budget.roleRuns.observe(update)
  const checked = await assemble({ ...options, metered: true, run, outputs: outputs(execution) })
  budget.roleRuns.observe()
  run.runs = budget.roleRuns.count()
  run.costUsd = usage.costUsd
  if (budget.stopped) run.status = 'cancelled'
  else if (budget.limit()) run.status = 'budget_exhausted'
  else if (!checked.complete && run.status === 'done') run.status = 'partial'
  const planRun = safe(run)
  progress(planRun)
  const role = plan.stages.length === 1 ? 'worker' : 'checker'
  return { usage, plan, planRun, answer: { role, text: safe(checked.answer),
    request: { provider, model, prompt: plan.goal, promptChars: plan.goal.length, resumed: false } } }
}
