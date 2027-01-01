import { describe, it, expect } from 'vitest'
import { CLIENT_MESSAGE_TYPES, REST, SERVER_MESSAGE_TYPES, type ClientMessage, type ServerMessage } from './protocol'
import type { TurnMeta } from './types'

it('registers heartbeat only as a server frame', () => {
  expect(SERVER_MESSAGE_TYPES).toContain('heartbeat')
  expect(CLIENT_MESSAGE_TYPES).not.toContain('heartbeat')
})

it('supports legacy sends and saved answers alongside full plan snapshots', () => {
  const send: ClientMessage = { t: 'claude.send', conversationId: 'c', segments: [] }
  const meta: TurnMeta = { turnId: 't' }
  expect(send.runPlan).toBeUndefined()
  expect(meta.planRun).toBeUndefined()
  const request: ClientMessage = { ...send, runPlan: { messageId: 'm', retry: ['a/b'], skip: ['c'] } }
  const event: ServerMessage = {
    t: 'claude.plan', conversationId: 'c', turnId: 't',
    run: { sourceMessageId: 'm', status: 'running', runs: 1, stages: [
      { id: 'a/b', parentId: 'a', title: 'Review', needs: [], status: 'running', attempt: 2 }
    ] }
  }
  expect(SERVER_MESSAGE_TYPES).toContain(event.t)
  const saved: TurnMeta = { ...meta, planRun: event.run }
  const restored: TurnMeta = JSON.parse(JSON.stringify(saved))
  expect(restored.planRun?.sourceMessageId).toBe(request.runPlan?.messageId)
  expect(restored.planRun?.changes).toBeUndefined()
  expect(restored.planRun?.stages[0].access).toBeUndefined()
  expect(restored.planRun?.stages[0].change).toBeUndefined()
})

describe('контракт протокола', () => {
  it('maps API token management and encodes session identifiers', () => {
    expect(REST.sessionApiTokens).toBe('/api/session/api-tokens')
    expect(REST.sessionApiToken('a/b?#')).toBe('/api/session/api-tokens/a%2Fb%3F%23')
  })
  it('keeps the legacy conversation URL and encodes history cursors', () => {
    expect(REST.conversation('c')).toBe('/api/conversations/c')
    expect(REST.conversation('c', { limit: 50, before: 'a&b?#' })).toBe('/api/conversations/c?limit=50&before=a%26b%3F%23')
    expect(REST.conversationThreadReset('a/b')).toBe('/api/conversations/a%2Fb/thread-reset')
    expect(REST.conversationThreadResetLegacy('a/b')).toBe('/api/conversations/a%2Fb/thread/reset')
    expect(REST.conversationThreadCost('a/b')).toBe('/api/conversations/a%2Fb/thread-cost')
  })
  // @testCase TC-CONTRACT-01
  // @testCase TC-REG-01
  it('списки типов сообщений уникальны и непусты', () => {
    expect(new Set(CLIENT_MESSAGE_TYPES).size).toBe(CLIENT_MESSAGE_TYPES.length)
    expect(new Set(SERVER_MESSAGE_TYPES).size).toBe(SERVER_MESSAGE_TYPES.length)
    expect(CLIENT_MESSAGE_TYPES.length).toBeGreaterThan(0)
    expect(SERVER_MESSAGE_TYPES.length).toBeGreaterThan(0)
  })

  it('покрывает прежние IPC-возможности (STT/Claude/TTS/аудио/скачивание)', () => {
    for (const t of ['audio.start', 'audio.stop', 'claude.send', 'tts.speak', 'stt.download'])
      expect(CLIENT_MESSAGE_TYPES).toContain(t)
    for (const t of ['stt.partial', 'stt.final', 'claude.token', 'claude.done', 'tts.audio'])
      expect(SERVER_MESSAGE_TYPES).toContain(t)
  })

  it('declares confirmation expiration separately from user results', () => {
    expect(SERVER_MESSAGE_TYPES).toContain('widget.action.expired')
  })

  it('содержит reader.changed для живого Reader', () => {
    expect(SERVER_MESSAGE_TYPES).toContain('reader.changed')
  })

  it('содержит claude.log (режим консоли)', () => {
    expect(SERVER_MESSAGE_TYPES).toContain('claude.log')
  })

  it('содержит адресное событие обновления preparation-run', () => {
    expect(SERVER_MESSAGE_TYPES).toContain('preparation.run.updated')
  })

  it('содержит cc.tail (Проводник Claude Code)', () => {
    expect(CLIENT_MESSAGE_TYPES).toContain('cc.tail.start')
    expect(CLIENT_MESSAGE_TYPES).toContain('cc.tail.stop')
    expect(SERVER_MESSAGE_TYPES).toContain('cc.tail')
    expect(REST.ccSessions('slug')).toContain('/api/cc/projects/slug/sessions')
    expect(REST.ccTranscript('s', 'id')).toContain('/sessions/id')
  })

  it('REST-пути строятся корректно', () => {
    expect(REST.conversations).toBe('/api/conversations')
    expect(REST.conversation('abc')).toBe('/api/conversations/abc')
    expect(REST.messages('x')).toBe('/api/conversations/x/messages')
    expect(REST.messageServiceData('a/b', 'm 1')).toBe('/api/conversations/a%2Fb/messages/m%201/service-data')
    expect(REST.ttsVoiceDownload('ru_RU-irina-medium')).toContain('ru_RU-irina-medium')
    expect(REST.chatContext).toBe('/api/chat/context')
    expect(REST.chatSettings).toBe('/api/chat/settings')
    expect(REST.conversationSettings('a/b')).toBe('/api/conversations/a%2Fb/settings')
  })

  // @testCase TC-CONTRACT-01
  it('declares additive chat handshake, settings invalidation and reconnect frames', () => {
    expect(CLIENT_MESSAGE_TYPES).toContain('chat.connect')
    expect(SERVER_MESSAGE_TYPES).toContain('chat.ready')
    expect(SERVER_MESSAGE_TYPES).toContain('chat.settings.updated')
  })
})

describe('сообщения, дописанные сервером в чат', () => {
  it('содержит chat.message (резюме CI-рана в связанном чате)', () => {
    expect(SERVER_MESSAGE_TYPES).toContain('chat.message')
  })
})

describe('ходы, переживающие reconnect', () => {
  it('содержит claude.active (снапшот активных ходов) и адресный claude.cancel', () => {
    expect(SERVER_MESSAGE_TYPES).toContain('claude.active')
    expect(CLIENT_MESSAGE_TYPES).toContain('claude.cancel')
  })
})

describe('телеметрия использования базы знаний', () => {
  it('содержит кадр kb.usage и REST-пути отчётов', () => {
    expect(SERVER_MESSAGE_TYPES).toContain('kb.usage')
    // Подписки нет: кадр рассылается по userId, как claude.usage.
    expect(CLIENT_MESSAGE_TYPES).not.toContain('kb.usage')
    expect(REST.conversationKbUsage('c1')).toBe('/api/conversations/c1/kb-usage')
    expect(REST.projectKbUsage('p 1')).toBe('/api/projects/p%201/kb-usage')
  })
})
