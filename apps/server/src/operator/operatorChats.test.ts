import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SISLEXA_OPERATOR_MODE_ID } from '@voicechat/shared'
import { VoiceChatDb } from '../db/database.js'
import { createTurnManager } from '../turns.js'
import { OperatorChats } from './operatorChats.js'

const user = 'admin'
let db: VoiceChatDb, chats: OperatorChats, dir: string, project: string, parent: string
let now = 100000
function open() {
  db = new VoiceChatDb(join(dir, 'chat.sqlite'), { now: () => now })
  const turns = createTurnManager({ db, claude: { send() { throw Error('unexpected dispatch') } } })
  chats = new OperatorChats(db, { ...turns, dispatchNext: vi.fn(async () => {}) }, 2)
}
async function root(name = user) {
  const { id } = await db.chat.createConversation(name, 'root', null, project)
  await db.chat.setConversationAssistantMode(name, id, 'operator', SISLEXA_OPERATOR_MODE_ID)
  return id
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'operator-chats-'))
  open()
  await db.identity.createUser(user, '', 'admin')
  project = (await db.projects.createProject(user, { name: 'project' })).id
  parent = await root()
})
afterEach(async () => {
  await db.close()
  rmSync(dir, { recursive: true, force: true })
})
const start = (title: string) => chats.assign(user, parent, { title, direction: 'проверь' })
async function answer(id: string, text: string, costUsd = 0) {
  const queued = await db.chat.takeQueuedTurn(user, id)
  expect(queued).toBeTruthy()
  await db.chat.addMessage(user, id, 'ai', text, '12:00', 'claude', { sourceMessageId: queued!.messageId, costUsd })
}

it('starts three independent chats, deduplicates concurrent retries and caps outstanding work at six', async () => {
  await db.chat.setConversationExecTarget(user, parent, null, null, [], 'claude', 'sonnet', 'plan')
  await db.chat.setConversationProcessing(user, parent, 'roles')
  const created = await Promise.all(['a', 'b', 'c', 'a'].map(start))
  expect(new Set(created.map(c => c.chatId)).size).toBe(3)
  expect((await chats.status(user, parent)).chats).toHaveLength(3)
  expect(await db.chat.getConversation(user, created[0].chatId)).toMatchObject({
    sharedModeId: SISLEXA_OPERATOR_MODE_ID, projectId: project, assistantMode: 'operator',
    llmProvider: 'claude', llmModel: 'sonnet', processing: 'roles', permissionMode: 'plan'
  })
  expect(await db.chat.listQueuedTurns(user, created[0].chatId)).toHaveLength(1)
  await Promise.all(['d', 'e', 'f'].map(start))
  await expect(start('g')).rejects.toThrow('operator_chat_limit')
  await chats.stop(user, parent, created[0].chatId)
  await start('g')
})

it('rejects nesting, personal modes, foreign parents, users and projects', async () => {
  const { chatId } = await start('child')
  const other = await root()
  await expect(chats.assign(user, chatId, { title: 'nested', direction: 'test' })).rejects.toThrow('operator_parent_required')
  await expect(chats.read(user, other, chatId)).rejects.toThrow('operator_chat_forbidden')
  await expect(chats.stop(user, other, chatId)).rejects.toThrow('operator_chat_forbidden')
  await expect(chats.assign(user, other, { chatId, message: 'test' })).rejects.toThrow('operator_chat_forbidden')
  await db.identity.createUser('bob', '', 'admin')
  const foreign = await db.projects.createProject('bob', { name: 'private' })
  await expect(chats.status('bob', parent)).rejects.toThrow('operator_parent_required')
  await expect(chats.assign(user, parent, { title: 'x', direction: 'y', projectId: foreign.id })).rejects.toThrow('operator_chat_forbidden')
  await db.chat.setConversationAssistantMode(user, parent, 'operator')
  expect(await chats.available(user, parent)).toBe(false)
})

