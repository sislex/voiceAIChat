import {
  capabilityInstructions, chatInstructionHintEntries, instructionContextId,
  type ModeCapabilities, type StageReplayReason, type TurnStageSnapshot
} from '@voicechat/shared'

export type ReplayInput = { system: string; prompt: string }

export function replayInput(snapshot: TurnStageSnapshot | 'expired' | null, draft?: ModeCapabilities): ReplayInput | StageReplayReason {
  if (!snapshot) return 'missing'
  if (snapshot === 'expired' || snapshot.expiresAt <= Date.now()) return 'expired'
  if (snapshot.kind !== 'model') return 'not_model'
  if (snapshot.redacted) return 'redacted'
  if (snapshot.truncated) return 'truncated'
  if (!snapshot.replayable) return 'missing'
  const input = { system: snapshot.system.value, prompt: snapshot.prompt.value }
  if (!draft) return input

  // Keep the original dispatch decision. A scenario renders its own linked skills.
  const blocks = snapshot.blocks.value
  const prefixes = ['mode-scenario-', 'mode-instruction-', 'mode-skill-'].map(instructionContextId)
  const isCapability = (id: string) => id === instructionContextId('mode-catalog') || prefixes.some(p => id.startsWith(p))
  const slots = blocks.filter(b => b.itemIds.some(isCapability))
  const selected = new Set(slots.map(b => b.itemIds[0]))
  const scenarioId = draft.scenarios.find(s => selected.has(instructionContextId('mode-scenario-' + s.id)))?.id
  const skillIds = draft.skills.filter(s => selected.has(instructionContextId('mode-skill-' + s.id))).map(s => s.id)
  const entries = chatInstructionHintEntries(capabilityInstructions(draft, 'Lab', { scenarioId, skillIds, instructionsOff: [] }))
  const replacements = new Map(entries.map(e => [instructionContextId(e.instructionIds[0]!), e.text]))
  const additions = entries.filter(e => !selected.has(instructionContextId(e.instructionIds[0]!))).map(e => e.text)
  if (!slots.length && additions.length) {
    input.system = [input.system, ...additions].filter(Boolean).join('\n\n')
    return input
  }
  for (const field of ['system', 'prompt'] as const) {
    const bytes = Buffer.from(input[field])
    let cursor = 0
    const chunks: Buffer[] = []
    for (const block of slots.filter(b => b.field === field)) {
      const end = block.offset + block.bytes
      if (block.offset < cursor || end > bytes.length || !block.itemIds.every(isCapability)) return 'missing'
      const text = replacements.get(block.itemIds[0]!)
      const parts = block === slots.at(-1) ? [text, ...additions] : [text]
      chunks.push(bytes.subarray(cursor, block.offset), Buffer.from(parts.filter(Boolean).join('\n\n')))
      cursor = end
    }
    input[field] = Buffer.concat([...chunks, bytes.subarray(cursor)]).toString()
  }
  return input
}

// Keep the prepared input out of public turn payloads and persisted queue entries.
const pending = new Map<string, { messageId: string; input: ReplayInput }>()
export function bindReplay(conversationId: string, messageId: string, input: ReplayInput) {
  pending.set(conversationId, { messageId, input })
}
export function clearReplay(conversationId: string) {
  pending.delete(conversationId)
}
export function pendingReplay(conversationId: string, messageId?: string) {
  const item = pending.get(conversationId)
  return item && item.messageId === messageId ? item.input : undefined
}
