export type ProcessingMode = 'normal' | 'roles' | 'dispatcher'
/** What the dispatcher chose for a turn: who answers and with which part of the conversation. */
export interface TurnDispatch {
  path: 'answer' | 'worker' | 'plan'
  modeName?: string
  skills: string[]
  history: 'none' | 'recent' | 'search'
  /** Earlier messages given to the worker. */
  messages: number
  data: string[]
  reason: string
  durationMs: number
  costUsd: number | null
}
export type RoleKind = 'dispatcher' | 'planner' | 'worker' | 'checker'
export type StageDataType = 'text' | 'files' | 'findings' | 'verdict' | 'table'

export interface PlanStage {
  id: string
  title: string
  task: string
  material?: 'request'
  result: { type: StageDataType; requirements: string[] }
  constraints: string[]
  needs: string[]
  modeId?: string
  model?: string
  access: 'read' | 'write'
  browser?: true
  /** A self-contained page check: the worker gets the request and the browser, nothing else. */
  clean?: true
}

export interface TurnPlan {
  version: 1
  goal: string
  stages: PlanStage[]
}

/** Why a plan waits for the user, or why it did not, and what stages like these used to cost. */
export interface PlanForecast {
  reason: 'writes' | 'cost' | 'cheap' | 'unknown'
  /** Above this price a plan that changes nothing is shown as well. */
  limitUsd: number
  costUsd?: number
  durationMs?: number
  /** How many earlier stages the numbers come from. */
  samples?: number
}

export type PlanStageStatus = 'waiting' | 'queued' | 'running' | 'done' | 'needs_input' | 'error' | 'skipped' | 'cancelled'

export interface PlanStageState {
  /** Nested stages use paths such as s1/s2. */
  id: string
  parentId?: string
  title: string
  /** Dependencies at the same level. */
  needs: string[]
  status: PlanStageStatus
  access?: PlanStage['access']
  /** HEAD served to a completed browser stage. */
  checkedCommit?: string
  /** Omitted when the stage made no changes. */
  change?: { commit: string; files: number; additions: number; deletions: number }
  attempt: number
  startedAt?: number
  durationMs?: number
  costUsd?: number
  materialTruncated?: boolean
  summary?: string
  missing?: string[]
  /** Human-readable reason without secrets. */
  error?: string
}

export interface PlanChangedFile {
  path: string
  status: 'added' | 'modified' | 'deleted'
  additions: number
  deletions: number
  binary?: boolean
}

export interface PlanChanges {
  operationId: string
  status: 'pending' | 'applying' | 'applied' | 'reverting' | 'reverted' | 'conflict' | 'failed'
  baseCommit: string
  headCommit: string
  /** At most ROLE_LIMITS.maxChangedFiles entries. */
  files: PlanChangedFile[]
  truncated?: true
  conflicts?: string[]
  error?: string
}

/** POST /api/conversations/:id/plan-changes/:operationId */
export interface PlanChangesRequest { action: 'apply' | 'revert' }
export interface PlanChangesResponse { changes: PlanChanges }

/** GET /api/conversations/:id/plan-changes/:operationId/diff */
export interface PlanChangesDiffQuery { path: string }
export interface PlanChangesDiffResponse { path: string; diff: string; truncated: boolean }

export interface PlanRunState {
  /** Assistant message containing the plan. */
  sourceMessageId: string
  status: 'running' | 'done' | 'partial' | 'budget_exhausted' | 'cancelled'
  stages: PlanStageState[]
  changes?: PlanChanges
  runs: number
  costUsd?: number
}

export type WorkerResult =
  | { kind: 'result'; summary: string; output: string }
  | { kind: 'needs_input'; missing: string[] }
  | { kind: 'split'; plan: TurnPlan }

export interface CheckResult {
  answer: string
  complete: boolean
  missing: string[]
}

type Answer = { kind: 'answer'; text: string }
type Forward = { kind: 'forward'; reason: string }
/** `plan` asks for the planner: without it the request goes straight to the main model. */
export type RoleDispatchResult = Answer | (Forward & { plan?: true }) | { kind: 'clean' }
export type RolePlanResult = Answer | Forward | { kind: 'plan'; plan: TurnPlan }
export const ROLE_LIMITS = { maxRuns: 30, maxDepth: 10, maxChangedFiles: 300 } as const

