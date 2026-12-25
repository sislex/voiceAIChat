import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LabExperimentSpec, LabVariant } from '@voicechat/shared'
import { VoiceChatDb } from '../db/database.js'
import { estimateLab } from './estimate.js'
import { createLab } from './runner.js'

let db: VoiceChatDb
beforeEach(async () => {
  db = new VoiceChatDb(':memory:')
  await db.identity.createUser('ann', '', 'developer')
  await db.identity.createUser('bob', '', 'developer')
})
afterEach(() => {
  vi.useRealTimers()
  db.close()
})

const claude: LabVariant = { id: 'a', provider: 'claude', model: 'sonnet', assistantMode: 'chat' }
const codex: LabVariant = { ...claude, id: 'b', provider: 'codex', model: 'gpt-5.4' }
const local: LabVariant = { ...claude, id: 'g', model: 'gemma' }
const spec = (variants: LabVariant[], extra: Partial<LabExperimentSpec> = {}): LabExperimentSpec => ({
  name: 'limits', projectId: null, tasks: [{ id: 't', title: 'T', prompt: 'p', checks: [] }],
  variants, localFirst: true, ...extra
})

function heldRuns() {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const calls: string[] = []
  const lab = createLab({ db, pollMs: 1, turns: {
    async start({ userId, conversationId }) {
      const model = (await db.chat.getConversation(userId, conversationId))!.llmModel!
      calls.push(model)
      await gate
      await db.chat.addMessage(userId, conversationId, 'ai', 'done', '00:00', undefined,
        { durationMs: 2, costUsd: 0.01, model })
    },
    async cancel() {}
  } })
  return { lab, calls, release }
}

it('shares 3/3/1 across owners and only returns the caller’s queued runs', async () => {
  const { lab, calls, release } = heldRuns()
  const input = spec([claude, codex, local], { localFirst: false, repeats: 4 })
  const a = await lab.start('ann', input)
  const b = await lab.start('bob', input)
  const { lanes, experiments } = lab.queue('bob')
  expect([lanes.claude.busy, lanes.codex.busy, lanes.gemma.busy]).toEqual([3, 3, 1])
  expect(experiments.map(x => x.experimentId)).toEqual([b.id])
  for (const lane of Object.values(lanes)) {
    expect(lane.queued).toHaveLength(4)
    expect(lane.queued.every(q => q.reason === 'lane_busy' && q.experimentId === b.id)).toBe(true)
  }
  expect(lab.queue('ann').experiments[0]?.experimentId).toBe(a.id)
  await vi.waitFor(() => expect(calls).toHaveLength(7))
  release()
  await lab.idle()
  expect(calls).toHaveLength(24)
})

it('waits for all local repeats of the same task before paid work', async () => {
  const { lab, calls, release } = heldRuns()
  await lab.start('ann', spec([claude, local], { repeats: 2 }))
  const queue = lab.queue('ann')
  expect(queue.lanes.claude.queued.map(q => q.reason)).toEqual(['local_first', 'local_first'])
  expect(queue.lanes.claude.busy).toBe(0)
  release()
  await lab.idle()
  expect(calls).toEqual(['gemma', 'gemma', 'sonnet', 'sonnet'])
})

it('lets active runs finish but skips every remaining paid run at the budget', async () => {
  const { lab, calls, release } = heldRuns()
  const budgetUsd = estimateLab(spec([claude])).costUsd
  const exp = await lab.start('ann', spec([claude], { budgetUsd, repeats: 5 }))
  expect(lab.queue('ann').experiments[0]?.remainingUsd).toBe(0)
  expect(lab.queue('ann').lanes.claude.queued.every(q => q.reason === 'budget_reserved')).toBe(true)
  release()
  await lab.idle()
  const runs = await db.chat.listLabRuns(exp.id)
  expect(calls).toHaveLength(1)
  expect(runs.filter(r => r.status === 'passed')).toHaveLength(1)
  expect(runs.filter(r => r.status === 'skipped').map(r => r.result.reason))
    .toEqual(Array(4).fill('budget_exhausted'))
  await lab.start('ann', spec([local, claude], { budgetUsd: 0 }))
  await lab.idle()
  expect(calls.slice(1)).toEqual(['gemma'])
})

it.each(['limit_reached', 'HTTP 429: quota exceeded', 'stage'])('pauses the whole lane on %s and retries once after cooldown', async signal => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  let calls = 0
  const lab = createLab({ db, pollMs: 2, cooldownMs: 1000, turns: {
    async start(req) {
      calls++
      if (calls === 1) {
        if (signal === 'stage') req.onLimitReached?.()
        else lab.turnFailed(req.conversationId, signal)
      }
      await db.chat.addMessage(req.userId, req.conversationId, 'ai', 'done', '00:00', undefined, { durationMs: 1 })
    },
    async cancel() {}
  } })
  await lab.start('ann', spec([claude]))
  await vi.waitFor(() => expect(lab.queue('ann').lanes.claude.cooldownUntil).not.toBeNull(), { interval: 5 })
  const until = lab.queue('ann').lanes.claude.cooldownUntil
  expect(until).toBeGreaterThan(Date.now())
  await lab.start('bob', spec([claude, codex]))
  await vi.waitFor(() => expect(calls).toBe(2), { interval: 5 })
  // Sandbox cleanup and retry insertion use real I/O even when the cooldown clock is fake.
  await vi.waitFor(() => expect(lab.queue('ann').lanes.claude.queued[0]?.reason).toBe('account_limit'), { interval: 5 })
  expect(calls).toBe(2)
  expect(lab.queue('bob').lanes.claude.queued[0]?.reason).toBe('account_limit')
  await vi.advanceTimersByTimeAsync(until! - Date.now() + 1)
  await vi.waitFor(() => expect(lab.queue('bob').experiments).toHaveLength(0), { interval: 5 })
  await lab.idle()
  expect(calls).toBe(4)
  expect(lab.queue('bob').lanes.claude.cooldownUntil).toBeNull()
})
