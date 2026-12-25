import type { ModeScenario, StudioItem } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { builtinHash } from '../prompt/builtinItems.js'
import type { Catalog } from './items.js'
import { cartExamples, cartId, cartSteps, templates, type SavedScenario } from './scenarios.js'

export function addTemplates(catalog: Catalog) {
  for (const [id, scenario] of Object.entries(templates)) {
    catalog.add({ id, type: 'scenario', source: 'builtin', name: scenario.title,
      ...(id === cartId ? { tags: ['shopping', 'ecommerce'], synonyms: ['cart', 'basket', 'корзина'], examples: cartExamples } : {}),
      description: scenario.when, text: JSON.stringify(scenario) })
  }
}

// Only call with a row from the viewer's filtered catalog.
export async function readScenario(db: VoiceChatDb, user: string, tenant: string | undefined,
  catalog: Catalog, row: StudioItem) {
  const text = catalog.body(row.id)!.text!
  const scenario = JSON.parse(text) as ModeScenario
  const revision = builtinHash(JSON.stringify([row.version, text, row.id === cartId ? cartSteps : null]))
  const key = 'studio.scenario.v1.' + builtinHash(JSON.stringify([user, tenant, row.id, row.owner, row.createdAt]))
  const raw = await db.settings.getAppConfig(key)
  const saved: SavedScenario = raw ? JSON.parse(raw) : { favorite: false, examples: [], runs: [] }
  return { key, raw, saved, scenario, revision }
}

export async function summarizeScenarios(db: VoiceChatDb, user: string, tenant: string | undefined,
  catalog: Catalog, rows: StudioItem[]) {
  const scenarios = rows.filter(row => row.type === 'scenario')
  if (!scenarios.length) return
  const now = Date.now()
  const report = scenarios.some(row => catalog.uniqueUsageId(row.id))
    ? await db.chat.studioUsageReport(user, { scope: 'work', kind: 'scenario', from: now - 30 * 86400000, to: now }, now)
    : null
  for (const row of scenarios) {
    const { scenario, revision, saved } = await readScenario(db, user, tenant, catalog, row)
    const latest = saved.runs.find(run => run.revision === revision)
    const mode = row.source === 'builtin' ? undefined : catalog.modeSources.get(decodeURIComponent(row.id.split(':')[2]!))
    const missing = scenario.skills.some(id => !mode?.set?.skills.some(skill => skill.id === id))
    const usage = report?.items.find(item => item.itemId === catalog.uniqueUsageId(row.id))
    row.scenario = {
      revision, category: mode?.mode.name ?? (row.id === cartId ? 'Shopping' : 'Development'),
      favorite: saved.favorite, mine: row.owner === user || saved.examples.length > 0, models: scenario.models,
      usage30d: usage ? { avgPerDay: usage.avgPerDay, itemCostEstimateUsd: usage.itemCostEstimateUsd,
        successRate: usage.successRate } : null,
      latest: latest ? { id: latest.id, at: latest.at, exampleId: latest.exampleId, passed: latest.passed } : null,
      warning: missing ? 'missing_skills' : latest && !latest.passed ? 'failed_check' :
        usage?.signals.failing ? 'usage_failures' : undefined
    }
  }
}
