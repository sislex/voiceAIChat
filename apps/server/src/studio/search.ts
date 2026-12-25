import { isContextDisabled, type ModeScenario, type StudioItem, type StudioSearchEnvironment,
  type StudioSearchRequest, type StudioSearchResult, type StudioSearchStats, type StudioSearchCard } from '@voicechat/shared'
import { searchItems } from '../db/studioSearch.js'
import { cleanText } from './itemDiscovery.js'
import { composition } from './itemComposition.js'
import { sourceOf } from './itemVersions.js'
import { cartId, reviewId } from './scenarios.js'
import { questions } from './cartPlan.js'
import type { Catalog } from './items.js'
import type { CatalogOptions } from './itemSources.js'
import type { Skill } from './skills.js'

const concepts = {
  cart: /корзин|тележк|basket|cart|shopping bag|покупк|purchase/i,
  add: /добав|полож|класть|закин|кинь|купить|add|put|buy/i,
  development: /реализ|разработ|написать|созда|исправ|доработ|программ|исходн|(?:^|\s)код(?:а|е|ом)?(?:\s|$)|\b(?:implement\w*|develop\w*|edit|build|code|patch|fix)\b/i,
  preview: /превью|песочниц|тестов|preview|sandbox|make preview/i,
  verify: /провер|свер|убед|прирост|verify|check|test|review/i,
  click: /клик|наж|щелк|click|tap/i,
  search: /найд|искать|поиск|find|search|lookup/i,
  summary: /итог|кратк|резюм|summar|total/i
}
function meaning(text: string) {
  return Object.entries(concepts).filter(([, pattern]) => pattern.test(text)).map(([key]) => key)
}

export function searchEnvironment(q: string): StudioSearchEnvironment {
  if (concepts.development.test(q)) return 'development'
  if (concepts.preview.test(q)) return 'preview'
  return concepts.cart.test(q) ? 'store' : 'workspace'
}

const brief = (text: string) => cleanText(text).replace(/\s+/g, ' ').slice(0, 160)
export function inspectCandidate(catalog: Catalog, row: StudioItem, user: string,
  environment: StudioSearchEnvironment, model?: string, published?: Skill) {
  const { mode } = sourceOf(catalog, row.id)
  const scenario: ModeScenario | undefined = row.type === 'scenario'
    ? JSON.parse(catalog.body(row.id)!.text!) : undefined
  const graph = composition(catalog, row.id, user)
  const conflicts = new Set<string>(graph.conflicts.map(c => c.kind))
  if (graph.cycles.length) conflicts.add('cycle')
  const usage = catalog.body(row.id)?.usageId
  if (mode && usage && isContextDisabled(mode.disabled, usage)) conflicts.add('disabled')
  if (model && scenario?.models.length && !scenario.models.includes(model)) conflicts.add('model')
  const dependencies = []
  const tools: string[] = []
  function checkTool(item: StudioItem) {
    const info = item.tool!
    if (!info.available) conflicts.add('unavailable')
    const preview = info.server === 'browser' || info.server === 'make' && /^(make_)?preview_/.test(item.name)
    if (environment === 'preview' && !preview || environment === 'store' ||
      environment === 'development' && preview) conflicts.add('environment')
    tools.push(item.id)
  }
  if (row.tool) checkTool(row)
  for (const edge of graph.dependencies) {
    if (edge.type === 'builtinText') continue
    if (edge.status !== 'ok' && (edge.required || edge.type === 'tool')) conflicts.add(edge.status)
    if (!edge.id || !edge.revision || edge.status !== 'ok') continue
    dependencies.push({ id: edge.id, version: edge.revision })
    const child = catalog.item(edge.id)!
    if (child.tool) checkTool(child)
  }

  const method = published?.method
  const example = row.examples?.find(e => e.environment === environment)
  const cart = row.id === cartId
  const intent = [row.name, row.description, method?.goal, method?.input, method?.output].join(' ')
  if (method && environment === 'preview' && method.goal === 'purchase') conflicts.add('environment')
  if (cart && !example && environment !== 'workspace') conflicts.add('environment')
  if (!cart && environment !== 'workspace') {
    const development = row.id === reviewId || concepts.development.test(intent) || method?.goal === 'develop'
    const preview = concepts.preview.test(intent)
    if (development && environment !== 'development' || preview && environment !== 'preview' ||
      environment === 'store' && !concepts.cart.test(intent) ||
      environment === 'preview' && !preview && !tools.length ||
      environment === 'development' && concepts.cart.test(intent) && !development) conflicts.add('environment')
  }
  const effect = cart && (environment === 'store' || environment === 'preview')
    ? (environment === 'preview' ? 'Sandbox only' : 'Store') + ': verify quantity increases by one without checkout.'
    : example?.expectedResult ?? scenario?.done ?? method?.output ?? row.tool?.effect ?? row.description
  const conditions = [environment, ...(scenario && !cart ? [scenario.when] : []), ...(example?.requiredInputs ?? method?.conditions ?? []),
    ...(scenario?.models ?? []), ...(method?.tools ?? [])]
  return { conflicts: [...conflicts], dependencies, examples: example ? [example] : [],
    tools: [...new Set([...tools, ...(example?.tools ?? method?.tools ?? [])])],
    inputs: example?.requiredInputs ?? scenario?.inputs.map(i => brief(i.name)) ?? (method ? [method.input] : []),
    effect: brief(effect), conditions: conditions.map(brief).slice(0, 10) }
}

