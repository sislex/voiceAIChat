// Парсер JSONL-потока от `codex exec --json`. Чистые функции построчного
// разбора — тестируются на фикстурах строк. Аналог streamJson.ts для Claude.
//
// Формат (codex-cli 0.x):
//   {"type":"thread.started","thread_id":"..."}
//   {"type":"turn.started"}
//   {"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"..."}}
//   {"type":"turn.completed","usage":{"input_tokens":..,"output_tokens":..}}
//   (ошибки: {"type":"error","message":".."} / {"type":"turn.failed","error":{"message":".."}})

import type { ClaudeLogEntry, TurnMeta } from './types'
import { codexThreadUsageOf } from './codexUsage'
import type { ModelCall } from './turnStages'

export type CodexStreamEvent =
  | { kind: 'session'; sessionId: string }
  | { kind: 'delta'; text: string } // потоковые токены, если codex их шлёт
  | { kind: 'message'; text: string } // завершённое сообщение агента (полный текст)
  | { kind: 'result'; meta: TurnMeta; isError: boolean; calls?: ModelCall[] }
  | { kind: 'error'; message: string }
  | { kind: 'context'; inputTokens: number }
  | { kind: 'ignore' }

/**
 * `usage` of `turn.completed` is `ThreadTokenUsage.total` — the cumulative
 * counters of the whole thread (every resumed turn included), not of this turn.
 * The parser cannot know the previous totals, so it exposes the raw numbers in
 * the usage fields (live counter) and duplicates them in `codexThreadUsage`; the
 * TurnManager turns them into the turn's own spend via `codexTurnUsage`.
 * `input_tokens` includes `cached_input_tokens` — Codex semantics.
 */
function lastInput(usage: unknown): number | undefined {
  const tokens = (usage as { last_token_usage?: { input_tokens?: number } } | undefined)?.last_token_usage?.input_tokens
  return typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : undefined
}

/** Calls of the latest turn, added by the runner from the journal of Codex. `input` includes the cached part. */
function modelCalls(usage: unknown): ModelCall[] | undefined {
  const list = (usage as { calls?: unknown } | undefined)?.calls
  if (!Array.isArray(list)) return undefined
  const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
  return list.slice(0, 300).map(item => ({ startedAt: count(item?.startedAt), durationMs: count(item?.durationMs),
    inputTokens: Math.max(0, count(item?.input) - count(item?.cached)), cacheReadTokens: count(item?.cached), outputTokens: count(item?.output) }))
}

function usageMeta(usage: unknown, fallback?: number): TurnMeta {
  const meta: TurnMeta = {}
  const u = (usage ?? {}) as Record<string, unknown>
  const total = ((u.total_token_usage ?? u) as Record<string, unknown>)
  const context = lastInput(u) ?? fallback
  if (typeof total.input_tokens === 'number') meta.inputTokens = total.input_tokens
  if (typeof total.output_tokens === 'number') meta.outputTokens = total.output_tokens
  if (typeof total.cached_input_tokens === 'number') meta.cacheReadTokens = total.cached_input_tokens
  if (typeof total.cache_write_input_tokens === 'number') meta.cacheCreationTokens = total.cache_write_input_tokens
  if (Object.keys(meta).length > 0) meta.codexThreadUsage = codexThreadUsageOf(meta)
  if (context !== undefined) meta.contextInputTokens = context
  return meta
}

