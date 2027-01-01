import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import * as eng from '../src/engine.js'
import { whereToEdit } from '../src/where.js'
const { searchTerms } = eng
const [bench, owners] = process.argv.slice(2)
const cards: { repo: string; parent: string; title: string; d: string; files: string[] }[] = JSON.parse(
  readFileSync(bench, 'utf8')
)
if (cards.length !== 104) throw Error('Expected 104 cards')
const SRC = /\.([cm]?[jt]sx?|css)$/,
  TEST = /\.(test|spec|stories)\.|(^|\/)(tests?|__tests__)\/|fixtures?\./,
  NO = /(^|\/)(node_modules|dist|vendor|generated)\/|\.d\.ts$/
// Replay the full-query kb25 control from kb-quality/where/eval.mts.
type Block = { c: Map<string, number>; n: number }
type FileBlocks = { path: string; blocks: Block[] }
const blob = new Map<string, { blocks: Block[] } | null>()
const g = (r: string, a: string[], input?: string) =>
  execFileSync('git', a, { cwd: r, input, maxBuffer: 1 << 29 })
function load(repo: string, sha: string) {
  const list = g(repo, ['ls-tree', '-r', '-z', sha])
    .toString()
    .split('\0')
    .flatMap((x) => {
      const m = /^\d+ blob (\w+)\t(.*)$/s.exec(x)
      return m && SRC.test(m[2]) && !TEST.test(m[2]) && !NO.test(m[2]) ? [{ id: m[1], path: m[2] }] : []
    })
  const need = [...new Set(list.map((x) => x.id))].filter((x) => !blob.has(x))
  if (need.length) {
    const buf = g(repo, ['cat-file', '--batch'], need.join('\n') + '\n')
    let at = 0
    for (const id of need) {
      const nl = buf.indexOf(10, at),
        size = +buf.subarray(at, nl).toString().split(' ')[2]
      const text = buf.subarray(nl + 1, nl + 1 + size).toString()
      at = nl + 2 + size
      blob.set(id, size > 600000 ? null : index(text))
    }
  }
  return list.flatMap((x) => {
    const cached = blob.get(x.id)
    return cached ? [{ path: x.path, ...cached }] : []
  })
}
/** Blocks of up to 60 lines starting at top-level definitions. */
function index(text: string) {
  const lines = text.split('\n'),
    blocks: Block[] = []
  let from = 0
  const push = (to: number) => {
    if (to > from) {
      const c = new Map<string, number>()
      const t = searchTerms(lines.slice(from, to).join('\n'))
      for (const w of t) c.set(w, (c.get(w) ?? 0) + 1)
      blocks.push({ c, n: t.length })
    }
    from = to
  }
  lines.forEach((l, i) => {
    if (
      i - from >= 60 ||
      (i - from > 8 && /^(export |async |function |const |class |interface |type )/.test(l))
    )
      push(i)
  })
  push(lines.length)
  return { blocks }
}
const STOP = new Set(
  searchTerms(
    'нужно сделать должен должна чтобы когда если только также после перед через при для это как или уже без все его она они что the and for with from not must should that this'
  )
)
const bm = (files: FileBlocks[], q: string[]) => {
  const bl = files.flatMap((f) => f.blocks.map((b) => ({ f, b }))),
    avg = bl.reduce((s, x) => s + x.b.n, 0) / bl.length
  const idf = q.map((t) => {
    const n = bl.reduce((s, x) => s + (x.b.c.has(t) ? 1 : 0), 0)
    return [t, Math.log(1 + (bl.length - n + 0.5) / (n + 0.5))] as const
  })
  const best = new Map<FileBlocks, number>()
  for (const { f, b } of bl) {
    let s = 0
    for (const [t, w] of idf) {
      const c = b.c.get(t)
      if (c) s += (w * c * 2.2) / (c + 1.2 * (0.25 + (0.75 * b.n) / avg))
    }
    if (s > (best.get(f) ?? 0)) best.set(f, s)
  }
  const pathIdf = new Map<string, number>(),
    names = files.map((f) => new Set(searchTerms(f.path)))
  for (const t of q) pathIdf.set(t, Math.log(1 + files.length / (1 + names.filter((n) => n.has(t)).length)))
  return files.map((f, i) => ({
    f,
    s: best.get(f) ?? 0,
    p: q.reduce((s, t) => s + (names[i].has(t) ? pathIdf.get(t)! : 0), 0)
  }))
}
const docs = (c: { dir: string; parent: string }) => {
  const list = g(c.dir, ['ls-tree', '-r', '-z', c.parent, 'docs/kb'])
    .toString()
    .split('\0')
    .flatMap((x) => {
      const m = /^\d+ blob (\w+)\t(.*\.md)$/s.exec(x)
      return m && !/\/(log|reviews|fragments)\/|README/.test(m[2]) ? [{ id: m[1], path: m[2] }] : []
    })
  if (!list.length) return []
  const buf = g(c.dir, ['cat-file', '--batch'], list.map((x) => x.id).join('\n') + '\n')
  let at = 0
  return list.map((x) => {
    const nl = buf.indexOf(10, at),
      size = +buf.subarray(at, nl).toString().split(' ')[2],
      text = buf.subarray(nl + 1, nl + 1 + size).toString()
    at = nl + 2 + size
    return eng.loadDocument('docs/kb', x.path, 'core', 'docs/kb', { read: () => text, exists: path => path === x.path, listMarkdown: () => [x.path] })
  })
}
const results: Record<'before' | 'after' | 'where', number | null>[] = []
for (const card of cards) {
  if (!['voiceAIChat', 'sislexa-core-ui', 'sislexa-kanban'].includes(card.repo))
    throw Error('Unexpected repository')
  const dir = card.repo === 'voiceAIChat' ? '.' : owners + '/' + card.repo + '/repository'
  const files = load(dir, card.parent)
  const documents = docs({ dir, parent: card.parent })
  const query = [card.title, card.title, card.d].join('\n')
  const locations = await whereToEdit(
    {
      search: (request) => eng.searchDocuments(documents, request),
      document: async (id) => documents.find((d) => d.document.id === id)?.document ?? null
    },
    { userId: null, projectIds: [] },
    query
  )
  const terms = [...new Set(searchTerms(query))].filter((t) => !STOP.has(t) && t.length > 2)
  const scores = bm(files, terms)
  const top = Math.max(1, ...scores.map((x) => x.s + x.p))
  const sections = await eng.searchDocuments(documents, { query: query.slice(0, 1500), limit: 5 })
  const bonus = new Map<string, number>()
  for (const [i, hit] of sections.entries()) {
    const chunk = documents
      .find((x) => x.document.id === hit.documentId)
      ?.chunks.find((x) => x.id === hit.chunkId)
    for (const match of chunk?.text.matchAll(/[\w./-]+\.(?:tsx?|css|[cm]?js)\b/g) ?? []) {
      const key = match[0].split('/').slice(-2).join('/')
      if (!bonus.has(key)) bonus.set(key, 0.25 / (1 + i * 0.5))
    }
  }
  const ranked = scores.map(({ f, s, p }) => {
    const pos = locations.findIndex((l) => f.path === l.file || f.path.endsWith('/' + l.file))
    const parts = f.path.split('/')
    const before =
      (s + p) / top + Math.max(bonus.get(parts.slice(-2).join('/')) ?? 0, bonus.get(parts[parts.length - 1]) ?? 0)
    return { path: f.path, before, after: before + (pos < 0 ? 0 : 1 / (1 + pos)) }
  })
  const rank = (paths: string[]) => {
    const index = paths.findIndex((path) => card.files.includes(path))
    return index < 0 ? null : index + 1
  }
  const order = (key: 'before' | 'after') => [...ranked].sort((a, b) => b[key] - a[key]).map((x) => x.path)
  results.push({
    before: rank(order('before')),
    after: rank(order('after')),
    where: rank(locations.map((l) => l.file))
  })
}
for (const key of ['before', 'after', 'where'] as const) {
  const ranks = results.map((row) => row[key])
  console.log(key, {
    n: ranks.length,
    hit10: ranks.filter((n) => n && n <= 10).length,
    reads: ranks.reduce<number>((s, n) => s + Math.min(n ?? 11, 11), 0)
  })
}
console.log(
  'Full ranks, uncapped',
  results.reduce(
    (totals, row) => {
      for (const key of ['before', 'after'] as const) {
        if (row[key] === null) throw Error('Missing target from source index')
        totals[key] += row[key]
      }
      return totals
    },
    { before: 0, after: 0 }
  )
)