export function evidenceScore(stats: StudioSearchStats, now: number) {
  const { attempts, verified, lastUsedAt, latencyMs, costUsd } = stats
  const days = lastUsedAt ? Math.max(0, now - lastUsedAt) / 86400000 : Infinity
  return (verified + 1) / (attempts + 2) + 0.15 / (1 + days / 30)
    + 0.1 * attempts / (attempts + 10) - 0.1 * (latencyMs ?? 1000) / (1000 + (latencyMs ?? 1000))
    - 0.1 * (costUsd ?? 1) / (1 + (costUsd ?? 1))
}

type Candidate = { row: StudioItem; details: ReturnType<typeof inspectCandidate>; stats: StudioSearchStats }
export async function rankSearch(q: StudioSearchRequest, environment: StudioSearchEnvironment,
  candidates: Candidate[], semanticScores?: CatalogOptions['semanticScores']): Promise<StudioSearchResult> {
  const rows = candidates.map(({ row, details }) => ({ ...row, examples: details.examples,
    description: row.id === cartId ? details.effect : row.description }))
  const hits = new Set(searchItems(rows, q.q, () => null).map(row => row.id))
  const query = meaning(q.q)
  const descriptions = candidates.map(({ row, details }) =>
    [brief(row.name), row.id === cartId ? '' : brief(row.description), details.effect, details.examples[0]?.goal].join(' '))
  let scores: number[] = []
  if (semanticScores) {
    try {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        scores = await Promise.race([semanticScores(q.q, descriptions),
          new Promise<number[]>(resolve => { timer = setTimeout(() => resolve([]), 1500) })])
      } finally { clearTimeout(timer) }
    } catch { /* Local concepts and FTS remain available offline. */ }
  }
  const now = Date.now()
  const ranked: { score: number; card: StudioSearchCard }[] = []
  candidates.forEach(({ row, details, stats }, index) => {
    const { id, version, type, source } = row
    const exact = id === q.q
    const matched = meaning(descriptions[index]!).filter(word => query.includes(word))
    const local = id === cartId && query.includes('cart') ? 1 : matched.length / Math.max(1, query.length)
    const similarity = Math.max(local, Number.isFinite(scores[index]) ? Math.min(1, scores[index]!) : 0)
    if (!exact && !hits.has(id) && similarity < 0.4) return
    const quality = stats.attempts ? stats.verified / stats.attempts : null
    if (q.minQuality != null && (quality == null || quality < q.minQuality) ||
      q.maxCostUsd != null && (stats.costUsd == null || stats.costUsd > q.maxCostUsd)) return
    const reasons: string[] = [environment, source]
    if (hits.has(id) || exact) reasons.push('text')
    if (similarity >= 0.4) reasons.push('semantic', ...matched)
    if (stats.verified) reasons.push((id === cartId ? 'personal' : 'published') + ' checks: ' + stats.verified)
    const score = (exact ? 10 : 0) + (hits.has(id) ? 1 : 0) + similarity * 3 + evidenceScore(stats, now)
    ranked.push({ score, card: { id, version, type, source, name: brief(row.name),
      conditions: details.conditions, effect: details.effect, reasons, quality, stats } })
  })
  const items = ranked.sort((a, b) => b.score - a.score || a.card.id.localeCompare(b.card.id))
    .slice(0, q.limit ?? 8).map(r => r.card)
  const cart = items.some(item => item.id === cartId)
  const goal = rows.find(r => cart && r.id === cartId)?.examples[0]?.goal ?? q.q
  if (!cart || environment === 'development' || environment === 'workspace') return { items, environment, goal }
  return { items, environment, goal, parameters: { quantity: 1, productId: q.productId,
    storeId: environment === 'store' ? q.storeId : undefined },
    question: q.productId ? undefined : questions.product }
}
