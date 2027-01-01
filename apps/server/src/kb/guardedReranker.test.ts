import { expect, it, vi } from 'vitest'
import { GuardedKbReranker } from './guardedReranker.js'

const candidates = [{ chunkId: 'a' }] as never

it('stops calling a failed reranker until the pause ends and names the reason once', async () => {
  let now = 1_000
  const warn = vi.fn(), rerank = vi.fn(async () => { throw new Error('login expired') as Error } ) as ReturnType<typeof vi.fn>
  const guarded = new GuardedKbReranker({ rerank } as never, { now: () => now, pauseMs: 60_000, warn })
  await expect(guarded.rerank('q', candidates, 3)).rejects.toThrow('login expired')
  await expect(guarded.rerank('q', candidates, 3)).rejects.toThrow('kb_rerank_paused')
  expect(rerank).toHaveBeenCalledTimes(1)
  expect(warn.mock.calls).toEqual([['[kb] reranker failed, paused for 1 min: login expired']])
  now += 60_000
  rerank.mockResolvedValueOnce(['a'])
  expect(await guarded.rerank('q', candidates, 3)).toEqual(['a'])
})

it('does not wait for a slow reranker', async () => {
  const warn = vi.fn()
  const guarded = new GuardedKbReranker({ rerank: () => new Promise<string[]>(() => {}) }, { timeoutMs: 5, warn })
  await expect(guarded.rerank('q', candidates, 3)).rejects.toThrow('timeout')
  expect(warn).toHaveBeenCalledOnce()
})
