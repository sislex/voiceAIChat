import type { ChatModel, LlmProvider } from '@voicechat/shared'
import { runnerBase } from './protocol.js'

// Both direct models use one Ollama endpoint on m5 behind each runner.
// Runner health describes CLI login and capabilities, not this endpoint.
const m5 = new Set(['qwen-4-35b-a3b-direct', 'inkling-2-mini-direct'])
const cooldown = 60_000
const refresh = 30_000
type Outcome = 'success' | 'model_unavailable' | 'unknown'
export type ModelAttempt = (outcome: Outcome) => void

export class ModelAvailability {
  private failures = new Map<string, { until: number }>()
  private remote?: { until: number; pending: Promise<void>; offline: boolean }

  constructor(private readonly now = () => Date.now(), private readonly defaultUrl = '',
    private readonly upstream?: () => Promise<ChatModel[]>) {}

  private key(url?: string) { return runnerBase(url ?? this.defaultUrl) }

  private async refreshCatalog() {
    if (!this.upstream) return
    if (this.remote && this.remote.until > this.now()) return this.remote.pending
    const entry = { until: this.now() + refresh, pending: Promise.resolve(), offline: false }
    this.remote = entry
    entry.pending = this.upstream().then(models => {
      entry.offline = models.some(item => item.kind === 'claude' && m5.has(item.id) && item.available === false)
    }).catch(() => { /* An unknown status must not prevent a run. */ })
    await entry.pending
  }

  blocked(kind: LlmProvider, id: string, url?: string): boolean {
    if (kind !== 'claude' || !m5.has(id)) return false
    const key = this.key(url)
    const failure = this.failures.get(key)
    if (failure && failure.until > this.now()) return true
    return key === this.key() && !!this.remote?.offline && this.remote.until > this.now()
  }

  async catalog(models: ChatModel[], url?: string): Promise<ChatModel[]> {
    if (this.key(url) === this.key() && models.some(m => m.kind === 'claude' && m5.has(m.id)))
      await this.refreshCatalog()
    return models.map(m => this.blocked(m.kind, m.id, url) ? { ...m, available: false } : m)
  }

  /** Reserve a single recovery attempt at dispatch. A cancelled probe cannot lock the endpoint. */
  begin(kind: LlmProvider, id: string, url?: string): ModelAttempt | false | undefined {
    if (kind !== 'claude' || !m5.has(id)) return
    if (this.blocked(kind, id, url)) return false
    const key = this.key(url)
    const previous = this.failures.get(key)
    const probe = previous && { until: Infinity }
    if (probe) this.failures.set(key, probe)
    let finished = false
    return outcome => {
      if (finished) return
      finished = true
      if (outcome === 'model_unavailable') this.failures.set(key, { until: this.now() + cooldown })
      else if (outcome === 'success') {
        this.failures.delete(key)
        // Discard older in-flight observations without bypassing the refresh interval.
        if (key === this.key() && this.remote)
          this.remote = { until: this.remote.until, pending: Promise.resolve(), offline: false }
      } else if (probe && this.failures.get(key) === probe) this.failures.delete(key)
    }
  }
}
