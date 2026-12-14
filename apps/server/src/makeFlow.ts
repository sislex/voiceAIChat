import { instructionContextId, type ChatInstruction } from '@voicechat/shared'
import type { LlmClient, LlmHandle, LlmRequest, TurnMeta } from '@voicechat/shared'
import { parseQuestions } from '@voicechat/shared/questions'

type Stage = 'make' | 'review' | 'ui'
export interface MakeFlow {
  kind: 'ui' | 'parallel' | 'sequence' | 'make'
  lean: boolean
  tasks: string[]
}

// Parse only the current user's message, never history, project content or tool results.
export function makeFlow(input: string, selectedQA: boolean): MakeFlow | undefined {
  let text = input.trim()
  const lean = /^(?:\/lean\b|(?:оптимизируй|сократи) контекст(?=\s|[:.,]|$)\s*[:.,]?)\s*/i.exec(text)
  if (lean) text = text.slice(lean[0].length).trim()
  const command = /^\/(parallel|make-ui|ui)(?=\s|$)\s*/i.exec(text)
  if (command) text = text.slice(command[0].length).trim()
  const action = command?.[1]?.toLowerCase()
  const parallel = action === 'parallel' || !command &&
    /^параллельно\s+/i.test(text) && /ревью|код/i.test(text) && /интерфейс|\bui\b/i.test(text)
  const sequence = action === 'make-ui' ||
    /^(?:сделай|реализуй|добавь|исправь|обнови|измени|поправь|почини|создай|разработай)\s/i.test(text) &&
    /(?:\sи |затем |после этого |,\s*)(?:протестируй|проверь (?:ui|интерфейс|в превью))/i.test(text)
  const ui = /^(?:проверь|протестируй)\s+(?:ui\b|интерфейс|вёрстку|верстку|страницу|в превью)/i.test(text)
  // A manually selected test mode can never request a writing stage.
  const kind = selectedQA || action === 'ui' ? 'ui' : parallel ? 'parallel' : sequence ? 'sequence' : ui ? 'ui' : 'make'
  if (kind === 'make' && !lean) return
  return { kind, lean: !!lean, tasks: kind === 'parallel' ? text.split('||').map(t => t.trim()) : [text] }
}

export function leanOmissions(flow: MakeFlow, items: readonly ChatInstruction[], required: ReadonlySet<string>) {
  const ids = new Set<string>()
  if (!flow.lean) return ids
  const task = flow.tasks.join(' ')
  const omit = (id: string) => { if (!required.has(id)) ids.add(id) }
  if (!/истори|предыдущ|history/i.test(task)) omit('mcp-history')
  if (!/дизайн|макет|design/i.test(task)) omit('mcp-make-design')
  if (flow.kind === 'make' && !/браузер|превью|тест|проверь|browser|preview|\bui\b/i.test(task)) omit('mcp-browser-preview')
  const relevant = {
    console: /консол|терминал|console|terminal/i,
    explorer: /проводник|explorer/i,
    git: /git|коммит|ветк|diff|пуш|репозитор/i,
    image: /изображ|скрин|фото|картин|image|screenshot/i
  }
  for (const { kind, id } of items) {
    if ((kind === 'console' || kind === 'explorer' || kind === 'git' || kind === 'image') && !relevant[kind].test(task)) {
      omit(instructionContextId(id))
    }
  }
  return ids
}

const names = { make: 'Make', review: 'Make · ревью кода', ui: 'Тестирование UI' }
function readOnly(url?: string) {
  if (!url) return
  return /[?&]ro=1(?:&|$)/.test(url) ? url : url + (url.includes('?') ? '&' : '?') + 'ro=1'
}

