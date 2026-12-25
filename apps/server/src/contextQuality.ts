import { modelWindowTokens, type ContextBlock, type ContextCall, type ContextQualityResponse,
  type ContextSize, type ContextTokens, type SnapshotBlock, type TurnSnapshot, type TurnStage,
  type TurnStageSnapshot } from '@voicechat/shared'
import type { VoiceChatDb } from './db/database.js'
import { fullInput, tokens } from './contextCalls.js'
import { digest } from './turnSnapshots.js'

const UNUSED_SHARE = 0.1
const HISTORY_SHARE = 0.4

interface Evidence {
  stage: TurnStage
  attempt: TurnSnapshot | null
  snapshot: TurnStageSnapshot | null
}

function size(bytes: number, input: number | null): ContextSize {
  const estimatedTokens = Math.ceil(bytes / 4)
  return { bytes, estimatedTokens, estimatedFromBytes: true, share: input ? estimatedTokens / input : null }
}

function sources({ stage, snapshot, attempt }: Evidence) {
  const saved = snapshot?.kind === 'model' ? snapshot : null
  const blocks = attempt?.before.blocks.length ? attempt.before.blocks : saved?.blocks.value ?? []
  const fields = new Map<string, Buffer>()
  function identity(block: SnapshotBlock) {
    const field = saved?.[block.field]
    if (field && !field.redacted) {
      let bytes = fields.get(block.field)
      if (!bytes) {
        bytes = Buffer.from(field.value)
        fields.set(block.field, bytes)
      }
      const end = block.offset + block.bytes
      if (end <= bytes.length) return digest(bytes.subarray(block.offset, end))
    }
    // Never equate unrelated blocks just because they have the same size.
    const item = block.itemIds.length === 1 && attempt?.before.items.find(i => i.id === block.itemIds[0])
    if (item && !attempt?.before.redacted && Buffer.byteLength(item.text) === block.bytes) return item.hash
    return JSON.stringify([stage.stageId, stage.attempt, block.field, block.offset])
  }
  return blocks.map(block => ({ block, key: identity(block) }))
}

function sum(calls: ContextCall[], key: 'inputTokens' | 'outputTokens') {
  return calls.some(call => call[key] === null) ? null : calls.reduce((n, call) => n + call[key]!, 0)
}

