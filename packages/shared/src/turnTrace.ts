import { SHADOW_DISPATCHER_ID, type ModelCall, type StageRequest, type TurnStage } from './turnStages'
import { estimateCostUsd } from './pricing'

/** What the model did for one answer: stages, the calls inside them and their price. */
export interface TraceTool { name: string; durationMs: number | null; status: TurnStage['status']; detail: TraceDetail }
/** Address of the stored request and answer; they are kept for a limited time. */
export interface TraceDetail { stageId: string; attempt: number }
export interface TraceCall {
  id: string
  number: number
  provider: string | null
  model: string | null
  startedAt: number
  durationMs: number | null
  costUsd: number | null
  inputTokens: number | null
  cacheReadTokens: number | null
  cacheCreationTokens: number | null
  outputTokens: number | null
  given: StageRequest | null
  tools: TraceTool[]
  /** Why the call was made or what it led to. */
  reason: string
  /** Several calls in one line: the runner did not report them one by one. */
  merged: boolean
  status: TurnStage['status']
  error: string | null
  detail: TraceDetail
}
export interface TraceStage { id: string; title: string; role: TurnStage['kind']; shadow?: true; durationMs: number; costUsd: number | null; calls: TraceCall[] }
export type TraceMode = 'normal' | 'hybrid1' | 'hybrid2' | 'direct_change' | 'roles'
/** Modes in which the request of an answer can be repeated. */
/** `direct` is the one-call change of project files; it needs the files from before the answer. */
export type AnswerAttemptMode = 'normal' | 'direct' | 'roles' | 'hybrid1' | 'hybrid2'
export interface AnswerAttempt {
  id: string
  experimentId: string
  mode: AnswerAttemptMode
  provider: string
  model: string
  status: import('./lab').LabRunStatus
  error: string | null
  trace: TurnTrace | null
  /** What the attempt changed in its copy of the project; absent when it had no files. */
  files?: import('./lab').FileChanges
}
/** Project files of the original answer; `files` is null when they were not kept around it. */
export interface AnswerFiles { files: import('./lab').FileChanges | null }
export interface AnswerAttempts {
  attempts: AnswerAttempt[]
  /** `reason` says why the mode cannot be used; null when it can. */
  modes: Array<{ mode: AnswerAttemptMode; reason: string | null }>
  /** False when the answer worked with project files: attempts see them only if the server kept them, see AnswerFiles. */
  filesAvailable: boolean
}

export interface TurnTrace {
  /** Text of the request; null when its message was not found. */
  request: string | null
  model: string | null
  outcome: TurnStage['status']
  conversationId: string
  /** Name of the conversation; absent when only its stages were read. */
  title?: string
  turnId: string
  mode: TraceMode
  startedAt: number
  durationMs: number
  costUsd: number | null
  calls: number
  stages: TraceStage[]
}

const TITLES: Partial<Record<TurnStage['kind'], string>> = {
  dispatcher: 'Выбор навыков и инструкций', planner: 'План', worker: 'Исполнитель', checker: 'Проверка результата', model: 'Ответ модели', summary: 'Сводка беседы'
}
const sum = (values: Array<number | null>) => values.some(value => value != null) ? values.reduce<number>((total, value) => total + (value ?? 0), 0) : null
/** Clocks of the runner and the server differ a little. */
const SKEW_MS = 1_500

function priced(row: TurnStage, calls: ModelCall[]): Array<number | null> {
  const own = calls.map(call => estimateCostUsd(row.model ?? undefined, call) ?? null)
  const total = sum(own)
  // The price of the stage is the charged one: its calls share it in proportion to their own estimates.
  return row.costUsd == null || !total ? own.map(value => total ? value : row.costUsd != null ? row.costUsd / calls.length : null) : own.map(value => (value ?? 0) * row.costUsd! / total)
}

