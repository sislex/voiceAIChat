import { instructionContextId, type ClaudeLogEntry, type ContextPromptBlock,
  type SnapshotBlock, type SnapshotContent, type SnapshotField, type TurnStage,
  type TurnStageSnapshot } from '@voicechat/shared'
import { stageSnapshotLimits } from './config.js'
import { redact } from './operator/operatorMcp.js'

export interface SnapshotDraft {
  input?: string
  output?: string
  system?: string
  tools?: string[]
  blocks?: SnapshotBlock[]
  composite?: boolean
  /** Rules that travel inside the message; used only to tell sets of instructions apart, never stored. */
  rules?: string
  answer?: string
  orderRevision?: string
  blockOrder?: import('@voicechat/shared').BlockOrder
}

/** Use the offsets from compilation. Never search for instruction text in user input. */
export function requestBlocks(system: string, prompt: string, compiled: {
  blocks: ContextPromptBlock[]; offsets: number[]
}, scenario?: { id: string; skills: readonly string[]; skillBytes?: number[] }, parts?: import('./prompt/requestOrder.js').RequestPart[]): SnapshotBlock[] {
  const result: SnapshotBlock[] = []
  for (const field of ['system', 'prompt'] as const) {
    const source = field === 'system' ? system : prompt
    let cursor = 0
    let offset = 0
    function append(end: number, block?: ContextPromptBlock, group?: SnapshotBlock['group']) {
      if (end <= cursor) return
      const bytes = Buffer.byteLength(source.slice(cursor, end))
      const itemIds = [...(block?.itemIds ?? [])]
      let itemBytes = block?.itemBytes
      if (scenario && itemIds.includes(instructionContextId('mode-scenario-' + scenario.id))) {
        if (scenario.skillBytes?.length && itemIds.length === 1) {
          const used = scenario.skillBytes.reduce((a, b) => a + b, 0)
          if (used <= bytes) itemBytes = [bytes - used, ...scenario.skillBytes]
        }
        for (const id of scenario.skills) itemIds.push(instructionContextId('mode-skill-' + id))
      }
      result.push({ field, offset, bytes, itemIds, ...(group ? { group } : {}), ...(itemBytes ? { itemBytes } : {}), title: block?.title ?? field,
        ...(block?.revision ? { revision: block.revision } : {}) })
      cursor = end
      offset += bytes
    }
    if (parts) {
      for (const part of parts.filter(p => p.field === field).sort((a, b) => a.offset - b.offset)) {
        if (part.offset < cursor || !source.startsWith(part.text, part.offset)) throw new Error('Invalid request span')
        append(part.offset)
        append(part.offset + part.text.length, part.block, part.group)
      }
    } else if (field === (system ? 'system' : 'prompt')) {
      compiled.blocks.forEach((block, i) => {
        const start = compiled.offsets[i]
        if (start === undefined || start < cursor || !source.startsWith(block.text, start)) return
        append(start)
        append(start + block.text.length, block)
      })
    }
    append(source.length)
  }
  return result
}

/** A role gets plain text without compiled blocks: every paragraph of its rules becomes a block named by its first words. */
export function textBlocks(system: string, prompt: string): SnapshotBlock[] {
  const blocks: SnapshotBlock[] = []
  let offset = 0
  for (const part of system.match(/[\s\S]+?(?:\n{2,}|$)/g) ?? []) {
    const bytes = Buffer.byteLength(part), line = part.trim().split('\n')[0]!
    blocks.push({ field: 'system', offset, bytes, itemIds: [], title: line.length > 80 ? line.slice(0, 80).replace(/\s+\S*$/, '') + '…' : line || 'Инструкции' })
    offset += bytes
  }
  if (prompt) blocks.push({ field: 'prompt', offset: 0, bytes: Buffer.byteLength(prompt), itemIds: [], title: 'Задание этапа' })
  return blocks
}

export function toolPayload(entry: ClaudeLogEntry): string | undefined {
  try {
    const content = JSON.parse(entry.raw)?.message?.content
    if (Array.isArray(content)) {
      const match = content.find(b => b?.type === entry.kind &&
        (entry.kind === 'tool_use' ? b.id : b.tool_use_id) === entry.toolUseId)
      const value = entry.kind === 'tool_use' ? match?.input : match?.content
      if (value !== undefined) return typeof value === 'string' ? value : JSON.stringify(value)
    }
  } catch { /* Clients may provide only detail. */ }
  return entry.detail
}

export function buildStageSnapshot(row: TurnStage, draft: SnapshotDraft,
  limits = stageSnapshotLimits(), createdAt = Date.now()): TurnStageSnapshot | null {
  if ((row.kind === 'worker' || row.kind === 'checker') && draft.input === undefined) return null
  let redacted = false
  let truncated = false
  const max = limits.fieldBytes
  function field<T extends string | string[] | SnapshotBlock[] | null>(original: T): SnapshotField<T> {
    let value: string | string[] | SnapshotBlock[] | null = redact(original)
    const changed = JSON.stringify(value) !== JSON.stringify(original)
    redacted ||= changed
    const cut = value !== null && Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value)) > max
    if (cut && typeof value === 'string') {
      const buffer = Buffer.from(value)
      let end = max
      while (end && (buffer[end]! & 0xc0) === 0x80) end--
      value = buffer.toString('utf8', 0, end)
    } else if (cut && Array.isArray(value)) {
      // Keep whole elements so a truncated manifest remains valid JSON.
      let used = 2
      let length = 0
      for (const item of value) {
        used += Buffer.byteLength(JSON.stringify(item)) + (length ? 1 : 0)
        if (used > max) break
        length++
      }
      value = value.slice(0, length)
    }
    truncated ||= cut
    return { value: value as T, redacted: changed, truncated: cut }
  }
  let content: SnapshotContent
  const input = field(draft.input ?? '')
  const output = field(draft.output ?? '')
  switch (row.kind) {
    // A step of a role is one request too. It is shown like the main one, but cannot be replayed alone.
    case 'worker':
    case 'checker':
    case 'model':
      content = { kind: 'model', system: field(draft.system ?? ''), prompt: input,
        ...(draft.orderRevision ? { orderRevision: draft.orderRevision } : {}),
        ...(draft.blockOrder ? { blockOrder: draft.blockOrder } : {}),
        blocks: field(draft.blocks ?? (row.kind === 'model' ? [] : textBlocks(draft.system ?? '', draft.input ?? ''))), tools: field(draft.tools ?? null), response: output }
      break
    case 'tool':
      content = { kind: row.kind, arguments: input, result: output }
      break
    case 'dispatcher':
    case 'planner':
      content = { kind: row.kind, input, choice: output, ...(draft.system ? { system: field(draft.system) } : {}) }
      break
    default: return null
  }
  return { ...content, conversationId: row.conversationId, turnId: row.turnId,
    stageId: row.stageId, attempt: row.attempt, createdAt, expiresAt: createdAt + limits.ttlMs,
    redacted, truncated, replayable: row.kind !== 'worker' && row.kind !== 'checker' && !redacted && !truncated && !draft.composite &&
      row.status === 'completed' && draft.input !== undefined && draft.output !== undefined }
}
