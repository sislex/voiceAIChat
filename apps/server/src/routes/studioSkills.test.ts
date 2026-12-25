import Fastify from 'fastify'
import { registerStudioSkills } from './studioSkills.js'
import { registerStudioKnowledge } from './studioKnowledge.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { runLabChecks, type LabTask } from '@voicechat/shared'
import { setupRestHarness } from './restHarness.js'

const h = setupRestHarness()
const root = '/api/studio/skills'
const method = { goal: 'verify', input: 'cart', output: 'total', algorithm: ['read', 'sum', 'compare'],
  tools: ['calculator'], conditions: ['offline'] }
const { algorithm, ...query } = method
const call = (path: string, payload?: object, user = 'alice') => h.inj({
  method: payload ? 'POST' : 'GET', url: root + path, payload,
  headers: user === h.U ? undefined : { authorization: 'Bearer ' + signToken({ name: user, role: 'developer' }, h.SECRET) }
})
const admin = (path: string, payload?: object) => call('/admin' + path, payload, h.U)
let text: string
let tenants: string
beforeEach(async () => {
  vi.stubEnv('VC_STUDIO_WEAK_MODELS', 'small')
  for (const name of ['alice', 'bob']) await h.db.identity.createUser(name, 'password', 'developer')
  tenants = (await Promise.all(['alice', 'bob', h.U].map(async name =>
    (await h.db.identity.getAccountAccess(name))!.tenant.id))).join(',')
  vi.stubEnv('VC_STUDIO_SKILL_TENANTS', tenants)
  text = (await call('/preview', method)).json().text
})
afterEach(() => { vi.unstubAllEnvs() })

async function lab(user: string, prompts: string[], models = ['large'], answer = '42', expected = '42') {
  const tasks: LabTask[] = prompts.map((prompt, i) => ({ id: String(i), title: 'Private', prompt,
    checks: [{ kind: 'contains', values: [expected] }] }))
  const variants = models.map(model => ({ id: model, model, provider: 'claude' as const,
    assistantMode: 'chat' as const, extraInstructions: text }))
  const experiment = await h.db.chat.createLabExperiment(user, { name: 'Private', projectId: null, tasks, variants },
    tasks.flatMap(task => models.map(variantId => ({ taskId: task.id, variantId, attempt: 1 }))))
  for (const run of await h.db.chat.listLabRuns(experiment.id)) {
    const checks = runLabChecks(tasks[0].checks, answer, [], 'none')
    await h.db.chat.updateLabRun(run.id, { status: checks.passed ? 'passed' : 'failed',
      result: { checks: checks.results, answer, claimCheck: 'none', model: run.variantId, costUsd: run.variantId === 'large' ? 3 : 1 } })
  }
  await h.db.chat.setLabExperimentStatus(experiment.id, 'finished')
  return experiment.id
}

it('merges three personal sources without a local user, team or project', async () => {
  const app = Fastify()
  const name = 'external-admin'
  app.addHook('preHandler', async req => { req.user = { name, role: 'admin' } as NonNullable<typeof req.user> })
  registerStudioKnowledge(app, h.db)
  registerStudioSkills(app, h.db)
  try {
    let id: string | undefined
    for (const [index, prompt] of ['cart A', 'cart A', 'cart B'].entries()) {
      const source = await app.inject({ method: 'POST', url: '/api/studio/knowledge', payload: {
        scope: 'personal', key: 'source-' + index, goal: 'verify', text: 'Example', source: 'manual',
        evidence: [], enabled: true, conditions: [], expectedVersion: 0
      } })
      expect(source.statusCode, source.body).toBe(200)
      const payload = { method, knowledgeId: source.json().id, version: 1, experimentId: await lab(name, [prompt]) }
      const result = await app.inject({ method: 'POST', url: root, payload })
      expect(result.statusCode, result.body).toBe(200)
      id ??= result.json().id
      expect(result.json()).toMatchObject({ id, version: index + 1, decision: ['new', 'statistics', 'test'][index],
        metrics: { coverage: index === 2 ? 2 : 1 } })
      if (index === 2) {
        const spy = vi.spyOn(h.db.kb, 'appendStudioSkill')
        try {
          for (const code of ['23503', 'SQLITE_CONSTRAINT_FOREIGNKEY', '23514']) {
            spy.mockRejectedValueOnce(Object.assign(Error('internal details'), { code }))
            const failure = await app.inject({ method: 'POST', url: root, payload })
            expect(failure.statusCode).toBe(409)
            expect(failure.json()).toMatchObject({ error: code === '23514' ? 'skill_constraint_conflict' : 'skill_reference_conflict',
              message: expect.stringContaining('Refresh') })
            expect(failure.body).not.toContain('internal details')
          }
        } finally { spy.mockRestore() }
      }
    }
    expect((await call('/mine')).json().items).toEqual([])
  } finally { await app.close() }
})

