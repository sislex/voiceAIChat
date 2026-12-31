import { describe, expect, it } from 'vitest'
import type { ClaudeLogEntry } from '@voicechat/shared/types'
import { boundedActivity, liveActivity } from './activityBounds.js'

const entry = (index: number, size: number): ClaudeLogEntry => ({ kind: 'tool_result', summary: `step ${index}`, detail: 'd'.repeat(size), raw: 'r'.repeat(size), at: index })

describe('live activity of a turn', () => {
  it('shortens one huge entry and leaves a small one alone', () => {
    const small = entry(1, 10)
    expect(boundedActivity(small)).toBe(small)
    expect(JSON.stringify(boundedActivity(entry(1, 5_000_000))).length).toBeLessThan(8_000)
  })
  it('stays within a few megabytes and names every action', () => {
    const entries = Array.from({ length: 500 }, (_, index) => boundedActivity(entry(index, 30_000)))
    const live = liveActivity(entries)
    expect(JSON.stringify(entries).length).toBeGreaterThan(25_000_000)
    expect(JSON.stringify(live).length).toBeLessThan(1_200_000)
    expect(live.map(item => item.summary)).toEqual(entries.map(item => item.summary))
    expect(live.at(-1)).toBe(entries.at(-1))
    expect(live[0]).toEqual({ kind: 'tool_result', summary: 'step 0', raw: '', at: 0 })
  })
  it('sends a short turn unchanged', () => {
    const entries = [entry(0, 100), entry(1, 100)]
    expect(liveActivity(entries)).toEqual(entries)
  })
})
