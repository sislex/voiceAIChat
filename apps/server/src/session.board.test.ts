import { expect, it, vi } from 'vitest'
import { createSession, type SessionDeps } from './session.js'

// Building the whole board to answer "may this user see it" ran for every event in every open socket
// and queued all other database work behind it.
it('board events are gated by membership alone', async () => {
  const sinks: Record<string, (update: never) => Promise<void>> = {}
  const subscribe = (name: string) => (sink: (update: never) => Promise<void>) => { sinks[name] = sink; return () => {} }
  const canAccess = vi.fn(async (projectId: string) => projectId === 'mine')
  const handlers = createSession({
    user: { name: 'alice', role: 'developer' },
    turns: { subscribe: () => () => {}, active: () => [], resumeQueues: vi.fn(async () => {}) },
    board: {
      canAccess, subscribe: subscribe('board'), subscribePreparationRuns: subscribe('preparation'), subscribeImprovements: subscribe('improvements'),
      subscribeTaskRepositories: subscribe('repositories'), subscribeQaStages: subscribe('qa'), subscribeReleases: subscribe('releases')
    }
  } as unknown as SessionDeps)
  const send = vi.fn()
  const ctx = { send, sendBinary: vi.fn() }
  await handlers.onOpen?.(ctx)
  send.mockClear()

  for (const projectId of ['mine', 'other']) {
    await sinks.repositories!({ projectId, taskId: 't' } as never)
    await sinks.qa!({ projectId, taskId: 't', stage: 'manual_qa' } as never)
    await sinks.releases!({ projectId, releaseId: 'r', status: 'ready' } as never)
    await handlers.onMessage?.({ t: 'board.subscribe', projectId }, ctx)
    await sinks.board!(projectId as never)
  }
  expect(send.mock.calls.map(([frame]) => [frame.t, frame.projectId])).toEqual([
    ['task.repositories.updated', 'mine'], ['qa.stage.updated', 'mine'], ['release.updated', 'mine'], ['board.changed', 'mine']
  ])
  expect(canAccess).toHaveBeenCalledTimes(8)
})
