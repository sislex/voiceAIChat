import {
  CONTEXT_MCP_ITEM_IDS, instructionContextId, toolNameForContextId,
  type SnapshotBlock, type StudioUsageQuery, type StudioUsageResponse,
  type UsageItem, type TurnStage, type UsageKind
} from '@voicechat/shared'

export type UsageStage = {
  conversationId?: string
  tenantId?: string | null
} & Pick<TurnStage, 'turnId' | 'stageId' | 'attempt' | 'startedAt' | 'kind' | 'status' | 'toolName'> & {
  model?: string | null
  claimCheck?: string | null
  outcome?: TurnStage['outcome'] | null
  inputTokens?: number | null
  cacheReadTokens?: number | null
  cacheCreationTokens?: number | null
  outputTokens?: number | null
  costUsd?: number | null
  inputBytes?: number | null
  durationMs?: number | null
  attachedJson: string | null
  expiresAt: number | null
  blocksJson: string | null
  toolsJson: string | null
  skillJson: string | null
}

function parse<T>(json: string | null, fallback: T): T {
  try { return json ? JSON.parse(json) ?? fallback : fallback } catch { return fallback }
}

export function kindOf(id: string): UsageKind {
  if (id.startsWith('builtin.tool.')) return 'tool'
  if (id.startsWith('builtin.skill.')) return 'skill'
  if (id.startsWith('builtin.scenario.')) return 'scenario'
  if (id.startsWith('builtin.')) return 'instruction'
  if (/^(skill-|instruction-mode-skill-)/.test(id)) return 'skill'
  if (id.startsWith('instruction-mode-scenario-')) return 'scenario'
  if (id.startsWith('instruction-')) return 'instruction'
  if (/^(mcp-|tool-)/.test(id)) return 'tool'
  return 'context'
}

const toolPatterns = CONTEXT_MCP_ITEM_IDS.map(id => ({
  id, pattern: toolNameForContextId(id)?.split('*')
}))

export function toolItemId(name: string): string {
  if (/^(mcp-|tool-|skill-|instruction-mode-skill-)/.test(name)) return name
  if (name === 'WebSearch' || name === 'WebFetch' || name.startsWith('mcp__web__')) return 'mcp-web'
  for (const { id, pattern } of toolPatterns) {
    if (pattern && (pattern.length === 1 ? pattern[0] === name :
      name.startsWith(pattern[0]!) && pattern.slice(1).every(part => name.includes(part)))) return id
  }
  return name.startsWith('mcp__') ? name.replaceAll('__', '-') : 'tool-' + name
}

function calledItem(stage: UsageStage, configured: Set<string>): string {
  const name = stage.toolName!
  if (name.toLowerCase() === 'skill') {
    const { skill } = parse<{ skill?: unknown }>(stage.skillJson, {})
    if (typeof skill === 'string' && /^[\p{L}\p{N}_.:/@-]{1,200}$/u.test(skill)) {
      // Only emit a configured identifier. Never promote arbitrary arguments to usage metadata.
      const modeId = instructionContextId('mode-skill-' + skill)
      const localId = 'skill-' + encodeURIComponent(skill)
      if (configured.has(modeId)) return modeId
      if (configured.has(localId)) return localId
    }
  }
  return configured.has(name) ? name : toolItemId(name)
}

