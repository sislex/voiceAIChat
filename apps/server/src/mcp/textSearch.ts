/** Models write alternatives both ways; `grep -E` knows only the plain bar. */
export function extendedPattern(pattern: string): string {
  return pattern.includes('\\|') && !/(^|[^\\])\|/.test(pattern) ? pattern.replaceAll('\\|', '|') : pattern
}

/** The place an edit most likely meant, so that the next attempt needs no separate read. */
export function nearText(current: string, wanted: string): string {
  const lines = current.split('\n'), asked = wanted.split('\n')
  const offset = asked.findIndex(line => line.trim().length >= 8)
  if (offset < 0) return ''
  const at = lines.findIndex(line => line.trim() === asked[offset]!.trim())
  if (at < 0) return ''
  const from = Math.max(0, at - offset)
  return `. Похожее место в файле, строка ${from + 1}:\n${lines.slice(from, from + Math.min(asked.length + 1, 40)).join('\n').slice(0, 3000)}`
}
