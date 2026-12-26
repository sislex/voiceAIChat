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
  vi.stubEnv('VC_STUDIO_SKILL_SHARING', undefined)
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

async function journal(user: string, turnId: string, status: 'completed' | 'error' = 'completed') {
  const { id: conversationId } = await h.db.chat.createConversation(user)
  await h.db.chat.recordTurnStage({ conversationId, turnId, stageId: 'model', attempt: 1, ordinal: 1,
    kind: 'model', startedAt: 300, durationMs: 42, provider: 'claude', model: 'large',
    status, errorReason: null, inputTokens: 7, outputTokens: null,
    inputBytes: 39, outputBytes: null, toolName: null }, 300)
  return { conversationId, turnId }
}

it.each([
  ['rule', 'instruction'], ['data', 'knowledge'], ['computation', 'function'], ['actions', 'skill'],
  ['service', 'mcpServer'], ['complex', 'scenario'], ['style', 'mode'], ['branching', 'condition']
])('maps %s to %s with an explanation', async (need, type) => {
  expect((await call('/component', { need })).json()).toEqual({ type, reason: expect.any(String) })
})

it('counts distinct authorized turns, separates cart goals and checks existing methods first', async () => {
  const own = await propose('Total', 'price')
  const observations = []
  for (const goal of ['purchase', 'develop', 'verify']) {
    for (const status of ['completed', 'error'] as const) {
      observations.push({ ...await journal('alice', goal + status, status), method: { ...method, goal } })
    }
  }
  observations.push(observations[0])
  const report = await call('/recurring', { observations })
  expect(report.json().groups).toMatchObject([
    { goal: 'purchase', frequency: 2, unresolved: ['model'] },
    { goal: 'develop', frequency: 2 },
    { goal: 'verify', decision: 'reuse', skillId: own.id, component: { type: 'function' } }
  ])
  expect((await call('/recurring', { observations }, 'bob')).statusCode).toBe(404)
  const extension = observations.slice(4, 6).map(o => ({ ...o, method: { ...method, conditions: ['tax'] } }))
  expect((await call('/recurring', { observations: extension })).json().groups[0].decision).toBe('extend')
  const [source] = (await call('/' + own.id + '/history')).json().items[0].sources
  const refused = await call('', { ...source, method: extension[0].method })
  expect(refused.statusCode).toBe(409)
  expect(refused.json()).toEqual({ error: 'extend_skill', skillId: own.id })
  expect((await call('/mine')).json().items).toHaveLength(1)
})

it('sends only an authorized tested projection to independent moderation', async () => {
  const source = await h.inj({ method: 'POST', url: '/api/studio/knowledge',
    headers: { authorization: 'Bearer ' + signToken({ name: 'alice', role: 'developer' }, h.SECRET) },
    payload: { scope: 'personal', key: 'secret', goal: 'private', text: 'secret /tmp/file alice@example.org',
      source: 'Private chat', evidence: [], enabled: true, conditions: [], expectedVersion: 0 } })
  const experimentId = await lab('alice', ['private cart'])
  const payload = { knowledgeId: source.json().id, version: 1, method, experimentId }
  const sharing = { mode: 'automatic', text, audience: 'everyone', aggregates: false, consent: true, materialRights: true }
  for (const field of ['consent', 'materialRights']) {
    expect((await call('', { ...payload, sharing: { ...sharing, [field]: false } })).statusCode).toBe(403)
  }
  vi.stubEnv('VC_STUDIO_SKILL_TENANTS', '')
  expect((await call('', { ...payload, sharing })).statusCode).toBe(403)
  vi.stubEnv('VC_STUDIO_SKILL_TENANTS', tenants)
  const missing = await call('', { ...payload, sharing })
  expect(missing.statusCode).toBe(409)
  expect(missing.json()).toEqual({ error: 'missing_run_conversation' })
  const [run] = await h.db.chat.listLabRuns(experimentId)
  const { conversationId } = await journal('alice', 'original')
  await h.db.chat.updateLabRun(run.id, { status: 'passed', conversationId, result: run.result })
  const suggestion = await call('', { ...payload, sharing: { mode: 'suggest' } })
  expect(suggestion.json().transfer).toEqual({ status: 'suggested', text, audience: 'everyone' })
  expect((await admin('')).json().queue).toEqual([])
  const submitted = await call('', { ...payload, sharing })
  expect(submitted.json()).toMatchObject({ transfer: { status: 'submitted', text }, state: 'candidate' })
  const path = '/' + submitted.json().transfer.reviewId
  const queue = await admin('')
  expect(queue.body).not.toMatch(/secret|alice|private cart|file|chat|project/i)
  expect(queue.json().queue).toMatchObject([{ state: 'checking', metrics: { trials: 0 } }])
  expect((await admin(path, { action: 'publish', reason: 'early', expectedVersion: 1 })).statusCode).toBe(409)
  const verified = await admin(path, { action: 'verify', reason: 'controls', expectedVersion: 1,
    experimentId: await lab(h.U, ['new cart', 'another shop'], ['large', 'small']) })
  expect(verified.json().state).toBe('confirmed')
  expect((await admin(path, { action: 'publish', reason: 'verified', expectedVersion: 2 })).json().state).toBe('published')
  const library = await call('/library', undefined, 'bob')
  expect(library.json().items).toEqual([{ id: path.slice(1), version: 3, method, text, dependency: '1' }])
  expect((await call('/' + submitted.json().id + '/history', undefined, 'bob')).statusCode).toBe(404)
  expect((await call('', payload)).json().error).toBe('existing_skill')
})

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

