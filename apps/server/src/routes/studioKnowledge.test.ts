import Fastify from 'fastify'
import { registerStudioKnowledge } from './studioKnowledge.js'
import { beforeEach, expect, it, vi } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { addMember } from '../test/seed.js'
import { setupRestHarness } from './restHarness.js'
import { knowledgePrompt } from '../studio/knowledge.js'

const h = setupRestHarness()
const root = '/api/studio/knowledge'
const headers = (name?: string) => name ? { authorization: 'Bearer ' + signToken({ name, role: 'developer' }, h.SECRET) } : undefined
const post = (payload: object, user?: string, path = '') =>
  h.inj({ method: 'POST', url: root + path, headers: headers(user), payload })
const find = (payload: object, user?: string) => post(payload, user, '/search')
const item = { key: 'store', scope: 'personal', text: 'Private Shop', goal: 'shopping', conditions: ['online'],
  expectedVersion: 0, enabled: true, source: 'manual', evidence: ['receipt'] }

beforeEach(async () => {
  for (const name of ['member', 'other']) await h.db.identity.createUser(name, 'password', 'developer')
})

it('creates a private first revision for an authenticated admin without a local Identity row', async () => {
  const app = Fastify()
  app.addHook('preHandler', async req => { req.user = { name: 'remote-admin', role: 'admin' } as NonNullable<typeof req.user> })
  registerStudioKnowledge(app, h.db)
  try {
    const created = await app.inject({ method: 'POST', url: root, payload: item })
    expect(created.statusCode, created.body).toBe(200)
    const revision = { version: 1, projectId: null, owner: 'remote-admin', author: 'remote-admin', audience: 'owner' }
    expect(created.json()).toMatchObject(revision)
    const url = root + '/' + created.json().id
    expect((await app.inject({ method: 'GET', url })).json().items).toMatchObject([revision])
    expect((await h.inj({ method: 'GET', url })).statusCode).toBe(404)
    expect((await find({})).json().items).toEqual([])
  } finally {
    await app.close()
  }
})

it('accepts a member project as context without publishing personal knowledge', async () => {
  const { id: projectId } = await h.db.projects.createProject(h.U, { name: 'Stores' })
  await addMember(h.db, h.U, projectId, 'member')
  const created = await post({ ...item, projectId })
  expect(created.statusCode).toBe(200)
  expect(created.json()).toMatchObject({ version: 1, projectId: null, owner: h.U, audience: 'owner' })
  expect((await find({})).json().items).toMatchObject([{ id: created.json().id }])
  expect((await find({ projectId }, 'member')).json().items).toEqual([])
  expect((await post({ ...item, projectId }, 'other')).statusCode).toBe(404)
})

it('reports a lost project reference without exposing database errors', async () => {
  const { id: projectId } = await h.db.projects.createProject(h.U, { name: 'Stores' })
  const append = h.db.kb.appendStudioKnowledge.bind(h.db.kb)
  const spy = vi.spyOn(h.db.kb, 'appendStudioKnowledge').mockImplementationOnce(row => append({ ...row, projectId: 'missing' }))
  try {
    const response = await post({ ...item, scope: 'project', projectId })
    expect(response.statusCode).toBe(409)
    expect(response.json()).toEqual({ error: 'knowledge_reference_conflict', message: expect.any(String) })
  } finally {
    spy.mockRestore()
  }
})

it('isolates personal choices in a shared project and checks publication rights on both sides', async () => {
  const { id: projectId } = await h.db.projects.createProject(h.U, { name: 'Stores' })
  await addMember(h.db, h.U, projectId, 'member')
  const personal = (await post(item, 'member')).json()
  const task = 'online shopping'
  expect((await find({ projectId, task }, 'member')).json().items).toMatchObject([{ owner: 'member', audience: 'owner' }])
  expect((await find({ projectId, task })).json().items).toEqual([])
  expect((await find({ q: 'private' }, 'other')).json().items).toEqual([])
  expect((await post({ ...item, id: personal.id, expectedVersion: 1 })).statusCode).toBe(404)
  const publish = { scope: 'project', projectId, expectedVersion: 1 }
  for (const actor of [undefined, 'member', 'other']) {
    expect((await post(publish, actor, '/' + personal.id + '/transfer')).statusCode).toBe(404)
  }
  expect((await post({ ...item, scope: 'system' }, 'member')).statusCode).toBe(404)
})

it('removes private history when a local owner is deleted', async () => {
  expect((await post(item, 'member')).statusCode).toBe(200)
  await h.db.identity.deleteUserData('member')
  expect(await h.db.kb.studioKnowledge('member', null)).toEqual([])
})

it('publishes a single version, rechecks access after removal and never searches another project', async () => {
  const { id: projectId } = await h.db.projects.createProject(h.U, { name: 'Stores' })
  await addMember(h.db, h.U, projectId, 'member')
  const { id } = (await post(item)).json()
  const update = { ...item, id, expectedVersion: 1, text: 'Project Shop' }
  expect((await post(update)).statusCode).toBe(200)
  expect((await post(update)).statusCode).toBe(409)
  const published = (await post({ scope: 'project', projectId, expectedVersion: 2 }, undefined, '/' + id + '/transfer')).json()
  const get = () => h.inj({ method: 'GET', url: root + '/' + published.id + '?projectId=' + projectId, headers: headers('member') })
  expect((await get()).json().items).toMatchObject([{ version: 1, editable: false, text: 'Project Shop' }])
  expect((await find({ projectId, q: 'shop' }, 'member')).json().items).toHaveLength(1)
  expect((await find({}, 'member')).json().items).toEqual([])
  expect((await find({ projectId }, 'other')).statusCode).toBe(404)
  expect((await post({ ...update, id: published.id, scope: 'project', projectId }, 'member')).statusCode).toBe(404)
  const second = await h.db.projects.createProject(h.U, { name: 'Other' })
  await addMember(h.db, h.U, second.id, 'member')
  expect((await find({ projectId: second.id }, 'member')).json().items).toEqual([])
  await h.db.projects.removeMember(h.U, projectId, 'member')
  expect((await get()).statusCode).toBe(404)
  expect((await find({ projectId }, 'member')).statusCode).toBe(404)
})

it('matches current universal methods by goal and all conditions and respects explicit overrides', async () => {
  const method = { ...item, scope: 'system', text: 'Compare prices' }
  const { id } = (await post(method)).json()
  const task = 'Online shopping!'
  const rows = (await find({ task }, 'other')).json().items
  expect(knowledgePrompt(rows, task)).toContain('Compare prices')
  expect(knowledgePrompt(rows, 'offline shopping')).toBe('')
  expect(knowledgePrompt(rows, 'online banking')).toBe('')
  expect(knowledgePrompt(rows, 'Online shopping, store: another')).toBe('')
  expect((await find({ task, explicitKeys: ['store'] }, 'other')).json().items).toEqual([])
  await post({ ...method, id, expectedVersion: 1, enabled: false })
  expect((await find({ task }, 'other')).json().items).toEqual([])
  expect((await h.inj({ method: 'GET', url: root + '/' + id })).json().items).toMatchObject([{ version: 2 }, { version: 1 }])
})