export function summarizeStudioUsage(query: StudioUsageQuery, stages: UsageStage[], now: number,
  onCall?: (id: string, stage: UsageStage) => void): Omit<StudioUsageResponse, 'items' | 'totals'> & { items: UsageItem[] } {
  const rows = new Map<string, UsageItem>()
  const turns = new Map<string, UsageStage[]>()
  const seen = new Set<string>()
  for (const stage of stages) {
    const key = JSON.stringify([stage.turnId, stage.stageId, stage.attempt])
    if (seen.has(key)) continue
    seen.add(key)
    const group = turns.get(stage.turnId) ?? []
    group.push(stage)
    turns.set(stage.turnId, group)
  }

  let covered = 0
  let configured = 0
  for (const group of turns.values()) {
    const attached = new Set<string>()
    const sent = new Set<string>()
    const used = new Set<string>()
    let hasConfig = false
    let hasSnapshot = false
    function touch(id: string, time: number) {
      const row = rows.get(id) ?? { itemId: id, kind: kindOf(id), attached: 0, sent: 0,
        invoked: 0, completed: 0, failed: 0, uniqueTurns: 0, lastUsedAt: time, sentBytes: 0 }
      if (id.startsWith('builtin.')) Object.assign(row, { source: 'builtin' })
      rows.set(id, row)
      row.lastUsedAt = Math.max(row.lastUsedAt ?? time, time)
      if (!used.has(id)) row.uniqueTurns++
      used.add(id)
      return row
    }
    for (const stage of group) {
      if (stage.kind !== 'assembly' || !stage.attachedJson) continue
      const ids = parse<string[] | null>(stage.attachedJson, null)
      if (!Array.isArray(ids)) continue
      hasConfig = true
      for (const id of ids) {
        const row = touch(id, stage.startedAt)
        if (!attached.has(id)) row.attached++
        attached.add(id)
      }
    }
    for (const stage of group) {
      const live = stage.expiresAt !== null && stage.expiresAt > now
      if (stage.kind === 'model' && live) {
        hasSnapshot = true
        const send = (id: string, bytes: number) => {
          onCall?.(id, stage)
          const row = touch(id, stage.startedAt)
          if (!sent.has(id)) row.sent++
          sent.add(id)
          row.sentBytes += bytes
        }
        // Builtins are recorded only when applied. The parent block owns the bytes.
        for (const id of attached) if (id.startsWith('builtin.')) send(id, 0)
        for (const block of parse<SnapshotBlock[]>(stage.blocksJson, [])) {
          const ids = [...new Set(block.itemIds)]
          if (!ids.length) send('_unattributed', block.bytes)
          else {
            const weights = ids.map(id => block.itemBytes?.[block.itemIds.indexOf(id)] ?? 0)
            const total = weights.reduce((sum, weight) => sum + weight, 0)
            let cumulative = 0, assigned = 0
            ids.forEach((id, index) => {
              cumulative += total ? weights[index]! : 1
              const end = Math.floor(block.bytes * cumulative / (total || ids.length))
              send(id, end - assigned)
              assigned = end
            })
          }
        }
        for (const name of parse<string[]>(stage.toolsJson, [])) {
          send(attached.has(name) ? name : toolItemId(name), 0)
        }
      }
      if (stage.kind === 'tool' && stage.toolName && stage.status !== 'skipped') {
        const id = calledItem(live ? stage : { ...stage, skillJson: null }, attached)
        const match = /^mcp__([^_]+)__(.+)$/.exec(stage.toolName)
        if (match) {
          const key = 'builtin.tool.' + match[1] + '.' + match[2]
          for (const candidate of [key, key + '.attached']) {
            if (!attached.has(candidate)) continue
            onCall?.(candidate, stage)
            const builtin = touch(candidate, stage.startedAt)
            builtin.invoked++
            if (stage.status === 'completed') builtin.completed++
            if (stage.status === 'error') builtin.failed++
          }
        }
        onCall?.(id, stage)
        const row = touch(id, stage.startedAt)
        row.invoked++
        if (stage.status === 'completed') row.completed++
        if (stage.status === 'error') row.failed++
      }
    }
    if (hasConfig) configured++
    if (hasSnapshot) covered++
  }
  const totalTurns = turns.size
  const items = [...rows.values()].filter(row => !query.kind || row.kind === query.kind)
    .sort((a, b) => a.itemId.localeCompare(b.itemId))
  return { ...query, totalTurns, coverage: totalTurns ? covered / totalTurns : 0,
    attachedCoverage: totalTurns ? configured / totalTurns : 0, items }
}