async function propose(key: string, prompt: string, user = 'alice', answer = '42') {
  const source = await h.inj({ method: 'POST', url: '/api/studio/knowledge',
    headers: { authorization: 'Bearer ' + signToken({ name: user, role: 'developer' }, h.SECRET) },
    payload: { scope: 'personal', key, goal: key, text: 'Private /tmp/file secret=token alice@example.org',
      source: 'Private chat', evidence: [], enabled: true, conditions: [], expectedVersion: 0 } })
  const result = await call('', { method, knowledgeId: source.json().id, version: 1,
    experimentId: await lab(user, [prompt], ['large'], answer, answer) }, user)
  expect(result.statusCode, result.body).toBe(200)
  return result.json()
}

const consent = () => ({ text, expectedVersion: 1, audience: 'everyone', materialRights: true, consent: true, aggregates: true })

it('merges renamed methods, extends test coverage and independently rechecks contradictory controls', async () => {
  const first = await propose('Basket totals', 'cart A')
  const second = await propose('Checkout validation', 'cart A')
  expect(second).toMatchObject({ id: first.id, decision: 'statistics', metrics: { trials: 2, coverage: 1 } })
  expect(Object.keys(second.matches[0].scores)).toHaveLength(9)
  const third = await propose('Verify order', 'cart B')
  expect(third).toMatchObject({ id: first.id, version: 3, decision: 'test', metrics: { coverage: 2 } })
  const fourth = await propose('Different total', 'cart B', 'alice', '99')
  expect(fourth).toMatchObject({ state: 'checking', reason: 'contradictory_results' })
  expect(fourth.confirmations.filter((x: string) => x.endsWith(':fail'))).toHaveLength(2)
  expect((await call('/' + first.id + '/history')).json().items).toHaveLength(4)
  expect((await call('/' + first.id + '/history', undefined, 'bob')).statusCode).toBe(404)
})

it('requires owner consent, rights, policy and the reviewed text before collecting aggregate suggestions', async () => {
  const a = await propose('Check', 'private')
  const path = '/' + a.id + '/submit'
  expect((await call(path, consent(), 'bob')).statusCode).toBe(404)
  for (const flag of ['materialRights', 'consent']) {
    expect((await call(path, { ...consent(), [flag]: false })).statusCode).toBe(403)
  }
  expect((await call(path, { ...consent(), text: 'secret' })).statusCode).toBe(409)
  vi.stubEnv('VC_STUDIO_SKILL_TENANTS', '')
  expect((await call(path, consent())).statusCode).toBe(403)
  vi.stubEnv('VC_STUDIO_SKILL_TENANTS', tenants)
  expect((await call(path, consent())).statusCode).toBe(200)
  const b = await propose('Inspect', 'other', 'bob')
  await call('/' + b.id + '/submit', consent(), 'bob')
  expect((await admin('')).json().suggestions).toMatchObject([{ owners: 2, state: 'observation' }])
  expect((await call('/library')).json().items).toEqual([])
  expect((await call('/admin')).statusCode).toBe(404)
})

it('requires independent weak-model Lab evidence and restores a verified recommendation on rollback', async () => {
  const a = await propose('Check', 'private task')
  const review = (await call('/' + a.id + '/submit', consent())).json()
  const path = '/' + review.id
  const change = (expectedVersion: number, action: string, extra = {}) =>
    admin(path, { expectedVersion, action, reason: 'review', ...extra })
  expect((await call('/mine')).json().submissions).toMatchObject([{ state: 'checking', origin: { id: a.id } }])
  expect((await call('/mine', undefined, 'bob')).json()).toEqual({ items: [], submissions: [] })
  expect((await change(1, 'publish')).statusCode).toBe(409)
  const tasks = ['other shop', 'empty basket']
  expect((await change(1, 'verify', { experimentId: await lab(h.U, tasks, ['large', 'medium']) })).json().state).toBe('checking')
  const models = ['large', 'small']
  expect((await change(2, 'verify', { experimentId: await lab(h.U, ['private task', 'new'], models) })).statusCode).toBe(400)
  const verified = await change(2, 'verify', { experimentId: await lab(h.U, tasks, models) })
  expect(verified.json().state).toBe('confirmed')
  expect((await change(3, 'publish')).json().state).toBe('published')
  const library = await call('/library', undefined, 'bob')
  expect(library.json().items).toEqual([{ id: review.id, version: 4, text, method, dependency: '1' }])
  expect(library.body).not.toMatch(/Private|alice|secret|file|chat|project/i)
  const recommendations = async () => (await call('/recommendations', query, 'bob')).json().items
  expect(await recommendations()).toMatchObject([{ metrics: { costUsd: 2, quality: 1 } }])
  expect((await admin('')).json().expensiveStages[0].potentialSavingsUsd).toBe(2)
  expect((await change(4, 'dependency', { dependency: '2' })).json().state).toBe('stale')
  expect(await recommendations()).toEqual([])
  expect((await change(5, 'verify', { experimentId: await lab(h.U, tasks, models) })).statusCode).toBe(400)
  expect((await change(5, 'rollback', { version: 1 })).statusCode).toBe(409)
  expect((await change(5, 'rollback', { version: 4 })).json()).toMatchObject({ state: 'published', version: 6 })
  expect(await recommendations()).toMatchObject([{ dependency: '1' }])
})
