import { describe, expect, it } from 'vitest'
import { LAB_LIMITS, type LabTask } from '@voicechat/shared'
import { setupRestHarness } from './restHarness.js'
import { labSpecSchema } from './lab.js'

const spec = (pattern: string) => ({
  name: 'check', projectId: 'p1',
  tasks: [{ id: 't1', title: 'Задача', prompt: 'Вопрос', checks: [{ kind: 'regex', pattern }] }],
  variants: [{ id: 'v1', provider: 'codex', model: 'gpt-6-luna', assistantMode: 'operator' }]
})

describe('laboratory spec', () => {
  it('accepts bounded user and AI history and rejects malformed entries', () => {
    const input = spec('ok')
    const parse = (history: unknown) => labSpecSchema.safeParse({ ...input, tasks: [{ ...input.tasks[0], history }] })
    const message = { role: 'user', text: 'x'.repeat(4000) }
    const history = [...Array(29).fill(message), { role: 'ai', text: 'ok' }]
    expect(parse(history).data?.tasks[0]?.history).toEqual(history)
    expect(parse([]).success).toBe(true)
    for (const invalid of [[...history, message], [{ ...message, text: message.text + 'x' }],
      [{ ...message, role: 'system' }], [{ role: 'user' }], [{ ...message, extra: true }], null]) {
      expect(parse(invalid).success).toBe(false)
    }
  })

  it('rejects a regex check that does not compile', () => {
    expect(labSpecSchema.safeParse(spec('merged|слит')).success).toBe(true)
    // An inline flag is not JavaScript: every run would count as failed.
    expect(labSpecSchema.safeParse(spec('(?i)merged|слит')).success).toBe(false)
  })
})

describe('laboratory tasks from conversations', () => {
  const h = setupRestHarness()
  const from = (conversationId: string, messageId: string) => h.inj({
    method: 'POST', url: '/api/lab/tasks/from-conversation', payload: { conversationId, messageId }
  })

  it('keeps only the latest published messages before the selected request', async () => {
    const { id } = await h.db.chat.createConversation(h.U, 'Source')
    for (let i = 0; i <= LAB_LIMITS.historyMessages; i++) {
      await h.db.chat.addMessage(h.U, id, i % 2 ? 'ai' : 'u0', 'row ' + i, '12:00')
    }
    const current = await h.db.chat.addMessage(h.U, id, 'u0', 'Current', '12:01')
    await h.db.chat.addMessage(h.U, id, 'ai', 'Future', '12:02')
    const response = await from(id, current.id)
    expect(response.statusCode).toBe(200)
    const task = response.json<LabTask>()
    expect(task).toMatchObject({ prompt: 'Current', truncated: true, checks: [] })
    expect(task.history).toHaveLength(LAB_LIMITS.historyMessages)
    expect(task.history?.[0]).toEqual({ role: 'ai', text: 'row 1' })
    expect(task.history?.at(-1)?.text).toBe('row ' + LAB_LIMITS.historyMessages)
    expect(labSpecSchema.safeParse({ ...spec('ok'), tasks: [task] }).success).toBe(true)
  })

  it('redacts both inputs before clipping the oldest characters', async () => {
    const { id } = await h.db.chat.createConversation(h.U, 'Source')
    const secret = 'sk-' + 'a'.repeat(24)
    const previous = 'x'.repeat(LAB_LIMITS.historyMessageChars) + ' ' + secret
    const ai = await h.db.chat.addMessage(h.U, id, 'ai', previous, '12:00')
    const current = await h.db.chat.addMessage(h.U, id, 'u0', 'Check ' + secret, '12:01')
    const response = await from(id, current.id)
    expect(response.body).not.toContain(secret)
    const task = response.json<LabTask>()
    expect(task).toMatchObject({ prompt: 'Check <hidden>', truncated: true })
    expect(task.history?.[0]?.text).toHaveLength(LAB_LIMITS.historyMessageChars)
    expect(task.history?.[0]?.text.endsWith(' <hidden>')).toBe(true)
    expect((await from(id, ai.id)).statusCode).toBe(400)
  })

  it('does not disclose another owner’s conversation or accept a mismatched message', async () => {
    await h.db.identity.createUser('other', '', 'developer')
    const foreign = await h.db.chat.createConversation('other', 'Private')
    const own = await h.db.chat.createConversation(h.U, 'Mine')
    const message = await h.db.chat.addMessage('other', foreign.id, 'u0', 'Private', '12:00')
    for (const id of [foreign.id, own.id]) {
      const response = await from(id, message.id)
      expect(response.statusCode).toBe(404)
      expect(response.body).not.toContain('Private')
    }
    const first = await h.db.chat.addMessage(h.U, own.id, 'u0', 'First', '12:01')
    expect((await from(own.id, first.id)).json()).toMatchObject({ prompt: 'First', history: [], truncated: false })
  })
})
