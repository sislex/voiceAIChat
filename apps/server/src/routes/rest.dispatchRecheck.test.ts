import { expect, it } from 'vitest'
import type { TurnStage } from '@voicechat/shared'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { modelDecision } from '../prompt/dispatchRanking.js'
import { setupRestHarness } from './restHarness.js'

const harness = setupRestHarness()

it('rechecks stored features for the owner only and leaves the original stage unchanged', async () => {
  const { db, U, SECRET, inj, app } = harness
  const { id } = await db.chat.createConversation(U, 'Dispatch')
  const other = await db.chat.createConversation(U, 'Other')
  const stage: TurnStage = {
    conversationId: id, turnId: 'original', stageId: 'dispatcher', kind: 'dispatcher',
    ordinal: 1, attempt: 1, startedAt: 100, durationMs: 1, status: 'completed',
    model: 'haiku', provider: 'claude', toolName: null, errorReason: null,
    inputTokens: null, outputTokens: null, inputBytes: null, outputBytes: null
  }
  const decision = modelDecision({
    dispatcher: { enabled: true, model: '' }, instructions: [], skills: [],
    scenarios: ['first', 'second'].map(key => ({
      id: key, title: key, when: 'inspect cart', tools: [], inputs: [], skills: [], steps: [], done: '', models: []
    }))
  }, 'inspect cart PRIVATE_MARKER', { scenarioId: 'first' })
  await db.chat.recordTurnStage({ ...stage, decision }, 100)
  await db.chat.recordTurnStage({ ...stage, turnId: 'legacy' }, 101)
  const base = '/api/conversations/' + id + '/turns/'
  const url = base + 'original/dispatch/recheck'
  const read = async (turn: string) => (await inj({ method: 'GET', url: base + turn + '/stages' })).json()
  const before = await read('original')
  expect(before.stages[0].decision).toEqual(decision)
  expect(JSON.stringify(before)).not.toContain('PRIVATE_MARKER')
  const payload = { excludedScenarioIds: ['first'] }
  const response = await inj({ method: 'POST', url, payload })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject({ original: decision, recalculated: {
    method: 'keyword', selected: { id: 'second' }, candidates: [{ reason: 'excluded_by_user' }, { reason: 'best_match' }]
  } })
  expect(await read('original')).toEqual(before)
  expect((await read('legacy')).stages[0]).not.toHaveProperty('decision')
  expect((await inj({ method: 'POST', url: base + 'legacy/dispatch/recheck', payload })).statusCode).toBe(409)
  expect((await inj({ method: 'POST', url, payload: { constraints: { unknown: true } } })).statusCode).toBe(422)
  expect((await inj({ method: 'POST', url: url.replace(id, other.id), payload })).statusCode).toBe(404)
  await db.identity.createUser('outsider', 'password', 'developer')
  const token = signToken({ name: 'outsider', role: 'developer' }, SECRET)
  const denied = await app.inject({ method: 'POST', url, payload, headers: { authorization: 'Bearer ' + token } })
  expect(denied.statusCode).toBe(404)
})
