import type { KbDocumentSummary, KbModule, KbSearchRequest, KbSearchResult } from '@voicechat/shared'
import { searchTerms } from './engine.js'
import { isCoreRepository, parseOwnerModules } from './ownerModules.js'
import { repositoryKey } from './sources.js'
import type { KnowledgeBaseService } from './types.js'

export function repositoryModule(modules: KbModule[], repository: string): string | undefined {
  if (isCoreRepository(repository)) return 'core'
  const keyOf = (url: string) => {
    const key = repositoryKey(url)
    return /^github\.com\//i.test(key) ? key.toLowerCase() : key
  }
  const key = keyOf(repository)
  const matches = modules.filter(m => m.repository && keyOf(m.repository) === key &&
    m.status !== 'disabled' && (m.status === 'ready' || m.indexedSha))
  return (matches.find(m => m.ref === 'dev') ?? matches.find(m => m.ref === 'main') ?? matches[0])?.id
}

// The ownership table is the only declared parent/child relation. A configured
// source alone does not make it a child. Resolve by repository, not by slug.
export async function childLinks(base: KnowledgeBaseService, request: KbSearchRequest, limit: number): Promise<KbSearchResult[]> {
  const map = await base.document('core:modules.md')
  if (!map || !base.modules) return []
  let owners
  try { owners = parseOwnerModules(map.body) } catch { return [] }
  const modules = await base.modules()
  const children = new Set<string>()
  for (const owner of owners) {
    const id = owner.repository && repositoryModule(modules, owner.repository)
    if (id && id !== 'core') children.add(id)
  }
  // BM25 scores from different corpora are not comparable. Prefer exact
  // metadata matches, then query coverage in the navigation label.
  const terms = new Set(searchTerms(request.query))
  const links: { hit: KbSearchResult; rank: number }[] = []
  for (const module of children) {
    const found = await base.search({ ...request, module, limit: 1 })
    const hit = found[0]
    if (hit?.module !== module) continue
    const label = new Set(searchTerms([module, hit.title, hit.heading].join(' ')))
    const coverage = [...terms].filter(term => label.has(term)).length
    const exact = hit.matchTypes.some(type => type !== 'lexical' && type !== 'semantic')
    links.push({ hit, rank: coverage + (exact ? terms.size + 1 : 0) })
  }
  return links.sort((a, b) => b.rank - a.rank).slice(0, limit).map(({ hit }) => ({
    ...hit, score: 0, matchTypes: [], excerpt: '', symbols: [], relatedFiles: [],
    explanation: 'Ссылка на дочернюю базу. Откройте раздел через document.'
  }))
}

function grams(value: string): Set<string> {
  const result = new Set<string>()
  for (const word of searchTerms(value)) {
    for (let i = 1; i < word.length; i++) result.add(word.slice(i - 1, i + 1))
  }
  return result
}

// Dice similarity over metadata only. Navigation must never become evidence
// for auto-injection, even for an exact match on a tag.
export function nearbyTopics(topics: KbDocumentSummary[], request: KbSearchRequest, limit: number): KbSearchResult[] {
  const query = grams(request.query)
  // Require coverage of the query itself: a short shared word can otherwise
  // resurrect an unrelated topic after lexical search rejected it.
  const minimum = Math.max(2, Math.ceil(query.size / 2))
  if (!query.size) return []
  return topics.filter(topic =>
    (!request.module || topic.module === request.module) &&
    (!request.kinds?.length || request.kinds.includes(topic.kind)) &&
    (!request.tags?.length || request.tags.some(tag => topic.tags.includes(tag)))
  ).map(topic => {
    const terms = grams([topic.title, ...topic.tags, topic.sourcePath].join(' '))
    let common = 0
    for (const term of terms) if (query.has(term)) common++
    return { topic, similarity: common < minimum ? 0 : 2 * common / (query.size + terms.size) }
  }).filter(item => item.similarity > 0)
    .sort((a, b) => b.similarity - a.similarity || a.topic.id.localeCompare(b.topic.id))
    .slice(0, Math.min(3, limit)).map(({ topic }) => ({
      module: topic.module, documentId: topic.id, chunkId: topic.id + '#overview',
      title: topic.title, heading: topic.title, anchor: '', sourcePath: topic.sourcePath,
      scope: topic.scope, projectId: topic.projectId, freshness: topic.freshness,
      score: 0, matchTypes: [], symbols: [], relatedFiles: [], excerpt: '',
      explanation: 'Точных совпадений нет. Близкая тема.'
    }))
}
