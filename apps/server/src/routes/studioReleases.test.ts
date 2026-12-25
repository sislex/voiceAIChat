import { randomUUID } from 'node:crypto'
import { beforeEach, expect, it, vi } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { STUDIO_RELEASES } from '@voicechat/shared'
import { createLab } from '../lab/runner.js'
import { setupRestHarness } from './restHarness.js'

const h = setupRestHarness()
const plan = {
  version: 2, previousVersion: 1, disable: 'rollback',
  audience: [h.U, 'pilot', 'last'], control: ['control'], internalCount: 1, pilotCount: 2,
  minSample: 1, limits: { errorRate: 0, durationMs: 10, costUsd: 1 }
}
const result = { error: false, isolationViolation: false, durationMs: 2, costUsd: 1 }
let modeId: string, url: string
const headers = (name: string) => ({ authorization: 'Bearer ' + (name === h.U ? h.token :
  signToken({ name, role: 'developer' }, h.SECRET)) })
const post = (payload: object, path = '/actions', user = h.U) =>
  h.inj({ method: 'POST', url: url + path, payload, headers: headers(user) })
const job = (user = h.U, jobId = randomUUID()) => post({ jobId }, '/jobs', user)
const view = async () => (await h.inj({ method: 'GET', url })).json()
const launch = async (extra = {}) => {
  const response = await post({ ...plan, ...extra }, '')
  expect(response.statusCode, response.body).toBe(201)
}
const mode = { name: 'Release', assistantMode: 'workspace',
  grants: ['control', 'pilot', 'last'].map(userId => ({ kind: 'user', userId })) }
async function edit(version: number, extra = {}) {
  const res = await h.inj({ method: 'PUT', url: '/api/shared-modes/' + modeId,
    payload: { ...mode, version, instructions: 'Edit ' + version, ...extra } })
  expect(res.statusCode, res.body).toBe(200)
}
beforeEach(async () => {
  for (const { userId } of mode.grants) await h.db.identity.createUser(userId, '', 'developer')
  const created = await h.inj({ method: 'POST', url: '/api/shared-modes', payload: mode })
  modeId = created.json().mode.id
  url = STUDIO_RELEASES + '/' + modeId
  await edit(1)
})

it('22.1 freezes complete criteria and requires a viable fallback', async () => {
  for (const invalid of [{ disable: undefined }, { limits: {} }, { minSample: 0 }, { control: [h.U] }])
    expect((await post({ ...plan, ...invalid }, '')).statusCode).toBe(400)
  await edit(2, { assistantMode: 'chat' })
  expect((await post({ ...plan, version: 3 }, '')).statusCode).toBe(409)
  await launch({ version: 3, disable: 'close' })
  expect((await post(plan, '')).statusCode).toBe(409)
  expect((await post({ action: 'rollback' })).json()).toMatchObject({ status: 'closed', incompatible: ['previousVersion'] })
  expect((await job()).statusCode).toBe(409)
})

async function measure(user: string, extra = {}) {
  const assigned = await job(user)
  expect(assigned.statusCode, assigned.body).toBe(200)
  const response = await post({ action: 'result', jobId: assigned.json().jobId, result: { ...result, ...extra } })
  expect(response.statusCode, response.body).toBe(200)
  return response.json()
}

it('22.2 checks rights and fresh samples, keeping existing assignments across expansion', async () => {
  await launch()
  const expand = { action: 'expand' }
  await measure(h.U)
  expect((await post(expand)).statusCode).toBe(409)
  expect((await view()).stage).toBe('internal')
  await measure('control')
  expect((await post(expand, '/actions', 'pilot')).statusCode).toBe(403)
  expect((await post(expand)).json().stage).toBe('pilot')
  expect((await post(expand)).statusCode).toBe(409)
  expect((await job('pilot')).json().version).toBe(2)
  await measure('pilot')
  await measure('control')
  expect((await post(expand)).json().stage).toBe('general')
  expect((await job('pilot')).json().version).toBe(2)
  expect((await job('last')).json().version).toBe(2)
  expect((await job('control')).json().version).toBe(1)
  await edit(2, { grants: [] })
  expect((await job('pilot')).statusCode).toBe(403)
})

it.each([['errorRate', { error: true }], ['durationMs', { durationMs: 13 }], ['costUsd', { costUsd: 3 }]])(
  '22.3 stops on a regression in %s', async (signal, extra) => {
    await launch()
    await measure(h.U, extra)
    expect(await measure('control')).toMatchObject({ status: 'stopped', stops: [{ signal }] })
    expect((await job()).statusCode).toBe(409)
  })

it('22.3 stops at the first isolation breach, even without control results', async () => {
  await launch({ minSample: 100 })
  const id = randomUUID()
  const responses = await Promise.all([job(h.U, id), job(h.U, id)])
  expect(responses.map(r => r.statusCode).sort()).toEqual([200, 409])
  const stopped = await post({ action: 'isolation', jobId: id })
  expect(stopped.json()).toMatchObject({ status: 'stopped',
    stops: [{ signal: 'isolation', at: expect.any(Number), affectedJobIds: [id] }] })
  expect((await job()).statusCode).toBe(409)
})

it('22.4 keeps serving the previous revision until a fresh Lab pass', async () => {
  await launch()
  await measure(h.U, { isolationViolation: true })
  expect((await post({ action: 'rollback' })).json().restoredVersion).toBe(1)
  expect((await job()).json().version).toBe(1)
  await edit(2)
  const resume = { action: 'resume', version: 3, variantId: 'fix', experimentId: 'missing' }
  expect((await post(resume)).statusCode).toBe(409)
  expect((await job()).json().version).toBe(1)
  const lab = createLab({ db: h.db, pollMs: 5, turns: {
    async start(req) {
      await h.db.chat.addMessage(req.userId, req.conversationId, 'ai', 'OK', '10:00', 'claude', { model: 'test', durationMs: 1 })
    },
    async cancel() {}
  } })
  const exp = await lab.start(h.U, { name: 'Fix', projectId: null,
    tasks: [{ id: 'check', title: 'Check', prompt: 'Check', checks: [{ kind: 'contains', values: ['OK'] }] }],
    variants: [{ id: 'fix', model: 'test', provider: 'claude', sharedModeId: modeId, assistantMode: 'workspace' }] })
  await vi.waitFor(async () => expect((await h.db.chat.getLabExperiment(h.U, exp.id))?.status).toBe('finished'),
    { timeout: 5000 })
  const response = await post({ ...resume, experimentId: exp.id })
  expect(response.statusCode, response.body).toBe(200)
  expect(response.json()).toMatchObject({ cycle: 2, stage: 'internal', checks: [{ passed: false }, { passed: true }] })
  expect((await job()).json().version).toBe(3)
})
