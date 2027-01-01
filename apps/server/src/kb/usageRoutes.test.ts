// REST-снапшоты телеметрии БЗ: по чату и по проекту. Изоляция здесь — не деталь:
// числа обращений показывают, что модель читала, поэтому чужой чат и чужой проект
// обязаны отвечать 404, а не пустым отчётом.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { REST, type KbUsageReport } from '@voicechat/shared'
import { buildServer } from '../server.js'
import { loadConfig } from '../config.js'
import { VoiceChatDb } from '../db/database.js'
import { signToken } from "@sislexa/identity/server/users/accounts"

const SECRET = 'test-secret'
let app: FastifyInstance
let db: VoiceChatDb
let adminTok: string
let bobTok: string

function get(token: string, url: string) {
  return app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } })
}

beforeEach(async () => {
  let id = 0
  let clock = 1_000
  db = new VoiceChatDb(':memory:', { newId: () => `id-${++id}`, now: () => (clock += 10) })
  await db.identity.createUser('bob', '', 'developer')
  app = await buildServer({
    config: loadConfig({ PORT: '0', VC_DATA_DIR: join(tmpdir(), `vc-kbusage-${Date.now()}`) }),
    db,
    sessionSecret: SECRET
  })
  adminTok = signToken({ name: 'admin', role: 'admin' }, SECRET)
  bobTok = signToken({ name: 'bob', role: 'developer' }, SECRET)
})
afterEach(async () => {
  await app.close()
  db.close()
})

describe('GET /api/conversations/:id/kb-usage', () => {
  it('отдаёт итоги, разделы, ленту и lastSeq своего чата', async () => {
    const conv = await db.chat.createConversation('admin', 'Чат')
    await db.kb.addKbUsage({
      userId: 'admin', conversationId: conv.id, source: 'auto', query: 'ходы', chars: 400, injected: true, confidence: 'high',
      sections: [{ documentId: 'llm', title: 'LLM', heading: 'Ходы', anchor: 'hody', sourcePath: 'docs/kb/llm.md', chars: 400 }]
    })
    await db.kb.addKbUsage({ userId: 'admin', conversationId: conv.id, source: 'tool_search', query: 'ws', chars: 120 })

    const res = await get(adminTok, REST.conversationKbUsage(conv.id))
    expect(res.statusCode).toBe(200)
    const report = res.json() as KbUsageReport
    expect(report.conversationId).toBe(conv.id)
    expect(report.kbContextMode).toBe('auto')
    expect(report.lastSeq).toBe(2)
    expect(report.totals).toMatchObject({ queries: 2, delivered: 2, toolQueries: 1, chars: 520, documents: 1 })
    expect(report.sections[0]).toMatchObject({ documentId: 'llm', anchor: 'hody', times: 1, autoTimes: 1 })
    expect(report.recent.map((q) => q.source)).toEqual(['tool_search', 'auto'])
    // Флаги конфигурации приходят вместе с отчётом: панель отличает «пусто» от «выключено».
    expect(typeof report.toolEnabled).toBe('boolean')
    expect(typeof report.available).toBe('boolean')
  })

  it('режим разговора виден в отчёте (панель показывает чип режима)', async () => {
    const conv = await db.chat.createConversation('admin', 'Чат')
    await db.chat.setConversationKbContextMode('admin', conv.id, 'manual')
    const report = (await get(adminTok, REST.conversationKbUsage(conv.id))).json() as KbUsageReport
    expect(report.kbContextMode).toBe('manual')
    expect(report.totals.queries).toBe(0)
  })

  it('чужой и несуществующий чат → 404', async () => {
    const conv = await db.chat.createConversation('admin', 'Чат')
    expect((await get(bobTok, REST.conversationKbUsage(conv.id))).statusCode).toBe(404)
    expect((await get(adminTok, REST.conversationKbUsage('нет-такого'))).statusCode).toBe(404)
  })

  it('без токена → 401 (маршрут не публичный)', async () => {
    const conv = await db.chat.createConversation('admin', 'Чат')
    const res = await app.inject({ method: 'GET', url: REST.conversationKbUsage(conv.id) })
    expect(res.statusCode).toBe(401)
  })

  it('успешно отмечает загруженную границу, не захватывая более новое событие', async () => {
    const conv = await db.chat.createConversation('admin', 'Чат')
    await db.kb.addKbUsage({ userId: 'admin', conversationId: conv.id, source: 'auto', query: 'q1', chars: 1 })
    const snapshot = (await get(adminTok, REST.conversationKbUsage(conv.id))).json() as KbUsageReport
    await db.kb.addKbUsage({ userId: 'admin', conversationId: conv.id, source: 'tool_search', query: 'q2', chars: 1 })

    const marked = await app.inject({
      method: 'POST',
      url: REST.conversationKbUsageViewed(conv.id),
      headers: { authorization: `Bearer ${adminTok}` },
      payload: { lastSeq: snapshot.lastSeq }
    })
    expect(marked.statusCode).toBe(200)
    expect(marked.json()).toEqual({ lastSeq: 1, unreadCount: 1 })
    expect((await get(adminTok, REST.conversationKbUsage(conv.id))).json()).toMatchObject({
      unreadCount: 1,
      totals: { queries: 2 }
    })
  })

  it('не позволяет отмечать чужой чат и валидирует границу', async () => {
    const conv = await db.chat.createConversation('admin', 'Чат')
    const foreign = await app.inject({
      method: 'POST', url: REST.conversationKbUsageViewed(conv.id),
      headers: { authorization: `Bearer ${bobTok}` }, payload: { lastSeq: 0 }
    })
    expect(foreign.statusCode).toBe(404)
    const bad = await app.inject({
      method: 'POST', url: REST.conversationKbUsageViewed(conv.id),
      headers: { authorization: `Bearer ${adminTok}` }, payload: { lastSeq: -1 }
    })
    expect(bad.statusCode).toBe(400)
  })

  it('отчёт о качестве отдаёт только администратору и читает обращения с найденными документами', async () => {
    const conv = await db.chat.createConversation('admin', 'Чат')
    await db.kb.addKbUsage({ userId: 'admin', conversationId: conv.id, turnId: 't', source: 'tool_search', query: 'лимиты', chars: 40, durationMs: 70,
      sections: [{ documentId: 'core:a', title: 'A', heading: 'h', anchor: '', sourcePath: 'a.md', relatedFiles: [], chars: 40, score: 1, matchTypes: ['lexical', 'semantic'], freshness: 'current' }] })
    await db.kb.addKbUsage({ userId: 'admin', conversationId: conv.id, turnId: 't', source: 'tool_search', query: 'пусто', status: 'empty', chars: 0 })
    expect(await db.kb.kbQualityRows(0)).toMatchObject([
      { query: 'лимиты', documents: ['core:a'], semantic: true, durationMs: 70 }, { query: 'пусто', documents: [], semantic: false, status: 'empty' }])
    expect(await db.kb.kbQualityRows(0, 1)).toMatchObject([{ query: 'пусто' }])
    expect((await get(bobTok, REST.adminKbQuality)).statusCode).toBe(403)
    expect((await get(adminTok, REST.adminKbQuality + '?days=7')).json()).toMatchObject({ truncated: false, totals: { searches: 0 } })
  })
})
