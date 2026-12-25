import { describe, expect, it, vi } from 'vitest'
import type { LlmClient, LlmStreamHandlers } from './claude/types.js'
import { createTurnManager } from './turns.js'
import { VoiceChatDb } from './db/database.js'
import { PG_SCHEMA } from './db/schemaPg.js'
import type { RepoContext } from './db/repos/base.js'
import { stageSnapshotLimits } from './config.js'
import { setCapabilityDraft } from './prompt/capabilitySource.js'
import { setupRestHarness } from './routes/restHarness.js'
import { instructionContextId, type ModeCapabilities } from '@voicechat/shared'
import { AttemptEvents, diffAttempt, fileInfo, inventory, prepareAttempt, snapshotItems, workspaceChanges } from './turnSnapshots.js'

const skillId = instructionContextId('mode-skill-check')
function mode(text: string): ModeCapabilities {
  return { dispatcher: { enabled: false, model: '' }, instructions: [], scenarios: [],
    skills: [{ id: 'check', title: 'Check', when: 'always', text, tools: [] }] }
}
function sample(text = 'first version') {
  return prepareAttempt({ provider: 'claude', model: 'haiku', parameters: { catalogComplete: true },
    attachedItemIds: [skillId], files: [fileInfo('file', Buffer.from('abc'))],
    history: { count: 0, lastMessageId: null, hash: 'empty' }, orderRevision: 'legacy',
    tools: [{ name: 'read', inputSchema: { type: 'object' } }], coreVersion: 'test', blocks: []
  }, snapshotItems([], mode(text)), { input: 'original' }, false)
}

it('compares file bytes even at the same size, deleted files, tools, order and model', () => {
  const { before } = sample()
  const current = { items: snapshotItems([], mode('edited')), provider: 'claude', model: 'other',
    tools: [], orderRevision: 'next', files: new Map([['file', fileInfo('file', Buffer.from('xyz'))]]) }
  expect(diffAttempt(1, before, current)).toMatchObject({ items: [{ id: skillId }],
    files: [{ id: 'file', kind: 'modified' }], blockOrderChanged: true, modelChanged: true, toolsChanged: true })
  expect(diffAttempt(1, before, { ...current, files: new Map([['file', null]]) }).files[0]?.kind).toBe('deleted')
  expect(diffAttempt(1, before, { ...current, files: new Map() }).files[0]?.kind).toBe('unavailable')
})

it('compares workspace metadata without following symlinks or reporting false deletions on failures', async () => {
  const start = await inventory('/root', async () => ({ entries: [
    { name: 'old', kind: 'file', size: 33, mtime: 1 }, { name: 'link', kind: 'symlink', size: 1, mtime: 1 }
  ] }))
  expect(workspaceChanges(start, new Map()).changes).toEqual([{ path: 'old', kind: 'deleted', size: 33 }])
  expect(workspaceChanges(start, null)).toEqual({ changes: [], workspaceComplete: false })
})

