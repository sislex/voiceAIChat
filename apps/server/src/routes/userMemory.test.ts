import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MEMORY_FACTS_PATH as path, type MemoryFact } from '@voicechat/shared'
import { VoiceChatDb } from '../db/database.js'
import { addMember } from '../test/seed.js'
import { analyzeUserMemory, withUserMemory } from '../userMemory.js'
import { registerUserMemoryRoutes } from './userMemory.js'

let db: VoiceChatDb
let app: FastifyInstance
let actor: string
let now: number
let role: string
beforeEach(async () => {
  now = Date.now()
  role = 'developer'
  db = new VoiceChatDb(':memory:', { now: () => now })
  actor = 'alice'
  for (const name of ['alice', 'bob']) await db.identity.createUser(name, '', 'developer')
  app = Fastify()
  app.addHook('onRequest', async req => { Object.assign(req, { user: { name: actor, role } }) })
  registerUserMemoryRoutes(app, db)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await app.close()
  await db.close()
})

async function create(text: string, extra = {}): Promise<MemoryFact> {
  const result = await app.inject({ method: 'POST', url: path, payload: { scope: 'user', category: 'format', text, ...extra } })
  expect(result.statusCode, result.body).toBe(201)
  return result.json()
}

it('limits task and project context to their current bindings', async () => {
  const p = await db.projects.createProject(actor, { name: 'First' })
  const other = await db.projects.createProject(actor, { name: 'Second' })
  const columns = (await db.tasks.getBoard(actor, p.id))!.columns
  const task = (await db.tasks.createTask(actor, p.id, {
    title: 'work', columnId: columns.find(c => c.semanticType === 'development')!.id
  }))!
  await create('short')
  await create('rule', { scope: 'project', projectId: p.id })
  await create('step', { scope: 'task', projectId: p.id, taskId: task.id })
  const select = async (projectId: string, taskId?: string) =>
    (await db.memory.selectMemory({ userId: actor, projectId, taskId })).map(f => f.text).sort()
  expect(await select(p.id, task.id)).toEqual(['rule', 'short', 'step'])
  expect(await select(p.id)).toEqual(['rule', 'short'])
  await db.tasks.moveTask(actor, p.id, task.id, { columnId: columns.find(c => c.semanticType === 'done')!.id })
  expect(await select(p.id, task.id)).toEqual(['rule', 'short'])
  expect(await select(other.id, task.id)).toEqual(['short'])
})

it('checks membership on every selection and direct request, including the former author', async () => {
  const p = await db.projects.createProject(actor, { name: 'First' })
  await addMember(db, actor, p.id, 'bob')
  const own = await create('personal')
  const shared = await create('rule', { scope: 'project', projectId: p.id })
  actor = 'bob'
  const context = { userId: actor, projectId: p.id }
  expect((await db.memory.selectMemory(context)).map(f => f.id)).toEqual([shared.id])
  for (const id of [own.id, shared.id]) {
    expect((await app.inject(path + '/' + id)).statusCode).toBe(404)
    expect((await app.inject({ method: 'DELETE', url: path + '/' + id })).statusCode).toBe(404)
  }
  const bob = await create('bob rule', { scope: 'project', projectId: p.id })
  await db.projects.removeMember('alice', p.id, actor)
  expect(await db.memory.selectMemory(context)).toEqual([])
  expect((await app.inject(path)).json()).toEqual([])
  expect((await app.inject(path + '/' + bob.id)).statusCode).toBe(404)
})

it('corrects atomically, erases history and descendants and never reuses stale text', async () => {
  const first = await db.chat.createConversation(actor)
  const second = await db.chat.createConversation(actor)
  await create('local', { scope: 'conversation', conversationId: first.id })
  await create('expired', { expiresAt: 1 })
  const language = await create('English')
  const preference = await create('verbose')
  const derived = await create('long', { source: { kind: 'derived' }, derivedFromId: preference.id })
  const edit = (id: string, text: string) => app.inject({
    method: 'PUT', url: path + '/' + id, payload: { text, expectedRevision: 1 }
  })
  const initial = await db.memory.selectMemory({ userId: actor, conversationId: first.id })
  expect(initial.map(f => f.text).sort()).toEqual(['English', 'local', 'long', 'verbose'])
  expect((await edit(language.id, 'French')).statusCode).toBe(200)
  expect((await edit(language.id, 'German')).statusCode).toBe(409)
  const history = (await app.inject(path + '/' + language.id)).json()
  expect(history.revisions).toMatchObject([{ revision: 2, status: 'active' },
    { revision: 1, status: 'superseded', lastUsedAt: expect.any(Number) }])
  await edit(preference.id, 'brief')
  const erased = await app.inject({ method: 'DELETE', url: path + '/' + preference.id })
  expect(erased.json().affected).toEqual(expect.arrayContaining([
    { id: preference.id, revision: 1 }, { id: preference.id, revision: 2 }, { id: derived.id, revision: 1 }
  ]))
  for (const q of ['English', 'verbose', 'brief', 'long']) {
    expect((await app.inject(path + '?scope=user&category=format&q=' + q)).json()).toEqual([])
  }
  expect((await app.inject(path + '/' + preference.id)).statusCode).toBe(404)
  expect((await db.memory.selectMemory({ userId: actor, conversationId: second.id })).map(f => f.text)).toEqual(['French'])
})

