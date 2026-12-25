import { expect, it } from 'vitest'
import { setupRestHarness } from './restHarness.js'

const harness = setupRestHarness()

it('opens an older Make run only within its original chat, project and user', async () => {
  const { db, U, inj } = harness
  async function createChat() {
    const result = await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Review', assistantKind: 'make' } })
    return result.json().id as string
  }
  const id = await createChat()
  const other = await createChat()
  const run = '00000000-0000-4000-8000-000000000001'
  const repo = db.reviewRuns(U, id)
  const saved = await repo.claim(run, 'policy', false, JSON.stringify({ nodes: [{ id: 'core' }, { id: 'ui', needs: ['core'] }] }))
  if (!saved) throw Error('claim failed')
  saved.data.answers.core = 'completed'
  saved.data.attempts = { core: 1, ui: 2 }
  await saved.save('interrupted')
  for (let i = 10; i < 30; i++) {
    const newer = await repo.claim(run.slice(0, -2) + i, 'policy', false)
    await newer?.save('done')
  }
  expect(await repo.recent()).toHaveLength(20)
  expect((await repo.recent()).some(row => row.id === run)).toBe(false)
  const get = async (chat: string) => await inj({ method: 'GET', url: '/api/conversations/' + chat + '/review-runs/' + run })
  const response = await get(id)
  expect(response.statusCode).toBe(200)
  expect(response.json().runs).toMatchObject([{ id: run, canResume: true, nodes: [
    { id: 'core', done: true }, { id: 'ui', attempts: 2, done: false, blocked: false }
  ] }])
  expect((await get(other)).json().runs).toEqual([])
  expect(await db.reviewRuns(U, id, 'another-project').recent(run)).toEqual([])
  expect(await db.reviewRuns('another-user', id).recent(run)).toEqual([])
  const resumed = await repo.claim(run, 'policy', true)
  expect(resumed?.data.answers.core).toBe('completed')
  expect(resumed?.data.attempts.ui).toBe(2)
})
