import {
  blockOrderIssues, modeHasCapabilities, type BlockOrder, compareLabScores, labClaimsPass, labCapabilityKey, labDifference, labTotalCost,
  type ModelAttemptMetrics, type ModelCallMetrics, type LabRun, type LabVariant, type StageComparisonResponse, type StageComparisonRow, type TurnStage,
  capabilityInstructions, chatInstructionHintEntries, instructionContextId,
  type SnapshotBlock, type ModeCapabilities, type StageReplayReason, type TurnStageSnapshot
} from '@voicechat/shared'

import { shortCapabilityCatalogEnabled } from '../prompt/capabilitySource.js'
import { contextGroup } from '../prompt/requestOrder.js'
import { promptBlock } from '../prompt/contextBlocks.js'

export type ReplayInput = { source?: import('@voicechat/shared').StageReplaySource; blockOrder?: BlockOrder; orderRevision?: string; system: string; prompt: string; blocks?: SnapshotBlock[] }

/** Rebuild only from recorded UTF-8 ranges. Older opaque ranges cannot be reordered safely. */
function reorderReplay(input: ReplayInput, order: BlockOrder): ReplayInput | 'missing' {
  if (blockOrderIssues(order).length) return 'missing'
  const result: ReplayInput = { system: '', prompt: '', blockOrder: order, orderRevision: 'draft:' + order.join('.') }
  const blocks: SnapshotBlock[] = []
  for (const field of ['system', 'prompt'] as const) {
    const source = Buffer.from(input[field])
    const parts: Array<{ block: SnapshotBlock; data: Buffer }> = []
    let end = 0
    for (const block of input.blocks ?? []) {
      if (block.field !== field) continue
      if (block.offset < end || block.offset + block.bytes > source.length ||
          source.subarray(end, block.offset).toString().trim()) return 'missing'
      end = block.offset + block.bytes
      const data = source.subarray(block.offset, end)
      if (block.group) parts.push({ block, data })
      else if (data.toString().trim()) return 'missing'
    }
    if (source.subarray(end).toString().trim()) return 'missing'
    parts.sort((a, b) => order.indexOf(a.block.group!) - order.indexOf(b.block.group!))
    let offset = 0
    for (const { block, data } of parts) {
      if (offset) {
        blocks.push({ field, offset, bytes: 2, itemIds: [], title: field })
        result[field] += '\n\n'
        offset += 2
      }
      blocks.push({ ...block, offset })
      result[field] += data.toString()
      offset += data.length
    }
  }
  return { ...result, blocks }
}

