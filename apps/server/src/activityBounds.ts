import type { ClaudeLogEntry } from '@voicechat/shared/types'

/** Limit the serialized UTF-8 entry, including duplicate raw/detail tool output. */
export function boundedActivity(entry: ClaudeLogEntry): ClaudeLogEntry {
  const max = 64 * 1024
  const size = Buffer.byteLength(JSON.stringify(entry))
  if (size <= max) return entry
  const result = { ...entry }
  const marker = ` [обрезано ${Math.ceil(size / 1024)} КБ исходной записи]`
  for (const key of ['raw', 'detail', 'summary', 'tool', 'toolUseId'] as const) {
    const value = result[key]
    if (!value) continue
    result[key] = value.slice(0, 2048) + marker
  }
  return result
}

/** One browser gets this much activity when it connects; a turn full of screenshots once held 75 MB (2026-12-30). */
const LIVE_ACTIVITY_CHARS = 1024 * 1024

/** Every action stays in the list; the details of the oldest ones give way to the newest within the budget. */
export function liveActivity(entries: ClaudeLogEntry[]): ClaudeLogEntry[] {
  let left = LIVE_ACTIVITY_CHARS
  const result = new Array<ClaudeLogEntry>(entries.length)
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!
    const size = entry.raw.length + (entry.detail?.length ?? 0)
    if (size <= left) { left -= size; result[index] = entry; continue }
    left = 0
    const { detail: _detail, ...short } = entry
    result[index] = { ...short, raw: '' }
  }
  return result
}
