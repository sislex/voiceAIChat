import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import { afterEach, expect, it, vi } from 'vitest'
import { STUDIO_MEMORY, type StudioMemoryChange, type TurnStage } from '@voicechat/shared'
import { addMember } from '../test/seed.js'
import { VoiceChatDb } from '../db/database.js'
import { buildStageSnapshot } from '../turnStageSnapshots.js'
import { prepareAttempt } from '../turnSnapshots.js'
import { withUserMemory } from '../userMemory.js'
import { registerStudioMemory } from './memory.js'
import type { RecheckOptions } from './freshness.js'

const owner = 'alice'
const draft = { scope: 'user' as const, category: 'format', text: 'PrivateMarker' }
const passed = { result: 'passed' as const, costUsd: 1 }
const now = () => 12345
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function fixture(execute?: RecheckOptions['execute']) {
  const db = new VoiceChatDb(':memory:', { now })
  const app = Fastify()
  cleanups.push(async () => { await app.close(); await db.close() })
  app.addHook('onRequest', async req => { Object.assign(req, { user: { name: req.headers.actor ?? owner } }) })
  registerStudioMemory(app, db, { execute, now, dailyBudgetUsd: 10 })
  const change = (id: string, action: StudioMemoryChange['action'], actor = owner, expectedRevision = 1) =>
    app.inject({ method: 'POST', url: STUDIO_MEMORY + '/' + id, headers: { actor }, payload: { action, expectedRevision } })
  const parent = (await db.memory.create(owner, draft))!
  const child = (await db.memory.create(owner, { ...draft, source: { kind: 'derived' }, derivedFromId: parent.id }))!
  return { db, app, change, parent, child }
}

it('restores only after a fresh passing test against the corrected parent revision', async () => {
  const execute = vi.fn<NonNullable<RecheckOptions['execute']>>(async () => passed)
    .mockResolvedValueOnce({ result: 'failed', costUsd: 1 })
  const { db, app, change, parent, child } = await fixture(execute)
  expect((await change(child.id, 'archive', 'bob')).statusCode).toBe(404)
  expect((await change(child.id, 'archive')).statusCode).toBe(200)
  expect((await app.inject(STUDIO_MEMORY)).json()).toMatchObject([{ id: child.id, status: 'archived' }])
  expect((await change(child.id, 'restore', 'bob')).statusCode).toBe(404)
  expect(execute).not.toHaveBeenCalled()
  await db.memory.correct(owner, parent.id, { text: 'fixed', expectedRevision: 1 })
  expect((await change(child.id, 'restore')).json()).toMatchObject({ state: 'archived', reason: 'failed' })
  expect(await db.memory.get(owner, child.id)).toBeNull()
  const restored = await change(child.id, 'restore')
  expect(restored.json()).toMatchObject({ state: 'active', changed: [{ hash: '1', currentHash: '2' }],
    report: { result: 'passed', checkedAt: now() } })
  expect(execute).toHaveBeenLastCalledWith(expect.objectContaining({ dependencies: [
    { kind: 'item', id: 'memory:' + parent.id, hash: '2' }
  ] }), 9, expect.objectContaining({ id: child.id }))
  expect(await db.memory.get(owner, child.id)).toMatchObject({ status: 'active' })
})

it('rejects missing dependencies, missing tests, revocation and deleted versions', async () => {
  const { change, db, parent, child } = await fixture()
  expect((await change(parent.id, 'archive', owner, 2)).statusCode).toBe(409)
  await change(parent.id, 'archive')
  expect((await change(child.id, 'restore')).json().reason).toBe('dependency_missing')
  expect((await change(parent.id, 'restore')).json().reason).toBe('tests_unavailable')
  expect((await change(parent.id, 'revoke')).json().state).toBe('revoked')
  expect((await change(child.id, 'restore')).statusCode).toBe(404)
  expect(await db.memory.selectMemory({ userId: owner })).toEqual([])
  expect((await change(parent.id, 'delete')).json().state).toBe('forgotten')
  expect((await change(parent.id, 'restore')).statusCode).toBe(404)
  expect(await db.memory.held(owner)).toEqual([])
})

