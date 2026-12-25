import type { ContextTokens, TurnMeta, TurnSnapshotAfter, TurnUsage } from '@voicechat/shared'

type Capture = NonNullable<TurnSnapshotAfter['context']>
type Sample = NonNullable<Capture['calls']>[number]

export function tokens(value: Partial<{ [K in keyof ContextTokens]: number | null }>): ContextTokens {
  return {
    inputTokens: value.inputTokens ?? null, outputTokens: value.outputTokens ?? null,
    cacheReadTokens: value.cacheReadTokens ?? 0, cacheCreationTokens: value.cacheCreationTokens ?? 0
  }
}

export function fullInput(value: ContextTokens) {
  return value.inputTokens === null ? null : value.inputTokens + value.cacheReadTokens + value.cacheCreationTokens
}

/** Keep scalar counters only. Output-only snapshots update the current message. */
export class ContextCalls {
  private stream: ContextTokens[] = []
  private children: Sample[] = []
  private latest?: number
  private missingBaseline = false

  observe(value: TurnMeta, claude: boolean, final = false) {
    this.latest = value.contextInputTokens ?? this.latest
    if (!claude) return
    if (value.claudeSessionCostUsd != null) this.missingBaseline = value.costUsd == null
    // A final aggregate can include unobserved work and is not a message boundary.
    if (final) return
    const last = this.stream.at(-1)
    const next = tokens({ ...last, ...value })
    if (!last || (fullInput(next) ?? 0) > (fullInput(last) ?? 0)) this.stream.push(next)
    else this.stream[this.stream.length - 1] = next
  }

  child(model?: string) {
    const sample: Sample = { ...tokens({}), basis: 'child', model }
    this.children.push(sample)
    return (usage?: TurnUsage) => Object.assign(sample, tokens({ ...sample, ...usage }))
  }

  finish(meta?: TurnMeta): Capture {
    const result: Capture = { missingBaseline: this.missingBaseline,
      contextTokens: meta?.contextInputTokens ?? this.latest }
    if (this.children.length) return { ...result, calls: this.children }
    const totals = tokens(meta ?? {})
    if (this.stream.length < 2 || fullInput(totals) !== fullInput(this.stream.at(-1)!)) return result
    const calls: Sample[] = []
    let prior = tokens({ inputTokens: 0, outputTokens: 0 })
    for (const [i, sample] of this.stream.entries()) {
      const current = i === this.stream.length - 1 ? totals : sample
      if (current.inputTokens == null || current.outputTokens == null) return result
      const delta = {
        inputTokens: current.inputTokens - prior.inputTokens!,
        outputTokens: current.outputTokens - prior.outputTokens!,
        cacheReadTokens: current.cacheReadTokens - prior.cacheReadTokens,
        cacheCreationTokens: current.cacheCreationTokens - prior.cacheCreationTokens
      }
      if (Object.values(delta).some(n => n < 0) || !fullInput(delta)) return result
      calls.push({ ...delta, basis: 'stream' })
      prior = current
    }
    if (result.contextTokens != null && fullInput(calls.at(-1)!) !== result.contextTokens) return result
    return { ...result, calls }
  }
}
