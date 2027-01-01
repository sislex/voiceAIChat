import type { KbMissReason, KbQualityReport, KbQualityTiming, KbSearchOutcome } from '@voicechat/shared'

export interface KbQualityRow {
  id: string
  conversationId: string
  turnId: string | null
  projectId: string | null
  source: string
  status: string
  query: string
  tokens: number
  durationMs: number | null
  createdAt: number
  /** Returned documents in order, with the sign of reordering by a model. */
  documents: string[]
  semantic: boolean
}

const percentile = (values: number[], share: number) => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]!)
}
const timing = (rows: KbQualityRow[]): KbQualityTiming => {
  const ms = rows.flatMap(row => row.durationMs ?? [])
  return { count: rows.length, medianMs: percentile(ms, .5), p90Ms: percentile(ms, .9) }
}

export function missReason(query: string, projectId: string | null): KbMissReason {
  const words = query.trim().split(/\s+/)
  if (words.some(word => /[a-z][A-Z]|[_/]|\w\.\w|\w-\w+\.\w/.test(word))) return 'identifier'
  if (words.length === 1) return 'one_word'
  return projectId ? 'no_match' : 'no_project'
}

/** The next request of the same turn tells whether a search helped. Rows come oldest first. */
function outcomes(rows: KbQualityRow[]) {
  const turns = new Map<string, KbQualityRow[]>()
  for (const row of rows) {
    if (row.source === 'auto') continue
    const key = row.turnId ?? row.conversationId
    turns.set(key, [...turns.get(key) ?? [], row])
  }
  const result = new Map<string, { outcome: KbSearchOutcome; position: number }>()
  for (const turn of turns.values()) {
    turn.forEach((row, index) => {
      if (row.source !== 'tool_search') return
      if (row.status !== 'delivered') return void result.set(row.id, { outcome: 'not_found', position: 0 })
      // Documents opened before the next search belong to this one.
      const rest = turn.slice(index + 1), end = rest.findIndex(item => item.source === 'tool_search')
      const opened = (end < 0 ? rest : rest.slice(0, end)).filter(item => item.source === 'tool_document' && item.status === 'delivered').flatMap(item => item.documents)
      const places = opened.map(id => row.documents.indexOf(id)).filter(place => place >= 0)
      result.set(row.id, places.length ? { outcome: 'opened', position: Math.min(...places) + 1 }
        : { outcome: opened.length ? 'wrong' : end >= 0 && rest[end]!.query !== row.query ? 'repeated' : 'unknown', position: 0 })
    })
  }
  return result
}

export function kbQuality(rows: KbQualityRow[], from: number, to: number, truncated = false): KbQualityReport {
  const found = outcomes(rows)
  const searches = rows.filter(row => row.source === 'tool_search'), auto = rows.filter(row => row.source === 'auto')
  const documents = rows.filter(row => row.source === 'tool_document')
  const totals: KbQualityReport['totals'] = { searches: searches.length,
    outcomes: { not_found: 0, opened: 0, wrong: 0, repeated: 0, unknown: 0 },
    positions: { first: 0, top4: 0, lower: 0 }, misses: { identifier: 0, one_word: 0, no_project: 0, no_match: 0 } }
  const days = new Map<string, KbQualityRow[]>(), failures = new Map<string, KbQualityReport['failures'][number]>()
  for (const row of searches) {
    const { outcome, position } = found.get(row.id)!
    totals.outcomes[outcome]++
    if (position) totals.positions[position === 1 ? 'first' : position <= 4 ? 'top4' : 'lower']++
    const reason = outcome === 'not_found' ? missReason(row.query, row.projectId) : null
    if (reason) totals.misses[reason]++
    const day = new Date(row.createdAt).toISOString().slice(0, 10)
    days.set(day, [...days.get(day) ?? [], row])
    if (outcome === 'opened' || outcome === 'unknown') continue
    const key = outcome + '\0' + row.query.toLocaleLowerCase('ru'), known = failures.get(key)
    failures.set(key, { query: row.query.slice(0, 300), count: (known?.count ?? 0) + 1, outcome, reason, lastAt: row.createdAt })
  }
  const searched = new Set(searches.flatMap(row => row.turnId ?? []))
  const delivered = auto.filter(row => row.status === 'delivered')
  const tokens = (source: string) => rows.reduce((sum, row) => sum + (row.source === source ? row.tokens : 0), 0)
  return {
    from, to, truncated, totals,
    timing: { model: timing(searches.filter(row => row.semantic)), plain: timing(searches.filter(row => !row.semantic)) },
    automatic: { count: auto.length, delivered: delivered.length,
      searchedAnyway: delivered.filter(row => row.turnId && searched.has(row.turnId)).length, medianMs: timing(auto).medianMs },
    documents: { count: documents.length, missing: documents.filter(row => row.status !== 'delivered').length },
    tokens: { automatic: tokens('auto'), search: tokens('tool_search'), document: tokens('tool_document'), topics: tokens('tool_topics') },
    days: [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, list]) => {
      const count = (outcome: KbSearchOutcome) => list.filter(row => found.get(row.id)!.outcome === outcome).length
      return { day, searches: list.length, notFound: count('not_found'), wrong: count('wrong'), repeated: count('repeated'), medianMs: timing(list).medianMs }
    }),
    failures: [...failures.values()].sort((a, b) => b.count - a.count || b.lastAt - a.lastAt).slice(0, 50)
  }
}