export function replayInput(snapshot: TurnStageSnapshot | 'expired' | null, draft?: ModeCapabilities): ReplayInput | StageReplayReason {
  if (!snapshot) return 'missing'
  if (snapshot === 'expired' || snapshot.expiresAt <= Date.now()) return 'expired'
  if (snapshot.kind !== 'model') return 'not_model'
  if (snapshot.redacted) return 'redacted'
  if (snapshot.truncated) return 'truncated'
  if (!snapshot.replayable) return 'missing'
  const input = { system: snapshot.system.value, prompt: snapshot.prompt.value,
    ...(snapshot.blockOrder ? { blockOrder: snapshot.blockOrder } : {}),
    ...(snapshot.orderRevision ? { orderRevision: snapshot.orderRevision } : {}) }
  const orderOverride = draft?.blockOrder
  if (orderOverride && !draft?.dispatcher.enabled && !modeHasCapabilities(draft)) {
    const original = { ...input, blocks: snapshot.blocks.value }
    return JSON.stringify(orderOverride) === JSON.stringify(input.blockOrder) ? original : reorderReplay(original, orderOverride)
  }
  if (!draft) return { ...input, blocks: snapshot.blocks.value }

  // Keep the original dispatch decision. A scenario renders its own linked skills.
  const blocks = snapshot.blocks.value
  const prefixes = ['mode-scenario-', 'mode-instruction-', 'mode-skill-'].map(instructionContextId)
  const isCapability = (id: string) => id === instructionContextId('mode-catalog') || prefixes.some(p => id.startsWith(p))
  const slots = blocks.filter(b => b.itemIds.some(isCapability))
  const selected = new Set(slots.map(b => b.itemIds[0]))
  const scenarioId = draft.scenarios.find(s => selected.has(instructionContextId('mode-scenario-' + s.id)))?.id
  const skillIds = draft.skills.filter(s => selected.has(instructionContextId('mode-skill-' + s.id))).map(s => s.id)
  const selection = scenarioId || skillIds.length ? { scenarioId, skillIds, instructionsOff: [] } : null
  const entries = chatInstructionHintEntries(capabilityInstructions(draft, 'Lab', selection, undefined, shortCapabilityCatalogEnabled()))
  const replacements = new Map(entries.map(e => [instructionContextId(e.instructionIds[0]!), e]))
  const additions = entries.filter(e => !selected.has(instructionContextId(e.instructionIds[0]!)))
  const fixed = new Set(draft.instructions.filter(item => item.required).map(item => instructionContextId('mode-instruction-' + item.id)))
  for (const block of slots) if (block.group === 'rules') for (const id of block.itemIds) fixed.add(id)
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
        const revision = promptBlock(itemIds, 'Lab capability', entry.text).revision
        const scenario = draft?.scenarios.find(s => itemIds.includes(instructionContextId('mode-scenario-' + s.id)))
        for (const skill of scenario?.skills ?? []) itemIds.push(instructionContextId('mode-skill-' + skill))
        const data = Buffer.from(entry.text)
        manifest.push({ field, offset: size, bytes: data.length, itemIds, title: 'Lab capability',
          group: contextGroup(itemIds, fixed), revision })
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
        if (block.group === 'rules' && !replacement) {
          manifest.push({ ...block, offset: size })
          append(bytes.subarray(block.offset, end))
          if (block === slots.at(-1) && additions.length) append(Buffer.from('\n\n'))
        }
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
  const rendered = { ...input, blocks: manifest }
  const order = draft.blockOrder ?? input.blockOrder
  if (!order) return rendered
  const sorted = reorderReplay(rendered, order)
  if (typeof sorted !== 'string' && !draft.blockOrder) sorted.orderRevision = input.orderRevision
  return sorted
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

function replayOutcome(run: LabRun): StageComparisonRow['outcome'] {
  const { status, result } = run
  if (status === 'queued' || status === 'running') return 'pending'
  if (status === 'skipped' || status === 'cancelled') return status
  if (status === 'error' || result.error || !result.answer?.trim()) return 'unavailable'
  return status === 'passed' && labClaimsPass(result.claimCheck) && !result.checks?.some(check => !check.passed)
    ? 'passed' : 'failed'
}

type Measurement = { durationMs?: number | null; costUsd?: number | null }

function sumCalls(values: Measurement[]): ModelCallMetrics {
  const sum = (key: keyof Measurement) => {
    let total = 0
    for (const value of values) {
      const n = value[key]
      if (n == null) return null
      total += n
    }
    return total
  }
  return { calls: values.length, durationMs: sum('durationMs'), costUsd: sum('costUsd') }
}

export function modelAttemptMetrics(models: TurnStage[], replays: Measurement[]): ModelAttemptMetrics {
  const first = Math.min(...models.map(stage => stage.attempt))
  const initial = models.filter(stage => stage.attempt === first)
  const repeats = [...models.filter(stage => stage.attempt !== first), ...replays]
  return { firstAttempt: sumCalls(initial), repeats: sumCalls(repeats), total: sumCalls([...initial, ...repeats]) }
}

export function compareStageReplays(stage: TurnStage, entries: Array<{ run: LabRun; variant: LabVariant }>): StageComparisonResponse {
  const answered = stage.status === 'completed' && stage.outputBytes !== 0
  const original: StageComparisonRow = {
    outcome: answered ? (labClaimsPass(stage.claimCheck) ? 'passed' : 'failed') : 'unavailable',
    id: stage.stageId, experimentId: null, attempt: stage.attempt, provider: stage.provider, model: stage.model,
    status: stage.status, durationMs: stage.durationMs, inputTokens: stage.inputTokens, outputTokens: stage.outputTokens,
    costUsd: stage.costUsd ?? null, totalCostUsd: null, claimCheck: stage.claimCheck ?? null, answer: null,
    passed: answered && labClaimsPass(stage.claimCheck),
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
    const { result } = run
    const model = result.model || variant.model
    const outcome = replayOutcome(run)
    const evaluated = outcome === 'passed' || outcome === 'failed'
    const status = outcome === 'failed' ? 'failed' : run.status
    const difference = labDifference(variant.provider !== stage.provider || model !== stage.model, !!variant.capabilities,
      !!variant.capabilities?.blockOrder && JSON.stringify(variant.capabilities.blockOrder) !== JSON.stringify(variant.baseOrder))
    // A different source attempt can have a different input. Keep it visible outside this ranking.
    const sameInput = source.attempt === stage.attempt
    replays.push({
      ...(result.isolation ? { isolation: result.isolation } : {}),
      id: run.id, experimentId: run.experimentId, attempt: source.attempt, provider: variant.provider, model, status,
      durationMs: result.durationMs ?? null, inputTokens: result.inputTokens ?? null, outputTokens: result.outputTokens ?? null,
      costUsd: result.costUsd ?? null, totalCostUsd: null, claimCheck: result.claimCheck ?? null, answer: result.answer ?? null,
      outcome, passed: outcome === 'passed', regression: sameInput && original.passed && outcome === 'failed', rank: null,
      ...difference, comparable: evaluated && sameInput && difference.comparable
    })
  }
  const totals = new Map([...groups].map(([key, runs]) => [key, labTotalCost(runs)] as const))
  for (const row of replays) row.totalCostUsd = totals.get(keys.get(row.id)!) ?? null
  const score = (row: StageComparisonRow) => ({
    passed: Number(row.passed), totalCostUsd: row.totalCostUsd, avgDurationMs: row.durationMs
  })
  const ranked = replays.filter(row => row.comparable)
    .sort((a, b) => compareLabScores(score(a), score(b)))
  ranked.forEach((row, index) => { row.rank = index + 1 })
  const metrics = modelAttemptMetrics([stage], replays.filter(row => row.attempt === stage.attempt &&
    row.outcome !== 'pending' && row.outcome !== 'skipped' &&
    (row.outcome !== 'cancelled' || row.durationMs != null || row.costUsd != null)))
  return { original, replays, metrics, ranking: ranked.map(row => row.id) }
}
