import type { BlockGroup } from './blockOrder'

export interface ContextTokens {
  /** Excludes both cache counters. */
  inputTokens: number | null
  cacheReadTokens: number
  cacheCreationTokens: number
  outputTokens: number | null
}

export interface ContextSize {
  bytes: number
  estimatedTokens: number
  estimatedFromBytes: true
  /** Fraction of input including cache. */
  share: number | null
}

export interface ContextBlock extends ContextSize {
  field: 'system' | 'prompt'
  group?: BlockGroup
  itemIds: string[]
}

export interface ContextCall extends ContextTokens {
  stageId: string
  attempt: number
  call: number
  basis: 'stream' | 'stage' | 'child'
  model: string | null
  totalInputTokens: number | null
  contextTokens: number | null
  windowTokens: number
  windowShare: number | null
  reserveTokens: number | null
  blocks: ContextBlock[]
  history: (ContextSize & { messageCount: number | null }) | null
  unattributed: number | null
}

export type ContextCostReason = 'missing_baseline' | 'provider_not_reported'

export interface ContextQualityResponse {
  turnId: string
  perCall: ContextCall[]
  task: ContextTokens & {
    callCount: number
    totalInputTokens: number | null
    totalTokens: number | null
    costUsd: number | null
    costReason: ContextCostReason | null
    composition: {
      blocks: ContextBlock[]
      uniqueBytes: number
      uniqueEstimatedTokens: number
      repeatedEstimatedTokens: number
    }
  }
  suggestions: Array<{
    kind: 'unused' | 'history' | 'duplicate'
    itemId: string
    estimatedSavingsTokens: number
    call: number
  }>
}
