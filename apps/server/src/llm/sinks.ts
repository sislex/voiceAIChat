// Приёмник потока CLI: разбор stream-json/JSONL, накопление usage, session_id и
// человеческие тексты ошибок — отдельно от СПОСОБА получить поток. Локальный
// spawn (claude/claudeCli.ts, codex/codexCli.ts) и HTTP-исполнитель
// (llm/remoteClient.ts) кормят один и тот же приёмник строками stdout/stderr и
// кодом выхода, поэтому события хода не зависят от транспорта.

import {
  createUsageAccumulator,
  parseCodexActivity,
  parseCodexLine,
  parseStreamJsonActivity,
  parseStreamJsonLine,
  type ModelCall,
  type TurnMeta
} from '@voicechat/shared'
import type { LlmStreamHandlers } from '../claude/types.js'

export interface LlmStreamSink {
  /** Строка stdout CLI (stream-json у claude, JSONL у codex). */
  line(line: string): void
  /** Фрагмент stderr: им объясняется ненулевой код выхода. */
  stderrChunk(chunk: string): void
  /** Процесс завершился; null — убит сигналом. */
  exit(code: number | null): void
  /** Ошибка запуска/транспорта — текст уже человеческий. */
  fail(message: string): void
  /** Ход отменён или брошен: дальнейшие события игнорируются. */
  detach(): void
}

/** Общее для обоих CLI: ровно один финал (onDone|onError) и накопление stderr. */
function sinkCore(handlers: LlmStreamHandlers): {
  finished(): boolean
  stderr(): string
  stderrChunk(chunk: string): void
  fail(message: string): void
  done(text: string, meta?: TurnMeta): void
  detach(): void
} {
  let finished = false
  let stderr = ''
  return {
    finished: () => finished,
    stderr: () => stderr,
    stderrChunk: (chunk) => {
      stderr += chunk
    },
    fail: async (message) => {
      if (finished) return
      finished = true
      await handlers.onError(message)
    },
    done: async (text, meta) => {
      if (finished) return
      finished = true
      await handlers.onDone(text, meta)
    },
    detach: () => {
      finished = true
    }
  }
}

/** Ненулевой код claude: пробуем распознать «не залогинен» по stderr. */
export function describeClaudeExit(code: number | null, stderr: string): string {
  const s = stderr.trim()
  if (/log ?in|not logged|authenticat|unauthor|credential/i.test(s)) {
    return 'Похоже, вход в Claude не выполнен. Выполните `claude login` в терминале.'
  }
  return `Claude CLI завершился с кодом ${code}${s ? `: ${s}` : ''}`
}

/** Only these fixed diagnostics may cross a model API hop without a runner frame. */
export function promptSizeFailure(message: string): string | undefined {
  if (/\bE2BIG\b/.test(message)) return 'E2BIG'
  const legacyLimit = 'systemPrompt must be a string of at most 100000 characters'
  if (message.includes(legacyLimit)) return legacyLimit
}

/** Reason frame of the public model API: the conversation's previous run is still finishing. */
export const MODEL_API_THREAD_BUSY = 'model_api_thread_busy'
export const THREAD_BUSY_MESSAGE = 'Предыдущий ответ в этой беседе ещё завершается. Дождитесь его окончания и отправьте сообщение снова.'

export function describeCodexExit(code: number | null, stderr: string): string {
  const s = stderr.trim()
  if (s.includes(MODEL_API_THREAD_BUSY)) return THREAD_BUSY_MESSAGE
  if (/log ?in|not logged|authenticat|unauthor|credential/i.test(s)) {
    return 'Похоже, вход в Codex не выполнен. Выполните `codex login` в терминале.'
  }
  return `Codex CLI завершился с кодом ${code}${s ? `: ${s}` : ''}`
}

