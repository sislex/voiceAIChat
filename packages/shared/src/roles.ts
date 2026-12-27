export type ProcessingMode = 'normal' | 'roles'
export type RoleKind = 'dispatcher' | 'planner' | 'worker' | 'checker'
export type StageDataType = 'text' | 'files' | 'findings' | 'verdict' | 'table'

export interface PlanStage {
  id: string
  title: string
  task: string
  result: { type: StageDataType; requirements: string[] }
  constraints: string[]
  needs: string[]
  modeId?: string
  model?: string
  access: 'read'
}

export interface TurnPlan {
  version: 1
  goal: string
  stages: PlanStage[]
}

type Answer = { kind: 'answer'; text: string }
export type RoleDispatchResult = Answer | { kind: 'forward'; reason: string }
export type RolePlanResult = Answer | { kind: 'plan'; plan: TurnPlan }
export const ROLE_LIMITS = { maxRuns: 30, maxDepth: 10 } as const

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
  if (value.kind !== 'forward') return fail('Ожидался ответ answer или forward')
  if (!nonempty(value.reason)) return fail('Не указана причина передачи запроса')
  return { ok: true, value: { kind: 'forward', reason: value.reason } }
}

const resultTypes: readonly StageDataType[] = ['text', 'files', 'findings', 'verdict', 'table']

export function parseRolePlan(text: string): Parsed<RolePlanResult> {
  const value = response(text)
  if (!value) return fail('Некорректный JSON ответа планировщика')
  if (value.kind === 'answer') return answer(value)
  const plan = value.plan
  if (value.kind !== 'plan' || !object(plan)) return fail('Ожидался ответ answer или plan')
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
    if (stage.access !== 'read') return fail(`Этап ${stage.id}: разрешён только доступ read`)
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
  return { ok: true, value: { kind: 'plan', plan: validated } }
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