it('reports disabled sharing by default and lets explicit off override the allowlist', async () => {
  vi.stubEnv('VC_STUDIO_SKILL_TENANTS', '')
  const disabled = { mode: 'off', enabled: false, moderator: false, reason: 'installation_disabled' }
  expect((await call('/status')).json()).toEqual(disabled)
  vi.stubEnv('VC_STUDIO_SKILL_TENANTS', tenants)
  expect((await call('/status', undefined, h.U)).json()).toMatchObject({ mode: 'tenants', moderator: true })
  vi.stubEnv('VC_STUDIO_SKILL_SHARING', 'off')
  const status = await call('/status', undefined, h.U)
  expect(status.statusCode).toBe(200)
  expect(status.json()).toEqual(disabled)
  expect((await admin('')).statusCode).toBe(404)
  expect((await call('/preview', method)).json().allowed).toBe(false)
})

it('limits explicit tenants sharing to the allowlist', async () => {
  vi.stubEnv('VC_STUDIO_SKILL_SHARING', 'tenants')
  vi.stubEnv('VC_STUDIO_SKILL_TENANTS', tenants.split(',').slice(1).join(','))
  expect((await call('/status')).json()).toMatchObject({ enabled: false, reason: 'tenant_not_allowed' })
  expect((await call('/status', undefined, 'bob')).json()).toMatchObject({ enabled: true, moderator: false })
  expect((await admin('')).statusCode).toBe(200)
})

it('publishes across the installation without requiring tenants and isolates tenant reviews', async () => {
  vi.stubEnv('VC_STUDIO_SKILL_SHARING', 'installation')
  const app = Fastify()
  app.addHook('preHandler', async req => {
    const name = String(req.headers.user)
    req.user = { name, role: name === h.U ? 'admin' : 'developer' } as NonNullable<typeof req.user>
  })
  registerStudioKnowledge(app, h.db)
  registerStudioSkills(app, h.db)
  const request = (user: string, url: string, payload?: object) =>
    app.inject({ method: payload ? 'POST' : 'GET', url, headers: { user }, payload })
  try {
    expect((await request(h.U, root + '/status')).json()).toEqual({
      mode: 'installation', enabled: true, moderator: true, reason: null
    })
    expect((await request('alice', root + '/admin')).statusCode).toBe(404)
    const source = await request('alice', '/api/studio/knowledge', {
      scope: 'personal', key: 'cart', goal: 'verify', text: 'Example', source: 'manual',
      evidence: [], enabled: true, conditions: [], expectedVersion: 0
    })
    const skill = await request('alice', root, {
      method, knowledgeId: source.json().id, version: 1, experimentId: await lab('alice', ['private task'])
    })
    const review = await request('alice', root + '/' + skill.json().id + '/submit', consent())
    expect(review.statusCode, review.body).toBe(200)
    const { id } = review.json()
    const path = root + '/admin/' + id
    const experimentId = await lab(h.U, ['shop', 'empty basket'], ['large', 'small'])
    expect((await request(h.U, path, { action: 'verify', expectedVersion: 1, experimentId, reason: 'checked' })).json().state).toBe('confirmed')
    expect((await request(h.U, path, { action: 'publish', expectedVersion: 2, reason: 'verified' })).json().state).toBe('published')
    expect((await request('bob', root + '/library')).json().items).toMatchObject([{ id, text }])
    expect((await call('/library', undefined, 'bob')).json().items).toMatchObject([{ id, text }])
    vi.stubEnv('VC_STUDIO_SKILL_SHARING', 'tenants')
    expect((await call('/library')).json().items).toEqual([])
    expect((await admin('/' + id + '/history')).statusCode).toBe(404)
    const orgSkill = await propose('tenant', 'basket')
    const orgReview = (await call('/' + orgSkill.id + '/submit', consent())).json()
    expect((await admin('')).json().queue).toMatchObject([{ id: orgReview.id }])
    vi.stubEnv('VC_STUDIO_SKILL_SHARING', 'installation')
    expect((await admin('')).json().queue).toEqual([])
    const resubmitted = await call('/' + orgSkill.id + '/submit', consent())
    expect(resubmitted.statusCode, resubmitted.body).toBe(200)
    expect(resubmitted.json().id).not.toBe(orgReview.id)
    expect((await admin('')).json().queue).toMatchObject([{ id: resubmitted.json().id }])
  } finally { await app.close() }
})

