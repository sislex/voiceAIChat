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
    app.addHook('onRequest', async req => {
      const name = String(req.headers.user ?? 'admin')
      const access = await db.identity.getAccountAccess(name, demo.tenant)
      req.user = { name, role: access!.systemRole, account: accountContext(access!) }
    })
    registerUserMemoryRoutes(app, db)
    registerStudioItems(app, db)
    registerStudioKnowledge(app, db)
    registerStudioSkills(app, db)
    registerFreshness(app, db, await registerDemoRoutes(app, db))
    const get = async (url: string, user = 'admin') => (await app.inject({ url, headers: { user } })).json()
    const post = (url: string, payload = {}, user = 'admin') =>
      app.inject({ method: 'POST', url, payload, headers: { user } })
    for (const user of ['admin', 'user']) expect(await get('/api/projects', user)).toHaveLength(2)
    expect(await get('/api/projects', 'demo-outsider')).toEqual([])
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
    const skills = '/api/studio/skills'
    const mod = 'demo-moderator'
    expect((await get(skills + '/admin', mod)).queue).toMatchObject([{ id: data.pending, state: 'checking' }])
    expect((await get(skills + '/library')).items).toMatchObject([{ id: data.published, version: 3 }])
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
