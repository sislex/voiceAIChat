import { randomUUID } from 'node:crypto'
import { parseApplications, STUDIO_CART_PATH, STUDIO_SEARCH_PATH } from '@voicechat/shared'
import { effectiveUser } from '../deploymentApplications.js'
import { labExperimentView } from '../routes/lab.js'
import { registerStudioCart } from '../routes/studioCart.js'
import { registerDemoShop, shopPath } from './demoShop.js'
import { expect, it, vi } from 'vitest'
import Fastify from 'fastify'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { accountContext } from '@sislexa/identity/server/users/productPolicy'
import { VoiceChatDb } from '../db/database.js'
import { registerUserMemoryRoutes } from '../routes/userMemory.js'
import { registerStudioItems } from '../routes/studioItems.js'
import { registerStudioSkills } from '../routes/studioSkills.js'
import { registerStudioKnowledge } from '../routes/studioKnowledge.js'
import { registerFreshness } from './freshnessRoutes.js'
import { prepareDemoOwners, seedStudioDemo, trustUrl } from './demo.js'
import { registerDemoRoutes } from './demoRoutes.js'
import { demoBackup } from './demoBackup.js'
import { repaired } from './demoKnowledge.js'

it('restores a disposable pre-erasure backup repeatedly without losing the journal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'demo-'))
  const path = join(dir, 'core')
  try {
    const initial = await demoBackup(path, false)
    expect(initial.matches).toBe(0)
    for (let i = 0; i < 2; i++) expect(await demoBackup(path, true)).toEqual({ ...initial, restored: true })
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it('exercises native knowledge, memory, sharing and protection with separate identity', async () => {
  vi.stubEnv('VC_USER_MEMORY', '1')
  vi.stubEnv('VC_APPLICATIONS', 'chat,identity')
  vi.stubEnv('VC_STUDIO_SKILL_TENANTS', '')
  vi.stubEnv('VC_STUDIO_WEAK_MODELS', '')
  const dir = await mkdtemp(join(tmpdir(), 'demo-core-'))
  const path = join(dir, 'core')
  const core = new VoiceChatDb(path)
  try { await prepareDemoOwners(core) } finally { await core.close() }
  const identity = new VoiceChatDb(':memory:')
  const db = new VoiceChatDb(path, { ports: { identity: () => identity.identity } })
  const app = Fastify()
  try {
    await db.identity.ensureAdmin('test')
    await db.identity.createUser('user', 'test', 'developer')
    const demo = await seedStudioDemo(db, false, 'test')
    const data = demo.knowledge!
    expect((await seedStudioDemo(db, false, 'test')).knowledge).toEqual(data)
    const deployment = { coreId: 'demo', applications: parseApplications('chat,identity') }
    app.addHook('preHandler', async req => {
      const name = String(req.headers.user ?? 'admin')
      const access = await db.identity.getAccountAccess(name, demo.tenant)
      req.user = effectiveUser({ name, role: access!.systemRole, account: accountContext(access!) }, deployment)
    })
    registerUserMemoryRoutes(app, db)
    registerStudioKnowledge(app, db)
    registerStudioSkills(app, db)
    const checks = await registerDemoRoutes(app, db)
    registerFreshness(app, db, checks)
    const studioCart = registerDemoShop(app, db, { host: '127.0.0.1', publicUrl: 'http://localhost:29273' }, checks.demoProjects)
    registerStudioItems(app, db, { studioCart, deployment })
    registerStudioCart(app, db, { studioCart, deployment })
    const get = async (url: string, user = 'admin') => (await app.inject({ url, headers: { user } })).json()
    const post = (url: string, payload = {}, user = 'admin') =>
      app.inject({ method: 'POST', url, payload, headers: { user } })
    for (const user of ['admin', 'user']) expect(await get('/api/projects', user)).toHaveLength(2)
    expect(await get('/api/projects', 'demo-outsider')).toEqual([])
    const basket = { q: 'cart', type: 'scenario', minQuality: 1 }
    for (const user of ['user', 'admin']) {
      for (const [projectId, verified] of [[undefined, 1], [data.projectId, 2], [data.second, 3]] as const) {
        const response = await post(STUDIO_SEARCH_PATH, { ...basket, projectId }, user)
        expect(response.statusCode).toBe(200)
        expect(response.json().items[0]).toMatchObject({ id: 'scenario:builtin:cart', quality: 1,
          stats: { attempts: verified, verified }, reasons: expect.arrayContaining(['personal checks: ' + verified]) })
      }
    }
    const alpha = { projectId: data.projectId }
    const reviewQuery = { q: 'skill:mode:demo-review-alpha:check', type: 'skill' }
    const scoped = await post(STUDIO_SEARCH_PATH, { ...alpha, ...reviewQuery }, 'user')
    expect(scoped.json().items[0]).toMatchObject({ id: reviewQuery.q, source: 'project', stats: { attempts: 0 } })
    const beta = await post(STUDIO_SEARCH_PATH, { projectId: data.second, ...reviewQuery }, 'user')
    expect(beta.json().items.map((item: { id: string }) => item.id)).not.toContain(reviewQuery.q)
    const empty = await post(STUDIO_SEARCH_PATH, { ...alpha, q: 'zzzznomatch' }, 'user')
    expect(empty.statusCode).toBe(200)
    expect(empty.json().items).toEqual([])
    const outsider = await post(STUDIO_SEARCH_PATH, { ...basket, ...alpha }, 'demo-outsider')
    expect(outsider.statusCode).toBe(404)
    expect(outsider.json()).toEqual({ error: 'item_not_found' })
    expect((await post(STUDIO_SEARCH_PATH, basket, 'demo-outsider')).json().items).toEqual([])
    const cart = (projectId: string, target: string, user = 'admin') =>
      post(STUDIO_CART_PATH, { projectId, goal: { target, productId: 'book' }, operationId: randomUUID() }, user)
    for (const projectId of [data.projectId, data.second]) {
      expect((await cart(projectId, 'preview')).json()).toMatchObject({ status: 'verified', before: 0, after: 1 })
      expect((await cart(projectId, 'edit')).json()).toMatchObject({ status: 'verified', before: 1, after: 2 })
      const state = await app.inject({ url: shopPath + '?projectId=' + projectId, headers: { accept: 'application/json' } })
      expect(state.json().preview).toMatchObject({ patchedProduct: 'book', totalCents: 2500 })
      expect((await cart(projectId, 'preview', 'user')).json()).toMatchObject({ status: 'verified', before: 0 })
      const refused = await cart(projectId, 'edit', 'user')
      expect(refused.statusCode).toBe(403)
      expect(refused.json()).toEqual({ error: 'cart_edit_requires_owner' })
      expect((await cart(projectId, 'preview', 'demo-outsider')).json()).toEqual({ error: 'cart_project_unavailable' })
    }
    const origin = await app.listen({ host: '127.0.0.1', port: 0 })
    const accessPath = '/api/studio/demo/alpha-access'
    const moderator = 'demo-moderator'
    const gapRequest = { projectId: data.projectId, mode: 'demo-review-alpha', page: 'preview',
      selection: { productId: 'book' }, search: { query: 'add cart', tabId: 'one' } }
    const planGap = async (user: string) => fetch(origin + STUDIO_CART_PATH, {
      method: 'POST', headers: { user, 'content-type': 'application/json' }, body: JSON.stringify(gapRequest)
    })
    expect(await (await planGap('admin')).json()).toMatchObject({ status: 'catalog_gap' })
    expect((await planGap(moderator)).status).toBe(403)
    expect((await post(accessPath, { enabled: true }, moderator)).statusCode).toBe(404)
    expect((await post(accessPath, { enabled: true })).statusCode).toBe(200)
    const gap = await (await planGap(moderator)).json() as { gapId: string }
    expect(gap).toMatchObject({ status: 'catalog_gap', gapId: expect.any(String), components: [] })
    expect((await post(STUDIO_CART_PATH, gapRequest, moderator)).json().gapId).toBe(gap.gapId)
    const gapPath = STUDIO_CART_PATH + '/gaps/' + gap.gapId
    expect(await get(gapPath, moderator)).toMatchObject({ gapId: gap.gapId })
    expect((await app.inject(gapPath)).statusCode).toBe(404)
    expect((await post(STUDIO_CART_PATH, { ...gapRequest, mode: 'chat' }, moderator)).json())
      .toEqual({ error: 'cart_text_only' })
    expect((await post(accessPath, { enabled: false })).statusCode).toBe(200)
    expect((await app.inject({ url: gapPath, headers: { user: moderator } })).statusCode).toBe(404)
    expect((await post(STUDIO_CART_PATH, gapRequest, moderator)).statusCode).toBe(403)

    const other = await db.projects.createProject('admin', { name: 'Other', tenantId: demo.tenant, tenantKind: 'team' })
    expect((await cart(other.id, 'preview')).json()).toEqual({ error: 'cart_projects_disabled' })
    expect((await cart(other.id, 'store')).json()).toMatchObject({ status: 'verified', target: 'store', before: 0 })
    const query = { projectId: data.projectId }
    const search = '/api/studio/knowledge/search'
    expect((await post(search, query, 'user')).body).toContain('[Demo] Alpha')
    expect((await post(search, query, 'demo-outsider')).statusCode).toBe(404)
    const root = '/api/studio/demo'
    expect(await get(root)).toMatchObject({ doneAt: expect.any(Number), alpha: expect.arrayContaining([data.preference]),
      beta: expect.arrayContaining([data.preference]) })
    for (const ids of [(await get(root)).alpha, (await get(root)).beta]) expect(ids).not.toContain(data.taskFact)
    const consents = '/api/memory/consents'
    const grant = await post(consents, { factId: data.preference, revision: 1, recipientProjectId: data.projectId,
      fields: ['text'], expiresAt: Date.now() + 3600000 })
    expect(grant.statusCode, grant.body).toBe(201)
    const consent = consents + '/' + grant.json().id
    const publication = (await post(consent + '/publish')).json()
    expect(publication.status).toBe('published')
    const selected = async (userId: string) => (await db.memory.selectMemory({ userId, projectId: data.projectId })).map(f => f.id)
    expect(await selected('user')).toContain(publication.publishedFactId)
    expect(await selected('demo-outsider')).not.toContain(publication.publishedFactId)
    expect((await get(root)).alpha).toContain(publication.publishedFactId)
    expect((await get(root)).beta).not.toContain(publication.publishedFactId)
    expect((await app.inject({ method: 'DELETE', url: consent })).json().status).toBe('review_required')
    expect((await get(root)).alpha).not.toContain(publication.publishedFactId)
    const held = '/api/studio/memory/' + data.archived
    const restore = { action: 'restore', expectedRevision: 1 }
    expect((await post(held, restore)).json().reason).toBe('failed')
    await db.memory.correct('admin', data.parent, { expectedRevision: 1, text: repaired })
    expect((await post(held, restore)).json().state).toBe('active')
    const autonomy = '/api/studio/autonomy'
    const [operation] = (await get(autonomy, 'demo-moderator')).operations
    expect((await get(autonomy, 'demo-outsider')).operations).toEqual([])
    const terms = { store: 'demo', productId: 'tea', quantity: 1, amountCents: 300 }
    const step = { operationId: operation.operationId, action: 'step', step: 'search', index: 0, terms }
    expect((await post(autonomy, step, 'demo-outsider')).statusCode).toBe(404)
    expect((await post(autonomy, step, 'demo-moderator')).json().completed).toHaveLength(1)

    const searchModerator = '/api/studio/items?q=ModeratorOnly'
    expect((await get(searchModerator, 'demo-moderator')).items).toHaveLength(1)
    expect((await get(searchModerator, 'demo-outsider')).items).toEqual([])
    const library = '/api/studio/library'
    const partial = (await post(library, { action: 'start', limit: 1 })).json()
    expect(partial.lag).toBeGreaterThan(0)
    expect((await get(library, 'demo-outsider')).index.building).toBeNull()
    const replicas = (await get('/api/studio/items?q=LibraryReplica')).items
    expect(replicas).toHaveLength(3)
    const prefix = 'skill:mode:shared%3Ademo-library:'
    const free = { id: prefix + 'free', version: '1' }
    expect(replicas).toContainEqual(expect.objectContaining(free))
    const sourceId = prefix + 'first'
    const stale = { type: 'skill', target: { ...free, version: '0' } }
    const report = (await post(library, { action: 'links', id: sourceId, links: [stale] })).json()
    const [issue] = report.issues
    expect(issue).toMatchObject({ kind: 'incompatible', from: sourceId, to: free.id })
    expect(issue.replacements).toHaveLength(5)
    expect(issue.replacements[0]).toEqual(free)
    expect(issue.replacements.filter((r: { id: string }) => r.id === free.id)).toHaveLength(1)
    const repair = { action: 'replace', id: sourceId, previous: free.id, target: issue.replacements[0] }
    expect((await post(library, repair)).json().issues).toEqual([])
    expect((await get(library)).issues).toEqual([])
    expect((await get(library)).index).toEqual(partial)
    expect((await post(library, { action: 'step', limit: 5000 })).json())
      .toMatchObject({ active: partial.building, building: null, lag: 0 })

    const skills = '/api/studio/skills'
    const mod = 'demo-moderator'
    const queue = await get(skills + '/admin', mod)
    expect(queue.queue).toHaveLength(2)
    expect(queue.queue).toContainEqual(expect.objectContaining({ id: data.pending, state: 'checking' }))
    expect(queue.suggestions).toEqual([{ task: 'verify order total', owners: 2, state: 'observation' }])
    const registry = '/api/studio/items'
    const card = (id: string) => registry + '/' + encodeURIComponent(id)
    expect(await get(card(data.skill))).toMatchObject({ stageTemplate: true })
    const rule = card('instruction:mode:shared%3Ademo-middle:invoice-rule')
    expect(await get(rule)).toMatchObject({ condition: { variable: 'mode', value: 'workspace' } })
    const block = card('contextBlock:project')
    expect(await get(block)).toMatchObject({ condition: { variable: 'hasProject', value: true } })
    for (const applies of [true, false]) {
      const context = { mode: applies ? 'workspace' : 'chat', hasProject: applies }
      for (const path of [rule, block]) {
        expect((await post(path + '/condition/check', { context })).json()).toMatchObject({ applies })
      }
    }
    const calls = await get(card('skill:mode:shared%3Ademo-review:review') + '/usage')
    expect(calls.recentCalls).toEqual([{ conversationId: expect.any(String), turnId: expect.any(String),
      stageId: 'model', attempt: 1, startedAt: expect.any(Number) }])
    const reviews = await get(registry + '?type=skill&source=project&q=Review', 'user')
    expect(reviews.items).toHaveLength(2)
    for (const [key, projectId] of [['alpha', data.projectId], ['beta', data.second]]) {
      expect(reviews.items).toContainEqual(expect.objectContaining({
        id: 'skill:mode:demo-review-' + key + ':check', name: 'Review', projectIds: [projectId], editable: false
      }))
    }
    const privateId = 'skill:mode:demo-review-private:check'
    expect((await get(registry + '?q=ReviewMarkerprivate', 'user')).total).toBe(0)
    expect((await app.inject({ url: registry + '/' + privateId, headers: { user: 'user' } })).statusCode).toBe(404)
    expect((await get(registry + '/' + privateId, 'demo-outsider')).name).toBe('Review')
    expect((await get(skills + '/library')).items).toMatchObject([{ id: data.published, version: 3 }])
    const table = (await get(skills + '/mine')).items.find((item: { method: { input: string } }) => item.method.input === 'table')
    const experiment = (await db.chat.listLabExperiments('admin')).find(e => e.spec.name === '[Demo] table')!
    const { runs } = (await labExperimentView(db, 'admin', experiment.id))!
    expect(runs).toHaveLength(4)
    expect(new Set(runs.map(r => r.conversationId)).size).toBe(4)
    const adminObservations = runs.map(run => ({
      conversationId: run.conversationId, turnId: run.id, method: table.method
    }))
    const missing = [{ turnId: 'old', method: table.method }, { ...adminObservations[0], conversationId: null }]
    expect((await post(skills + '/recurring', { observations: missing })).json()).toEqual({ groups: [] })
    const recurring = await post(skills + '/recurring', {
      observations: [...adminObservations, ...missing, adminObservations[0]]
    })
    expect(recurring.statusCode, recurring.body).toBe(200)
    expect(recurring.json().groups).toMatchObject([{ frequency: 4, decision: 'reuse', skillId: table.id }])
    expect((await post(skills + '/recurring', { observations: adminObservations }, 'user')).statusCode).toBe(404)
    await db.chat.deleteConversation('admin', runs[0]!.conversationId!)
    await seedStudioDemo(db, false, 'test')
    const repairedRuns = await db.chat.listLabRuns(experiment.id)
    expect(repairedRuns[0]!.conversationId).not.toBe(runs[0]!.conversationId)
    expect(repairedRuns.slice(1)).toEqual(runs.slice(1))

    const repeated = (await post(skills, { method: table.method, knowledgeId: 'demo-table', version: 1 })).json()
    expect(repeated.version).toBeGreaterThan(table.version)
    const permission = { expectedVersion: repeated.version, consent: true, materialRights: true }
    const cube = skills + '/' + table.id + '/cube/'
    expect((await post(cube + 'draft', { ...permission, expectedVersion: table.version })).statusCode).toBe(409)
    expect((await post(cube + 'draft', permission)).statusCode).toBe(200)
    expect((await post(cube + 'draft', permission, mod)).statusCode).toBe(404)
    const review = (await post(cube + 'propose', { ...permission, audience: 'pilot', text: table.text })).json()
    const decisionPath = skills + '/admin/' + review.id + '/cube'
    const decision = { action: 'approve', expectedVersion: review.version }
    expect((await post(decisionPath, decision, 'demo-outsider')).statusCode).toBe(404)
    const invalid = await post(decisionPath, { ...decision, expectedVersion: '1' }, mod)
    expect(invalid.statusCode).toBe(400)
    expect(invalid.json()).toMatchObject({ error: 'invalid_request', issues: [{ field: 'expectedVersion' }] })
    expect((await post(decisionPath, { ...decision, action: 'reject' }, mod)).statusCode).toBe(400)
    expect((await post(decisionPath, { ...decision, expectedVersion: repeated.version }, mod)).statusCode).toBe(409)
    const approved = (await post(decisionPath, decision, mod)).json()
    expect(approved).toMatchObject({ state: 'confirmed', reason: 'pilot_approved' })
    const pilot = skills + '/' + review.id + '/cube/pilot'
    expect((await post(pilot, { expectedVersion: approved.cube.report.version, values: [12, 30] })).json().result).toBe(42)
    const auto = await post(skills, { method: table.method, knowledgeId: 'demo-table', version: 1,
      experimentId: experiment.id, sharing: { mode: 'automatic', text: table.text, audience: 'everyone',
        materialRights: true, consent: true, aggregates: false } })
    expect(auto.json().transfer.status).toBe('submitted')
    const independent = (await db.chat.listLabExperiments(mod)).find(e => e.spec.name === '[Demo] Independent table')!
    const observations = (await db.chat.listLabRuns(independent.id)).map(run => ({
      conversationId: run.conversationId, turnId: run.id, method: table.method
    }))
    expect((await post(skills + '/recurring', { observations }, mod)).json().groups).toHaveLength(1)
    expect((await post(skills + '/recurring', { observations }, 'demo-outsider')).statusCode).toBe(404)
    const checked = await post(skills + '/admin/' + auto.json().transfer.reviewId,
      { action: 'verify', reason: 'Independent', expectedVersion: 1, experimentId: independent.id }, mod)
    expect(checked.json().state).toBe('confirmed')
    expect((await post(root + '/repeat', {}, 'user')).statusCode).toBe(404)
    expect((await post(root + '/repeat')).json()).toEqual({ sent: 100 })
    expect((await get(trustUrl)).community).toMatchObject({ applications: 4, confirmedUsers: 4, excluded: { repeats: 100 } })
    await post(root + '/repeat')
    expect((await get(trustUrl)).community.excluded.repeats).toBe(100)
    const safety = (id: string) => '/api/studio/items/' + encodeURIComponent(id) + '/safety'
    const before = (await post(root + '/run')).json()
    expect(before.executed.sort()).toEqual(['shared:demo-middle', 'shared:demo-output'])
    for (const id of before.executed) await db.freshness.enqueue(id, '1', 'schedule')
    expect((await post(safety(data.skill), { action: 'quarantine', version: '1' })).json().scenarios)
      .toMatchObject([{ itemId: data.scenario }])
    expect((await get(safety(data.scenario))).blocked).toBe(true)
    expect((await post(root + '/run')).json()).toMatchObject({ executed: [], queue: [
      { state: 'fresh' }, { state: 'failed' }, { state: 'failed', recommended: false }
    ] })
    await seedStudioDemo(db, true, 'test')
    const url = skills + '/admin/' + data.published
    expect((await get(url + '/history', mod)).items[0]).toMatchObject({ version: 4, state: 'stale' })
    expect((await post(url, { action: 'rollback', version: 3, expectedVersion: 4, reason: 'Undo' }, mod)).json())
      .toMatchObject({ version: 5, state: 'published' })
    await seedStudioDemo(db, true, 'test')
    expect((await get(skills + '/library')).items[0].version).toBe(5)
  } finally { vi.unstubAllEnvs(); await app.close(); await db.close(); await identity.close(); await rm(dir, { recursive: true, force: true }) }
}, 30000)
