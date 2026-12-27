import { instructionContextId, normalizeClaudeModel, toolNameForContextId, type ChatInstruction, type ConversationContextSnapshot,
  type RequestDiff, type RequestDiffReason, type SnapshotItem, type SnapshotToolSchema, type TurnSnapshot } from '@voicechat/shared'
import { sourceRevision } from './llm/catalogSize.js'
import type { TurnMode } from './prompt/capabilitySource.js'
import { contextGroup } from './prompt/requestOrder.js'
import { redact } from './operator/operatorMcp.js'

interface CurrentRequest {
  accessRevoked: boolean
  mode: TurnMode | null
  instructions: ChatInstruction[]
  required: readonly string[]
  disabled: readonly string[]
  items: Map<string, SnapshotItem>
  tools?: SnapshotToolSchema[]
  toolsBasis: RequestDiff['toolsBasis']
}

export function requestDiff({ attempt, before }: TurnSnapshot, preview: ConversationContextSnapshot,
  current: CurrentRequest): RequestDiff {
  const { mode, items: catalog, toolsBasis } = current
  const gaps: RequestDiff['gaps'] = []
  function gap(field: string, source?: string, reason: RequestDiffReason = 'not_recorded') {
    gaps.push({ field, source, reason })
    return null
  }
  const sources = new Map(preview.groups.flatMap(group => group.items.map(item => [item.id, item] as const)))
  const disabled = (id: string) => current.disabled.includes(id) || sources.get(id)?.enabled === false
  function missing(id: string): RequestDiffReason {
    if (disabled(id)) return 'disabled_in_mode'
    if (current.accessRevoked && /^instruction-(shared-mode$|mode-)/.test(id)) return 'access_revoked'
    if (sources.has(id) || catalog.has(id)) return 'condition_not_met'
    return /^(instruction-|skill-|builtin\.)/.test(id) ? 'removed' : 'unknown'
  }

  const fixed = new Set(current.required)
  for (const item of current.instructions) {
    if (item.kind || item.id === 'operator-mode' || item.id === 'make-ui-qa') fixed.add(instructionContextId(item.id))
  }
  for (const item of mode?.capabilities?.instructions ?? []) {
    if (item.required) fixed.add(instructionContextId('mode-instruction-' + item.id))
  }
  // Match occurrences by stable source IDs, independently of position, title and revision.
  const order = mode?.blockOrder
  const now = preview.promptPreview.blocks.map(block => ({ ...block, group: contextGroup(block.itemIds, fixed) }))
  if (order) now.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group))
  const pending = new Map<string, number[]>()
  now.forEach((block, index) => {
    const key = JSON.stringify(block.itemIds)
    if (!pending.has(key)) pending.set(key, [])
    pending.get(key)!.push(index)
  })
  // Runtime spans (user message, history, separators) have no preview source.
  const past = before.blocks?.filter(block => block.itemIds?.length)
  const recorded = past && !before.blocks.some(block => !block.itemIds)
  if (!recorded) gap('blocks')
  const blocks: RequestDiff['blocks'] = []
  const matched = new Set<number>()
  function compare(indexBefore: number | null, indexNow: number | null) {
    const old = indexBefore == null ? undefined : past?.[indexBefore]
    const next = indexNow == null ? undefined : now[indexNow]
    const source = (old ?? next)!.itemIds
    const id = source[0]!
    const hashBefore = old?.revision ?? null
    const hashNow = next?.revision ?? null
    const changed = hashBefore && hashNow ? hashBefore !== hashNow : null
    let reason: RequestDiffReason | undefined
    if ((!recorded && !old) || (old && (!hashBefore || old.bytes == null))) {
      reason = 'not_recorded'
      if (old && !hashBefore) gap('blocks.revision', id)
      if (old && old.bytes == null) gap('blocks.bytes', id)
    } else if (!next) reason = missing(source.find(disabled) ?? id)
    else if (!old) reason = 'unknown'
    else if (changed) reason = 'revision_changed'
    blocks.push({ source, group: old?.group ?? next?.group ?? contextGroup(source, fixed),
      title: redact((next ?? old)!.title), presentBefore: old ? true : recorded ? false : null, presentNow: !!next,
      indexBefore, indexNow, hashBefore, hashNow, bytesBefore: old?.bytes ?? null,
      bytesNow: next ? Buffer.byteLength(next.text) : null, changed, reason })
  }
  past?.forEach((block, index) => {
    const position = pending.get(JSON.stringify(block.itemIds))?.shift()
    if (position != null) matched.add(position)
    compare(index, position ?? null)
  })
  now.forEach((_, index) => { if (!matched.has(index)) compare(null, index) })

  const selected = new Set(now.flatMap(block => block.itemIds))
  for (const item of catalog.values()) {
    if (disabled(item.id)) continue
    if (item.source === 'builtin' || /^instruction-mode-(scenario-|skill-|instruction-)/.test(item.id) ||
        (item.source === 'skill' && sources.get(item.id)?.includedInNextTurn)) selected.add(item.id)
  }
  const previous = new Map(before.items?.map(item => [item.id, item]))
  if (!before.items) gap('items')
  const items: RequestDiff['items'] = []
  for (const id of new Set([...previous.keys(), ...selected])) {
    const old = previous.get(id)
    const next = selected.has(id) ? catalog.get(id) : undefined
    if (!old && !next) continue
    let reason: RequestDiffReason | undefined
    if (!before.items || (old && old.revision == null)) {
      reason = 'not_recorded'
      if (old) gap('items.revision', id)
    } else if (!next) reason = missing(id)
    else if (!old) reason = 'unknown'
    else if (old.revision !== next.revision) reason = 'revision_changed'
    items.push({ id, source: (old ?? next)!.source, before: old?.revision ?? null, current: next?.revision ?? null, reason })
  }

  // A turn records the exact version, the preview names the menu ID of the same model.
  const model = (provider: string, id: string | null) => provider === 'claude' && id ? normalizeClaudeModel(id) || id : id
  const modelChanged = before.provider == null ? gap('provider') : before.model == null ? gap('model')
    : before.provider !== preview.summary.provider ||
      model(before.provider, before.model) !== model(preview.summary.provider, preview.summary.model)
  const blockOrderChanged = before.orderRevision == null ? gap('orderRevision') : !recorded ? null
    : before.orderRevision !== (mode?.orderRevision ?? 'legacy') ||
      JSON.stringify(before.blockOrder) !== JSON.stringify(order) ||
      blocks.some(row => row.indexBefore !== row.indexNow || (row.indexBefore != null && row.indexNow != null &&
        past[row.indexBefore]?.group != null && past[row.indexBefore]?.group !== now[row.indexNow]?.group))
  const schemas = (tools: SnapshotToolSchema[]) => sourceRevision(tools.map(tool => sourceRevision(tool)).sort())
  const disabledTool = before.attachedItemIds?.some(id => {
    const tool = toolNameForContextId(id)
    return tool && (disabled(id) || preview.disallowedTools.includes(tool))
  })
  const toolsChanged = !before.tools || before.parameters?.catalogComplete !== true ? gap('tools')
    : disabledTool || (current.tools ? schemas(before.tools) !== schemas(current.tools) : gap('tools', undefined, 'unknown'))
  const identical = !gaps.length && !modelChanged && !blockOrderChanged && !toolsChanged &&
    !items.some(row => row.reason) && !blocks.some(row => row.reason || row.bytesBefore !== row.bytesNow)
  return { attempt, identical, blocks, items, gaps, blockOrderChanged, modelChanged, toolsChanged, toolsBasis }
}
