import { expect, it } from 'vitest'
import { REST, type Message } from '@voicechat/shared'
import { createTurnManager } from '../turns.js'
import { setupRestHarness } from './restHarness.js'

const h = setupRestHarness()

async function scenario() {
  const { db, U: userId } = h
  const { id: conversationId } = await db.chat.createConversation(userId, 'Quota')
  const requests: string[] = []
  let blocked = true
  const turns = createTurnManager({
    db, chatTextOnly: true, chatModelApi: true,
    checkChatLimits: async () => blocked ? 'daily_user_budget_exhausted' : undefined,
    claude: { send(request, handlers) {
      requests.push(JSON.stringify(request))
      void handlers.onDone('Ответ')
      return { cancel() {} }
    } }
  })
  const ask = (text: string) => db.chat.addMessage(userId, conversationId, 'u0', text, '12:00')
  async function send(question: Message) {
    await turns.start({ userId, conversationId, messageId: question.id, segments: [{ speakerId: 1, text: question.text }] })
    await turns.idle()
  }
  async function load(query = ''): Promise<Message[]> {
    const response = await h.inj({ method: 'GET', url: '/api/conversations/' + conversationId + query })
    expect(response.statusCode).toBe(200)
    return response.json().messages
  }
  const question = await ask('Подбери отель')
  await send(question)
  expect(requests).toHaveLength(0)
  blocked = false
  return { question, send, ask, requests, load, conversationId }
}

it('restores a direct refusal next to its question without queuing it', async () => {
  const { question, load, conversationId } = await scenario()
  const messages = await load()
  expect(messages).toMatchObject([{ id: question.id }, { role: 'ai', text: expect.stringMatching(/Дневной лимит.*полночь/) }])
  expect(await load('?limit=1')).toEqual(messages)
  expect(await h.db.chat.listQueuedTurns(h.U, conversationId)).toEqual([])
})

it('keeps the refusal out of subsequent model requests', async () => {
  const { ask, send, requests, load } = await scenario()
  await send(await ask('Другой вопрос'))
  expect(requests).toHaveLength(1)
  expect(requests[0]).toContain('Другой вопрос')
  expect(requests[0]).not.toContain('Дневной лимит')
  expect((await load())[1]?.text).toContain('Дневной лимит')
})

it('clears only the answered refusal after retry through the message branch endpoint', async () => {
  const { question, send, requests, load, conversationId } = await scenario()
  const notice = (await load())[1]!
  const response = await h.inj({ method: 'POST', url: REST.messageBranch(conversationId, notice.id), payload: { action: 'retry' } })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject([{ id: question.id }])
  expect((await load())[1]).toEqual(notice)
  await send(question)
  expect(requests).toHaveLength(1)
  expect(requests[0]).not.toContain('Дневной лимит')
  expect((await load()).map(message => message.text)).toEqual([question.text, 'Ответ'])
})
