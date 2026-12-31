import { stripServiceData, type Message, type ServerMessage } from '@voicechat/shared'
import type { VoiceChatDb } from './db/database.js'

export async function loadsServiceData(db: VoiceChatDb, userId: string, conversationId: string): Promise<boolean> {
  return (await db.settings.getChatSettings(userId, conversationId))?.conversation.loadServiceData === true
}

export function clientMessage(message: Message, _enabled: boolean): Message {
  return !message.meta ? message : { ...message, meta: stripServiceData(message.meta) }
}

/** Completed diagnostics are available only from the single-message endpoint. */
export async function clientMessages(db: VoiceChatDb, userId: string, conversationId: string, messages?: Message[]): Promise<Message[]> {
  const history = messages ?? await db.chat.listMessages(userId, conversationId)
  if (!history.some(message => message.role !== 'ai')) return history.map(message => clientMessage(message, false))
  const rejected = await db.chat.startRejections(userId, conversationId)
  return history.flatMap(message => {
    const reply = rejected.get(message.id)
    const visible = clientMessage(message, false)
    return reply ? [visible, reply] : [visible]
  })
}

export async function clientEvent(_db: VoiceChatDb, _userId: string, event: ServerMessage): Promise<ServerMessage> {
  if (event.t !== 'claude.done' && event.t !== 'chat.message' && event.t !== 'chat.history') return event
  if (event.t === 'chat.message') return { ...event, message: clientMessage(event.message, false) }
  if (event.t === 'chat.history') return { ...event, messages: event.messages.map(message => clientMessage(message, false)) }
  return { ...event,
    ...(event.meta ? { meta: stripServiceData(event.meta) } : {}),
    ...(event.message ? { message: clientMessage(event.message, false) } : {})
  }
}
