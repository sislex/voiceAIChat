import {
  compareLabScores, labCapabilityKey, labDifference, labTotalCost,
  type LabRun, type LabVariant, type StageComparisonResponse, type StageComparisonRow, type TurnStage,
  capabilityInstructions, chatInstructionHintEntries, instructionContextId,
  type SnapshotBlock, type ModeCapabilities, type StageReplayReason, type TurnStageSnapshot
} from '@voicechat/shared'

export type ReplayInput = { system: string; prompt: string; blocks?: SnapshotBlock[] }

export function replayInput(snapshot: TurnStageSnapshot | 'expired' | null, draft?: ModeCapabilities): ReplayInput | StageReplayReason {
  if (!snapshot) return 'missing'
  if (snapshot === 'expired' || snapshot.expiresAt <= Date.now()) return 'expired'
  if (snapshot.kind !== 'model') return 'not_model'
  if (snapshot.redacted) return 'redacted'
  if (snapshot.truncated) return 'truncated'
  if (!snapshot.replayable) return 'missing'
  const input = { system: snapshot.system.value, prompt: snapshot.prompt.value }
  if (!draft) return { ...input, blocks: snapshot.blocks.value }

  // Keep the original dispatch decision. A scenario renders its own linked skills.
  const blocks = snapshot.blocks.value
  const prefixes = ['mode-scenario-', 'mode-instruction-', 'mode-skill-'].map(instructionContextId)
  const isCapability = (id: string) => id === instructionContextId('mode-catalog') || prefixes.some(p => id.startsWith(p))
  const slots = blocks.filter(b => b.itemIds.some(isCapability))
  const selected = new Set(slots.map(b => b.itemIds[0]))
  const scenarioId = draft.scenarios.find(s => selected.has(instructionContextId('mode-scenario-' + s.id)))?.id
  const skillIds = draft.skills.filter(s => selected.has(instructionContextId('mode-skill-' + s.id))).map(s => s.id)
  const entries = chatInstructionHintEntries(capabilityInstructions(draft, 'Lab', { scenarioId, skillIds, instructionsOff: [] }))
  const replacements = new Map(entries.map(e => [instructionContextId(e.instructionIds[0]!), e]))
  const additions = entries.filter(e => !selected.has(instructionContextId(e.instructionIds[0]!)))
  const manifest: SnapshotBlock[] = []
  for (const field of ['system', 'prompt'] as const) {
    const bytes = Buffer.from(input[field])
    let cursor = 0
    let size = 0
    const chunks: Buffer[] = []
    function append(chunk: Buffer) {
      size += chunk.length
      chunks.push(chunk)
    }
    function render(parts: typeof entries) {
      for (const [index, entry] of parts.entries()) {
        if (index) append(Buffer.from('\n\n'))
        const itemIds = entry.instructionIds.map(instructionContextId)
        const scenario = draft?.scenarios.find(s => itemIds.includes(instructionContextId('mode-scenario-' + s.id)))
        for (const skill of scenario?.skills ?? []) itemIds.push(instructionContextId('mode-skill-' + skill))
        const data = Buffer.from(entry.text)
        manifest.push({ field, offset: size, bytes: data.length, itemIds, title: 'Lab capability' })
        append(data)
      }
    }
    for (const block of blocks.filter(b => b.field === field)) {
      const end = block.offset + block.bytes
      if (block.offset < cursor || end > bytes.length) return 'missing'
      append(bytes.subarray(cursor, block.offset))
      if (slots.includes(block)) {
        if (!block.itemIds.every(isCapability)) return 'missing'
        const replacement = replacements.get(block.itemIds[0]!)
        render([...(replacement ? [replacement] : []), ...(block === slots.at(-1) ? additions : [])])
      } else {
        manifest.push({ ...block, offset: size })
        append(bytes.subarray(block.offset, end))
      }
      cursor = end
    }
    append(bytes.subarray(cursor))
    if (field === 'system' && !slots.length && additions.length) {
      if (size) append(Buffer.from('\n\n'))
      render(additions)
    }
    input[field] = Buffer.concat(chunks).toString()
  }
  return { ...input, blocks: manifest }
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

export function compareStageReplays(stage: TurnStage, entries: Array<{ run: LabRun; variant: LabVariant }>): StageComparisonResponse {
  const claimsPass = (value: TurnStage['claimCheck']) => value === 'none' || value === 'confirmed'
  const original: StageComparisonRow = {
    id: stage.stageId, experimentId: null, attempt: stage.attempt, provider: stage.provider, model: stage.model,
    status: stage.status, durationMs: stage.durationMs, inputTokens: stage.inputTokens, outputTokens: stage.outputTokens,
    costUsd: null, totalCostUsd: null, claimCheck: stage.claimCheck ?? null, answer: null,
    passed: stage.status === 'completed' && claimsPass(stage.claimCheck),
    regression: false, rank: null, ...labDifference(false, false)
  }
  // Each replay experiment calls its variant "replay". Group by the requested configuration across experiments.
  const groups = new Map<string, LabRun[]>()
  const replays: StageComparisonRow[] = []
  const keys = new Map<string, string>()
  for (const { run, variant } of entries) {
    const source = run.source
    if (!source || source.conversationId !== stage.conversationId || source.turnId !== stage.turnId ||
        source.stageId !== stage.stageId) continue
    const key = JSON.stringify([source.attempt, variant.provider, variant.model, labCapabilityKey(variant)])
    const group = groups.get(key) ?? []
    group.push(run)
    groups.set(key, group)
    keys.set(run.id, key)
    const { result, status } = run
    const model = result.model || variant.model
    const passed = status === 'passed' && claimsPass(result.claimCheck) && !result.checks?.some(check => !check.passed)
    const difference = labDifference(variant.provider !== stage.provider || model !== stage.model, !!variant.capabilities)
    // A different source attempt can have a different input. Keep it visible outside this ranking.
    const sameInput = source.attempt === stage.attempt
    replays.push({
      id: run.id, experimentId: run.experimentId, attempt: source.attempt, provider: variant.provider, model, status,
      durationMs: result.durationMs ?? null, inputTokens: result.inputTokens ?? null, outputTokens: result.outputTokens ?? null,
      costUsd: result.costUsd ?? null, totalCostUsd: null, claimCheck: result.claimCheck ?? null, answer: result.answer ?? null,
      passed, regression: sameInput && original.passed && !passed && status !== 'queued' && status !== 'running', rank: null,
      ...difference, comparable: sameInput && difference.comparable
    })
  }
  const totals = new Map([...groups].map(([key, runs]) => [key, labTotalCost(runs)] as const))
  for (const row of replays) row.totalCostUsd = totals.get(keys.get(row.id)!) ?? null
  const score = (row: StageComparisonRow) => ({
    passed: Number(row.passed), totalCostUsd: row.totalCostUsd, avgDurationMs: row.durationMs
  })
  const ranked = replays.filter(row => row.comparable && row.status !== 'queued' && row.status !== 'running')
    .sort((a, b) => compareLabScores(score(a), score(b)))
  ranked.forEach((row, index) => { row.rank = index + 1 })
  return { original, replays, ranking: ranked.map(row => row.id) }
}
