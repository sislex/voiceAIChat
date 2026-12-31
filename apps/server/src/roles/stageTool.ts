import { randomUUID } from 'node:crypto'
import type { PlanStage, TurnMeta } from '@voicechat/shared'
import type { LlmClient } from '../claude/types.js'
import { cleanPlan } from './route.js'
import { runWorker } from './worker.js'
import { STAGE_TOOL_LIMIT, STAGE_TOOL_TIMEOUT_MS, STAGE_TOOL_WAIT_MS } from './stageToolText.js'

export interface StageToolResult { status: 'done' | 'running' | 'needs_input' | 'error'; id?: string; text?: string }
/** `fact`: what the caller knows about the page, instead of asking the panel. `skills`: chosen by the caller, so the stage does not ask for them. `plain`: the task is complete, so no skills of the mode are chosen for it, and it may take `timeoutMs` at most. */
export type StageTool = (input: { task?: string; id?: string; plain?: { timeoutMs: number }; skills?: string[]; fact?: string }) => Promise<StageToolResult>

type Worker = Parameters<typeof runWorker>[0]
interface Options extends Omit<Worker, 'stage' | 'inputs' | 'planStageId' | 'parentStageId' | 'depth' | 'client'> {
  client: LlmClient
  /** `check` or `research`: the id of its stages in the journal. */
  kind: string
  plan: (task: string) => PlanStage
  mask: <T>(value: T) => T
  onSpend: (usage: TurnMeta) => void
  waitMs?: number
  /** Changes the answer for the main model; the journal keeps what the stage itself wrote. */
  finish?: (text: string) => Promise<string>
  /**
   * Trial variants: the same task goes to these models at the same time. Their answers never reach the main model,
   * the journal keeps them for comparison. Only for stages that change nothing and share nothing.
   */
  trials?: Array<{ provider: Worker['provider']; model: string; client: LlmClient }>
  /** Asked before every task: `problem` means the stage cannot work now, so no model is called; `fact` opens its task. */
  prepare?: () => Promise<{ problem?: string; fact?: string } | undefined>
  /** For measurements: answer only when every trial has finished. In normal work a trial never delays the turn. */
  waitForTrials?: boolean
}