const cubePermission = { expectedVersion: 1, consent: true, materialRights: true }
const offerCube = () => ({ ...cubePermission, audience: 'pilot', text })
const decision = { expectedVersion: 1, action: 'approve', reason: 'checked' }

it('21.3 derives isolated examples only from current authorized material', async () => {
  const skill = await propose('Secret', 'private')
  const path = '/' + skill.id + '/cube/draft'
  const response = await call(path, cubePermission)
  expect(response.json()).toMatchObject({ workData: false, isolated: true, method, version: 1,
    examples: [{ kind: 'positive' }, { kind: 'error' }, { kind: 'boundary' }] })
  expect(response.body).not.toContain('Secret')
  expect((await call(path, cubePermission, 'bob')).statusCode).toBe(404)
  expect((await call(path, { ...cubePermission, consent: false })).statusCode).toBe(403)
  expect((await call('/library')).json().items).toEqual([])
  await propose('Second', 'another')
  expect((await call(path, cubePermission)).statusCode).toBe(409)
})

it('21.4 blocks a cheaper method requiring external access even when answers pass', async () => {
  const source = await propose('Offline', 'private')
  const [ref] = (await call('/' + source.id + '/history')).json().items[0].sources
  const unsafe = (await call('', { ...ref, method: { ...method, tools: ['browser'] } })).json()
  const path = '/' + unsafe.id + '/cube/'
  const comparison = (await call(path + 'compare', cubePermission)).json()
  expect(comparison).toMatchObject({ budgetPerTask: 200, independentPassed: true, isolationPassed: false,
    eligible: false, newErrors: [] })
  expect(comparison.savedSteps).toBeGreaterThan(0)
  expect((await call(path + 'propose', { ...offerCube(), text: unsafe.text })).statusCode).toBe(409)
  expect((await admin('')).json().queue).toEqual([])
})

it('21.4 reports a regression when deduplication drops equal line items', async () => {
  const source = await propose('Offline', 'private')
  const [ref] = (await call('/' + source.id + '/history')).json().items[0].sources
  const changed = (await call('', { ...ref, method: { ...method, algorithm: ['read', 'deduplicate', 'sum'] } })).json()
  const path = '/' + changed.id + '/cube/'
  expect((await call(path + 'compare', cubePermission)).json()).toMatchObject({
    independentPassed: false, newErrors: [5], isolationPassed: true, eligible: false
  })
  expect((await call(path + 'propose', { ...offerCube(), text: changed.text })).statusCode).toBe(409)
})

it('21.5 refuses approval after the owner disables the source', async () => {
  const source = await propose('Offline', 'private')
  const [ref] = (await call('/' + source.id + '/history')).json().items[0].sources
  const path = '/' + source.id + '/cube/propose'
  const review = (await call(path, offerCube())).json()
  const [knowledge] = (await h.db.kb.studioKnowledge('alice', null, ref.knowledgeId))!
  await h.db.kb.appendStudioKnowledge({ ...knowledge, enabled: false, version: 2 })
  expect((await call(path, offerCube())).statusCode).toBe(409)
  expect((await admin('/' + review.id + '/cube', decision)).statusCode).toBe(409)
})

it.each(['reject', 'approve'])('21.5 keeps pilot metrics scoped to the approved version (%s)', async action => {
  const source = await propose('Secret', 'private')
  const path = '/' + source.id + '/cube/propose'
  expect((await call(path, { ...offerCube(), materialRights: false })).statusCode).toBe(403)
  expect((await call(path, { ...offerCube(), text: 'private' })).statusCode).toBe(409)
  const review = (await call(path, offerCube())).json()
  const queue = await admin('')
  expect(queue.json().queue[0]).toMatchObject({ id: review.id, cube: { audience: 'pilot', comparison: { eligible: true } } })
  expect(queue.body).not.toMatch(/alice|Secret|private|@example/)
  const pilot = '/' + review.id + '/cube/pilot'
  expect((await call(pilot)).statusCode).toBe(404)
  expect((await call('/admin/' + review.id + '/cube', decision)).statusCode).toBe(404)
  const result = await admin('/' + review.id + '/cube', { ...decision, action })
  expect(result.statusCode, result.body).toBe(200)
  expect((await call('/library')).json().items).toEqual([])
  expect((await call(pilot, undefined, 'bob')).statusCode).toBe(404)
  expect((await admin('')).json().queue).toEqual([])
  if (action === 'reject') {
    expect((await call(pilot)).statusCode).toBe(404)
    return
  }
  expect((await call(pilot, { expectedVersion: 1, values: [] })).statusCode).toBe(409)
  for (const { values, expected } of review.cube.draft.examples) {
    expect((await call(pilot, { expectedVersion: 2, values })).json().result).toBe(expected)
  }
  expect((await call(pilot)).json().report).toMatchObject({ runs: 3, version: 2, invalidInputs: 1, errors: 0 })
})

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