/** Разбирает одну строку JSONL; null/ignore для мусора и незначимых событий. */
export function parseCodexLine(line: string): CodexStreamEvent | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  let obj: Record<string, unknown>
  try {
    obj = JSON.parse(trimmed)
  } catch {
    return null
  }

  switch (obj.type) {
    case 'thread.started':
      return typeof obj.thread_id === 'string'
        ? { kind: 'session', sessionId: obj.thread_id }
        : { kind: 'ignore' }
    case 'item.completed': {
      const item = (obj.item ?? {}) as Record<string, unknown>
      if (item.type === 'agent_message' && typeof item.text === 'string') {
        return { kind: 'message', text: item.text }
      }
      return { kind: 'ignore' }
    }
    case 'item.updated': {
      // Потоковые обновления сообщения (если появятся в будущих версиях).
      const item = (obj.item ?? {}) as Record<string, unknown>
      if (item.type === 'agent_message' && typeof item.delta === 'string') {
        return { kind: 'delta', text: item.delta }
      }
      return { kind: 'ignore' }
    }
    case 'event_msg':
    case 'token_count': {
      const payload = (obj.type === 'event_msg' ? obj.payload : obj) as { type?: string; info?: unknown } | undefined
      const inputTokens = lastInput(payload?.info)
      return payload?.type === 'token_count' && inputTokens !== undefined
        ? { kind: 'context', inputTokens } : { kind: 'ignore' }
    }
    case 'turn.completed': {
      const meta = usageMeta(obj.usage, lastInput(obj))
      if (typeof obj.num_turns === 'number') meta.numTurns = obj.num_turns
      // Codex иногда сообщает модель хода — заберём, если есть.
      if (typeof obj.model === 'string' && obj.model) meta.model = obj.model
      const calls = modelCalls(obj.usage)
      return { kind: 'result', meta, isError: false, ...(calls && { calls }) }
    }
    case 'turn.failed':
    case 'error': {
      const err = (obj.error ?? {}) as Record<string, unknown>
      const message =
        (typeof obj.message === 'string' && obj.message) ||
        (typeof err.message === 'string' && err.message) ||
        'Codex вернул ошибку'
      return { kind: 'error', message }
    }
    default:
      return { kind: 'ignore' }
  }
}

// --- Активность (режим консоли) ------------------------------------------

function truncate(s: string, n = 160): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n)}…` : t
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

/**
 * Разбирает строку в запись активности агента (панель консоли) или null для
 * незначимых строк. Терпит неизвестные типы item → 'other'.
 */
export function parseCodexActivity(line: string): ClaudeLogEntry | null {
  const raw = line.trim()
  if (!raw) return null
  let obj: Record<string, unknown>
  try {
    obj = JSON.parse(raw)
  } catch {
    return null
  }

  switch (obj.type) {
    case 'thread.started':
      return { kind: 'system', summary: 'Codex: сессия начата', raw }
    case 'turn.started':
    case 'turn.completed':
      return obj.type === 'turn.completed' ? { kind: 'result', summary: 'Готово', raw } : null
    case 'item.started': {
      const item = (obj.item ?? {}) as Record<string, unknown>
      if (item.type !== 'command_execution' && item.type !== 'mcp_tool_call') return null
      const name = item.type === 'command_execution' ? 'shell' : [item.server, item.tool].filter(Boolean).join(':') || 'mcp'
      const summary = item.type === 'command_execution' ? '$ ' + truncate(String(item.command ?? '')) : name + ': ' + truncate(safeJson(item.arguments ?? {}))
      // Completion remains tool_use for existing accounting; the UI pairs the raw lifecycle by ID.
      return { kind: 'other', summary, raw, ...(typeof item.id === 'string' ? { toolUseId: item.id } : {}) }
    }
    case 'item.completed': {
      const item = (obj.item ?? {}) as Record<string, unknown>
      const t = item.type
      if (t === 'agent_message') return null // сам ответ — в консоли не дублируем
      if (t === 'reasoning' && typeof item.text === 'string') {
        return { kind: 'thinking', summary: `💭 ${truncate(item.text)}`, detail: item.text, raw }
      }
      if (t === 'command_execution') {
        const cmd = typeof item.command === 'string' ? item.command : safeJson(item)
        const out = typeof item.aggregated_output === 'string' ? item.aggregated_output : undefined
        // `shell` — собственный запуск команды codex (аналог встроенного Bash у
        // claude): в счётчике вызовов он идёт как команда, а не как файловый тул.
        return { kind: 'tool_use', summary: `$ ${truncate(cmd)}`, detail: out, raw, tool: 'shell' }
      }
      if (t === 'mcp_tool_call') {
        const name = [item.server, item.tool].filter(Boolean).join(':') || 'mcp'
        return { kind: 'tool_use', summary: `${name}: ${truncate(safeJson(item.arguments ?? {}))}`, raw, tool: name }
      }
      if (t === 'file_change' || t === 'patch') {
        return { kind: 'tool_use', summary: `Правка файлов: ${truncate(safeJson(item))}`, raw }
      }
      if (t === 'error') {
        const m = typeof item.message === 'string' ? item.message : safeJson(item)
        return { kind: 'tool_result', summary: `✗ ошибка: ${truncate(m)}`, detail: m, raw }
      }
      return { kind: 'other', summary: typeof t === 'string' ? t : 'событие', raw }
    }
    case 'error':
    case 'turn.failed':
      return { kind: 'result', summary: 'Ошибка', raw }
    default:
      return null
  }
}
