import type { ChangeStand } from './codeChange.js'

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

/** A tool of Make for this turn, read-only unless `write` is set, so the stand rules and access checks stay in Make. */
export async function makeTool(address: string, name: string, args: Record<string, unknown>, fetchImpl: typeof fetch = fetch, write = false): Promise<unknown> {
  const url = new URL(address)
  if (!write) url.searchParams.set('ro', '1')
  const response = await fetchImpl(url, { method: 'POST', signal: AbortSignal.timeout(15_000),
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
  const raw = await response.text()
  const body = raw.trimStart().startsWith('{') ? raw : /^data: (.*)$/m.exec(raw)?.[1] ?? ''
  const result = (JSON.parse(body) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } }).result
  const text = result?.content?.[0]?.text ?? ''
  if (!result || result.isError) throw Error(text || 'read failed')
  return JSON.parse(text)
}

export function makeLineReader(address: string, fetchImpl: typeof fetch = fetch): ReadLines {
  return async ref => (await makeTool(address, 'stand_files', { stand: /^\d+$/.test(ref.stand) ? Number(ref.stand) : ref.stand,
    action: 'read', path: ref.path, offset: ref.from, limit: ref.to - ref.from + 1 }, fetchImpl) as { content: string }).content
}

/** A Chromium window with the stand for one check. A window that was already open stays: the user or the assistant works in it. */
export async function openStandWindow(address: string, stand: number, fetchImpl: typeof fetch = fetch): Promise<(() => Promise<void>) | undefined> {
  const call = (action: string) => makeTool(address, 'make_stand_window', { action, standId: stand }, fetchImpl, true) as Promise<{ ready?: boolean }>
  if ((await call('status')).ready) return async () => {}
  if (!(await call('open')).ready) return
  return async () => { await call('close') }
}

/** Library stands with a folder that the user marked for development: the only ones an assistant may write to. */
export async function editableStands(address: string, fetchImpl: typeof fetch = fetch): Promise<ChangeStand[]> {
  const { stands, markers } = await makeTool(address, 'stands_list', {}, fetchImpl) as {
    stands: Array<{ id: string; number?: number; name?: string; url?: string; machineId?: string | null; folder?: string | null; builtIn?: boolean }>
    markers?: { develop?: string[] }
  }
  return stands.flatMap(item => !item.builtIn && item.number && item.machineId && item.folder && markers?.develop?.includes(item.id)
    ? [{ number: item.number, name: item.name ?? '', url: item.url, machineId: item.machineId, folder: item.folder }] : [])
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
