import type { StudioCartComparison, StudioCartDecision, StudioCartRequest, StudioCartSelection } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { builtinHash } from '../prompt/builtinItems.js'
import { itemId, type Catalog } from './items.js'
import { rankCart } from './cartPlan.js'
import { addTemplates } from './scenarioLibrary.js'
import { cartId } from './scenarios.js'

type Plan = Exclude<StudioCartDecision, { status: 'clarify' }>
type Labels = Record<'store' | 'preview', string>
interface History {
  version: number
  revisions: Labels[]
  comparison?: StudioCartComparison[]
}

const hash = (value: unknown) => builtinHash(JSON.stringify(value))

// A mode is a container. Following all its edges would load every sibling scenario.
function components(catalog: Catalog, roots: string[], projectId?: string) {
  const seen = new Set<string>()
  const rows: StudioCartSelection['components'] = []
  for (const id of roots) {
    if (seen.has(id)) continue
    seen.add(id)
    const row = catalog.item(id)
    if (!row || (row.source === 'project' && !row.projectIds?.includes(projectId ?? '')) ||
      row.tool?.available === false || row.mcpServer?.available === false) return null
    rows.push({ id, version: row.version, text: catalog.body(id)?.text ?? null })
    // Builtin provenance points to admin-only editor records. The effective text is already in the row.
    if (row.type !== 'mode') roots.push(...catalog.links(id).filter(link => !link.startsWith('builtinText:')))
  }
  return rows
}

export async function selectCart(db: VoiceChatDb, user: string, tenant: string | undefined,
  catalog: Catalog, input: StudioCartRequest, plan: Plan) {
  const { query, tabId, feedback, selectionId } = input.search!
  const mode = input.mode ?? 'workspace'
  const source = catalog.modeSources.get(mode)
  const { target, productId } = plan
  const stage = plan.stages.find(s => s.action === (target === 'edit' ? 'editCode' : 'addOne'))!
  const scope = [user, tenant, input.projectId, mode, source?.mode.createdAt, source?.mode.version, query]
  const key = 'studio.cart.search.' + hash(scope)
  const raw = await db.settings.getAppConfig(key)
  const history: History = raw ? JSON.parse(raw) : { version: 0, revisions: [] }
  const set = source?.set
  const choose = (surface: keyof Labels, labels?: Labels) =>
    set && rankCart(set, surface, 'addOne', query, labels?.[surface])?.id || null

  if (feedback) {
    if (!set || target === 'edit') return 'invalid_feedback'
    if (feedback.version !== history.version) return 'version_conflict'
    const previous = history.revisions.at(-1)
    if ('rollback' in feedback) {
      if (!previous) return 'invalid_feedback'
      history.revisions.pop()
    } else {
      history.revisions.push(feedback.labels)
      history.revisions = history.revisions.slice(-20)
    }
    const next = history.revisions.at(-1)
    const labels = 'labels' in feedback ? feedback.labels : previous!
    history.comparison = (['store', 'preview'] as const).map(environment => ({
      environment, expected: labels[environment], before: choose(environment, previous), after: choose(environment, next)
    }))
    if ('labels' in feedback && history.comparison.some(row => row.after !== row.expected)) return 'invalid_feedback'
    history.version++
  }

  const active = history.revisions.at(-1)
  const result: StudioCartSelection = {
    status: 'selected', action: stage.action, target, version: history.version,
    correction: target === 'edit' ? null : active?.[target] ?? null,
    comparison: history.comparison, components: [], contextBytes: 0
  }
  const local = target === 'edit' ? set && rankCart(set, 'project', 'editCode', query)?.id : choose(target, active)
  if (!source && !catalog.item(cartId)) addTemplates(catalog)
  const scenario = source ? local && itemId('scenario', 'mode', mode, local) : cartId
  if (!scenario) {
    if (selectionId) return 'stale_selection'
    result.status = 'catalog_gap'
    result.gapId = hash([scope, target, stage.action])
    await db.settings.compareStudioConfig('studio.cart.gap.' + result.gapId, null,
      JSON.stringify({ user, tenant, projectId: input.projectId, target, mode, action: stage.action, queryHash: hash(query), createdAt: Date.now() }))
    return result
  }

  const roots = stage.itemIds.filter(id => !/^(scenario|skill):/.test(id))
  const rows = components(catalog, [...roots, scenario], input.projectId)
  if (!rows) return 'component_unavailable'
  stage.itemIds = rows.map(row => row.id)
  result.components = rows
  result.contextBytes = Buffer.byteLength(JSON.stringify(rows))
  result.selectionId = hash([scope, tabId, input.page, target, productId, history.version, plan.stages, rows])
  if (selectionId && selectionId !== result.selectionId) return 'stale_selection'
  if (feedback && !await db.settings.compareStudioConfig(key, raw, JSON.stringify(history))) return 'version_conflict'
  return result
}
