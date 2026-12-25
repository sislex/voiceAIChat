import { signToken } from '@sislexa/identity/server/users/accounts'
import type { LabAcceptance, LabAcceptanceHistory } from '@voicechat/shared'
import { expect, it } from 'vitest'
import { setupRestHarness } from './restHarness.js'

const h = setupRestHarness()

async function create(owner: string, model = 'local-direct', pattern = 'ok') {
  const experiment = await h.db.chat.createLabExperiment(owner, {
    name: 'Test', projectId: null,
    tasks: [{ id: 't', title: 'Test', prompt: 'private prompt', checks: [{ kind: 'regex', pattern }] }],
    variants: [{ id: 'v', model, provider: 'claude', assistantMode: 'chat' }]
  }, [{ taskId: 't', variantId: 'v', attempt: 1 }])
  const [run] = await h.db.chat.listLabRuns(experiment.id)
  await h.db.chat.updateLabRun(run!.id, { status: 'passed', result: { costUsd: 2 } })
  await h.db.chat.setLabExperimentStatus(experiment.id, 'finished')
  return experiment
}

it('excludes a resolved remote model from local passes and preserves an unknown cost', async () => {
  const { id } = await create(h.U)
  const [run] = await h.db.chat.listLabRuns(id)
  await h.db.chat.updateLabRun(run!.id, { status: 'passed', result: { model: 'remote' } })
  const response = await h.inj({ method: 'GET', url: '/api/lab/experiments/' + id + '/acceptance' })
  expect(response.json()).toMatchObject({
    localShare: { value: 0, numerator: 0, denominator: 1 },
    costPerSolvedTask: { value: null, totalCostUsd: null, solved: 1, reason: 'incomplete_cost' }
  })
})

it('restricts metrics and chronological history to the owner or an administrator and one task set', async () => {
  await h.db.identity.createUser('owner', '', 'developer')
  const owner = signToken({ name: 'owner', role: 'developer' }, h.SECRET)
  const get = (url: string, token = owner) => h.inj({ method: 'GET', url, headers: { authorization: 'Bearer ' + token } })
  const detail = (id: string) => '/api/lab/experiments/' + id + '/acceptance'
  const first = await create('owner')
  const foreign = await create(h.U)
  await create('owner', 'local-direct', 'changed')
  const last = await create('owner', 'paid')
  const response = await get(detail(first.id))
  expect(response.statusCode).toBe(200)
  expect(response.body).not.toContain('private prompt')
  const point = response.json<LabAcceptance>()
  expect(point).toEqual({
    experimentId: first.id, date: first.createdAt, models: ['local-direct'], specHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    localShare: { value: 1, numerator: 1, denominator: 1 }, costPerSolvedTask: { value: 2, totalCostUsd: 2, solved: 1 }
  })
  expect((await get(detail(foreign.id))).statusCode).toBe(404)
  expect((await get(detail(first.id), h.token)).statusCode).toBe(200)
  const path = '/api/lab/acceptance/history'
  expect((await get(path)).statusCode).toBe(400)
  const url = path + '?specHash=' + point.specHash
  const { history } = (await get(url)).json<LabAcceptanceHistory>()
  expect(history.map(p => p.experimentId)).toEqual([first.id, last.id])
  expect(history[0]).toEqual(point)
  expect(history[1]?.localShare.value).toBe(0)
  expect((await get(url, h.token)).json<LabAcceptanceHistory>().history.map(p => p.experimentId))
    .toEqual([first.id, foreign.id, last.id])
})
