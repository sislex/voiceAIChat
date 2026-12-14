import { StringDecoder } from 'node:string_decoder'
import { parseBillingUsageEvidence, priceUsageMicroUsd } from '@sislexa/sdk'
import { estimatePrices } from '../billing/usage.js'

/** Observe bounded records without delaying or changing the forwarded bytes. */
export class ProviderUsage {
  private decoder = new StringDecoder('utf8')
  private pending = ''
  private overflow = false
  private model = ''
  private tokens: Record<string, number> = {}
  private seen = false
  constructor(private provider: 'anthropic' | 'openai', private sse: boolean) {}
  push(chunk: Buffer) {
    this.pending += this.decoder.write(chunk)
    if (this.sse) {
      let end: number
      while ((end = this.pending.indexOf('\n')) >= 0) {
        const line = this.pending.slice(0, end).trim()
        this.pending = this.pending.slice(end + 1)
        if (!this.overflow && line.startsWith('data:')) this.record(line.slice(5).trim())
        this.overflow = false
      }
    }
    if (this.pending.length > 4 * 1024 * 1024) { this.pending = ''; this.overflow = true }
  }
  private record(text: string) {
    try {
      const event = JSON.parse(text)
      const value = event.message ?? event.response ?? event
      if (typeof value.model === 'string') this.model = value.model
      const usage = value.usage
      if (!usage || typeof usage !== 'object') return
      const fields = this.provider === 'anthropic'
        ? { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens,
          cacheReadTokens: usage.cache_read_input_tokens, cacheWriteTokens: usage.cache_creation_input_tokens }
        : { inputTokens: usage.input_tokens ?? usage.prompt_tokens, outputTokens: usage.output_tokens ?? usage.completion_tokens,
          cacheReadTokens: usage.input_tokens_details?.cached_tokens ?? usage.prompt_tokens_details?.cached_tokens,
          cacheWriteTokens: 0 }
      for (const [key, count] of Object.entries(fields)) {
        if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) {
          this.tokens[key] = count
          this.seen = true
        }
      }
    } catch { /* Non-JSON SSE events carry no usage. */ }
  }
  finish() {
    this.pending += this.decoder.end()
    if (!this.overflow && this.pending.trim()) this.record(this.sse ? this.pending.replace(/^data:\s*/, '') : this.pending)
    if (!this.seen) return undefined
    const prices = estimatePrices(this.model)
    if (!prices) return undefined
    const tokens = { inputTokens: this.tokens.inputTokens ?? 0, outputTokens: this.tokens.outputTokens ?? 0,
      cacheReadTokens: this.tokens.cacheReadTokens ?? 0, cacheWriteTokens: this.tokens.cacheWriteTokens ?? 0 }
    if (this.provider === 'openai') tokens.inputTokens -= tokens.cacheReadTokens
    if (tokens.inputTokens < 0) return undefined
    return { actualMicroUsd: priceUsageMicroUsd(tokens, prices),
      usage: parseBillingUsageEvidence({ model: this.model, tokens, prices, costSource: 'estimate' }) }
  }
}
