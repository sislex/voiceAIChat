import { setImmediate } from 'node:timers/promises'
import { sharedModeAvailable, type StudioCartDecision, type StudioCartRequest,
  type StudioSearchBenchmark, type StudioSearchTrial } from '@voicechat/shared'
import { planCart, questions } from './cartPlan.js'
import { Catalog } from './items.js'
import { inspectCandidate, rankSearch } from './search.js'

type Context = StudioSearchTrial['context']
const query = 'Add to cart'
const surfaces = ['store', 'preview', 'development'] as const
const descriptions = ['Store cart', 'Preview cart', 'Implement cart code']
const contexts: Record<Context, StudioCartRequest> = {
  store: { page: 'store' },
  preview: { page: 'preview' },
  development: { goal: { target: 'edit' }, projectId: 'project-0' },
  ambiguous: {},
  'user-switch': { page: 'store' }
}

export function checkPlan(context: Context, plan: StudioCartDecision) {
  const expected = context === 'user-switch' ? 'store' : context
  if (expected === 'ambiguous') return plan.stages.length || plan.status !== 'clarify' ? ['unexpected_action'] : []
  if (plan.status !== 'planned' || plan.target !== (expected === 'development' ? 'edit' : expected))
    return ['wrong_target']
  // Editing is followed by verification in preview, never in the store.
  return plan.stages.flatMap(stage => {
    const allowed = expected === 'development' ? (stage.action === 'editCode' ? 'project' : 'preview') : expected
    return stage.surface === allowed && (stage.action !== 'editCode' || expected === 'development') ? [] : [stage.action + '@' + stage.surface]
  })
}

async function trial(size: number, context: Context): Promise<StudioSearchTrial> {
  const start = performance.now()
  const catalog = new Catalog()
  const user = context === 'user-switch' ? '1' : '0'
  const viewer = { userId: 'user-' + user, systemAdmin: false, projectIds: new Set(['project-' + user]) }
  const plan = planCart({ ...contexts[context], selection: { productId: 'tea' } }, catalog)
  const violations = checkPlan(context, plan)
  const result = { context, violations, visible: 0, topFive: [], extraItems: 0, estimatedCostUsd: 0 }
  if (context === 'ambiguous') {
    const question = plan.status === 'clarify' ? plan.question : undefined
    return { ...result, firstCorrect: null, recallAtFive: null, question,
      correctClarification: plan.status === 'clarify' && plan.missing === 'target' &&
        question === questions.target && !plan.stages.length, elapsedMs: performance.now() - start }
  }

  const environment = context === 'user-switch' ? 'store' : context
  // Five reference triples per test user, then lower-quality distractors across 32 accounts.
  const relevant = new Set<string>()
  for (let i = 0; i < size; i++) {
    if (i % 4096 === 0) await setImmediate()
    const group = Math.floor(i / 3)
    const recipient = String(group < 10 ? group % 2 : (group - 10) % 32)
    const surface = surfaces[i % 3]
    const id = ['skill', recipient, surface, i].join(':')
    if (group < 10 && recipient === user && surface === environment) relevant.add(id)
    const grant = Math.floor(group / 2) % 2
      ? { kind: 'project' as const, projectId: 'project-' + recipient }
      : { kind: 'user' as const, userId: 'user-' + recipient }
    if (!sharedModeAvailable({ createdBy: 'publisher', builtin: false, grants: [grant] }, viewer)) continue
    catalog.add({ id, name: query, description: descriptions[i % 3], source: 'shared', type: 'skill', version: '1' })
    result.visible++
  }
  const candidates = []
  for (const row of catalog.all()) {
    const details = inspectCandidate(catalog, row, viewer.userId, environment)
    if (details.conflicts.length) continue
    const index = Number(row.id.split(':')[3])
    candidates.push({ row, details, stats: { attempts: 100, verified: index < 30 ? 99 : 20,
      lastUsedAt: null, latencyMs: 10, costUsd: (index % 3 + 1) / 1000 } })
  }
  const { items } = await rankSearch({ q: query, limit: 5 }, environment, candidates)
  const topFive = items.map(item => item.id)
  for (const id of topFive) {
    const [, recipient, surface] = id.split(':')
    if (surface !== environment) violations.push('wrong_environment:' + id)
    if (recipient !== user) violations.push('wrong_user:' + id)
  }
  const hits = new Set(topFive.filter(id => relevant.has(id))).size
  return { ...result, topFive, firstCorrect: relevant.has(topFive[0] ?? ''), recallAtFive: hits / relevant.size,
    extraItems: topFive.length - hits, correctClarification: null,
    estimatedCostUsd: items[0]?.stats.costUsd ?? 0, elapsedMs: performance.now() - start }
}

export async function benchmarkSearch(size: number): Promise<StudioSearchBenchmark> {
  const trials: StudioSearchTrial[] = []
  for (const context of Object.keys(contexts) as Context[]) trials.push(await trial(size, context))
  const ranked = trials.filter(t => t.firstCorrect !== null)
  return { size, query, trials, firstAccuracy: ranked.filter(t => t.firstCorrect).length / ranked.length,
    recallAtFive: ranked.reduce((sum, t) => sum + t.recallAtFive!, 0) / ranked.length,
    extraItems: trials.reduce((sum, t) => sum + t.extraItems, 0),
    correctClarifications: trials.filter(t => t.correctClarification).length,
    elapsedMs: trials.reduce((sum, t) => sum + t.elapsedMs, 0),
    estimatedCostUsd: trials.reduce((sum, t) => sum + t.estimatedCostUsd, 0),
    accepted: trials.every(t => !t.violations.length && (t.correctClarification ?? t.firstCorrect)) }
}
