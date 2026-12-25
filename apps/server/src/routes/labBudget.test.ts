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
    expect(ok.json().experiment.spec.localFirst).toBe(true)
    expect(ok.json().experiment.spec.confirmedBudgetUsd).toBeUndefined()
    await lab.idle()
    expect(start).toHaveBeenCalledTimes(1)
    const local = await app.inject({ method: 'POST', url, payload: { ...spec,
      variants: [{ ...spec.variants[0], model: 'gemma' }] } })
    expect(local.statusCode).toBe(201)
    await lab.idle()
    expect(start).toHaveBeenCalledTimes(2)
  } finally {
    await app.close()
    db.close()
  }
})
