/** A place in the code of a stand that a reading stage found; the model names it, the server supplies the text. */
export interface CodeRef { stand: string; path: string; from: number; to: number; note: string }

const REFS = 14
const REF_LINES = 160
const TEXT_CHARS = 28_000
const LINE = /^[-*\d.)\s]*`?(?:стенд|stand)\s*#?([\w-]+)[\s·,:]+`?([^\s:`]+):(\d+)(?:\s*[-–—]\s*(\d+))?`?\s*(?:[-–—:]\s*)?(.*)$/i

export function parseCodeRefs(text: string): CodeRef[] {
  const refs: CodeRef[] = []
  for (const line of text.split(/\r?\n/)) {
    const match = LINE.exec(line.trim())
    if (!match) continue
    const from = Number(match[3]), to = Math.max(from, Number(match[4] ?? from))
    if (from) refs.push({ stand: match[1]!, path: match[2]!, from, to: Math.min(to, from + REF_LINES - 1), note: match[5]!.trim() })
    if (refs.length === REFS) break
  }
  return refs
}

export type ReadLines = (ref: CodeRef) => Promise<string>

/** Exact lines through the read-only Make endpoint of the turn, so the stand rules and access checks stay in Make. */
export function makeLineReader(address: string, fetchImpl: typeof fetch = fetch): ReadLines {
  const url = new URL(address)
  url.searchParams.set('ro', '1')
  return async ref => {
    const response = await fetchImpl(url, { method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'stand_files',
        arguments: { stand: /^\d+$/.test(ref.stand) ? Number(ref.stand) : ref.stand, action: 'read', path: ref.path, offset: ref.from, limit: ref.to - ref.from + 1 } } }) })
    const raw = await response.text()
    const body = raw.trimStart().startsWith('{') ? raw : /^data: (.*)$/m.exec(raw)?.[1] ?? ''
    const result = (JSON.parse(body) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } }).result
    const text = result?.content?.[0]?.text ?? ''
    if (!result || result.isError) throw Error(text || 'read failed')
    return (JSON.parse(text) as { content: string }).content
  }
}

/** The answer of the stage followed by the source of every place it named, as it is in the file now. */
export async function withSource(text: string, read: ReadLines): Promise<string> {
  const refs = parseCodeRefs(text)
  if (!refs.length) return text
  const parts = await Promise.all(refs.map(async ref => {
    const place = `стенд ${ref.stand}, ${ref.path}:${ref.from}-${ref.to}`
    try { return `=== ${place}\n${await read(ref)}` } catch (error) { return `=== ${place}\n[не прочитано: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}]` }
  }))
  let size = 0
  const shown = parts.filter(part => (size += part.length) <= TEXT_CHARS)
  return [text, 'Исходный текст этих мест, точный, без номеров строк. Перечитывать его не нужно:', ...shown,
    ...(shown.length < parts.length ? [`[ещё мест: ${parts.length - shown.length}, прочитай их сам]`] : [])].join('\n\n')
}