/** Приёмник потока `claude -p --output-format stream-json`. */
export function createClaudeSink(handlers: LlmStreamHandlers): LlmStreamSink {
  const core = sinkCore(handlers)
  // Живые счётчики токенов: суммируем usage-события, дубли не рассылаем.
  const usageAcc = createUsageAccumulator()
  let lastUsageJson = ''
  // Input of the latest model call: the result line only carries the sum over all calls of the
  // turn, which overstates the context fill of a turn with tools several times over.
  let lastCallInput: number | undefined
  // One entry per message of the model; the next one starts when the tools before it have answered.
  const calls = new Map<string, ModelCall>()
  let waitingSince = Date.now()
  return {
    line: async (line) => {
      // Параллельно: активность для режима консоли (только если запрошена).
      if (handlers.onActivity) {
        const entry = parseStreamJsonActivity(line)
        if (entry) handlers.onActivity(entry)
      }
      if (line.includes('"tool_result"')) waitingSince = Date.now()
      const ev = parseStreamJsonLine(line)
      if (!ev) return
      switch (ev.kind) {
        case 'session':
          await handlers.onSession(ev.sessionId)
          if (ev.init) handlers.onInit?.(ev.init)
          break
        case 'delta':
          if (!core.finished()) await handlers.onDelta(ev.text)
          break
        case 'usage': {
          {
            const call = (ev.usage.inputTokens ?? 0) + (ev.usage.cacheReadTokens ?? 0) + (ev.usage.cacheCreationTokens ?? 0)
            if (call > 0) lastCallInput = call
            const id = ev.messageId ?? [...calls.keys()].at(-1) ?? ''
            const known = calls.get(id), startedAt = known?.startedAt ?? waitingSince
            calls.set(id, { startedAt, durationMs: Math.max(0, Date.now() - startedAt),
              inputTokens: ev.usage.inputTokens ?? known?.inputTokens ?? 0, cacheReadTokens: ev.usage.cacheReadTokens ?? known?.cacheReadTokens ?? 0,
              cacheCreationTokens: ev.usage.cacheCreationTokens ?? known?.cacheCreationTokens ?? 0, outputTokens: ev.usage.outputTokens ?? known?.outputTokens ?? 0 })
          }
          if (core.finished() || !handlers.onUsage) break
          const total = usageAcc.add(ev)
          const json = JSON.stringify(total)
          if (json !== lastUsageJson) {
            lastUsageJson = json
            handlers.onUsage(total)
          }
          break
        }
        case 'result':
          if (ev.sessionId) await handlers.onSession(ev.sessionId)
          if (ev.isError) core.fail(ev.text || 'Claude вернул ошибку')
          else {
            if (ev.meta.costUsd != null) ev.meta.claudeSessionCostUsd = ev.meta.costUsd
            if (calls.size) handlers.onCalls?.([...calls.values()])
            core.done(ev.text, lastCallInput !== undefined ? { ...ev.meta, contextInputTokens: lastCallInput } : ev.meta)
          }
          break
        default:
          break
      }
    },
    stderrChunk: core.stderrChunk,
    exit: (code) => {
      if (core.finished()) return
      // Чистое завершение без result-строки — отдаём пустой ответ.
      if (code === 0) core.done('')
      else core.fail(describeClaudeExit(code, core.stderr()))
    },
    fail: core.fail,
    detach: core.detach
  }
}

/** Приёмник потока `codex exec --json`. */
export function createCodexSink(handlers: LlmStreamHandlers): LlmStreamSink {
  const core = sinkCore(handlers)
  let acc = '' // накопленный текст ответа (agent_message)
  let lastMeta: TurnMeta | undefined
  let contextInputTokens: number | undefined
  return {
    line: async (line) => {
      if (handlers.onActivity) {
        const entry = parseCodexActivity(line)
        if (entry) handlers.onActivity(entry)
      }
      const ev = parseCodexLine(line)
      if (!ev) return
      switch (ev.kind) {
        case 'session':
          await handlers.onSession(ev.sessionId)
          break
        case 'delta':
        // Полное сообщение агента: показываем как дельту и копим для финала.
        case 'message':
          acc += ev.text
          if (!core.finished()) await handlers.onDelta(ev.text)
          break
        case 'context':
          contextInputTokens = ev.inputTokens
          break
        case 'result':
          if (contextInputTokens !== undefined) ev.meta.contextInputTokens ??= contextInputTokens
          lastMeta = ev.meta
          // `codex exec --json` сообщает точный usage в turn.completed. Он не
          // даёт промежуточных token-событий, но итог всё равно проводим через
          // общий live-канал до done, чтобы UI и TurnManager получили счётчики.
          if (!ev.isError && handlers.onUsage && Object.keys(ev.meta).length > 0) {
            handlers.onUsage(ev.meta)
          }
          if (ev.calls?.length) handlers.onCalls?.(ev.calls)
          if (ev.isError) core.fail('Codex вернул ошибку')
          else core.done(acc, lastMeta)
          break
        case 'error':
          core.fail(ev.message)
          break
        default:
          break
      }
    },
    stderrChunk: core.stderrChunk,
    exit: (code) => {
      if (core.finished()) return
      if (code === 0) core.done(acc, lastMeta)
      else core.fail(describeCodexExit(code, core.stderr()))
    },
    fail: core.fail,
    detach: core.detach
  }
}

/** Приёмник по виду CLI. */
export function createSink(kind: 'claude' | 'codex', handlers: LlmStreamHandlers): LlmStreamSink {
  return kind === 'codex' ? createCodexSink(handlers) : createClaudeSink(handlers)
}