export function planChangedFiles(files: readonly PlanChangedFile[]): Pick<PlanChanges, 'files' | 'truncated'> {
  return files.length > ROLE_LIMITS.maxChangedFiles
    ? { files: files.slice(0, ROLE_LIMITS.maxChangedFiles), truncated: true }
    : { files: [...files] }
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }
const fail = (error: string) => ({ ok: false, error } as const)
const nonempty = (v: unknown): v is string => typeof v === 'string' && !!v.trim()
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(nonempty)
const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function response(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const value: unknown = JSON.parse(text.slice(start, end + 1))
    return object(value) ? value : null
  } catch { return null }
}

function answer(value: Record<string, unknown>): Parsed<Answer> {
  return nonempty(value.text) ? { ok: true, value: { kind: 'answer', text: value.text } }
    : fail('Пустой текст ответа')
}

export function parseRoleDispatch(text: string): Parsed<RoleDispatchResult> {
  const value = response(text)
  if (!value) return fail('Некорректный JSON ответа диспетчера')
  if (value.kind === 'answer') return answer(value)
  if (value.kind === 'clean') return { ok: true, value: { kind: 'clean' } }
  if (value.kind !== 'forward') return fail('Ожидался ответ answer или forward')
  const parsed = forward(value)
  return parsed.ok && value.plan === true ? { ok: true, value: { ...parsed.value, plan: true } } : parsed
}

function forward(value: Record<string, unknown>): Parsed<Forward> {
  if (!nonempty(value.reason)) return fail('Не указана причина передачи запроса')
  return { ok: true, value: { kind: 'forward', reason: value.reason } }
}

const resultTypes: readonly StageDataType[] = ['text', 'files', 'findings', 'verdict', 'table']

interface PlanParseOptions { write?: boolean }

export function parseRolePlan(text: string, options: PlanParseOptions = {}): Parsed<RolePlanResult> {
  const value = response(text)
  if (!value) return fail('Некорректный JSON ответа планировщика')
  if (value.kind === 'answer') return answer(value)
  if (value.kind === 'forward') return forward(value)
  const plan = value.plan
  if (value.kind !== 'plan' || !object(plan)) return fail('Ожидался ответ answer, forward или plan')
  const parsed = validatePlan(plan, options)
  return parsed.ok ? { ok: true, value: { kind: 'plan', plan: parsed.value } } : parsed
}

function validatePlan(plan: Record<string, unknown>, options: PlanParseOptions): Parsed<TurnPlan> {
  if (plan.version !== 1 || !nonempty(plan.goal)) return fail('Нужны версия плана 1 и непустая цель')
  if (!Array.isArray(plan.stages) || !plan.stages.length || plan.stages.length > ROLE_LIMITS.maxRuns)
    return fail(`В плане должно быть от 1 до ${ROLE_LIMITS.maxRuns} этапов`)

  const ids = new Set<string>()
  const stages: PlanStage[] = []
  for (const stage of plan.stages) {
    if (!object(stage) || !nonempty(stage.id)) return fail('У этапа нет id')
    if (ids.has(stage.id)) return fail(`Повтор id этапа: ${stage.id}`)
    ids.add(stage.id)
    if (!nonempty(stage.title) || !nonempty(stage.task)) return fail(`Этап ${stage.id}: нужны название и задание`)
    if (stage.material !== undefined && stage.material !== 'request') return fail(`Этап ${stage.id}: неверный material`)
    if (stage.access !== 'read' && !(options.write === true && stage.access === 'write'))
      return fail(`Этап ${stage.id}: разрешён только доступ read`)
    if (stage.browser !== undefined && (stage.browser !== true || stage.access !== 'read'))
      return fail(`Этап ${stage.id}: browser допустим только как true при доступе read`)
    if (!strings(stage.constraints) || !strings(stage.needs)) return fail(`Этап ${stage.id}: неверные constraints или needs`)
    if ((stage.modeId !== undefined && !nonempty(stage.modeId)) || (stage.model !== undefined && !nonempty(stage.model)))
      return fail(`Этап ${stage.id}: неверный modeId или model`)
    const result = stage.result
    const type = object(result) && resultTypes.find(t => t === result.type)
    if (!type) return fail(`Этап ${stage.id}: неизвестный тип результата`)
    if (!strings(result.requirements) || !result.requirements.length) return fail(`Этап ${stage.id}: нужны непустые требования к результату`)
    stages.push({
      id: stage.id, title: stage.title, task: stage.task, access: stage.access,
      constraints: stage.constraints, needs: stage.needs, result: { type, requirements: result.requirements },
      ...(stage.browser === true ? { browser: true as const } : {}),
      ...(stage.clean === true && stage.browser === true ? { clean: true as const } : {}),
      ...(stage.material === 'request' ? { material: stage.material } : {}),
      ...(stage.modeId ? { modeId: stage.modeId } : {}),
      ...(stage.model ? { model: stage.model } : {})
    })
  }
  for (const stage of stages) {
    const missing = stage.needs.find(id => !ids.has(id))
    if (missing) return fail(`Этап ${stage.id}: неизвестный id в needs: ${missing}`)
  }
  const validated: TurnPlan = { version: 1, goal: plan.goal, stages }
  if (!planWaves(validated).length) return fail('Цикл зависимостей в плане')
  return { ok: true, value: validated }
}

