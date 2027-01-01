// How well the knowledge base answers: the report of the administrator page, computed from stored usage.

/** What became of one search of the model. */
export type KbSearchOutcome =
  /** Nothing was returned. */
  | 'not_found'
  /** The model opened a document that the search returned. */
  | 'opened'
  /** The model opened a document the search did not return: it was missed or ranked too low. */
  | 'wrong'
  /** The next step was another search with other words. */
  | 'repeated'
  /** No further request: the answer came from the excerpts, or the model went elsewhere. */
  | 'unknown'

export type KbMissReason =
  /** The name of a file, symbol or domain. */
  | 'identifier'
  /** One ordinary word: there is little to match. */
  | 'one_word'
  /** The search had no project, so only common topics were visible. */
  | 'no_project'
  | 'no_match'

export interface KbQualityTotals {
  searches: number
  outcomes: Record<KbSearchOutcome, number>
  /** Position of the opened document in the results: first, second to fourth, lower. */
  positions: { first: number; top4: number; lower: number }
  misses: Record<KbMissReason, number>
}
export interface KbQualityTiming { count: number; medianMs: number; p90Ms: number }
export interface KbQualityReport {
  from: number
  to: number
  /** The period held more requests than the report reads; the newest ones are counted. */
  truncated: boolean
  totals: KbQualityTotals
  /** Searches by what made them slow: reordering by a model, or the search itself. */
  timing: { model: KbQualityTiming; plain: KbQualityTiming }
  automatic: { count: number; delivered: number; searchedAnyway: number; medianMs: number }
  documents: { count: number; missing: number }
  tokens: { automatic: number; search: number; document: number; topics: number }
  days: Array<{ day: string; searches: number; notFound: number; wrong: number; repeated: number; medianMs: number }>
  /** Queries that failed, the most frequent first. */
  failures: Array<{ query: string; count: number; outcome: 'not_found' | 'wrong' | 'repeated'; reason: KbMissReason | null; lastAt: number }>
}
