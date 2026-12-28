import { randomUUID } from 'node:crypto'
import type { PlanStage, TurnMeta } from '@voicechat/shared'
import type { LlmClient } from '../claude/types.js'
import { cleanPlan } from './route.js'
import { runWorker } from './worker.js'
import { STAGE_TOOL_LIMIT, STAGE_TOOL_TIMEOUT_MS, STAGE_TOOL_WAIT_MS } from './stageToolText.js'

export interface StageToolResult { status: 'done' | 'running' | 'needs_input' | 'error'; id?: string; text?: string }
export type StageTool = (input: { task?: string; id?: string }) => Promise<StageToolResult>

type Worker = Parameters<typeof runWorker>[0]
interface Options extends Omit<Worker, 'stage' | 'inputs' | 'planStageId' | 'parentStageId' | 'depth' | 'client'> {
  client: LlmClient
  /** `check` or `research`: the id of its stages in the journal. */
  kind: string
  plan: (task: string) => PlanStage
  mask: <T>(value: T) => T
  onSpend: (usage: TurnMeta) => void
  waitMs?: number
}

/** A separate read-only stage the main model calls as a tool. One call at a time: a page check shares the browser with the main model. */
export function createStageTool(options: Options): { run: StageTool; close: () => void } {
  const { kind, plan, mask, onSpend, waitMs = STAGE_TOOL_WAIT_MS, ...worker } = options
  let count = 0
  let closed = false
  let running: { id: string; result: Promise<StageToolResult> } | undefined
  let cancel: (() => void) | undefined
  const client: LlmClient = { send(request, handlers) {
    const handle = options.client.send(request, handlers)
    cancel = () => handle.cancel()
    return handle
  } }
  const start = async (task: string): Promise<StageToolResult> => {
    try {
      const run = await runWorker({ ...worker, client, stage: plan(task), inputs: new Map(),
        planStageId: kind + '-' + ++count, parentStageId: 'model', depth: 1, timeoutMs: STAGE_TOOL_TIMEOUT_MS })
      if (!closed) onSpend(run.usage)
      if (!run.ok) return { status: 'error', text: run.error }
      if (run.result.kind === 'result') return { status: 'done', text: mask(run.result.output) }
      return { status: 'needs_input', text: run.result.kind === 'needs_input' ? mask(run.result.missing.join('\n')) : 'Сузь задание: в нём больше одного вопроса.' }
    } catch (error) { return { status: 'error', text: error instanceof Error ? error.message : String(error) } }
  }
  return {
    async run({ task, id }) {
      if (closed) return { status: 'error', text: 'Ход уже завершён.' }
      if (id && running?.id !== id) return { status: 'error', text: 'Такого задания нет: начни новое с task.' }
      if (!id && running) return { status: 'running', id: running.id, text: 'Предыдущее задание ещё идёт: дождись его по id.' }
      if (!id) {
        const text = task?.trim()
        if (!text) return { status: 'error', text: 'Нужен task: самостоятельное задание.' }
        if (text.length > STAGE_TOOL_LIMIT) return { status: 'error', text: `Сократи task до ${STAGE_TOOL_LIMIT} знаков.` }
        running = { id: randomUUID().slice(0, 8), result: start(text) }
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
    }
  }
}

export function pageCheckStage(page?: string) { return (task: string): PlanStage => cleanPlan(task, page).stages[0] }

/** Facts from files, logs and the knowledge base; every service the stage gets is read-only. */
export function researchStage(task: string): PlanStage {
  return { id: 's1', title: 'Поиск и чтение', task, access: 'read', needs: [], material: undefined,
    constraints: ['Ничего не меняй и не запускай. Сначала ищи, потом читай только нужные строки, а не файлы целиком.'],
    result: { type: 'text', requirements: [
      'Сначала ответ на вопрос. Затем по каждому найденному месту: путь и строки, имя функции или компонента, точный фрагмент исходного текста с отступами, без сокращений и номеров строк, и что с ним связано.',
      'Отделяй увиденное от предположений. Чего не нашёл, назови и скажи, где искал. Если без беседы задание неоднозначно, верни needs_input с тем, чего не хватает.'
    ] } }
}
