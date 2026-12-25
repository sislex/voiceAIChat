import { describe, expect, it } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import type { LlmStreamHandlers } from './claude/types.js'
import { setupRestHarness } from './routes/restHarness.js'
import { digest, prepareAttempt } from './turnSnapshots.js'
import { createTurnManager } from './turns.js'

describe('turn actions', () => {
  const h = setupRestHarness()
  const secret = 'ghp_' + 's'.repeat(30)
  const actions = (id: string) => '/api/conversations/' + id + '/turns/old/actions'
  const get = (url: string) => h.inj({ method: 'GET', url })
  const post = (url: string, payload: object) => h.inj({ method: 'POST', url, payload })

  async function record(user = h.U) {
    const { id } = await h.db.chat.createConversation(user, 'Archive')
    await h.db.chat.addMessage(user, id, 'u1', 'Context ' + secret, '09:00')
    await h.db.chat.addMessage(user, id, 'ai', 'Previous', '09:01')
    await h.db.chat.addMessage(user, id, 'u1', 'Question', '09:02')
    const history = await h.db.chat.snapshotHistory(user, id)
    for (const attempt of [1, 2]) {
      await h.db.chat.beginTurnSnapshot(id, 'old', attempt, prepareAttempt({
        provider: 'claude', model: 'haiku', parameters: {}, attachedItemIds: [], files: [],
        history, orderRevision: 'legacy', tools: [], coreVersion: 'test', blocks: []
      }, new Map(), { input: 'Question' }, false))
      await h.db.chat.finishTurnSnapshot(id, 'old', attempt, {
        response: 'Answer ' + attempt + ' ' + secret, events: [], changes: [], metrics: {},
        calls: [{ stageId: 'tool-1', tool: 'read', arguments: '', result: 'Draft only ' + secret, hash: '', truncated: false }],
        workspaceComplete: true, resolvedModel: null, reportedTools: null, status: 'completed',
        reason: null, redacted: false, truncated: false
      })
    }
    await h.db.chat.addMessage(user, id, 'u1', 'Later', '09:03')
    return id
  }

  it('pins the requested attempt without changing messages, stages or snapshots', async () => {
    const id = await record()
    const hash = async () => digest(JSON.stringify([
      await h.db.chat.listMessages(h.U, id), await h.db.chat.turnStages(h.U, id, 'old'),
      await h.db.chat.turnSnapshot(h.U, id, 'old', 1), await h.db.chat.turnSnapshot(h.U, id, 'old', 2)
    ]))
    const before = await hash()
    const url = actions(id) + '/open-in-studio'
    const { href, snapshotRef } = (await post(url, { attempt: 1, stageId: 'model' })).json()
    expect(snapshotRef).toEqual({ conversationId: id, turnId: 'old', attempt: 1, stageId: 'model' })
    expect((await get(href)).json()).toMatchObject({ attempt: 1 })
    expect((await post(url, {})).json().snapshotRef.attempt).toBe(2)
    expect((await post(url, { attempt: 0 })).statusCode).toBe(400)
    expect((await post(url, { attempt: 3 })).json().error).toBe('snapshot_not_recorded')
    expect(await hash()).toBe(before)
  })

  it('imports only preceding history and updates the reference on the same saved task', async () => {
    const url = actions(await record()) + '/save'
    const { href, id } = (await post(url, { kind: 'test', name: 'Check', attempt: 1 })).json()
    const saved = await get(href)
    expect(saved.body).not.toContain(secret)
    expect(saved.json().task).toEqual(expect.objectContaining({ id, title: 'Check', prompt: 'Question',
      expectedResult: expect.stringContaining('Answer 1'), history: [
        { role: 'user', text: expect.stringContaining('Context') }, { role: 'ai', text: 'Previous' }
      ] }))
    expect((await post(url, { kind: 'reference', name: 'Update', taskId: id })).json().id).toBe(id)
    expect((await get(href)).json()).toMatchObject({ sourceRef: { attempt: 1 }, expectedSourceRef: { attempt: 2 },
      task: { expectedResult: expect.stringContaining('Answer 2'), prompt: 'Question' } })
  })

  it('isolates capability drafts from the next model request under the target mode', async () => {
    const id = await record()
    const { mode } = (await post('/api/shared-modes', { name: 'Mode', assistantMode: 'chat', instructions: 'Active rule' })).json()
    await h.db.chat.setConversationAssistantMode(h.U, id, 'chat', mode.id)
    const before = await h.db.settings.getSharedMode(mode.id)
    for (const kind of ['skill', 'scenario', 'instruction']) {
      const result = await post(actions(id) + '/save', { kind, targetModeId: mode.id, name: 'Draft only', stageId: 'tool-1' })
      const draft = await get(result.json().href)
      expect(draft.body).not.toContain(secret)
      expect(draft.json()).toMatchObject({ kind, text: expect.stringContaining('Draft only'),
        sourceRef: { conversationId: id, turnId: 'old', attempt: 2, stageId: 'tool-1' } })
    }
    expect(await h.db.settings.getSharedMode(mode.id)).toEqual(before)
    let stream!: LlmStreamHandlers
    let sent = ''
    const manager = createTurnManager({ db: h.db, claude: { send(request, handlers) {
      sent = JSON.stringify(request)
      stream = handlers
      return { cancel() {} }
    } } })
    const msg = await h.db.chat.addMessage(h.U, id, 'u1', 'Next', '10:00')
    await manager.start({ userId: h.U, conversationId: id, messageId: msg.id, segments: [{ speakerId: 1, text: msg.text }] })
    await stream.onDone('OK')
    await manager.idle()
    expect(sent).toContain('Active rule')
    expect(sent).not.toContain('Draft only')
  })

  it('reports absent snapshots and enforces ownership, role and edit rights', async () => {
    const empty = actions((await h.db.chat.createConversation(h.U, 'Empty')).id)
    expect((await get(empty)).json().actions.test.reason).toBe('no_snapshot')
    expect((await post(empty + '/open-in-studio', {})).statusCode).toBe(404)
    await h.db.identity.createUser('ann', '', 'developer')
    const url = actions(await record('ann'))
    expect((await get(url)).json().actions.skill.reason).toBe('not_owner')
    expect((await post(url + '/open-in-studio', {})).statusCode).toBe(404)
    expect((await post(url + '/save', { kind: 'test', name: 'Copy' })).statusCode).toBe(404)
    const { mode } = (await post('/api/shared-modes', { name: 'Shared', assistantMode: 'chat',
      grants: [{ kind: 'user', userId: 'ann' }] })).json()
    h.token = signToken({ name: 'ann', role: 'developer' }, h.SECRET)
    const list = (await get(url)).json().actions
    expect(list.test.reason).toBe('not_admin')
    expect(list.skill.reason).toBe('no_editable_mode')
    expect(list.replay.reason).toBe('stage_not_replayable')
    expect((await post(url + '/save', { kind: 'skill', targetModeId: mode.id, name: 'Denied' })).statusCode).toBe(403)
    expect((await post(url + '/save', { kind: 'test', name: 'Denied' })).statusCode).toBe(403)
  })
})
