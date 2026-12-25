import type { DispatchRecheckRequest, ModeCapabilities, StudioRouting, StudioSkillRecommendation, StudioSkillRoutingQuery } from '@voicechat/shared'
import type { Skill } from './skills.js'
import type { VoiceChatDb } from '../db/database.js'
import { routeRequest, routingCandidates } from '../prompt/studioRouting.js'

export async function studioDispatch(db: VoiceChatDb, userId: string, mode: StudioRouting['mode'],
  capabilities: ModeCapabilities, text: string, diagnostics?: DispatchRecheckRequest) {
  const candidates = routingCandidates(capabilities, text)
  const history = candidates.tied.length > 1
    ? await db.chat.routingUsage(userId, candidates.tied.map(item => item.id)).catch(() => [])
    : []
  return routeRequest(mode, capabilities, text, candidates, history, diagnostics)
}

// Explicit skill recommendations never override the normal turn dispatcher.
export function recommendStudioSkills(q: StudioSkillRoutingQuery, rows: Skill[]) {
  const items: StudioSkillRecommendation[] = []
  for (const row of rows) {
    const m = row.method
    if (row.state !== 'published' || !row.aggregates || m.goal !== q.goal || m.input !== q.input || m.output !== q.output ||
        !m.conditions.every(c => q.conditions.includes(c)) || !m.tools.every(t => q.tools.includes(t))) continue
    items.push({ id: row.id, version: row.version, method: m, text: row.text, dependency: row.dependency, metrics: row.metrics,
      applicability: (1 + m.conditions.length) / (1 + q.conditions.length) })
  }
  return { items: items.sort((a, b) => b.applicability - a.applicability ||
    (b.metrics.quality ?? 0) - (a.metrics.quality ?? 0) || b.metrics.coverage - a.metrics.coverage ||
    (a.metrics.costUsd ?? Infinity) - (b.metrics.costUsd ?? Infinity)) }
}
