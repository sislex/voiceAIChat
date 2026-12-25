import type { StudioItemUsage } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { summarizeStudioUsage, type UsageStage } from '../studioUsage.js'
import { DAY } from '../studioUsageDaily.js'
import type { Catalog } from './items.js'
import type { EvidenceQuery } from './itemEvidence.js'
import { sourceOf } from './itemVersions.js'

export function references(catalog: Catalog, id: string) {
  const rows = catalog.list({ pageSize: Number.MAX_SAFE_INTEGER }).items
  const visited = new Set([id])
  for (const target of visited) {
    for (const row of rows) if (catalog.links(row.id).includes(target)) visited.add(row.id)
  }
  visited.delete(id)
  const refs = rows.filter(row => visited.has(row.id))
  const ofType = (type: string) => refs.filter(r => r.type === type).map(({ id, name, version }) => ({ id, name, revision: version }))
  const models = new Set<string>()
  for (const ref of [id, ...visited]) {
    const { type, set, child, mode } = sourceOf(catalog, ref)
    if (mode?.model && typeof mode.model === 'string') models.add(mode.model)
    if (type === 'scenario') for (const m of set?.scenarios.find(s => s.id === child)?.models ?? []) models.add(m)
  }
  return { modes: ofType('mode'), scenarios: ofType('scenario'),
    templates: refs.filter(r => r.stageTemplate).map(r => r.id), models }
}

export async function itemUsage(db: VoiceChatDb, catalog: Catalog, id: string, q: EvidenceQuery): Promise<StudioItemUsage> {
  const { user, key, from, to, revision } = q
  const now = Date.now()
  const refs = references(catalog, id)
  const runs = await db.chat.studioItemEvidence(q)
  const stages = new Set<string>()
  const recentCalls: StudioItemUsage['recentCalls'] = []
  const attempts = new Set<string>()
  for (const r of runs) {
    if (r.model) refs.models.add(r.model)
    if (r.turnId) attempts.add(JSON.stringify([r.conversationId, r.turnId, r.attempt]))
    for (const stage of r.stages) stages.add(stage)
  }
  const filters = { from, to, scope: 'work' as const, itemId: key }
  const scoped = !!revision || !!q.mode
  const daily = !scoped && key ? (await db.chat.studioUsageReport(user, filters, now)).series : undefined
  const groups = new Map<number, UsageStage[]>()
  if (key) {
    for (const row of await db.chat.studioUsageStages(user, filters, now)) {
      if (row.tenantId && row.tenantId !== q.tenant) continue
      if (scoped && !attempts.has(JSON.stringify([row.conversationId, row.turnId, row.attempt]))) continue
      const day = Math.floor(row.startedAt / DAY)
      const group = groups.get(day) ?? []
      group.push(row)
      groups.set(day, group)
    }
    const seen = new Set<UsageStage>()
    for (const group of groups.values()) {
      summarizeStudioUsage(filters, group, now, (id, row) => {
        if (id !== key || seen.has(row) || !row.conversationId) return
        seen.add(row)
        stages.add(row.kind)
        if (row.model) refs.models.add(row.model)
        const { conversationId, turnId, stageId, attempt, startedAt } = row
        recentCalls.push({ conversationId, turnId, stageId, attempt, startedAt })
      })
    }
    recentCalls.sort((a, b) => b.startedAt - a.startedAt || b.attempt - a.attempt)
    recentCalls.splice(10)
  }
  const series: StudioItemUsage['series'] = daily ?? []
  if (!daily) {
    const counts = new Map<number, number>()
    for (const r of runs) if (r.source === 'turn') {
      const day = Math.floor(r.at / DAY)
      counts.set(day, (counts.get(day) ?? 0) + 1)
    }
    for (let d = Math.floor(from / DAY); d * DAY < to; d++) {
      const row = summarizeStudioUsage(filters, groups.get(d) ?? [], now).items.find(x => x.itemId === key)
      series.push({ day: new Date(d * DAY).toISOString().slice(0, 10), sent: row?.sent ?? 0,
        invoked: row?.invoked ?? 0, completed: row?.completed ?? 0, failed: row?.failed ?? 0,
        attempts: counts.get(d) ?? 0 })
    }
  }
  return { id, from, to, revision, ...refs, recentCalls, models: [...refs.models], stages: [...stages], series }
}
