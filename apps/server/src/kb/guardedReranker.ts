import type { KbRerankCandidate, KbSemanticReranker } from './types.js'

/** The search is waiting: a slower answer costs more than the order it could improve. */
const TIMEOUT_MS = 6_000
const PAUSE_MS = 10 * 60_000

/**
 * The search silently keeps its own order when the reranker fails, so an expired login of the runner cost every
 * question two or three seconds for months. One failure now names its reason in the log and pauses the reranker.
 */
export class GuardedKbReranker implements KbSemanticReranker {
  private pausedUntil = 0
  constructor(private readonly inner: KbSemanticReranker,
    private readonly options: { timeoutMs?: number; pauseMs?: number; now?: () => number; warn?: (message: string) => void } = {}) {}

  async rerank(query: string, candidates: KbRerankCandidate[], limit: number): Promise<string[]> {
    const { timeoutMs = TIMEOUT_MS, pauseMs = PAUSE_MS, now = Date.now, warn = message => console.warn(message) } = this.options
    if (now() < this.pausedUntil) throw new Error('kb_rerank_paused')
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        this.inner.rerank(query, candidates, limit),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs) })
      ])
    } catch (error) {
      // Parallel searches fail together: one line is enough.
      if (now() >= this.pausedUntil) warn(`[kb] reranker failed, paused for ${Math.round(pauseMs / 60_000)} min: ${(error instanceof Error ? error.message : String(error)).slice(0, 200)}`)
      this.pausedUntil = now() + pauseMs
      throw error
    } finally { clearTimeout(timer) }
  }
}
