import { randomUUID } from 'node:crypto'
import type { TurnMeta } from '@voicechat/shared'
import type { LlmClient } from '../claude/types.js'
import { cleanPlan } from './route.js'
import { runWorker } from './worker.js'
import { PAGE_CHECK_LIMIT, PAGE_CHECK_TIMEOUT_MS, PAGE_CHECK_WAIT_MS } from './pageCheckTool.js'

export interface PageCheckResult { status: 'done' | 'running' | 'needs_input' | 'error'; id?: string; text?: string }
export type PageCheck = (input: { task?: string; id?: string }) => Promise<PageCheckResult>

type Worker = Parameters<typeof runWorker>[0]
interface Options extends Omit<Worker, 'stage' | 'inputs' | 'planStageId' | 'parentStageId' | 'depth' | 'client'> {
  client: LlmClient
  page?: string
  mask: <T>(value: T) => T
  onSpend: (usage: TurnMeta) => void
  waitMs?: number
}

/** One clean page check at a time: the main model and its checks share the browser session of the conversation. */
export function createPageCheck(options: Options): { check: PageCheck; close: () => void } {
  const { page, mask, onSpend, waitMs = PAGE_CHECK_WAIT_MS, ...worker } = options
  let count = 0
  let closed = false
  let running: { id: string; result: Promise<PageCheckResult> } | undefined
  let cancel: (() => void) | undefined
  const client: LlmClient = { send(request, handlers) {
    const handle = options.client.send(request, handlers)
    cancel = () => handle.cancel()
    return handle
  } }
  const start = async (task: string): Promise<PageCheckResult> => {
    try {
      const run = await runWorker({ ...worker, client, stage: cleanPlan(task, page).stages[0], inputs: new Map(),
        planStageId: 'check-' + ++count, parentStageId: 'model', depth: 1, timeoutMs: PAGE_CHECK_TIMEOUT_MS })
      if (!closed) onSpend(run.usage)
      if (!run.ok) return { status: 'error', text: run.error }
      if (run.result.kind === 'result') return { status: 'done', text: mask(run.result.output) }
      return { status: 'needs_input', text: run.result.kind === 'needs_input' ? mask(run.result.missing.join('\n')) : 'Сузь задание: проверка одной страницы.' }
    } catch (error) { return { status: 'error', text: error instanceof Error ? error.message : String(error) } }
  }
  return {
    async check({ task, id }) {
      if (closed) return { status: 'error', text: 'Ход уже завершён.' }
      if (id && running?.id !== id) return { status: 'error', text: 'Такой проверки нет: начни новую с task.' }
      if (!id && running) return { status: 'running', id: running.id, text: 'Предыдущая проверка ещё идёт: дождись её по id.' }
      if (!id) {
        const text = task?.trim()
        if (!text) return { status: 'error', text: 'Нужен task: адрес страницы и список проверок.' }
        if (text.length > PAGE_CHECK_LIMIT) return { status: 'error', text: `Сократи task до ${PAGE_CHECK_LIMIT} знаков.` }
        running = { id: randomUUID().slice(0, 8), result: start(text) }
      }
      const current = running!
      let timer: ReturnType<typeof setTimeout> | undefined
      const result = await Promise.race([current.result,
        new Promise<PageCheckResult>(resolve => { timer = setTimeout(() => resolve({ status: 'running', id: current.id }), waitMs) })])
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
