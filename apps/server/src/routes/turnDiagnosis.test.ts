import { expect, it } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { setupRestHarness } from './restHarness.js'

const harness = setupRestHarness()

it.each([
  ['tool_failed', 'Недостаточно прав', 'permission_denied', 'access'],
  ['unknown', 'Недостаточно прав', 'permission_denied', 'access'],
  ['tool_failed', 'ENOENT', 'file_missing', 'path'],
  ['tool_failed', 'Tool unavailable', 'tool_unavailable', 'tool'],
  ['limit_reached', '', 'limit_reached', 'limit'],
  ['timeout', '', 'connection_failure', 'timeout']
] as const)('returns safe advice for %s %s', async (errorReason, message, code, action) => {
  const { db, U, inj } = harness
  const { id } = await db.chat.createConversation(U, 'Diagnosis')
  await db.chat.recordTurnStage({ conversationId: id, turnId: 'failed', stageId: 'read', ordinal: 1,
    attempt: 1, kind: 'tool', startedAt: 100, durationMs: 42, provider: 'claude', model: 'test',
    status: 'error', errorReason, errorMessage: message + ' private-path', inputTokens: null,
    outputTokens: null, inputBytes: 39, outputBytes: 10, toolName: 'read' }, 100)
  const response = await inj({ method: 'GET', url: '/api/conversations/' + id + '/turns/failed/diagnosis' })
  expect(response.json()).toMatchObject([{ code, stageId: 'read', recommendation: expect.stringContaining(action) }])
  expect(response.body).not.toContain('private-path')
})

it('links failed checks to the lab turn and accepts a later control only for the same task', async () => {
  const { db, U, inj } = harness
  const { id } = await db.chat.createConversation(U, 'Lab')
  await db.chat.recordTurnStage({ conversationId: id, turnId: 'lab', stageId: 'model', ordinal: 1,
    attempt: 1, kind: 'model', startedAt: 100, durationMs: 42, provider: 'claude', model: 'claude-test',
    status: 'completed', errorReason: null, inputTokens: 190000, outputTokens: 3,
    inputBytes: 39, outputBytes: 10, toolName: null }, 100)
  const experiment = await db.chat.createLabExperiment(U, {
    name: 'test', projectId: null,
    tasks: ['a','b'].map(id => ({ id, title: id, prompt: 'private', checks: [] })),
    variants: [{ id: 'v', provider: 'claude', model: 'claude-test', assistantMode: 'chat' }]
  }, ['a','a','b'].map((taskId, i) => ({ taskId, variantId: 'v', attempt: i + 1 })))
  const [original, control, other] = await db.chat.listLabRuns(experiment.id)
  await db.chat.updateLabRun(original.id, { status: 'failed', conversationId: id, finishedAt: 200,
    result: { checks: [{ kind: 'contains', passed: false, detail: 'private' }] } })
  for (const run of [control, other]) {
    await db.chat.updateLabRun(run.id, { status: 'passed', startedAt: 300, finishedAt: 400,
      result: { model: 'claude-test', inputTokens: 400, checks: [{ kind: 'contains', passed: true, detail: '' }] } })
  }
  const url = '/api/conversations/' + id + '/turns/lab/diagnosis'
  const response = await inj({ method: 'GET', url })
  expect(response.json()).toContainEqual(expect.objectContaining({ code: 'check_failed', experimentId: experiment.id }))
  expect(response.body).not.toContain('private')
  const post = (replayId: string) => inj({ method: 'POST', url: url + '/context_overload/confirm', payload: { replayId } })
  expect((await post(other.id)).statusCode).toBe(409)
  expect((await post(control.id)).statusCode).toBe(200)
})

it('requires an owned, passed control that corrects the same attempt and persists its link', async () => {
  const { db, U, SECRET, inj, app } = harness
  const { id } = await db.chat.createConversation(U, 'Diagnosis')
  await db.identity.createUser('outsider', 'password', 'developer')
  const token = signToken({ name: 'outsider', role: 'developer' }, SECRET)
  const source = { conversationId: id, turnId: 'original', stageId: 'model', attempt: 2 }
  await db.chat.recordTurnStage({ ...source, ordinal: 1, kind: 'model', startedAt: 100, durationMs: 42,
    provider: 'claude', model: 'claude-test', status: 'completed', errorReason: null, inputTokens: 190000,
    outputTokens: 3, inputBytes: 39, outputBytes: 10, toolName: null }, 100)
  const url = '/api/conversations/' + id + '/turns/original/diagnosis'
  const confirm = url + '/context_overload/confirm'
  const get = async () => (await inj({ method: 'GET', url })).json()
  const post = (replayId: string) => inj({ method: 'POST', url: confirm, payload: { replayId } })
  expect(await get()).toMatchObject([{ code: 'context_overload', confidence: 'hypothesis' }])
  expect((await post('missing')).statusCode).toBe(409)
  const experiment = await db.chat.createLabExperiment(U, {
    name: 'control', projectId: null, rehearsal: true,
    tasks: [{ id: 't', title: 'task', prompt: 'private', checks: [] }],
    variants: [{ id: 'v', provider: 'claude', model: 'claude-test', assistantMode: 'chat' }]
  }, [1, 2].map(attempt => ({ taskId: 't', variantId: 'v', attempt, source: { ...source, attempt } })))
  const [wrong, run] = await db.chat.listLabRuns(experiment.id)
  const pass = async (runId: string, inputTokens: number) => {
    await db.chat.updateLabRun(runId, { status: 'passed', finishedAt: 200,
      result: { model: 'claude-test', inputTokens, answer: 'private' } })
  }
  await pass(wrong.id, 100)
  expect((await post(wrong.id)).statusCode).toBe(409)
  expect((await post(run.id)).statusCode).toBe(409)
  await pass(run.id, 190000)
  expect((await post(run.id)).statusCode).toBe(409)
  await pass(run.id, 100)
  const headers = { authorization: 'Bearer ' + token }
  expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(404)
  expect((await app.inject({ method: 'POST', url: confirm, headers, payload: { replayId: run.id } })).statusCode).toBe(404)
  expect(await get()).toMatchObject([{ confidence: 'hypothesis' }])
  expect((await post(run.id)).statusCode).toBe(200)
  const rows = await get()
  expect(rows).toMatchObject([{ confidence: 'confirmed', replayId: run.id, experimentId: experiment.id }])
  expect(JSON.stringify(rows)).not.toContain('private')
})