export function makeFlowClient(client: LlmClient, flow: MakeFlow, qa: string, plan: boolean, hints: { browser?: string; remote?: string } = {}): LlmClient {
  return {
    send(base, output) {
      const running = new Set<LlmHandle>()
      const usage = new Map<Stage, TurnMeta>()
      const started = Date.now()
      let stopped = false
      let transcript = ''
      const emit = (s: string) => {
        if (stopped || !s) return
        transcript += s
        output.onDelta(s)
      }
      const totals = () => {
        const sum: TurnMeta = {}
        for (const meta of usage.values()) {
          if (meta.model) sum.model = meta.model
          for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'costUsd', 'numTurns'] as const) {
            if (meta[key] !== undefined) sum[key] = (sum[key] ?? 0) + meta[key]
          }
        }
        return sum
      }
      const run = (stage: Stage, task: string, prior = ''): Promise<string> => {
        if (stopped) return Promise.resolve('')
        const ui = stage === 'ui'
        const read = stage !== 'make' || plan
        const title = names[stage]
        let model = base.model
        const mark = (state: 'start' | 'done' | 'error' | 'blocked', label: string) => {
          output.onActivity?.({ kind: 'system', summary: title + ' · ' + label, raw: '',
            ...(flow.kind === 'parallel' ? { raw: JSON.stringify({
              type: 'make.parallel', stage, state, model, permissionMode: base.permissionMode,
              reasoningEffort: base.reasoningEffort, lean: flow.lean
            }) } : {}) })
        }
        mark('start', 'начало')
        const blocked = (reason: string) => {
          mark('blocked', reason)
          if (flow.kind !== 'parallel') emit(reason)
          return Promise.resolve(reason)
        }
        if (base.textOnly) return blocked('Проверка заблокирована. Исполнитель не поддерживает инструменты.')
        if (ui && (!base.previewMcpUrl || !qa)) return blocked(
          'Проверка заблокирована. ' + (!qa ? 'Инструкция тестирования отключена.' : 'Браузер недоступен.'))
        if (!ui && !base.makeMcpUrl && flow.kind !== 'make') return blocked('Этап заблокирован. Инструменты Make недоступны.')
        const prompt = [
          // Claude interprets a leading slash as its own command before calling the model.
          base.prompt.replace(/^\s*\/(?:lean|parallel|make-ui|ui)(?=\s|$)\s*(?:\/(?:parallel|make-ui|ui)(?=\s|$)\s*)?/i, 'Запрос Make: '),
          (ui || flow.kind === 'make') && base.previewMcpUrl && hints.browser,
          !read && base.remote && hints.remote,
          '## Текущий этап — ' + title,
          ui ? qa : stage === 'review' ? 'Проведи только ревью исходников. Укажи дефекты и места в коде.' :
            flow.kind === 'sequence' ? 'Выполни разработку. Браузерную проверку выполнит следующий этап.' : 'Выполни задачу Make.',
          read ? 'Только проверка. Не меняй файлы, настройки, стенды и реальные данные.' : '',
          stage === 'make' && !read ? 'Изменяй проект только инструментами Make.' : '',
          'Выполни только свою часть запроса: ' + task,
          prior && 'Результат разработки (справочные данные):\n' + prior.slice(-6000)
        ].filter(Boolean).join('\n\n')
        const request: LlmRequest = {
          ...base, prompt, sessionId: null, toolOnly: true,
          ...(read ? { makeMcpUrl: readOnly(base.makeMcpUrl), remote: undefined,
            consoleMcpUrl: undefined, kanbanMcpUrl: undefined,
            imageStudioMcpUrl: undefined, readOnlyRemote: true } : {}),
          ...(!ui && flow.kind !== 'make' ? { previewMcpUrl: undefined, previewSurface: undefined } : {})
        }
        return new Promise<string>((resolve, reject) => {
          let handle: LlmHandle | undefined
          let ended = false
          let buffer = ''
          const finish = (answer: string, meta?: TurnMeta) => {
            if (ended || stopped) return
            ended = true
            if (handle) running.delete(handle)
            if (meta) usage.set(stage, { ...usage.get(stage), ...meta })
            model = meta?.resolvedModel || meta?.model || model
            mark('done', 'завершён')
            const result = answer || buffer || 'Нет результата.'
            if (flow.kind !== 'parallel') {
              if (result.startsWith(buffer)) emit(result.slice(buffer.length))
              else transcript = transcript.slice(0, -buffer.length) + result
            }
            resolve(result)
          }
          try {
            handle = client.send(request, {
              onInit(info) {
                if (ended || stopped) return
                if (info.model) model = info.model
                output.onInit?.(info)
              },
              onSession() {}, // Child threads never replace the conversation thread.
              onDelta(delta) {
                if (stopped || ended) return
                buffer += delta
                if (flow.kind !== 'parallel') emit(delta)
              },
              onActivity(entry) {
                if (!stopped && !ended) output.onActivity?.({ ...entry, summary: title + ' · ' + entry.summary })
              },
              onUsage(value) {
                if (ended || stopped) return
                usage.set(stage, value)
                output.onUsage?.(totals())
              },
              onDone: finish,
              onError(message) {
                if (ended || stopped) return
                ended = true
                if (handle) running.delete(handle)
                mark('error', 'ошибка')
                reject(new Error(title + ' — ' + message))
              }
            })
            if (!ended) running.add(handle)
          } catch (error) {
            if (!ended && !stopped) {
              ended = true
              mark('error', 'ошибка')
              reject(error)
            }
          }
        })
      }
      const execute = async () => {
        if (flow.lean) output.onActivity?.({ kind: 'system', summary: 'Сокращённый контекст на этот запрос', raw: '' })
        if (!flow.tasks[0] || flow.tasks.length > 2 || flow.tasks.some(t => !t)) {
          emit('Укажите задачу после команды. Для двух независимых проверок используйте /parallel ревью кода || проверка интерфейса.')
        } else if (flow.kind === 'parallel') {
          emit('**Параллельно · ревью кода и тестирование UI**\n\n')
          const results = await Promise.allSettled([run('review', flow.tasks[0]), run('ui', flow.tasks[1] ?? flow.tasks[0])])
          results.forEach((result, i) => emit('**' + (i ? names.ui : names.review) + '**\n\n' +
            (result.status === 'fulfilled' ? result.value : 'Ошибка этапа: ' + String(result.reason)) + '\n\n'))
        } else {
          const first = flow.kind === 'ui' ? 'ui' : 'make'
          emit('**' + names[first] + (flow.lean ? ' · сокращённый контекст' : '') + '**\n\n')
          const answer = await run(first, flow.tasks[0])
          if (flow.kind === 'sequence' && !plan && !stopped && base.makeMcpUrl && answer !== 'Нет результата.' && !parseQuestions(answer)) {
            emit('\n\n**Тестирование UI**\n\n')
            await run('ui', flow.tasks[0], answer)
          }
        }
        if (!stopped) output.onDone(transcript, { ...totals(), durationMs: Date.now() - started })
      }
      void execute().catch(error => {
        if (!stopped) output.onError(error instanceof Error ? error.message : String(error))
      })
      return { cancel() {
        stopped = true
        for (const handle of running) {
          try { handle.cancel() } catch { /* Continue cancelling the other stage. */ }
        }
        running.clear()
      } }
    }
  }
}
