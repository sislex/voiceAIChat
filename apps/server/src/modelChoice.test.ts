import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type ServerMessage } from '@voicechat/shared'
import { VoiceChatDb } from './db/database.js'
import { createTurnManager } from './turns.js'

const chosen = DEFAULT_SETTINGS.model
let db: VoiceChatDb
beforeEach(async () => {
  DEFAULT_SETTINGS.model = ''
  db = new VoiceChatDb(':memory:')
  await db.identity.createUser('u', '', 'admin')
})
afterEach(() => { DEFAULT_SETTINGS.model = chosen; db.close() })

async function send(conversationId: string) {
  const claude = { run: vi.fn() }
  const turns = createTurnManager({ db, claude: claude as never })
  const error = new Promise<string>(resolve => turns.subscribe((m: ServerMessage) => { if (m.t === 'claude.error') resolve(m.message) }))
  await turns.start({ userId: 'u', conversationId, segments: [{ speakerId: 1, text: 'привет' }] })
  return { claude, message: await error }
}

it('refuses a turn until the user picks a model', async () => {
  const conversation = await db.chat.createConversation('u', 'Чат')
  const { claude, message } = await send(conversation.id)
  expect(message).toContain('Выберите модель')
  expect(claude.run).not.toHaveBeenCalled()
})

it('treats a conversation saved with the removed default item as not chosen', async () => {
  const conversation = await db.chat.createConversation('u', 'Чат')
  await db.chat.setConversationExecTarget('u', conversation.id, null, undefined, undefined, 'claude', 'default')
  const { claude, message } = await send(conversation.id)
  expect(message).toContain('Выберите модель')
  expect(claude.run).not.toHaveBeenCalled()
})

it('reads the removed default item of saved settings as an empty choice', async () => {
  await db.settings.saveSettings('u', { ...DEFAULT_SETTINGS, model: 'default' as never })
  expect((await db.settings.getSettings('u')).model).toBe('')
})