it('shares a single immutable blob across turns and collects it only after the last reference', async () => {
  expect(PG_SCHEMA.sql).toContain('snapshot_refs')
  const db = new VoiceChatDb(':memory:')
  try {
    await db.identity.createUser('alice', '', 'admin')
    const { id } = await db.chat.createConversation('alice', 'Test')
    const limits = { ...stageSnapshotLimits(), ttlMs: 100 }
    const input = sample()
    const { sql } = (db as unknown as { ctx: RepoContext }).ctx
    const count = async () => Number((await sql.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM snapshot_blobs WHERE content = ?', [input.before.items[0]!.text]))?.n)
    await db.chat.beginTurnSnapshot(id, 'a', 1, input, limits, 100)
    await db.chat.beginTurnSnapshot(id, 'b', 1, input, limits, 160)
    await db.chat.beginTurnSnapshot(id, 'b', 1, sample('overwrite'), limits, 161)
    expect(await count()).toBe(1)
    await db.chat.pruneTurnSnapshots(201)
    expect(await db.chat.turnSnapshot('alice', id, 'a', 1, 201)).toBeNull()
    expect(await db.chat.turnSnapshot('alice', id, 'b', 1, 201)).toMatchObject({ before: input.before, after: null, complete: false })
    expect(await db.chat.turnSnapshot('bob', id, 'b', 1, 201)).toBeNull()
    await db.chat.pruneTurnSnapshots(261)
    expect(await count()).toBe(0)
    await db.chat.beginTurnSnapshot(id, 'large', 1, input, { ...limits, conversationBytes: 1 }, 300)
    expect(await db.chat.turnSnapshot('alice', id, 'large', 1, 301)).toBeNull()
  } finally { await db.close() }
})

it('captures cancellation and masks secrets before shortening tool results', async () => {
  const events = new AttemptEvents()
  const token = 'ghp_' + 's'.repeat(30)
  const base = { conversationId: 'c', turnId: 't', attempt: 1, startedAt: 1, durationMs: 2,
    provider: null, model: null, inputTokens: null, outputTokens: null, inputBytes: null, outputBytes: null }
  events.record({ ...base, stageId: 'tool-1', ordinal: 2, kind: 'tool', toolName: 'read',
    status: 'completed', errorReason: null }, { input: token, output: 'word '.repeat(220) + token + ' tail'.repeat(20) })
  events.record({ ...base, stageId: 'model', ordinal: 1, kind: 'model', toolName: null,
    status: 'cancelled', errorReason: 'cancelled' }, { output: token })
  const after = events.finish(undefined, workspaceChanges(null, null))
  expect(after.status).toBe('cancelled')
  expect(after.events[0]?.kind).toBe('model')
  expect(after.calls[0]?.hash).toMatch(/^[a-f0-9]{64}$/)
  expect(after.calls[0]?.truncated).toBe(true)
  expect(JSON.stringify(after)).not.toContain('ghp_')
})

it('keeps failed and successful attempts separate and replays the original request', async () => {
  vi.stubEnv('TURN_MAX_ATTEMPTS', '2')
  const db = new VoiceChatDb(':memory:')
  try {
    await db.identity.createUser('admin', '', 'admin')
    const { id } = await db.chat.createConversation('admin', 'Retry')
    const msg = await db.chat.addMessage('admin', id, 'u1', 'Run', '10:00')
    const handlers: LlmStreamHandlers[] = []
    const requests: string[] = []
    const claude: LlmClient = { send(request, stream) {
      handlers.push(stream)
      requests.push(request.prompt)
      return { cancel() {} }
    } }
    const manager = createTurnManager({ db, claude })
    await manager.start({ userId: 'admin', conversationId: id, messageId: msg.id, segments: [{ speakerId: 1, text: msg.text }] })
    await handlers[0]!.onError('runner unavailable')
    await manager.idle()
    await handlers[1]!.onDone('Answer')
    await manager.idle()
    const report = await db.chat.turnStages('admin', id)
    expect(report?.attempts).toEqual([{ attempt: 1, hasSnapshot: true }, { attempt: 2, hasSnapshot: true }])
    const turnId = report!.turnId!
    expect(await db.chat.turnSnapshot('admin', id, turnId, 1)).toMatchObject({ after: { status: 'error', reason: 'runner_unavailable' } })
    expect(await db.chat.turnSnapshot('admin', id, turnId, 2)).toMatchObject({ after: { status: 'completed', response: 'Answer' } })
    const replay = await db.chat.replaySnapshot('admin', { conversationId: id, turnId, stageId: 'model', attempt: 2 })
    expect(replay).toMatchObject({ prompt: { value: requests[1] } })
  } finally { vi.unstubAllEnvs(); await db.close() }
})

describe('attempt snapshot REST', () => {
  const h = setupRestHarness()
  it('keeps old skill text, reports revision changes and protects ownership', async () => {
    const { id } = await h.db.chat.createConversation(h.U, 'History')
    const url = '/api/conversations/' + id + '/turns/old/snapshot'
    const get = (path = '') => h.inj({ method: 'GET', url: url + path })
    expect((await get()).statusCode).toBe(404)
    expect((await get()).json()).toEqual({ error: 'snapshot_not_recorded' })
    expect((await get('?attempt=0')).statusCode).toBe(400)
    const marker = 'ghp_' + 's'.repeat(30)
    await h.db.chat.beginTurnSnapshot(id, 'old', 1, sample('first version ' + marker))
    setCapabilityDraft(id, mode('second version'))
    try {
      const first = await get('?attempt=1')
      expect(first.statusCode).toBe(200)
      expect(first.body).not.toContain(marker)
      expect(first.json().before.items[0].text).toContain('first version')
      const diff = (await get('/diff?attempt=1')).json()
      expect(diff.items[0].id).toBe(skillId)
      expect(diff.items[0].current).toBe(snapshotItems([], mode('second version')).get(skillId)?.revision)
      expect(diff.items[0].current).not.toBe(diff.items[0].before)
      expect((await get()).json()).toEqual(first.json())
      await h.db.identity.createUser('other', '', 'admin')
      const other = await h.db.chat.createConversation('other', 'Private')
      await h.db.chat.beginTurnSnapshot(other.id, 'old', 1, sample())
      for (const suffix of ['', '/diff']) {
        const response = await h.inj({ method: 'GET', url: url.replace(id, other.id) + suffix })
        expect(response.statusCode).toBe(404)
        expect(response.body).not.toContain('first version')
      }
    } finally { setCapabilityDraft(id, null) }
  })
})