/** A separate read-only stage the main model calls as a tool. One call at a time: a page check shares the browser with the main model. */
export function createStageTool(options: Options): { run: StageTool; close: () => void } {
  const { kind, plan, mask, onSpend, waitMs = STAGE_TOOL_WAIT_MS, finish, trials = [], waitForTrials, prepare, ...worker } = options
  let count = 0
  let closed = false
  let running: { id: string; result: Promise<StageToolResult> } | undefined
  let cancel: (() => void) | undefined
  const client: LlmClient = { send(request, handlers) {
    const handle = options.client.send(request, handlers)
    cancel = () => handle.cancel()
    return handle
  } }
  const trialStops = new Set<() => void>()
  const startTrials = (task: string, id: string) => trials.map(async (trial, index) => {
    const client: LlmClient = { send(request, handlers) {
      const handle = trial.client.send(request, handlers)
      // The turn may end first: the journal then says that the trial was cancelled instead of losing it.
      trialStops.add(() => {
        handlers.onError('cancelled')
        handle.cancel()
      })
      return handle
    } }
    await runWorker({ ...worker, base: { ...worker.base, model: trial.model }, provider: trial.provider, client, stage: plan(task), inputs: new Map(),
      planStageId: `${id}-trial${index + 1}`, parentStageId: 'model', depth: 1, timeoutMs: STAGE_TOOL_TIMEOUT_MS, keepAnswer: kind === 'research' })
      .then(run => { if (!closed) onSpend(run.usage) }, () => { /* The journal has the failure; the turn does not depend on a trial. */ })
  })
  const start = async (request: string, plain?: { timeoutMs: number }, skills?: string[], fact?: string): Promise<StageToolResult> => {
    const ready = fact ? { fact, problem: undefined } : await prepare?.().catch(() => undefined)
    if (ready?.problem) return { status: 'error', text: ready.problem }
    const task = ready?.fact ? ready.fact + '\n\n' + request : request
    const id = kind + '-' + ++count
    try {
      const compared = startTrials(task, id)
      const run = await runWorker({ ...worker, ...(plain && { mode: undefined }), skillIds: skills, client, stage: plan(task), inputs: new Map(),
        planStageId: id, parentStageId: 'model', depth: 1, timeoutMs: plain?.timeoutMs ?? STAGE_TOOL_TIMEOUT_MS, keepAnswer: kind === 'research' })
      if (!closed) onSpend(run.usage)
      if (waitForTrials) await Promise.all(compared)
      if (!run.ok) return { status: 'error', text: run.error }
      if (run.result.kind === 'result') {
        const text = finish ? await finish(run.result.output).catch(() => run.result.kind === 'result' ? run.result.output : '') : run.result.output
        return { status: 'done', text: mask(text) }
      }
      return { status: 'needs_input', text: run.result.kind === 'needs_input' ? mask(run.result.missing.join('\n')) : 'Сузь задание: в нём больше одного вопроса.' }
    } catch (error) { return { status: 'error', text: error instanceof Error ? error.message : String(error) } }
  }
  return {
    async run({ task, id, plain, skills, fact }) {
      if (closed) return { status: 'error', text: 'Ход уже завершён.' }
      if (id && running?.id !== id) return { status: 'error', text: 'Такого задания нет: начни новое с task.' }
      if (!id && running) return { status: 'running', id: running.id, text: 'Предыдущее задание ещё идёт: дождись его по id.' }
      if (!id) {
        const text = task?.trim()
        if (!text) return { status: 'error', text: 'Нужен task: самостоятельное задание.' }
        // A task built by the server is bounded there; the limit teaches a model to keep its own short.
        if (!plain && text.length > STAGE_TOOL_LIMIT) return { status: 'error', text: `Сократи task до ${STAGE_TOOL_LIMIT} знаков.` }
        running = { id: randomUUID().slice(0, 8), result: start(text, plain, skills, fact) }
      }
      const current = running!
      let timer: ReturnType<typeof setTimeout> | undefined
      const result = await Promise.race([current.result,
        new Promise<StageToolResult>(resolve => { timer = setTimeout(() => resolve({ status: 'running', id: current.id }), waitMs) })])
      clearTimeout(timer)
      if (result.status !== 'running') running = undefined
      return result
    },
    close() {
      closed = true
      if (running) try { cancel?.() } catch { /* The runner may have disconnected. */ }
      for (const stop of trialStops) try { stop() } catch { /* Same. */ }
    }
  }
}

/** The check presses and fills things without seeing the conversation, so the earlier prohibitions of the user go with every task. */
export function pageCheckStage(page?: string, limits: readonly string[] = []) {
  const constraints = limits.length ? ['Пользователь раньше в беседе назвал эти запреты и разрешения, более поздние отменяют ранние. Часть относилась к другим просьбам: соблюдай те, что касаются действий на странице и данных. Прямая просьба в задании важнее.', ...limits.map(item => '- ' + item)] : []
  return (task: string): PlanStage => ({ ...cleanPlan(task, page).stages[0]!, constraints })
}

/** Finds the places a change needs; every service the stage gets is read-only. The server adds the source of the places it names. */
export function researchStage(task: string): PlanStage {
  return { id: 's1', title: 'Поиск мест в коде', task, access: 'read', needs: [], material: undefined,
    constraints: ['Ничего не меняй и не запускай. Начинай с поиска по всей папке, потом читай только строки вокруг найденного, а не файлы целиком.', 'Код в ответ не переписывай: его по номерам строк подставит сервер.'],
    result: { type: 'text', requirements: [
      'Сначала вывод в 1–3 предложениях: как это устроено и что нужно менять.',
      'Затем каждое место отдельной строкой точно в таком виде: «стенд 2, путь/от/папки/стенда.tsx:120-168 — что здесь и зачем». Диапазон охватывает всю функцию, блок разметки или стиль, который придётся менять, но не больше 160 строк. Не больше 12 мест, самые важные первыми.',
      'Включи всё, без чего правку не сделать: само место, обработчики, состояние и эффекты, импорты и типы пропсов, родителя, который передаёт изменяемые пропсы, похожий готовый образец, правила стилей вместе с узкой шириной, связанные тесты и истории. После ответа редактору должно хватить не больше трёх чтений.',
      'Отделяй увиденное от предположений. Чего не нашёл, назови. Если без беседы задание неоднозначно, верни needs_input с тем, чего не хватает.'
    ] } }
}
