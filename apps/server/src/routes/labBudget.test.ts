import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import { VoiceChatDb } from '../db/database.js'
import { createLab } from '../lab/runner.js'
import { registerLabRoutes } from './lab.js'

vi.mock('@sislexa/identity/server/users/auth', async original => ({
  ...await original<typeof import('@sislexa/identity/server/users/auth')>(),
  uid: () => 'ann'
}))

it('requires the current upper estimate before creating paid experiments', async () => {
  const db = new VoiceChatDb(':memory:')
  const app = Fastify()
  const start = vi.fn(async () => { throw Error('test model') })
  const lab = createLab({ db, turns: { start, async cancel() {} } })
  registerLabRoutes(app, db, lab)
  const url = '/api/lab/experiments'
  const spec = { name: 'budget', projectId: null,
    tasks: [{ id: 't', title: 'T', prompt: 'question', checks: [] }],
    variants: [{ id: 'a', provider: 'claude', model: 'sonnet', assistantMode: 'chat' }] }
  try {
    await db.identity.createUser('ann', '', 'developer')
    const bad = await app.inject({ method: 'POST', url: url + '/validate',
      payload: { ...spec, variants: [{ ...spec.variants[0], capabilities: { blockOrder: ['history', 'rules'] } }] } })
    expect(bad.statusCode).toBe(422)
    expect(bad.json().issues.length).toBeGreaterThan(1)
    const preview = await app.inject({ method: 'POST', url: url + '/validate', payload: spec })
    expect(preview.statusCode).toBe(200)
    expect(preview.json().variants[0].model).toBe('claude-sonnet-5-5')
    for (const [model, error] of [['haiku-unknown', 'unknown_model'], ['gemma', 'ambiguous_model']]) {
      const badModel = await app.inject({ method: 'POST', url, payload: { ...spec,
        variants: [{ ...spec.variants[0], model }] } })
      expect(badModel.statusCode).toBe(422)
      expect(badModel.json()).toMatchObject({ error, model, choices: expect.any(Array), detail: expect.any(Array) })
    }
    const { estimate } = preview.json()
    for (const payload of [spec, { ...spec, confirmedBudgetUsd: estimate.costUsd },
      { ...spec, repeats: 2, confirmedBudgetUsd: estimate.maxCostUsd }]) {
      const res = await app.inject({ method: 'POST', url, payload })
      expect(res.statusCode).toBe(409)
      expect(res.json().error).toBe('budget_not_confirmed')
      expect(res.json().estimate.maxCostUsd).toBeGreaterThanOrEqual(estimate.maxCostUsd)
    }
    expect(await db.chat.listLabExperiments('ann')).toEqual([])
    expect(start).not.toHaveBeenCalled()
    const queue = await app.inject({ method: 'GET', url: '/api/lab/queue' })
    expect(queue.json().lanes.claude).toMatchObject({ busy: 0, limit: 3, queued: [] })
    const ok = await app.inject({ method: 'POST', url, payload: { ...spec, confirmedBudgetUsd: estimate.maxCostUsd } })
    expect(ok.statusCode).toBe(201)
    expect(ok.json().experiment.spec.variants[0].model).toBe('claude-sonnet-5-5')
    expect(ok.json().experiment.spec.localFirst).toBe(true)
    expect(ok.json().experiment.spec.confirmedBudgetUsd).toBeUndefined()
    await lab.idle()
    expect(start).toHaveBeenCalledTimes(2)
    const local = await app.inject({ method: 'POST', url, payload: { ...spec,
      variants: [{ ...spec.variants[0], model: 'qwen-3.6-35b-a3b-direct' }] } })
    expect(local.statusCode).toBe(201)
    await lab.idle()
    expect(start).toHaveBeenCalledTimes(4)
  } finally {
    await app.close()
    db.close()
  }
})

it('calibrates Haiku from recent owner charges and rechecks the budget on start', async () => {
  const db = new VoiceChatDb(':memory:')
  const app = Fastify()
  const start = vi.fn(async () => {})
  registerLabRoutes(app, db, createLab({ db, turns: { start, async cancel() {} } }))
  const url = '/api/lab/experiments'
  const spec = { name: 'Haiku', projectId: null,
    tasks: [{ id: 't', title: 'T', prompt: 'hello', checks: [] }],
    variants: [{ id: 'a', provider: 'claude' as const, model: 'haiku', assistantMode: 'chat' as const }] }
  const preview = async () => (await app.inject({ method: 'POST', url: url + '/validate', payload: spec })).json().estimate
  let time = Date.now()
  const record = async (owner: string, costUsd: number, estimated = false) => {
    const exp = await db.chat.createLabExperiment(owner, spec, [{ taskId: 't', variantId: 'a', attempt: 1 }])
    const [run] = await db.chat.listLabRuns(exp.id)
    await db.chat.updateLabRun(run!.id, { status: 'passed', finishedAt: ++time,
      result: { costUsd, ...(estimated ? { costEstimated: true } : {}) } })
    await db.chat.setLabExperimentStatus(exp.id, 'finished')
  }
  try {
    await db.identity.createUser('ann', '', 'developer')
    await db.identity.createUser('eve', '', 'developer')
    await record('eve', 20)
    await record('ann', 5, true)
    expect(await preview()).toMatchObject({ basis: 'formula' })
    await record('ann', 0.0199)
    const first = await preview()
    expect(first).toMatchObject({ basis: 'history', costUsd: 0.0199, maxCostUsd: 0.0199 })
    await record('ann', 0.1)
    const response = await app.inject({ method: 'POST', url, payload: { ...spec, confirmedBudgetUsd: first.maxCostUsd } })
    expect(response.statusCode).toBe(409)
    expect(response.json().estimate).toMatchObject({ basis: 'history', maxCostUsd: 0.1 })
    expect(start).not.toHaveBeenCalled()
    for (let i = 0; i < 20; i++) await record('ann', 0.01)
    expect(await preview()).toMatchObject({ basis: 'history', costUsd: 0.01, maxCostUsd: 0.01 })
  } finally {
    await app.close()
    db.close()
  }
})