it('recovers completed and pending turns, batches once and preserves the one minute cooldown across restarts', async () => {
  const a = await start('a'), b = await start('b')
  await answer(a.chatId, 'first')
  await db.close()
  open()
  await answer(b.chatId, 'second')
  await Promise.all([chats.tick(), chats.tick()])
  const batch = await db.chat.takeQueuedTurn(user, parent)
  expect(batch?.message.text).toContain('first')
  expect(batch?.message.text).toContain('second')
  expect(await db.chat.operatorGeneratedMessage(batch!.message.id)).toBe(true)
  await chats.assign(user, parent, { chatId: a.chatId, message: 'next' })
  await answer(a.chatId, 'third', 2)
  await db.close()
  open()
  now += 59999
  await chats.tick()
  expect(await db.chat.listQueuedTurns(user, parent)).toHaveLength(0)
  now++
  await chats.tick()
  await chats.tick()
  const queue = await db.chat.listQueuedTurns(user, parent)
  expect(queue).toHaveLength(1)
  expect(queue[0].text).toContain('third')
  expect(queue[0].text).not.toContain('first')
  expect((await chats.status(user, parent)).costUsd).toBe(2)
  await expect(start('expensive')).rejects.toThrow('operator_chat_budget')
  await expect(chats.assign(user, parent, { chatId: b.chatId, message: 'next' })).rejects.toThrow('operator_chat_budget')
})

it('rechecks the child mode on queue dispatch after a restart', async () => {
  const { chatId } = await start('paused')
  await db.chat.setConversationAssistantMode(user, chatId, 'operator')
  await db.close()
  open()
  const send = vi.fn(() => ({ cancel() {} }))
  const turns = createTurnManager({ db, claude: { send } })
  await turns.dispatchNext(user, chatId)
  await turns.idle()
  expect(send).not.toHaveBeenCalled()
  expect(await db.chat.listQueuedTurns(user, chatId)).toMatchObject([{ status: 'failed' }])
})

it('keeps three running directions independent of parent cancellation and stops just one', async () => {
  await db.chat.setConversationProcessing(user, parent, 'normal')
  const cancel = vi.fn()
  const send = vi.fn(() => ({ cancel }))
  const turns = createTurnManager({ db, claude: { send(request, handlers) {
    if (!request.prompt.startsWith('Просьба пользователя:\n')) return send()
    void handlers.onDone('{}')
    return { cancel() {} }
  } } })
  chats = new OperatorChats(db, turns)
  const [a] = await Promise.all(['a', 'b', 'c'].map(start))
  await turns.idle()
  await turns.cancel(parent)
  expect(send).toHaveBeenCalledTimes(3)
  expect(cancel).not.toHaveBeenCalled()
  expect((await chats.status(user, parent)).chats.map(c => c.state)).toEqual(['running', 'running', 'running'])
  await chats.stop(user, parent, a.chatId)
  expect(cancel).toHaveBeenCalledTimes(1)
  await turns.cancel()
  await turns.idle()
})

it('does not let a failed wake suppress later batches', async () => {
  const a = await start('a')
  await answer(a.chatId, 'first')
  await chats.tick()
  const [wake] = await db.chat.listQueuedTurns(user, parent)
  await db.chat.markQueuedTurnFailed(user, parent, wake.messageId, 'failed')
  const b = await start('b')
  await answer(b.chatId, 'second')
  now += 60000
  await chats.tick()
  const next = await db.chat.takeQueuedTurn(user, parent)
  expect(next?.message.text).toContain('second')
  expect(next?.message.text).not.toContain('first')
})

it('uses the normal turn manager for the child and for exactly one parent wake', async () => {
  const turns = createTurnManager({ db, claude: { send(_request, handlers) {
    void handlers.onDone('готово')
    return { cancel() {} }
  } } })
  chats = new OperatorChats(db, turns)
  const { chatId } = await start('live')
  await turns.idle()
  await chats.tick()
  await turns.idle()
  await chats.tick()
  expect((await chats.read(user, parent, chatId))?.at(-1)?.text).toBe('готово')
  const messages = await db.chat.listMessages(user, parent)
  expect(messages.map(m => m.role)).toEqual(['u0', 'ai'])
  expect(messages[0].text).toContain('готово')
})
