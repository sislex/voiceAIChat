import type { KbSearchResult } from '@voicechat/shared'
import { indexBody, searchTerms, type IndexedDocument } from './engine.js'
import { kbCodeQuery, prepareKbQuery } from './taskQuery.js'
import type { KbView, KnowledgeBaseService } from './types.js'

export interface EditLocation {
  file: string
  functionName: string | null
  reason: string
  source: KbSearchResult
}

// Accept complete repository-relative tokens only. Never turn a URL, a glob,
// a directory or a line number into a new path.
const fileToken =
  /^(?:[\w@.-]+\/)*[\w.-]+\.(?:[cm]?[jt]sx?|s?css|vue|svelte|json|sql|sh|py|go|rs|java|kt|rb|php|ya?ml|toml|md)$/i
function fileOf(token: string): string | undefined {
  const path = token.replace(/^\.\//, '').replace(/:\d+(?:[-–]\d+)?$/, '')
  if (/^(?:Node|Next|Vue|Express|React)\.js$/.test(path)) return
  if (fileToken.test(path) && !path.split('/').some((part) => part === '..' || part === '.')) return path
}

// Require an explicit binding. A document's symbols and areas are independent lists.
function binding(line: string, file: string): string | null {
  const plain = line.replaceAll('`', '')
  const at = plain.indexOf(file)
  if (at < 0 || plain.indexOf(file, at + file.length) !== -1) return null
  const before = plain.slice(0, at)
  const after = plain.slice(at + file.length)
  // parseInput() (src/input.ts), but never readFile(src/input.ts).
  const preceding = before.match(/([A-Za-z_$][\w$]*(?:\.[\w$]+)*)\(\)\s+\((?:\.\/)?$/)
  if (preceding && /^(?::\d+)?\)/.test(after)) return preceding[1]
  const label = after.match(/^(?::\d+(?:[-–]\d+)?)?\s*(?:[:#]|—|->|→)\s*(.*)$/)?.[1]
  return (
    label?.match(/^([A-Za-z_$][\w$]*(?:\.[\w$]+)*)\s*\(/)?.[1] ??
    label?.match(/^(?:function|функция)\s+([A-Za-z_$][\w$]*(?:\.[\w$]+)*)(?![\w$.])/i)?.[1] ??
    null
  )
}

export async function whereToEdit(
  kb: Pick<KnowledgeBaseService, 'search' | 'document'>,
  view: KbView,
  query: string,
  module?: string,
  limit = 10
): Promise<EditLocation[]> {
  const prepared = prepareKbQuery(query)
  const terms = new Set(searchTerms(prepared.text).filter((term) => term.length > 2))
  const asksForTests = /\b(?:tests?|spec)\b|тест/i.test(query)
  const request = {
    query: [prepared.text, kbCodeQuery(prepared)].filter(Boolean).join('\n'),
    module,
    limit: 20
  }
  const hits = await kb.search(request, view)
  const documents = new Map<string, IndexedDocument>()
  const candidates = new Map<string, EditLocation & { rank: number }>()
  for (const [index, source] of hits.entries()) {
    if (source.score <= 0 || !source.matchTypes.length) continue
    let indexed = documents.get(source.documentId)
    if (!indexed) {
      const doc = await kb.document(source.documentId, view)
      if (!doc || doc.id !== source.documentId) continue
      indexed = indexBody(doc, doc.body)
      documents.set(source.documentId, indexed)
    }
    const { document } = indexed
    if (
      document.module !== source.module ||
      document.scope !== source.scope ||
      (document.projectId ?? null) !== (source.projectId ?? null)
    )
      continue
    const chunk = indexed.chunks.find(
      (item) => item.id === source.chunkId && item.anchor === source.anchor
    )?.text
    if (!chunk) continue
    const add = (file: string, reason: string, functionName: string | null) => {
      const explicit = prepared.paths.some((path) => path === file || file.endsWith('/' + path))
      const symbol = functionName && (prepared.symbols.includes(functionName) || query.includes(functionName))
      const overlap = new Set(searchTerms(file).filter((term) => terms.has(term))).size
      const context = new Set(searchTerms(reason).filter((term) => terms.has(term))).size
      const test = !asksForTests && /\.(?:test|spec)\./.test(file)
      const rank =
        (explicit ? 100 : 0) +
        (symbol ? 50 : 0) +
        Math.min(overlap, 5) * 2 +
        (functionName ? 1 : 0) +
        Math.min(context, 8) -
        (test ? 5 : 0) +
        10 / (index + 1)
      const key = JSON.stringify([source.scope, source.module, source.projectId, file])
      if ((candidates.get(key)?.rank ?? -1) < rank)
        candidates.set(key, { file, functionName, reason, source, rank })
    }
    for (const raw of chunk.split('\n')) {
      const line = raw.trim()
      const files = new Set(
        line
          .split(/[\s`"'()[\]{},;<>|]+/)
          .map((token) => fileOf(token.replace(/[.,:]$/, '')))
          .filter((f): f is string => !!f)
      )
      for (const file of files) {
        const start = Math.max(0, line.indexOf(file) - 100)
        add(
          file,
          `${source.explanation} · ${source.heading} — ${line.slice(start, start + 300)}`,
          files.size === 1 ? binding(line, file) : null
        )
      }
    }
    for (const area of document.areas) {
      const file = fileOf(area)
      if (file) add(file, `Файл указан в areas темы «${source.title}». ${source.explanation}`, null)
    }
  }
  return [...candidates.values()].sort((a, b) => b.rank - a.rank).slice(0, limit)
}
