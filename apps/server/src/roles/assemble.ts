import {
  parseCheckResult, ROLE_LIMITS, type CheckResult, type PlanRunState, type PlanStage, type TurnMeta, type TurnPlan
} from '@voicechat/shared'
import { redact } from '../operator/operatorMcp.js'
import { errorReason } from '../turnRecovery.js'
import { callRole, finishRole, type RoleCallOptions, type Target } from './route.js'

export interface AssembleOptions extends RoleCallOptions {
  /** Conversation model wrapped by the turn's shared roleRunLimit. */
  target: Target
  metered?: boolean
  text: string
  plan: TurnPlan
  run: PlanRunState
  /** Full outputs keyed by stage path. */
  outputs: ReadonlyMap<string, string>
  parent?: Pick<PlanStage, 'id' | 'task' | 'result'>
  /** Running turn totals, updated in place. */
  usage: TurnMeta
}

function partial(answer: string, missing: string[]): CheckResult {
  const absent = missing.filter(item => !answer.includes(item))
  if (absent.length) answer += '\n\nНе хватает:\n' + absent.map(item => '- ' + item).join('\n')
  return { answer, complete: false, missing }
}

/** Replaces {{stageId}} marks with ready outputs verbatim, in one pass: inserted text is never expanded again. */
export function insertResults(answer: string, ready: readonly { id: string; output: string }[], plan: TurnPlan): string {
  const outputs = new Map(ready.map(item => [item.id, item.output]))
  const known = new Set(plan.stages.map(stage => stage.id))
  return answer.replace(/\{\{([\w-]+)\}\}/g, (mark, id: string) => outputs.get(id) ?? (known.has(id) ? '' : mark))
}

/** The footer is for dependent stages, including on retries. */
export function visibleOutput(raw?: string, commit?: string) {
  return commit ? raw?.split('\nВерсия: ' + commit + ', изменено файлов: ')[0] : raw
}

export async function assemble(options: AssembleOptions): Promise<CheckResult> {
  const first = await check(options)
  // One slip in the answer format must not throw away the finished stages of the whole plan.
  return typeof first === 'string' ? await check(options, first) as CheckResult : first
}

/** An error of the answer format is returned as text once, so that the caller can ask again. */
async function check(options: AssembleOptions, formatError?: string): Promise<CheckResult | string> {
  const { plan, parent, run, outputs, target, budget } = options
  let again: string | undefined
  const result = parent?.result ?? { type: 'text', requirements: [] }
  const states = new Map(run.stages.map(state => [state.id, state]))
  const ready: { id: string; title: string; type: string; output: string }[] = []
  const missing: string[] = []
  for (const stage of plan.stages) {
    const path = parent ? parent.id + '/' + stage.id : stage.id
    const state = states.get(path)
    const raw = state?.status === 'done' ? outputs.get(path) : undefined
    const output = visibleOutput(raw, state?.change?.commit)
    if (output?.trim()) ready.push({ id: stage.id, title: stage.title, type: stage.result.type, output })
    if (state?.missing?.length) missing.push(...state.missing)
    else if (!output?.trim()) {
      const reason = state?.error || (state?.status === 'cancelled' ? 'отменено' :
        state?.status === 'skipped' ? 'пропущено' : 'нет результата')
      missing.push(stage.title + ' — ' + reason)
    }
  }

  if (!ready.length) return partial('Нет готовых результатов.', missing)
  if (ready.length === 1 && ready[0].type === 'text' && result.type === 'text') {
    return missing.length ? partial(ready[0].output, missing) : { answer: ready[0].output, complete: true, missing }
  }

  const fallback = (reason: string) => partial(
    ready.map(item => item.title + '\n' + item.output).join('\n\n'), [...missing, reason])
  const depth = parent ? parent.id.split('/').length : 0
  if (budget.stopped || run.status === 'cancelled') return fallback('Проверка отменена')
  if (budget.limit() || run.status === 'budget_exhausted' || run.runs >= ROLE_LIMITS.maxRuns || depth > ROLE_LIMITS.maxDepth)
    return fallback('Достигнут лимит выполнения проверки')

  const stage = options.stages.begin('checker', parent ? parent.id + '/checker' : 'checker', run.runs + 1)
  const { row, snapshot } = stage
  Object.assign(row, { provider: target.provider, model: target.model, depth, parentStageId: parent?.id,
    request: { history: false, userMessage: !parent, answerFormat: true } })
  const usage: TurnMeta = {}
  try {
    const system = options.builtin('builtin.roles.checker') + (run.changes
      ? '\nНе упоминай статус правок и их подтверждение, сервер укажет это сам.' : '')
    const prompt = JSON.stringify({ request: parent?.task ?? (plan.stages.some(s => s.material) ? plan.goal : options.text), plan, results: ready, missing, result, changes: run.changes?.files,
      ...(formatError ? { previousAnswerRejected: formatError + '. Верни JSON-объект целиком, начиная с {"answer":' } : {}) })
    Object.assign(snapshot, { input: prompt, system, composite: true })
    row.inputBytes = Buffer.byteLength(system + prompt)
    if (!options.metered) run.runs++
    const output = await callRole(options, 'checker', target, prompt, system, stage, usage, options.usage)
    snapshot.output = output
    row.outputBytes = Buffer.byteLength(output)
    const parsed = parseCheckResult(output)
    if (!parsed.ok) {
      if (!formatError) again = parsed.error
      throw Error(parsed.error)
    }
    const value = { ...parsed.value, answer: insertResults(parsed.value.answer, ready, plan) }
    if (!value.answer.trim()) throw Error('empty answer')
    const gaps = [...new Set([...missing, ...value.missing])]
    const checked = gaps.length ? partial(value.answer, gaps) : value
    row.outcome = checked.complete ? 'answered' : 'needs_input'
    snapshot.answer = checked.answer
    return checked
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    row.outcome = 'failed'
    row.errorMessage = redact(message).slice(0, 2048)
    row.errorReason = message === 'timeout' ? 'timeout' : errorReason(message)
    return again ?? fallback('Не удалось проверить результаты')
  } finally {
    finishRole(options, target, stage, usage, options.usage)
  }
}