it('honors expiry and rechecks live membership after execution', async () => {
  const { db, change } = await fixture(async () => {
    await db.projects.removeMember(owner, project.id, 'bob')
    return passed
  })
  const expired = (await db.memory.create(owner, { ...draft, expiresAt: now() }))!
  await change(expired.id, 'archive')
  expect((await change(expired.id, 'restore')).json().reason).toBe('dependency_missing')
  for (const name of [owner, 'bob']) await db.identity.createUser(name, '', 'developer')
  const project = await db.projects.createProject(owner, { name: 'Shared' })
  await addMember(db, owner, project.id, 'bob')
  const fact = (await db.memory.create('bob', { ...draft, scope: 'project', projectId: project.id }))!
  await change(fact.id, 'archive', 'bob')
  expect((await change(fact.id, 'restore', 'bob')).statusCode).toBe(404)
  expect((await db.memory.selectMemory({ userId: owner, projectId: project.id })).map(row => row.id))
    .not.toContain(fact.id)
})

it('revalidates the parent after the test completes', async () => {
  const { change, db, parent, child } = await fixture(async () => {
    await db.memory.correct(owner, parent.id, { text: 'changed again', expectedRevision: 1 })
    return passed
  })
  await change(child.id, 'archive')
  expect((await change(child.id, 'restore')).json().reason).toBe('conflict')
  expect(await db.memory.get(owner, child.id)).toBeNull()
})

it('reapplies erasure before search or replay can read a restored SQLite backup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'memory-restore-'))
  const path = join(dir, 'voicechat.db')
  let db = new VoiceChatDb(path)
  cleanups.push(async () => { await db.close(); await rm(dir, { recursive: true, force: true }) })
  await db.identity.createUser(owner, '', 'developer')
  const { id } = (await db.memory.create(owner, draft))!
  await db.memory.create(owner, { ...draft, source: { kind: 'derived' }, derivedFromId: id })
  await db.memory.create(owner, { ...draft, text: 'unrelated' })
  const conversationId = (await db.chat.createConversation(owner)).id
  const source = { conversationId, turnId: 'original', stageId: 'model', attempt: 1 }
  const stage: TurnStage = { ...source, ordinal: 1, kind: 'model', startedAt: Date.now(), durationMs: 2,
    provider: 'claude', model: 'sonnet', status: 'completed', errorReason: null, inputTokens: 2,
    outputTokens: 2, inputBytes: 4, outputBytes: 2, toolName: null }
  await db.chat.recordTurnStage(stage, stage.startedAt)
  const snapshot = buildStageSnapshot(stage, { system: '', input: 'Test', output: draft.text, tools: [] })!
  await db.chat.recordStageSnapshot(snapshot, 1024 * 1024)
  await db.chat.beginTurnSnapshot(conversationId, source.turnId, 1, prepareAttempt({
    provider: 'claude', model: 'haiku', parameters: {}, attachedItemIds: [], files: [],
    history: { count: 0, lastMessageId: null, hash: '' }, orderRevision: 'legacy',
    tools: [], coreVersion: 'test', blocks: []
  }, new Map(), { input: 'Test' }, false))
  vi.stubEnv('VC_USER_MEMORY', '1')
  const context = { userId: owner, conversationId, turnId: source.turnId }
  expect((await withUserMemory({ prompt: '' }, db, context)).prompt).toContain(draft.text)
  expect(JSON.stringify(await db.chat.replaySnapshot(owner, source))).toContain(draft.text)
  await db.close()
  await copyFile(path, path + '.backup')
  db = new VoiceChatDb(path)
  await db.memory.forget(owner, id)
  await db.close()
  expect(await readFile(path + '.memory-deletions', 'utf8')).not.toContain(draft.text)
  await copyFile(path + '.backup', path)
  db = new VoiceChatDb(path)
  expect(await db.memory.list(owner, { q: draft.text })).toEqual([])
  expect((await db.memory.selectMemory(context)).map(row => row.text)).toEqual(['unrelated'])
  expect(await db.chat.replaySnapshot(owner, source)).toBeNull()
  expect(await db.chat.turnSnapshot(owner, conversationId, source.turnId)).toBeNull()
  await db.close()
  await rm(path + '.memory-deletions')
  db = new VoiceChatDb(path)
  await expect(db.memory.list(owner)).rejects.toThrow()
  await db.close()
  await writeFile(path + '.memory-deletions', 'invalid')
  db = new VoiceChatDb(path)
  await expect(db.memory.list(owner)).rejects.toThrow()
})
