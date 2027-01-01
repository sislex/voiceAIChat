// Ядро базы знаний: разбор Markdown в документы с разделами, BM25-поиск по ним и
// сборка контекстного бандла. Вынесено из service.ts, потому что источников
// документов теперь два: файлы репозитория (раздел «Использование») и статьи из
// БД (разделы «Настройки пользователя» и «Разработка проекта»). Индекс один на
// оба источника — иначе оценки BM25 из разных индексов несравнимы, и выдача
// перемешивалась бы случайным образом.

import type { KbFiles } from './ports.js'
import { basename, relative } from 'node:path'
import type { KbContextBundle, KbContextSection, KbDocument, KbDocumentKind, KbDocumentSummary, KbFreshness, KbMatchType, KbScope, KbSearchRequest, KbSearchResult } from '@voicechat/shared'

export interface Chunk { id: string; documentId: string; heading: string; anchor: string; text: string; terms: TermCounts }
export interface IndexedDocument { document: KbDocument; aliases: string[]; chunks: Chunk[] }
const KINDS = new Set<KbDocumentKind>(['feature','subsystem','protocol','decision','convention','runbook','package'])

function unquote(value: string): string { return value.trim().replace(/^['"]|['"]$/g, '') }
export function frontmatter(text: string): { data: Record<string, string | string[]>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text); if (!match) return { data: {}, body: text }
  const data: Record<string, string | string[]> = {}; let list: string | null = null
  for (const raw of match[1].split(/\r?\n/)) { const item = /^\s*-\s+(.+)$/.exec(raw); if (item && list && Array.isArray(data[list])) { (data[list] as string[]).push(unquote(item[1])); continue } const pair = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(raw); if (!pair) continue; list = pair[2] === '' ? pair[1] : null; data[pair[1]] = list ? [] : unquote(pair[2]) }
  return { data, body: text.slice(match[0].length) }
}
function array(data: Record<string, string | string[]>, key: string): string[] { const value = data[key]; return Array.isArray(value) ? value : value ? [value] : [] }
export function slug(text: string): string { return text.toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') }
/** Terms of a section with their counts, ready for scoring: queries must not walk the whole text again. */
export interface TermCounts { counts: Map<string, number>; length: number }
const ENDING = /(иями|ями|ами|иях|иям|ием|ией|ого|его|ому|ему|ыми|ими|ешь|ишь|ете|ите|ает|яет|ают|яют|ует|уют|ить|ать|ять|еть|ах|ях|ов|ев|ей|ой|ый|ий|ая|яя|ое|ее|ые|ие|ую|юю|ом|ем|ам|ям|ия|ию|ии|ит|ат|ят|ет|ут|ют|ла|ло|ли|а|я|о|е|ы|и|у|ю|ь|й)$/u
/** Word forms share a stem: «тариф» and «тарифы», limit and limits. Short words stay as they are. */
function stem(word: string): string {
  if (/^[а-яё]{5,}$/u.test(word)) {
    const base = word.replaceAll('ё', 'е').replace(/(ся|сь)$/u, ''), cut = base.replace(ENDING, '')
    return cut.length >= 4 ? cut : base.slice(0, 4)
  }
  return /^[a-z]{5,}$/.test(word) ? word.replace(/(ing|ed|es|s)$/, '') : word
}
/** A word as a whole and the parts of an identifier, path or domain: siteTariffs also answers «site tariff». */
export function searchTerms(text: string): string[] {
  return (text.match(/[\p{L}\p{N}_./:-]+/gu) ?? []).flatMap(raw => {
    const whole = stem(raw.toLocaleLowerCase('ru').replace(/^[./:-]+|[./:-]+$/g, ''))
    const parts = raw.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^\p{L}\p{N}]+/u).filter(part => part.length > 1).map(part => stem(part.toLocaleLowerCase('ru')))
    return [...new Set([whole, ...parts])].filter(Boolean)
  })
}
function countTerms(text: string): TermCounts {
  const counts = new Map<string, number>(), terms = searchTerms(text)
  for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1)
  return { counts, length: terms.length }
}
export function tokenize(text: string): string[] { return text.toLocaleLowerCase('ru').match(/[\p{L}\p{N}_./:-]+/gu) ?? [] }
function excerpt(text: string, terms: string[]): string { const plain = text.replace(/[`*_>#|]/g, ' ').replace(/\s+/g, ' ').trim(); const lower = plain.toLocaleLowerCase('ru'); const at = terms.reduce((best, term) => { const hit = lower.indexOf(term); return hit >= 0 && (best < 0 || hit < best) ? hit : best }, -1); const start = Math.max(0, (at < 0 ? 0 : at) - 90); return `${start ? '…' : ''}${plain.slice(start, start + 320)}${plain.length > start + 320 ? '…' : ''}` }

/** Метаданные документа без тела: общая часть файлового и «БД»-источника. */
export interface DocumentMeta {
  id: string; title: string; kind: KbDocumentKind; scope: KbScope; projectId?: string | null
  sourcePath: string; tags?: string[]; packages?: string[]; symbols?: string[]; protocols?: string[]
  areas?: string[]; related?: string[]; aliases?: string[]; updated?: string; freshness?: KbFreshness
  module?: string
  editable?: boolean
}

export interface MarkdownHeading {
  line: number
  level: number
  title: string
  anchor: string
}

/**
 * Заголовки Markdown вне fenced code. Повторные заголовки получают числовые
 * суффиксы, чтобы каждый chunk имел уникальный id.
 */
export function markdownHeadings(body: string): MarkdownHeading[] {
  const result: MarkdownHeading[] = []
  const counts = new Map<string, number>()
  let fence: { kind: '`' | '~'; length: number } | null = null
  for (const [line, value] of body.split(/\r?\n/).entries()) {
    // CommonMark fence rules: a backtick fence's info string cannot contain
    // backticks, so a line that starts with inline code (```` ```lang ````) is
    // prose, not an opening fence. A closing fence is at least as long as the
    // opening one and carries nothing but whitespace. Indentation stays lenient
    // because fences nested in list items are common in the KB.
    const fenceMatch = /^\s*(`{3,}|~{3,})(.*)$/.exec(value)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      const kind = marker[0] as '`' | '~'
      const rest = fenceMatch[2]
      if (!fence) {
        if (!(kind === '`' && rest.includes('`'))) {
          fence = { kind, length: marker.length }
          continue
        }
      } else if (fence.kind === kind && marker.length >= fence.length && !rest.trim()) {
        fence = null
        continue
      }
    }
    if (fence) continue
    const match = /^(#{1,4})\s+(.+)$/.exec(value)
    if (!match) continue
    const title = match[2].trim()
    const base = slug(title) || 'section'
    const occurrence = (counts.get(base) ?? 0) + 1
    counts.set(base, occurrence)
    result.push({
      line,
      level: match[1].length,
      title,
      anchor: occurrence === 1 ? base : `${base}-${occurrence}`
    })
  }
  return result
}

/** Разбор тела в разделы (chunks) + заголовки: один алгоритм на оба источника. */
export function indexBody(meta: DocumentMeta, body: string): IndexedDocument {
  const headings: KbDocument['headings'] = []; const chunks: Chunk[] = []
  let heading = meta.title; let anchor = ''; let lines: string[] = []
  const parsed = new Map(markdownHeadings(body).map((item) => [item.line, item]))
  const flush = (): void => { const text = lines.join('\n').trim(); if (text) chunks.push({ id: `${meta.id}#${anchor || 'overview'}`, documentId: meta.id, heading, anchor, text, terms: countTerms(`${heading} ${text}`) }); lines = [] }
  for (const [line, value] of body.split(/\r?\n/).entries()) {
    const parsedHeading = parsed.get(line)
    if (parsedHeading) {
      flush()
      heading = parsedHeading.title
      anchor = parsedHeading.anchor
      headings.push({ title: heading, anchor, level: parsedHeading.level })
    } else lines.push(value)
  }
  flush()
  const document: KbDocument = {
    ...(meta.module ? { module: meta.module } : {}), id: meta.id, title: meta.title, kind: meta.kind, scope: meta.scope, projectId: meta.projectId ?? null,
    tags: meta.tags ?? [], packages: meta.packages ?? [], freshness: meta.freshness ?? (meta.updated ? 'current' : 'unknown'),
    sourcePath: meta.sourcePath, ...(meta.updated ? { updated: meta.updated } : {}), body,
    symbols: meta.symbols ?? [], protocols: meta.protocols ?? [], areas: meta.areas ?? [], related: meta.related ?? [],
    headings, ...(meta.editable ? { editable: true } : {})
  }
  return { document, aliases: meta.aliases ?? [], chunks }
}

/** Файловая тема docs/kb/*.md. Такие статьи — раздел «Использование»: общие для всех. */
export function loadDocument(root: string, path: string, module = 'core', sourceRoot: string, files: KbFiles): IndexedDocument {
  const raw = files.read(path); const { data, body } = frontmatter(raw)
  const sourcePath = `${sourceRoot}/${relative(root, path).replaceAll('\\', '/')}`
  const legacyId = String(data.id ?? relative(root, path).replace(/\.md$/, '').replaceAll('\\', '/'))
  const id = `${module}:${relative(root, path).replaceAll('\\', '/')}`
  const title = String(data.title ?? /^#\s+(.+)$/m.exec(body)?.[1] ?? basename(path, '.md'))
  const rawKind = String(data.kind ?? (sourcePath.includes('/features/') ? 'feature' : 'subsystem')) as KbDocumentKind
  const kind = KINDS.has(rawKind) ? rawKind : 'subsystem'
  return indexBody({
    id, module, title, kind, scope: 'usage', sourcePath, tags: array(data,'tags'), packages: array(data,'packages'),
    symbols: array(data,'symbols'), protocols: array(data,'protocols'), areas: array(data,'areas'),
    related: array(data,'related'), aliases: [legacyId, ...array(data,'aliases')],
    freshness: 'unknown',
    ...(typeof data.updated === 'string' ? { updated: data.updated } : {})
  }, body)
}

export function summaryOf(d: KbDocument): KbDocumentSummary {
  return { ...(d.module ? { module: d.module } : {}), id: d.id, title: d.title, kind: d.kind, tags: d.tags, packages: d.packages, freshness: d.freshness, sourcePath: d.sourcePath, scope: d.scope, projectId: d.projectId ?? null, ...(d.editable ? { editable: true } : {}) }
}

/** Найти полный текст chunk через публичный KbDocument, не требуя доступа к индексу сервиса. */
export function documentChunkText(document: KbDocument, chunkId: string): string | undefined {
  return indexBody({
    id: document.id, title: document.title, kind: document.kind, scope: document.scope,
    projectId: document.projectId, sourcePath: document.sourcePath
  }, document.body).chunks.find((chunk) => chunk.id === chunkId)?.text
}

/**
 * Бусты точных совпадений метаданных документа. Совпадение ВСЕЙ строки запроса —
 * сильнейший сигнал (12/10/9/9). Но фразовый запрос («карточка задачи TaskModal…»)
 * целиком не равен ни одному symbol/alias, поэтому отдельно учитываются ТОКЕНЫ
 * запроса: точное равенство токена элементу symbols/aliases/protocols и «обратное
 * вложение» пути — токен-путь из запроса, начинающийся с area (в запросе
 * packages/ui/src/components/kanban/TaskModal.tsx, в areas — …/kanban). Токенные
 * веса ниже (6/5/6/4), а их сумма ограничена потолком TOKEN_BOOST_CAP: набор
 * совпавших токенов не должен перебивать осмысленный BM25-текст.
 */
const TOKEN_BOOST_CAP = 12
function exactBoost(item: IndexedDocument, query: string, queryTokens: string[]): { score: number; matchTypes: KbMatchType[] } {
  const d = item.document
  const symbols = d.symbols.map((v) => v.toLocaleLowerCase('ru'))
  const aliases = [d.id, d.title, ...item.aliases].map((v) => v.toLocaleLowerCase('ru'))
  const paths = d.areas.map((v) => v.toLocaleLowerCase('ru'))
  const protocols = d.protocols.map((v) => v.toLocaleLowerCase('ru'))
  const inArea = (queryTerm: string): boolean => queryTerm.includes('/') && paths.some((area) => queryTerm === area || queryTerm.startsWith(`${area}/`))
  const hit = { symbol: symbols.includes(query), alias: aliases.includes(query), path: paths.some((v) => v.includes(query)), protocol: protocols.some((v) => v.includes(query)) }
  let score = (hit.symbol ? 12 : 0) + (hit.alias ? 10 : 0) + (hit.path ? 9 : 0) + (hit.protocol ? 9 : 0)
  let tokenScore = 0
  for (const token of queryTokens) {
    if (token === query) continue // однословный запрос уже учтён совпадением всей строки
    if (symbols.includes(token)) { tokenScore += 6; hit.symbol = true }
    if (aliases.includes(token)) { tokenScore += 5; hit.alias = true }
    if (inArea(token)) { tokenScore += 6; hit.path = true }
    if (protocols.includes(token)) { tokenScore += 4; hit.protocol = true }
  }
  const order = ['symbol', 'alias', 'path', 'protocol'] as const
  return { score: score + Math.min(tokenScore, TOKEN_BOOST_CAP), matchTypes: order.filter((type) => hit[type]) }
}

// Keep literals unstemmed and separate from BM25 length and word counts.
// A relative file name can start at any directory boundary in a longer path.
function* literalKeys(text: string, index = false): Generator<string> {
  for (const raw of text.match(/[\p{L}\p{N}_./:-]+/gu) ?? []) {
    const token = raw.replace(/^(?:\.\/)+|[.:,]+$/g, '')
    if (!/[\w][._/][\w:]|^\/\w|[a-z0-9][A-Z]/.test(token)) continue
    const key = token.toLowerCase()
    yield '=' + key
    if (index && key.includes('/') && /\.\w+$/.test(key)) {
      for (let at = key.indexOf('/'); at >= 0; at = key.indexOf('/', at + 1)) {
        yield '=' + key.slice(at + 1)
      }
    }
  }
}

// Private ranking evidence survives object spread during source fusion but
// stays out of JSON responses and the public search contract.
const literalCount = Symbol('literalCount')
export function compareLiterals(a: KbSearchResult, b: KbSearchResult): number {
  const count = (hit: KbSearchResult & { [literalCount]?: number }) => hit[literalCount] ?? 0
  return count(b) - count(a)
}

interface SectionIndex { postings: Map<string, Chunk[]>; length: number }
const sectionIndexes = new WeakMap<IndexedDocument, SectionIndex>()

// Cache only within an immutable document snapshot. Compute corpus statistics
// at lookup time so inaccessible documents can never affect the ranking.
function sectionIndex(item: IndexedDocument): SectionIndex {
  const cached = sectionIndexes.get(item)
  if (cached) return cached
  const postings = new Map<string, Chunk[]>()
  function add(key: string, chunk: Chunk) {
    const list = postings.get(key)
    if (list) list.push(chunk)
    else postings.set(key, [chunk])
  }
  let length = 0
  for (const chunk of item.chunks) {
    length += chunk.terms.length
    for (const term of chunk.terms.counts.keys()) add(term, chunk)
    for (const key of new Set(literalKeys(chunk.heading + ' ' + chunk.text, true))) add(key, chunk)
  }
  const index = { postings, length }
  sectionIndexes.set(item, index)
  return index
}

/**
 * BM25-поиск по набору документов. Набор приходит УЖЕ отфильтрованным по доступу:
 * df и средняя длина считаются только по видимым разделам, иначе оценки зависели
 * бы от чужих статей (и косвенно их выдавали).
 */
export async function searchDocuments(documents: IndexedDocument[], request: KbSearchRequest): Promise<KbSearchResult[]> {
  documents = documents.filter(item => !request.module || item.document.module === request.module)
  const query = request.query.trim()
  if (!query) return []
  const queryTokens = [...new Set(tokenize(query))]
  const terms = [...new Set(searchTerms(query))]
  const literals = new Set(literalKeys(query))
  const indexes = documents.map(sectionIndex)
  const size = documents.reduce((sum, item) => sum + item.chunks.length, 0)
  const averageLength = indexes.reduce((sum, index) => sum + index.length, 0) / Math.max(1, size)
  const rare: string[] = []
  const idf = new Map(terms.map(term => {
    const frequency = indexes.reduce((sum, index) => sum + (index.postings.get(term)?.length ?? 0), 0)
    // Include unknown words in coverage. Ignore short suffixes and compounds
    // whose individual words are already counted.
    if (/^[\p{L}\p{N}]{3,}$/u.test(term) && frequency <= size * .05) rare.push(term)
    return [term, Math.log(1 + (size - frequency + .5) / (frequency + .5))] as const
  }))
  // A single identifier should still fall back to its parts. Long task
  // descriptions often cover several topics in different sections.
  const minimum = queryTokens.length > 1 && queryTokens.length <= 8 && rare.length >= 2
    ? Math.ceil(rare.length / 2) : 0
  const loweredQuery = query.toLocaleLowerCase('ru')
  const scored: Array<KbSearchResult & { text: string; exact: number }> = []

  for (const [i, item] of documents.entries()) {
    const document = item.document
    if (request.kinds?.length && !request.kinds.includes(document.kind)) continue
    if (request.tags?.length && !request.tags.some(tag => document.tags.includes(tag))) continue
    const boost = exactBoost(item, loweredQuery, queryTokens)
    const { postings } = indexes[i]
    const candidates = new Map<Chunk, { chunk: Chunk; score: number; exact: number; literalType?: KbMatchType }>()
    function entryFor(chunk: Chunk) {
      if (!candidates.has(chunk)) candidates.set(chunk, { chunk, score: 0, exact: 0 })
      return candidates.get(chunk)!
    }
    for (const [term, weight] of idf) {
      for (const chunk of postings.get(term) ?? []) {
        const tf = chunk.terms.counts.get(term)!
        entryFor(chunk).score += weight * (tf * 2.2) / (tf + 1.2 * (.25 + .75 * chunk.terms.length / Math.max(1, averageLength)))
      }
    }
    for (const key of literals) {
      for (const chunk of postings.get(key) ?? []) {
        const entry = entryFor(chunk)
        entry.exact++
        entry.literalType ??= key.startsWith('=/api/') ? 'protocol' : key.includes('/') ? 'path' : 'symbol'
      }
    }
    if (!candidates.size && boost.score && item.chunks.length) entryFor(item.chunks[0])
    const lexical = [...candidates.values()]
    if (!lexical.length) continue
    // Совпадение пути, символа или alias относится к документу. Назначаем его
    // одному наиболее релевантному разделу, иначе нерелевантные chunks вытесняют
    // реальные результаты только потому, что живут в том же файле.
    const boostedChunk = lexical.reduce((best, current) => {
      if (current.exact !== best.exact) return current.exact > best.exact ? current : best
      return current.score > best.score ? current : best
    })

    for (const entry of lexical) {
      const receivesBoost = entry === boostedChunk
      const score = entry.score + (receivesBoost ? boost.score : 0)
      if (!entry.exact && !(receivesBoost && boost.score) && minimum &&
          rare.filter(word => entry.chunk.terms.counts.has(word)).length < minimum) continue
      const matchTypes: KbMatchType[] = receivesBoost ? [...boost.matchTypes] : []
      if (entry.literalType) matchTypes.push(entry.literalType)
      if (entry.score > 0) matchTypes.push('lexical')
      const uniqueTypes = [...new Set(matchTypes)]
      const primary = uniqueTypes[0]
      scored.push({
        ...(document.module ? { module: document.module } : {}),
        documentId: document.id,
        chunkId: entry.chunk.id,
        title: document.title,
        heading: entry.chunk.heading,
        excerpt: '',
        text: entry.chunk.text,
        exact: entry.exact,
        score,
        matchTypes: uniqueTypes,
        explanation: primary === 'symbol' ? 'Точное совпадение символа'
          : primary === 'path' ? 'Совпадение пути'
            : primary === 'protocol' ? 'Совпадение протокола'
              : primary === 'alias' ? 'Совпадение названия или псевдонима'
                : 'Полнотекстовое совпадение',
        freshness: document.freshness,
        sourcePath: document.sourcePath,
        anchor: entry.chunk.anchor,
        symbols: document.symbols,
        relatedFiles: document.areas,
        scope: document.scope,
        projectId: document.projectId ?? null
      })
    }
  }

  // A fixed bonus can lose to an arbitrarily long bag of query words.
  const bonus = scored.reduce((max, hit) => Math.max(max, hit.score), 0) + 2
  for (const hit of scored) hit.score = Number((hit.score + hit.exact * bonus).toFixed(4))
  scored.sort((a, b) => b.score - a.score || a.chunkId.localeCompare(b.chunkId))
  const limit = Math.min(Math.max(request.limit ?? 20, 1), 50)
  // The best section of every document goes first: eight sections of one long topic used to hide seven other topics.
  const met = new Set<string>(), best: typeof scored = [], more: typeof scored = []
  for (const result of scored) (met.has(result.documentId) ? more : (met.add(result.documentId), best)).push(result)
  return [...best, ...more].sort((a, b) => b.exact - a.exact).slice(0, limit)
    .map(({ text, exact, ...result }) => ({
      ...result, ...(exact ? { [literalCount]: exact } : {}),
      excerpt: excerpt(text, [...queryTokens, ...terms])
    }))
}

/** Бандл контекста из готовой выдачи: полный текст разделов и оценка уверенности. */
export async function buildContext(
  query: string,
  results: KbSearchResult[],
  textOf: (result: KbSearchResult) => Promise<string | undefined>
): Promise<KbContextBundle> {
  const sections: KbContextSection[] = []
  for (const result of results.slice(0, 5)) {
    const text = await textOf(result)
    if (text !== undefined) sections.push({ ...result, text })
  }
  const top = sections[0]
  const exact = top?.matchTypes.some(type => ['symbol', 'alias', 'path', 'protocol'].includes(type)) ?? false
  const semantic = top?.matchTypes.includes('semantic') ?? false
  const gap = top && sections[1] ? top.score - sections[1].score : top?.score ?? 0
  const confidence: 'high' | 'medium' | 'low' = !top
    ? 'low'
    : exact || semantic || (top.score >= 5 && gap >= 2)
      ? 'high'
      : top.score >= 1 ? 'medium' : 'low'
  return {
    query,
    confidence,
    autoInjectAllowed: confidence === 'high',
    sections,
    relatedFiles: [...new Set(sections.flatMap(result => result.relatedFiles))],
    relatedDocuments: [...new Set(sections.map(result => result.documentId))],
    staleWarnings: sections.filter(result => result.freshness === 'stale').map(result => `${result.title} требует сверки`),
    estimatedTokens: 0
  }
}