it('preserves both request strings by default and adds context only on opt-in', async () => {
  const saved = await create('concise')
  const original = { prompt: 'hello\n', systemPrompt: 'system' }
  const context = { userId: actor }
  vi.stubEnv('VC_USER_MEMORY', undefined)
  expect(JSON.stringify(await withUserMemory(original, db, context))).toBe(JSON.stringify(original))
  expect((await db.memory.get(actor, saved.id))?.lastUsedAt).toBeUndefined()
  vi.stubEnv('VC_USER_MEMORY', '1')
  expect((await withUserMemory(original, db, context)).prompt).toContain('concise')
  expect(original.prompt).toBe('hello\n')
})

it('shows disabled memory without overwriting the user preferences', async () => {
  vi.stubEnv('VC_USER_MEMORY', '0')
  expect((await app.inject('/api/memory/settings')).json()).toMatchObject({ useMemory: false, recordMemory: false })
  expect((await patch({ recordMemory: true })).json().recordMemory).toBe(false)
  vi.stubEnv('VC_USER_MEMORY', '1')
  expect((await app.inject('/api/memory/settings')).json()).toMatchObject({ useMemory: true, recordMemory: true })
})

const patch = (payload: object) => app.inject({ method: 'PATCH', url: '/api/memory/settings', payload })

it('skips all fact repository access for two paused turns and preserves exclusions on resume', async () => {
  vi.stubEnv('VC_USER_MEMORY', '1')
  await create('hidden')
  await create('visible', { category: 'language' })
  await patch({ excludedCategories: ['format'] })
  await patch({ useMemory: false, recordMemory: false })
  let calls = 0
  const guarded = new Proxy(db, {
    get(target, key) {
      if (key === 'memory') calls++
      return Reflect.get(target, key)
    }
  })
  const analyze = vi.fn(async () => ({ text: 'new' }))
  const request = { prompt: 'hello' }
  for (let turn = 0; turn < 2; turn++) {
    expect(await withUserMemory(request, guarded, { userId: actor })).toBe(request)
    await analyzeUserMemory(guarded, actor, 'language', analyze)
  }
  expect(calls).toBe(0)
  expect(analyze).not.toHaveBeenCalled()
  expect((await app.inject(path + '?q=visible')).json()).toEqual([])
  expect((await patch({ useMemory: true })).json().excludedCategories).toEqual(['format'])
  expect((await withUserMemory(request, db, { userId: actor })).prompt).toContain('visible')
  expect((await db.memory.selectMemory({ userId: actor })).map(f => f.text)).toEqual(['visible'])
  expect((await app.inject(path + '?q=hidden')).json()).toEqual([])
  await analyzeUserMemory(db, actor, 'language', analyze)
  await patch({ useMemory: false, recordMemory: true })
  await analyzeUserMemory(db, actor, 'format', analyze)
  expect(analyze).not.toHaveBeenCalled()
  expect(await analyzeUserMemory(db, actor, 'language', analyze)).toMatchObject({ text: 'new' })
  expect(await db.memory.selectMemory({ userId: actor })).toEqual([])
})

it('cancels queued transfers and flags published material for review on revocation', async () => {
  const project = await db.projects.createProject(actor, { name: 'Team' })
  await addMember(db, actor, project.id, 'bob')
  const fact = await create('preference')
  const url = '/api/memory/consents'
  const queue = async () => {
    const response = await app.inject({ method: 'POST', url, payload: {
      factId: fact.id, revision: 1, recipientProjectId: project.id, fields: ['text'], expiresAt: now + 100
    } })
    expect(response.statusCode).toBe(201)
    return url + '/' + response.json().id
  }
  const publish = (item: string) => app.inject({ method: 'POST', url: item + '/publish' })
  const revoke = (item: string) => app.inject({ method: 'DELETE', url: item })
  const select = () => db.memory.selectMemory({ userId: 'bob', projectId: project.id })
  const pending = await queue()
  actor = 'bob'
  expect((await app.inject(pending)).statusCode).toBe(404)
  expect((await revoke(pending)).statusCode).toBe(404)
  expect((await publish(pending)).statusCode).toBe(404)
  actor = 'alice'
  await revoke(pending)
  expect((await publish(pending)).json().status).toBe('cancelled')
  expect(await select()).toEqual([])
  const live = await queue()
  expect((await publish(live)).json().status).toBe('published')
  const [copy] = await select()
  expect(copy).toMatchObject({ text: fact.text, category: 'shared' })
  await revoke(live)
  expect((await app.inject(live)).json()).toMatchObject({
    status: 'review_required', publishedFactId: copy.id, revokedAt: now
  })
  expect(await select()).toEqual([])
  const late = await queue()
  now += 100
  expect((await publish(late)).json().status).toBe('cancelled')
  expect(await select()).toEqual([])
})

it('enforces the shortest deadline at the exact boundary without cleanup', async () => {
  const early = await create('explicit', { expiresAt: now + 5 })
  const category = await create('category', { expiresAt: now + 50 })
  await patch({ categoryRetentionMs: { format: 10 } })
  const admin = () => app.inject({ method: 'PUT', url: '/api/admin/memory/retention', payload: { maxRetentionMs: 20 } })
  expect((await admin()).statusCode).toBe(403)
  role = 'admin'
  expect((await admin()).statusCode).toBe(200)
  const capped = await create('organization', { category: 'other' })
  expect(capped.expiresAt).toBe(now + 20)
  expect((await db.memory.get(actor, category.id))?.expiresAt).toBe(now + 10)
  const count = async () => (await db.memory.selectMemory({ userId: actor })).length
  now += 4
  expect(await count()).toBe(3)
  now++
  expect((await app.inject(path + '/' + early.id)).statusCode).toBe(404)
  expect(await count()).toBe(2)
  now += 5
  expect(await count()).toBe(1)
  expect((await app.inject(path + '?q=category')).json()).toEqual([])
  now += 10
  expect(await count()).toBe(0)
})