/** Preserve declaration order within each wave. An unschedulable graph has no valid schedule. */
export function planWaves(plan: TurnPlan): PlanStage[][] {
  const waves: PlanStage[][] = []
  const done = new Set<string>()
  let pending = plan.stages
  while (pending.length) {
    const ready = pending.filter(stage => stage.needs.every(id => done.has(id)))
    if (!ready.length) return []
    waves.push(ready)
    for (const stage of ready) done.add(stage.id)
    pending = pending.filter(stage => !done.has(stage.id))
  }
  return waves
}

export function parseWorkerResult(text: string, options: PlanParseOptions = {}): Parsed<WorkerResult> {
  const value = response(text)
  if (!value) return fail('Некорректный JSON ответа исполнителя')
  if (value.kind === 'result') {
    const { summary, output } = value
    if (!nonempty(summary) || !nonempty(output)) return fail('Нужны краткий итог и непустой результат этапа')
    return { ok: true, value: { kind: 'result', summary, output } }
  }
  if (value.kind === 'needs_input') {
    const { missing } = value
    if (!strings(missing) || !missing.length) return fail('Укажите, каких данных не хватает')
    return { ok: true, value: { kind: 'needs_input', missing } }
  }
  if (value.kind === 'split') {
    if (!object(value.plan)) return fail('Для разбиения этапа нужен план')
    const parsed = validatePlan(value.plan, options)
    return parsed.ok ? { ok: true, value: { kind: 'split', plan: parsed.value } } : parsed
  }
  return fail('Ожидался ответ result, needs_input или split')
}

export function parseCheckResult(text: string): Parsed<CheckResult> {
  const value = response(text)
  if (!value) return fail('Некорректный JSON ответа проверяющего')
  const { answer, complete, missing } = value
  if (!nonempty(answer)) return fail('Пустой текст ответа')
  if (typeof complete !== 'boolean') return fail('Признак полноты ответа должен быть логическим')
  if (!strings(missing)) return fail('Нужен список недостающих данных без пустых строк')
  return { ok: true, value: { answer, complete, missing } }
}

export function readyStages(plan: TurnPlan, states: readonly PlanStageState[]): PlanStage[] {
  const statuses = new Map(states.map(state => [state.id, state.status]))
  return plan.stages.filter(stage =>
    (statuses.get(stage.id) ?? 'waiting') === 'waiting' &&
    stage.needs.every(id => statuses.get(id) === 'done'))
}

export function blockedBy(plan: TurnPlan, states: readonly PlanStageState[], id: string): string[] {
  const done = new Set(states.filter(state => state.status === 'done').map(state => state.id))
  const stages = new Map(plan.stages.map(stage => [stage.id, stage]))
  const blockers = new Set<string>()
  function visit(current: string) {
    for (const need of stages.get(current)?.needs ?? []) {
      if (done.has(need) || blockers.has(need)) continue
      blockers.add(need)
      visit(need)
    }
  }
  visit(id)
  return [...blockers]
}

/** Final outcome only. Cancellation and budget exhaustion are explicit run events. */
export function planRunStatus(states: readonly PlanStageState[]): 'done' | 'partial' {
  return states.length && states.every(state => state.status === 'done') ? 'done' : 'partial'
}