function callsOf(row: TurnStage, tools: TurnStage[]): Array<Omit<TraceCall, 'number'>> {
  const detail = { stageId: row.stageId, attempt: row.attempt }
  const tool = (item: TurnStage): TraceTool => ({ name: item.toolName ?? '', durationMs: item.durationMs, status: item.status, detail: { stageId: item.stageId, attempt: item.attempt } })
  const common = { provider: row.provider, model: row.model, status: row.status, error: row.errorMessage ?? null, detail }
  const list = row.calls ?? []
  if (!list.length) return [{ ...common, id: row.stageId + ':' + row.attempt, startedAt: row.startedAt, durationMs: row.durationMs, costUsd: row.costUsd ?? null,
    inputTokens: row.inputTokens, cacheReadTokens: row.cacheReadTokens ?? null, cacheCreationTokens: row.cacheCreationTokens ?? null, outputTokens: row.outputTokens,
    given: row.request ?? null, tools: tools.map(tool), reason: row.reason ?? '', merged: tools.length > 0 }]
  const costs = priced(row, list)
  const used = list.map((): TurnStage[] => [])
  for (const item of tools) {
    // A tool belongs to the latest call that had already answered when the tool started.
    const index = list.filter(call => call.startedAt + call.durationMs <= item.startedAt + SKEW_MS).length - 1
    used[Math.max(0, index)]!.push(item)
  }
  return list.map((call, index) => ({ ...common, id: `${row.stageId}:${row.attempt}:${index + 1}`, startedAt: call.startedAt, durationMs: call.durationMs, costUsd: costs[index]!,
    inputTokens: call.inputTokens, cacheReadTokens: call.cacheReadTokens, cacheCreationTokens: call.cacheCreationTokens ?? null, outputTokens: call.outputTokens,
    // Later calls of a stage get the same request plus the results of the tools before them.
    given: row.request ? index ? { ...row.request, continued: true } : row.request : null,
    tools: used[index]!.map(tool), reason: index === list.length - 1 ? row.reason ?? '' : '', merged: false,
    status: index === list.length - 1 ? row.status : 'completed', error: index === list.length - 1 ? row.errorMessage ?? null : null }))
}

export function buildTurnTrace(conversationId: string, turnId: string, rows: TurnStage[]): TurnTrace {
  const sorted = [...rows].sort((a, b) => a.startedAt - b.startedAt || a.ordinal - b.ordinal)
  // The shadow is listed last and is left out of the outcome, the time and the price of the turn.
  const ordered = sorted.filter(row => row.stageId !== SHADOW_DISPATCHER_ID), shadow = sorted.filter(row => row.stageId === SHADOW_DISPATCHER_ID)
  const models = ordered.filter(row => row.kind !== 'tool' && row.kind !== 'assembly' && row.status !== 'skipped')
  const tools = ordered.filter(row => row.kind === 'tool')
  const stages = new Map<string, TraceStage>()
  let number = 0
  for (const row of models) {
    const id = row.kind === 'worker' ? row.planStageId ?? row.stageId : row.kind
    let stage = stages.get(id)
    if (!stage) stages.set(id, stage = { id, title: row.title ?? TITLES[row.kind] ?? row.kind, role: row.kind, durationMs: 0, costUsd: null, calls: [] })
    const own = tools.filter(item => item.parentStageId ? item.parentStageId === row.stageId : row.kind === 'model' && item.attempt === row.attempt)
    stage.calls.push(...callsOf(row, own).map(call => ({ ...call, number: ++number })))
    stage.durationMs += row.durationMs ?? 0
    stage.costUsd = sum([stage.costUsd, row.costUsd ?? null])
  }
  const list = [...stages.values()]
  const startedAt = ordered[0]?.startedAt ?? 0
  const answered = models.filter(row => row.kind === 'model').at(-1) ?? models.at(-1)
  const total = { costUsd: sum(list.map(stage => stage.costUsd)), calls: number }
  for (const row of shadow) list.push({ id: `${row.stageId}:${row.attempt}`, title: row.title ?? 'Диспетчер (в тени)', role: row.kind, shadow: true, durationMs: row.durationMs ?? 0, costUsd: row.costUsd ?? null,
    calls: callsOf(row, []).map(call => ({ ...call, number: ++number })) })
  return { request: null, model: answered?.model ?? null, outcome: models.at(-1)?.status ?? 'completed', conversationId, turnId, startedAt, durationMs: Math.max(0, ...ordered.map(row => row.startedAt + (row.durationMs ?? 0) - startedAt)), costUsd: total.costUsd,
    mode: models.some(row => row.planStageId?.startsWith('change-')) ? 'direct_change' : models.some(row => ['planner', 'worker', 'checker'].includes(row.kind)) ? 'roles' : models.some(row => row.request?.outline !== undefined) ? 'hybrid2' : models.some(row => row.kind === 'dispatcher') ? 'hybrid1' : 'normal',
    calls: total.calls, stages: list }
}