export function contextQuality(turnId: string, evidence: Evidence[], invoked: Map<string, number>): ContextQualityResponse {
  const perCall: ContextCall[] = []
  const suggestions: ContextQualityResponse['suggestions'] = []
  const unique = new Map<string, ContextBlock>()
  const bySize = (a: ContextBlock, b: ContextBlock) => b.bytes - a.bytes
  let repeatedEstimatedTokens = 0
  const charged = new Set<number>()
  let cost = 0
  let reason: ContextQualityResponse['task']['costReason'] = evidence.length ? null : 'provider_not_reported'
  for (const entry of evidence) {
    const { stage, attempt } = entry
    const context = attempt?.after?.context
    const amount = attempt?.after?.metrics.costUsd
    if (context?.missingBaseline) reason = 'missing_baseline'
    else if (amount == null || amount < 0) reason ??= 'provider_not_reported'
    else if (!charged.has(stage.attempt)) {
      cost += amount
      charged.add(stage.attempt)
    }
    const parts = sources(entry)
    const samples = context?.calls?.length ? context.calls :
      [{ ...tokens(stage), basis: 'stage' as const, model: stage.model }]
    for (const sample of samples) {
      const call = perCall.length + 1
      const model = sample.model ?? stage.model
      const windowTokens = modelWindowTokens(model ?? '')
      const totalInputTokens = fullInput(sample)
      const contextTokens = sample.basis === 'stage' ? context?.contextTokens ?? totalInputTokens : totalInputTokens
      const seen = new Set<string>()
      const blocks: ContextBlock[] = []
      let historyBytes = 0
      let historyId = 'history'
      for (const { block, key } of parts) {
        const { itemIds, field, group, bytes } = block
        const part = { field, group, itemIds, ...size(bytes, contextTokens) }
        repeatedEstimatedTokens += part.estimatedTokens
        if (!unique.has(key)) unique.set(key, part)
        if (group === 'history') {
          historyBytes += bytes
          historyId = itemIds[0] ?? historyId
          continue
        }
        blocks.push(part)
        const itemId = itemIds[0]
        if (itemId && seen.has(key)) {
          suggestions.push({ kind: 'duplicate', itemId, call, estimatedSavingsTokens: part.estimatedTokens })
        } else if (itemId && (part.share ?? 0) > UNUSED_SHARE && itemIds.every(id => invoked.get(id) === 0)) {
          suggestions.push({ kind: 'unused', itemId, call, estimatedSavingsTokens: part.estimatedTokens })
        }
        seen.add(key)
      }
      const retained = attempt?.before.parameters.historyMessages
      const history = parts.length ? { ...size(historyBytes, contextTokens),
        messageCount: !historyBytes ? 0 : typeof retained === 'number' ? retained : attempt?.before.history.count ?? null } : null
      if (history && history.estimatedTokens > windowTokens * HISTORY_SHARE) {
        suggestions.push({ kind: 'history', itemId: historyId, call,
          estimatedSavingsTokens: Math.ceil(history.estimatedTokens - windowTokens * HISTORY_SHARE) })
      }
      const attributed = blocks.reduce((n, b) => n + b.estimatedTokens, history?.estimatedTokens ?? 0)
      perCall.push({ ...tokens(sample), stageId: stage.stageId, attempt: stage.attempt, call,
        basis: sample.basis, model, totalInputTokens, contextTokens, windowTokens,
        windowShare: contextTokens === null ? null : contextTokens / windowTokens,
        reserveTokens: contextTokens === null ? null : Math.max(0, windowTokens - contextTokens),
        blocks: blocks.sort(bySize), history,
        unattributed: contextTokens ? Math.max(0, 1 - attributed / contextTokens) : null })
    }
  }
  const spend: ContextTokens = {
    inputTokens: sum(perCall, 'inputTokens'), outputTokens: sum(perCall, 'outputTokens'),
    cacheReadTokens: perCall.reduce((n, c) => n + c.cacheReadTokens, 0),
    cacheCreationTokens: perCall.reduce((n, c) => n + c.cacheCreationTokens, 0)
  }
  const totalInputTokens = fullInput(spend)
  const blocks = [...unique.values()].sort(bySize)
  const uniqueEstimatedTokens = blocks.reduce((n, b) => n + b.estimatedTokens, 0)
  return { turnId, perCall, suggestions, task: { ...spend, totalInputTokens,
    totalTokens: totalInputTokens === null || spend.outputTokens === null ? null : totalInputTokens + spend.outputTokens,
    callCount: perCall.length, costUsd: reason ? null : Number(cost.toFixed(12)), costReason: reason,
    composition: { uniqueEstimatedTokens, repeatedEstimatedTokens,
      uniqueBytes: blocks.reduce((n, b) => n + b.bytes, 0),
      blocks: blocks.map(b => ({ ...b, share: uniqueEstimatedTokens ? b.estimatedTokens / uniqueEstimatedTokens : null })) }
  } }
}

export async function readContextQuality(chat: VoiceChatDb['chat'], owner: string, id: string, turnId: string) {
  const turn = await chat.turnStages(owner, id, turnId)
  if (!turn?.stages.length) return null
  const evidence: Evidence[] = []
  for (const stage of turn.stages) {
    if (stage.kind !== 'model' || stage.status === 'skipped' ||
        (stage.model === null && stage.inputBytes === null && stage.inputTokens === null && stage.outputTokens === null)) continue
    const [attempt, snapshot] = await Promise.all([
      chat.turnSnapshot(owner, id, turnId, stage.attempt),
      chat.stageSnapshot(owner, id, turnId, stage.stageId, stage.attempt)
    ])
    evidence.push({ stage, attempt, snapshot })
  }
  const invoked = new Map<string, number>()
  if (evidence.length) {
    const scope = await chat.contextUsageScope(owner, id)
    const report = await chat.studioUsageReport(owner, { scope, period: '30d' }, Date.now())
    for (const item of report.items) invoked.set(item.itemId, item.invoked)
  }
  return contextQuality(turnId, evidence, invoked)
}
