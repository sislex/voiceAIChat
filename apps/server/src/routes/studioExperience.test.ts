import { expect, it } from 'vitest'
import type { TurnStage } from '@voicechat/shared'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { experience } from '../studio/experience.js'
import { setupRestHarness } from './restHarness.js'

const h = setupRestHarness()
const root = '/api/studio/experience'
const model: TurnStage = {
  conversationId: 'c', turnId: 't', stageId: 'model', attempt: 1, ordinal: 1,
  kind: 'model', startedAt: 300, durationMs: 42, provider: 'claude', model: 'haiku',
  status: 'completed', errorReason: null, inputTokens: 7, outputTokens: null,
  inputBytes: 39, outputBytes: null, toolName: null
}

it('counts deliveries once, links corrections and recovery, and never accepts dialogue completion as proof', async () => {
  const { id: conversationId } = await h.db.chat.createConversation(h.U)
  const failure: TurnStage = { ...model, conversationId, status: 'error', recovery: 'retry' }
  for (const row of [failure, failure,
    { ...model, conversationId, stageId: 'tool-1', kind: 'tool' as const, attempt: 2 },
    { ...model, conversationId, attempt: 2, claimCheck: 'confirmed' as const },
    { ...model, conversationId, turnId: 'plain' }, { ...model, conversationId, turnId: 'claim', claimCheck: 'unconfirmed' as const }]) {
    await h.db.chat.recordTurnStage(row, 300)
  }
  const message = await h.db.chat.addMessage(h.U, conversationId, 'u0', 'Use another store', '10:00')
  const payload = { conversationId, turnId: 't', attempt: 1, messageId: message.id }
  const url = root + '/' + conversationId
  for (let i = 0; i < 2; i++) expect((await h.inj({ method: 'POST', url: root + '/corrections', payload })).statusCode).toBe(200)
  const data = (await h.inj({ method: 'GET', url })).json()
  expect(data.counts).toEqual({ failure: 1, success: 1, unverified: 2, cancelled: 0 })
  expect(data.examples).toContainEqual(expect.objectContaining({ contribution: 'regression-test',
    recovery: 'retry', correctionIds: [message.id] }))
  expect(data.examples).toContainEqual(expect.objectContaining({ previousAttempt: 1, attempt: 2, evidence: 'journal' }))
  expect(data.analysis).toEqual([])
  await h.db.identity.createUser('outsider', 'password', 'developer')
  const headers = { authorization: 'Bearer ' + signToken({ name: 'outsider', role: 'developer' }, h.SECRET) }
  expect((await h.inj({ method: 'GET', url, headers })).statusCode).toBe(404)
  expect((await h.inj({ method: 'POST', url: root + '/corrections', payload, headers })).statusCode).toBe(404)
})

it('requires actual check results, vetoes unconfirmed claims and budgets failure examples first', () => {
  const check = { status: 'passed' as const, result: { checks: [{ kind: 'contains', passed: true, detail: '' }] } }
  expect(experience('c', [model], [], 1, check).examples[0].evidence).toBe('check')
  expect(experience('c', [model], [], 1, { status: 'passed', result: {} }).counts.success).toBe(0)
  expect(experience('c', [{ ...model, claimCheck: 'unconfirmed' }], [], 1, check).counts.success).toBe(0)
  const confirmed: TurnStage = { ...model, claimCheck: 'confirmed' }
  expect(experience('c', [confirmed], [], 1).counts.success).toBe(0)
  const rows: TurnStage[] = [confirmed, { ...model, kind: 'tool', stageId: 'tool-1' },
    { ...model, attempt: 2, claimCheck: 'failed' }]
  expect(experience('c', rows, [], 1).analysis).toEqual([{ turnId: 't', attempt: 2 }])
})
