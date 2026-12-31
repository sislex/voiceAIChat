import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VoiceChatDb, hashAgentToken } from './database'
import { SCHEMA_SQL } from './schema'
import { DEFAULT_SETTINGS } from '@voicechat/shared'
import * as dbSeed from '../test/seed.js'
// Сырой драйвер SQLite и файловые базы: на Postgres (VC_TEST_DB_URL) этих тестов нет — там нет ни файла, ни драйвера.
const ON_POSTGRES = Boolean(process.env.VC_TEST_DB_URL)

/** Владелец данных по умолчанию в тестах. */
const U = 'admin'

function makeDb(): VoiceChatDb {
  let idCounter = 0
  let clock = 1_000
  return new VoiceChatDb(':memory:', {
    newId: () => `id-${++idCounter}`,
    now: () => (clock += 10)
  })
}

const OPENAI_PRICE_SOURCE = 'https://developers.openai.com/api/docs/pricing'
const OPENAI_PRICE_EFFECTIVE_AT = 1_788_825_600_000

it.skipIf(ON_POSTGRES)('upgrades the legacy Studio owner foreign key without losing revisions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-owner-'))
  const path = join(dir, 'legacy.sqlite')
  try {
    const raw = new Database(path)
    try {
      raw.exec(SCHEMA_SQL.replace(
        'owner TEXT NOT NULL,\n  author TEXT NOT NULL,',
        'owner TEXT NOT NULL REFERENCES users(name) ON DELETE CASCADE,\n  author TEXT NOT NULL,'
      ).replace('owner TEXT NOT NULL,\n  state TEXT NOT NULL,',
        'owner TEXT NOT NULL REFERENCES users(name) ON DELETE CASCADE,\n  state TEXT NOT NULL,'))
      raw.exec(`
        INSERT INTO users (name, password_hash, role, blocked, created_at) VALUES ('legacy', 'x', 'admin', 0, 1);
        INSERT INTO studio_skills VALUES ('skill', 1, 'private', '', 'legacy', 'candidate', '{"version":1}');
        INSERT INTO studio_knowledge VALUES ('entry', 1, 'personal', NULL, 'legacy', 'legacy', 1, '{}');
      `)
      expect(raw.pragma('foreign_key_list(studio_skills)')).toContainEqual(expect.objectContaining({ from: 'owner' }))
      expect(raw.pragma('foreign_key_list(studio_knowledge)')).toContainEqual(expect.objectContaining({ from: 'owner' }))
    } finally {
      raw.close()
    }
    const db = new VoiceChatDb(path)
    try {
      await db.ready
      expect(await db.kb.studioKnowledge('legacy', null)).toMatchObject([{ id: 'entry', version: 1 }])
    } finally {
      await db.close()
    }
    const upgraded = new Database(path)
    try {
      expect(upgraded.pragma('foreign_key_list(studio_skills)')).toEqual([])
      expect(upgraded.prepare('SELECT version FROM studio_skills').get()).toEqual({ version: 1 })
      upgraded.exec("DELETE FROM users WHERE name = 'legacy'")
      expect(upgraded.prepare('SELECT version FROM studio_skills').get()).toBeUndefined()
      expect(upgraded.pragma('foreign_key_list(studio_knowledge)')).toEqual([expect.objectContaining({ from: 'project_id' })])
    } finally {
      upgraded.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// @testCase TC-INT-1
describe('начальные тарифы OpenAI', () => {
  it.each([["gpt-6.3-astra",[8,0.4,10,40],[16,0.8,20,60]],["gpt-6.2-astra",[8,0.4,10,40],[16,0.8,20,60]],["gpt-6.2-sol",[2,0.1,2.5,10],[4,0.2,5,15]],["gpt-6.1-terra",[1,0.05,1.25,5],[2,0.1,2.5,7.5]]] as const)('seeds %s with exact short and long Standard rates', (model, short, long) => {
    const raw = new Database(':memory:')
    try {
      raw.exec(SCHEMA_SQL)
      const row = raw.prepare('SELECT * FROM model_prices WHERE provider = ? AND model = ?').get('codex', model) as Record<string, unknown>
      expect([row.input_per_million, row.cached_input_per_million, row.cache_write_per_million, row.output_per_million]).toEqual(short)
      expect(JSON.parse(row.tiers_json as string)).toEqual([{
        mode: 'standard', context: 'long', inputPerMillion: long[0], cachedInputPerMillion: long[1],
        cacheWritePerMillion: long[2], outputPerMillion: long[3]
      }])
      expect(row.source_url).toBe(OPENAI_PRICE_SOURCE)
      expect(row.effective_at).toBe(1797033600000)
    } finally { raw.close() }
  })

  it.skipIf(ON_POSTGRES).each(['untouched', 'base', 'tiers', 'timestamp'] as const)('upgrades old prices once and preserves %s overrides', async scenario => {
    const dir = mkdtempSync(join(tmpdir(), 'codex-prices-'))
    const path = join(dir, 'test.sqlite')
    let db: VoiceChatDb | undefined
    try {
      const raw = new Database(path)
      raw.exec(SCHEMA_SQL)
      raw.prepare("DELETE FROM model_prices WHERE model IN ('gpt-6.3-astra','gpt-6.2-astra','gpt-6.2-sol','gpt-6.1-terra')").run()
      const oldTiers = '[{"mode":"standard","context":"long","inputPerMillion":8,"cachedInputPerMillion":0.8,"cacheWritePerMillion":10,"outputPerMillion":30}]'
      raw.prepare(`UPDATE model_prices SET input_per_million = ?, cached_input_per_million = 0.4,
        cache_write_per_million = 5, output_per_million = 20, tiers_json = ?,
        effective_at = 1788825600000, updated_at = ? WHERE model = 'gpt-5.6-sol'`)
        .run(scenario === 'base' ? 123 : 4, scenario === 'tiers' ? '[]' : oldTiers,
          scenario === 'timestamp' ? 1788825600001 : 1788825600000)
      const previous = raw.prepare("SELECT * FROM model_prices WHERE model = 'gpt-5.6-sol'").get()
      raw.close()
      db = new VoiceChatDb(path)
      await db.ready
      await db.close()
      db = undefined
      const upgraded = new Database(path)
      const row = upgraded.prepare("SELECT * FROM model_prices WHERE model = 'gpt-5.6-sol'").get()
      if (scenario === 'untouched') expect(row).toMatchObject({
        input_per_million: 5, cached_input_per_million: 0.5, cache_write_per_million: 6.25, output_per_million: 30,
        tiers_json: '[{"mode":"standard","context":"long","inputPerMillion":10,"cachedInputPerMillion":1,"cacheWritePerMillion":12.5,"outputPerMillion":45}]',
        effective_at: 1797033600000, updated_at: 1797033600000
      })
      else expect(row).toEqual(previous)
      expect(upgraded.prepare("SELECT COUNT(*) AS n FROM model_prices WHERE model IN ('gpt-6.3-astra','gpt-6.2-astra','gpt-6.2-sol','gpt-6.1-terra')").get()).toEqual({ n: 4 })
      upgraded.prepare("UPDATE model_prices SET input_per_million = 321 WHERE model = 'gpt-5.6-sol'").run()
      upgraded.close()
      db = new VoiceChatDb(path)
      await db.ready
      await db.close()
      db = undefined
      const reopened = new Database(path)
      expect(reopened.prepare("SELECT input_per_million FROM model_prices WHERE model = 'gpt-5.6-sol'").get()).toEqual({ input_per_million: 321 })
      reopened.close()
    } finally {
      await db?.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('seeds new GPT-6 models without rounding or overwriting custom prices', () => {
    const raw = new Database(':memory:')
    try {
      raw.exec(SCHEMA_SQL)
      for (const [model, input, cached, write, output] of [
        ['gpt-6.1-sol', 2, 0.1, 2.5, 10], ['gpt-6-sol', 2, 0.2, 2.5, 10], ['gpt-6-luna', 0.1, 0.01, 0.125, 0.5]
      ]) {
        const row = raw.prepare('SELECT * FROM model_prices WHERE model = ?').get(model) as { input_per_million: number; cached_input_per_million: number; cache_write_per_million: number; output_per_million: number; tiers_json: string }
        expect([row.input_per_million, row.cached_input_per_million, row.cache_write_per_million, row.output_per_million]).toEqual([input, cached, write, output])
        expect(JSON.parse(row.tiers_json)).toHaveLength(7)
      }
      raw.prepare("UPDATE model_prices SET input_per_million = 7 WHERE model = 'gpt-6-luna'").run()
      raw.exec(SCHEMA_SQL)
      expect(raw.prepare("SELECT input_per_million FROM model_prices WHERE model = 'gpt-6-luna'").get()).toEqual({ input_per_million: 7 })
    } finally { raw.close() }
  })

  it('создаёт в новой базе точные Standard short-context тарифы официального источника', () => {
    const raw = new Database(':memory:')
    try {
      raw.exec(SCHEMA_SQL)
      const rows = raw.prepare(`
        SELECT provider, model, input_per_million AS input, cached_input_per_million AS cached,
          cache_write_per_million AS cacheWrite, output_per_million AS output,
          source_url AS sourceUrl, effective_at AS effectiveAt
        FROM model_prices
        WHERE provider = 'codex' AND model IN ('gpt-6-astra','gpt-5.6-sol','gpt-5.6-terra','gpt-5.6-luna')
        ORDER BY CASE model WHEN 'gpt-6-astra' THEN 1 WHEN 'gpt-5.6-sol' THEN 2 WHEN 'gpt-5.6-terra' THEN 3 ELSE 4 END
      `).all()
      expect(rows).toEqual([
        { provider: 'codex', model: 'gpt-6-astra', input: 10, cached: 1, cacheWrite: 12.5, output: 50, sourceUrl: OPENAI_PRICE_SOURCE, effectiveAt: OPENAI_PRICE_EFFECTIVE_AT },
        { provider: 'codex', model: 'gpt-5.6-sol', input: 5, cached: 0.5, cacheWrite: 6.25, output: 30, sourceUrl: OPENAI_PRICE_SOURCE, effectiveAt: 1797033600000 },
        { provider: 'codex', model: 'gpt-5.6-terra', input: 2, cached: 0.2, cacheWrite: 2.5, output: 12, sourceUrl: OPENAI_PRICE_SOURCE, effectiveAt: OPENAI_PRICE_EFFECTIVE_AT },
        { provider: 'codex', model: 'gpt-5.6-luna', input: 0.2, cached: 0.02, cacheWrite: 0.25, output: 1.2, sourceUrl: OPENAI_PRICE_SOURCE, effectiveAt: OPENAI_PRICE_EFFECTIVE_AT }
      ])
    } finally {
      raw.close()
    }
  })
})

// @testCase TC-INT-2
describe('идемпотентность начальных тарифов', () => {
  it('не перезаписывает ручную цену и добавляет отсутствующую seed-строку', () => {
    const raw = new Database(':memory:')
    try {
      raw.exec(SCHEMA_SQL)
      raw.prepare("UPDATE model_prices SET input_per_million = 123 WHERE provider = 'codex' AND model = 'gpt-5.6-sol'").run()
      raw.prepare("DELETE FROM model_prices WHERE provider = 'codex' AND model = 'gpt-6-astra'").run()
      raw.exec(SCHEMA_SQL)
      expect(raw.prepare("SELECT input_per_million FROM model_prices WHERE provider = 'codex' AND model = 'gpt-5.6-sol'").get()).toEqual({ input_per_million: 123 })
      expect(raw.prepare("SELECT input_per_million FROM model_prices WHERE provider = 'codex' AND model = 'gpt-6-astra'").get()).toEqual({ input_per_million: 10 })
    } finally {
      raw.close()
    }
  })
})

describe('conversations: окно недели и курсорная догрузка', () => {
  /** База с управляемыми часами: метка беседы — момент её создания. */
  function withClock(): { db: VoiceChatDb; at: (mark: number, title: string) => Promise<string> } {
    let clock = 0
    const d = new VoiceChatDb(':memory:', { now: () => clock })
    d.identity.createUser('alice', '', 'developer')
    return { db: d, at: async (mark, title) => { clock = mark; return (await d.chat.createConversation('alice', title)).id } }
  }

  it('since отдаёт только свежие, before+limit — следующую порцию старых', async () => {
    const { db: d, at } = withClock()
    const week = 1_700_000_000_000
    // Последовательно: часы переставляются перед каждым созданием, параллельные вызовы прочитали бы одно время.
    const ids: string[] = []
    for (const [mark, title] of [[week + 3, 'Свежая 1'], [week + 2, 'Свежая 2'], [week + 1, 'Свежая 3'], [week - 1, 'Старая 1'], [week - 2, 'Старая 2'], [week - 3, 'Старая 3']] as Array<[number, string]>) ids.push(await at(mark, title))

    const fresh = await d.chat.listConversations('alice', { scope: 'chat', since: week })
    expect(fresh.map((c) => c.id)).toEqual(ids.slice(0, 3))

    const oldest = fresh[fresh.length - 1]!
    const page = await d.chat.listConversations('alice', { scope: 'chat', before: { updatedAt: oldest.updatedAt, id: oldest.id }, limit: 2 })
    expect(page.map((c) => c.id)).toEqual(ids.slice(3, 5))

    const last = page[page.length - 1]!
    const tail = await d.chat.listConversations('alice', { scope: 'chat', before: { updatedAt: last.updatedAt, id: last.id }, limit: 2 })
    // Порция короче лимита — дальше ничего нет.
    expect(tail.map((c) => c.id)).toEqual(ids.slice(5))
    await d.close()
  })

  it('курсор различает беседы, обновлённые в одну миллисекунду', async () => {
    const { db: d, at } = withClock()
    const same = 1_700_000_000_000
    const ids = await Promise.all([at(same, 'Первая'), at(same, 'Вторая'), at(same, 'Третья')])
    const first = await d.chat.listConversations('alice', { scope: 'chat', limit: 1 })
    expect(first).toHaveLength(1)
    const next = await d.chat.listConversations('alice', { scope: 'chat', before: { updatedAt: first[0]!.updatedAt, id: first[0]!.id }, limit: 5 })
    // Ни одна беседа не потерялась и не пришла дважды.
    expect([...first, ...next].map((c) => c.id).sort()).toEqual([...ids].sort())
    await d.close()
  })
})

describe('VoiceChatDb — разговоры', () => {
  let db: VoiceChatDb
  beforeEach(() => {
    db = makeDb()
  })
  afterEach(() => db.close())

  it('создаёт и читает разговор', async () => {
    const c = await db.chat.createConversation(U, 'Поездка в Лиссабон')
    expect(c.id).toBe('id-1')
    expect(c.title).toBe('Поездка в Лиссабон')
    expect(c.messageCount).toBe(0)
    expect(c.claudeSessionId).toBeNull()

    const fetched = await db.chat.getConversation(U, c.id)
    expect(fetched).not.toBeNull()
    expect(fetched?.title).toBe('Поездка в Лиссабон')
  })

  it('stores a rolling summary and exposes only messages after its boundary', async () => {
    const c = await db.chat.createConversation(U, 'History')
    const first = await db.chat.addMessage(U, c.id, 'u1', 'first', '')
    const second = await db.chat.addMessage(U, c.id, 'ai', 'second', '')
    await db.chat.setConversationSummary(U, c.id, { text: 'Old summary', coversUntilMessageId: first.id, updatedAt: 99 })
    expect((await db.chat.getConversation(U, c.id))?.summary).toEqual({ text: 'Old summary', coversUntilMessageId: first.id, updatedAt: 99 })
    expect((await db.chat.summaryMessages(U, c.id))?.messages.map(message => message.id)).toEqual([second.id])
  })

  // @testCase TC-REG-01
  it('uses compatible reasoning defaults for legacy and persists explicit conversation overrides', async () => {
    const conversation = await db.chat.createConversation(U, 'Legacy')
    expect(await db.chat.getConversation(U, conversation.id)).toMatchObject({ reasoningEffort: 'medium', deepThinking: false })

    await db.chat.setConversationExecTarget(U, conversation.id, undefined, undefined, undefined, 'codex', 'gpt-6.1-sol', undefined, undefined, 'high', true)
    expect(await db.chat.getConversation(U, conversation.id)).toMatchObject({
      llmProvider: 'codex', llmModel: 'gpt-6.1-sol', reasoningEffort: 'high', deepThinking: true
    })
  })

  it('список отсортирован по updated_at убыванию', async () => {
    const a = await db.chat.createConversation(U, 'A')
    const b = await db.chat.createConversation(U, 'B')
    // Обновляем A позже → он должен всплыть наверх.
    await db.chat.addMessage(U, a.id, 'u1', 'привет', '10:00')
    const list = await db.chat.listConversations(U)
    expect(list.map((c) => c.id)).toEqual([a.id, b.id])
  })

  it('цель выполнения хранится независимо для каждого разговора', async () => {
    const first = await db.chat.createConversation(U, 'Первый')
    const second = await db.chat.createConversation(U, 'Второй')

    await db.chat.setConversationExecTarget(U, first.id, 'machine-1')

    expect((await db.chat.getConversation(U, first.id))?.execTarget).toBe('machine-1')
    expect((await db.chat.getConversation(U, second.id))?.execTarget).toBeNull()
  })

  it('сохраняет директорию и выбранные навыки разговора', async () => {
    const conversation = await db.chat.createConversation(U, 'Проект')
    await db.chat.setConversationExecTarget(U, conversation.id, 'machine-1', '/repo/app', ['build', 'test'])

    expect(await db.chat.getConversation(U, conversation.id)).toMatchObject({
      execTarget: 'machine-1',
      workdir: '/repo/app',
      skillNames: ['build', 'test']
    })
  })

  it('сохраняет движок и модель разговора; неизвестный движок читается как null', async () => {
    const conversation = await db.chat.createConversation(U, 'Проект')
    await db.chat.setConversationExecTarget(U, conversation.id, null, undefined, undefined, 'codex', 'gpt-5-codex')
    expect(await db.chat.getConversation(U, conversation.id)).toMatchObject({ llmProvider: 'codex', llmModel: 'gpt-5-codex' })

    await db.chat.setConversationExecTarget(U, conversation.id, null, undefined, undefined, null, null)
    expect(await db.chat.getConversation(U, conversation.id)).toMatchObject({ llmProvider: null, llmModel: null })

    // Прямо в БД оказался мусор (например, откат версии) — маппинг терпит.
    await db.chat.setConversationExecTarget(U, conversation.id, null, undefined, undefined, 'gemini' as never, 'x')
    expect((await db.chat.getConversation(U, conversation.id))?.llmProvider).toBeNull()
  })

  // @testCase TC-API-1
  it('round-trip расширенного тарифа сохраняет режимы, контекст, null и источник', async () => {
    const input = {
      provider: 'codex', model: 'gpt-6-astra', inputPerMillion: 10,
      cachedInputPerMillion: 1, cacheWritePerMillion: 12.5, outputPerMillion: 50,
      sourceUrl: 'https://developers.openai.com/api/docs/pricing', effectiveAt: 1785801600000,
      tiers: [
        { mode: 'standard' as const, context: 'long' as const, inputPerMillion: 20, cachedInputPerMillion: 2, cacheWritePerMillion: 25, outputPerMillion: 75 },
        { mode: 'flex' as const, context: 'short' as const, inputPerMillion: null, cachedInputPerMillion: null, cacheWritePerMillion: null, outputPerMillion: null }
      ]
    }
    expect(await db.llm.upsertModelPrice(input)).toMatchObject(input)
    expect((await db.llm.listModelPrices()).find((row) => row.model === input.model)).toMatchObject(input)
  })

  it('агрегирует стоимость AI-ходов по фактическим provider/model и отмечает неполную сумму', async () => {
    const conversation = await db.chat.createConversation(U, 'Стоимость')
    expect(conversation).toMatchObject({ costUsd: null, costStatus: 'unknown' })
    await db.llm.upsertModelPrice({
      provider: 'claude', model: 'claude-opus', inputPerMillion: 10,
      cachedInputPerMillion: 1, cacheWritePerMillion: 20, outputPerMillion: 50,
      sourceUrl: 'test', effectiveAt: 1
    })
    await db.chat.addMessage(U, conversation.id, 'ai', 'Ответ', '10:00', 'claude', {
      model: 'claude-opus', inputTokens: 1_000, cacheReadTokens: 200,
      cacheCreationTokens: 100, outputTokens: 100
    })
    // 1000 input × $10 + 200 cached × $1 + 100 written × $20 + 100 output × $50:
    // meta.inputTokens is already the input without the cached part.
    expect(await db.chat.getConversation(U, conversation.id)).toMatchObject({ costUsd: 0.0172, costStatus: 'known' })

    // Старый ответ без usage делает итог неполным; известную часть не показываем как полную.
    await db.chat.addMessage(U, conversation.id, 'ai', 'Старый ответ', '10:01', 'claude')
    const subtotal = { costUsd: 0.0172, costStatus: 'partial' }
    expect((await db.chat.listConversations(U))[0]).toMatchObject(subtotal)
    expect(await db.chat.getConversation(U, conversation.id)).toMatchObject(subtotal)
    expect((await db.chat.listConversations(U))[0]).toMatchObject(subtotal)
  })

  it('кэш стоимости переживает повторный показ списка и протухает от правки сообщений', async ({ onTestFinished }) => {
    // Both price writes must invalidate cached totals even within one millisecond.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2030, 0, 1))
    onTestFinished(() => { clock.mockRestore() })
    const conversation = await db.chat.createConversation(U, 'Кэш стоимости')
    await db.llm.upsertModelPrice({
      provider: 'claude', model: 'cache-model', inputPerMillion: 10,
      cachedInputPerMillion: 0, cacheWritePerMillion: 0, outputPerMillion: 0,
      sourceUrl: 'test', effectiveAt: 1
    })
    const message = await db.chat.addMessage(U, conversation.id, 'ai', 'Ответ', '10:00', 'claude', { model: 'cache-model', inputTokens: 1_000, outputTokens: 0 })
    expect((await db.chat.listConversations(U))[0]).toMatchObject({ costUsd: 0.01, costStatus: 'known' })
    // Повтор идёт уже по кэшу — результат обязан совпасть до копейки.
    expect((await db.chat.listConversations(U))[0]).toMatchObject({ costUsd: 0.01, costStatus: 'known' })

    // Правка метаданных хода не меняет число сообщений: кэш обязан протухнуть
    // от самой записи, иначе список показывал бы старую цену.
    await db.chat.updateMessageMeta(U, conversation.id, message.id, { model: 'cache-model', inputTokens: 2_000, outputTokens: 0 })
    expect((await db.chat.listConversations(U))[0]).toMatchObject({ costUsd: 0.02, costStatus: 'known' })

    // Новая цена модели обесценивает посчитанное: смену ловит отметка прайса.
    await db.llm.upsertModelPrice({
      provider: 'claude', model: 'cache-model', inputPerMillion: 20,
      cachedInputPerMillion: 0, cacheWritePerMillion: 0, outputPerMillion: 0,
      sourceUrl: 'test', effectiveAt: 2
    })
    expect((await db.chat.listConversations(U))[0]).toMatchObject({ costUsd: 0.04, costStatus: 'known' })

    // Удаление хода тоже сбрасывает кэш.
    await db.chat.deleteMessage(U, conversation.id, message.id)
    expect((await db.chat.listConversations(U))[0]).toMatchObject({ costUsd: null, costStatus: 'unknown' })
  })

  it('использует модель разговора только как fallback модели, сохраняя фактический provider хода', async () => {
    const conversation = await db.chat.createConversation(U, 'Модели')
    await db.chat.setConversationExecTarget(U, conversation.id, null, undefined, undefined, 'claude', 'same-model')
    for (const provider of ['claude', 'codex'] as const) await db.llm.upsertModelPrice({
      provider, model: 'same-model', inputPerMillion: provider === 'claude' ? 1 : 2,
      cachedInputPerMillion: 0, cacheWritePerMillion: 0, outputPerMillion: 0,
      sourceUrl: 'test', effectiveAt: 1
    })
    await db.chat.addMessage(U, conversation.id, 'ai', 'Claude', '10:00', 'claude', { inputTokens: 1_000, outputTokens: 0 })
    await db.chat.addMessage(U, conversation.id, 'ai', 'Codex', '10:01', 'codex', { model: 'same-model', inputTokens: 1_000, outputTokens: 0 })
    expect(await db.chat.getConversation(U, conversation.id)).toMatchObject({ costUsd: 0.003, costStatus: 'known' })
  })

  it('migrateCodexThreadUsage: legacy cumulative Codex totals become per-reply spend, once', async () => {
    const conversation = await db.chat.createConversation(U, 'Codex thread')
    await db.llm.upsertModelPrice({
      provider: 'codex', model: 'gpt-x', inputPerMillion: 10,
      cachedInputPerMillion: 1, cacheWritePerMillion: 0, outputPerMillion: 50,
      sourceUrl: 'test', effectiveAt: 1
    })
    // Three replies of one thread, stored the old way: `turn.completed` totals
    // of the whole thread as if they were the spend of each reply.
    const first = await db.chat.addMessage(U, conversation.id, 'ai', '1', '10:00', 'codex', { model: 'gpt-x', inputTokens: 1_000, cacheReadTokens: 800, outputTokens: 10 })
    await db.chat.addMessage(U, conversation.id, 'ai', 'interrupted', '10:01', 'codex', { model: 'gpt-x', interrupted: true })
    const second = await db.chat.addMessage(U, conversation.id, 'ai', '2', '10:02', 'codex', { model: 'gpt-x', inputTokens: 2_500, cacheReadTokens: 2_000, outputTokens: 30 })
    // A shrinking counter: Codex started a fresh thread for this reply.
    const fresh = await db.chat.addMessage(U, conversation.id, 'ai', '3', '10:03', 'codex', { model: 'gpt-x', inputTokens: 600, cacheReadTokens: 100, outputTokens: 5 })
    // Claude replies are not touched.
    const claude = await db.chat.addMessage(U, conversation.id, 'ai', 'c', '10:04', 'claude', { model: 'claude-opus', inputTokens: 5, cacheReadTokens: 50, outputTokens: 1 })

    expect(await db.chat.migrateCodexThreadUsage()).toBe(3)
    const byId = new Map((await db.chat.listMessages(U, conversation.id)).map((m) => [m.id, m.meta]))
    expect(byId.get(first.id)).toMatchObject({
      inputTokens: 200, cacheReadTokens: 800, outputTokens: 10, cacheCreationTokens: 0,
      codexThreadUsage: { inputTokens: 1_000, cacheReadTokens: 800, outputTokens: 10, cacheCreationTokens: 0 }
    })
    expect(byId.get(second.id)).toMatchObject({
      inputTokens: 300, cacheReadTokens: 1_200, outputTokens: 20,
      codexThreadUsage: { inputTokens: 2_500, cacheReadTokens: 2_000, outputTokens: 30 }
    })
    expect(byId.get(fresh.id)).toMatchObject({ inputTokens: 500, cacheReadTokens: 100, outputTokens: 5 })
    expect(byId.get(claude.id)).toEqual({ model: 'claude-opus', inputTokens: 5, cacheReadTokens: 50, outputTokens: 1 })
    expect(byId.get(claude.id)).not.toHaveProperty('codexThreadUsage')

    // Idempotent: a second pass finds nothing to rewrite and changes no numbers.
    expect(await db.chat.migrateCodexThreadUsage()).toBe(0)
    expect((await db.chat.listMessages(U, conversation.id)).find((m) => m.id === second.id)?.meta).toMatchObject({ inputTokens: 300 })

    // The baseline for the next turn is the latest priced reply of the thread.
    expect(await db.chat.lastCodexThreadUsage(conversation.id)).toEqual({ inputTokens: 600, cacheReadTokens: 100, outputTokens: 5, cacheCreationTokens: 0 })
    expect(await db.chat.lastCodexThreadUsage('missing')).toBeNull()

    // The estimate sums the per-reply spend, not the thread totals:
    // (200+300+500) × $10 + (800+1200+100) × $1 + (10+20+5) × $50 = $0.01385.
    // The interrupted reply has no usage, so the conversation total stays partial.
    expect((await db.chat.listConversations(U))[0]).toMatchObject({ costStatus: 'partial' })
    const report = await db.chat.usageReport(U, 'day', undefined, undefined, conversation.id)
    expect(report.totals.costFromPrices).toBeCloseTo(0.01385, 6)
  })

  it.skipIf(ON_POSTGRES)('восстанавливает агрегат после открытия БД и изолирует повреждённый meta', async () => {
    await db.close()
    const dir = mkdtempSync(join(tmpdir(), 'vc-conversation-cost-'))
    const file = join(dir, 'voicechat.db')
    try {
      db = new VoiceChatDb(file)
      await db.ready
      const valid = await db.chat.createConversation(U, 'Валидный')
      const broken = await db.chat.createConversation(U, 'Повреждённый')
      const legacy = await db.chat.createConversation(U, 'Legacy subtotal')
      await db.llm.upsertModelPrice({
        provider: 'claude', model: 'priced', inputPerMillion: 1,
        cachedInputPerMillion: 2, cacheWritePerMillion: 3, outputPerMillion: 4,
        sourceUrl: 'test', effectiveAt: 1
      })
      await db.chat.addMessage(U, valid.id, 'ai', 'Сохранённый', '10:00', 'claude', {
        model: 'priced', inputTokens: 1_000, outputTokens: 500
      })
      await db.chat.addMessage(U, legacy.id, 'ai', 'Priced', '10:00', 'claude', {
        model: 'priced', inputTokens: 1_000, outputTokens: 500
      })
      await db.chat.addMessage(U, legacy.id, 'ai', 'No usage', '10:01', 'claude')
      expect(await db.chat.getConversation(U, legacy.id)).toMatchObject({ costStatus: 'partial', costUsd: 0.003 })
      await db.chat.addMessage(U, broken.id, 'ai', 'Сломанный', '10:01', 'claude', {
        model: 'priced', inputTokens: 1, outputTokens: 1
      })
      expect(await db.chat.getConversation(U, valid.id)).toMatchObject({ costUsd: 0.003, costStatus: 'known' })
      await db.close()
      const raw = new Database(file)
      raw.prepare('UPDATE conversations SET cost_usd = NULL, cost_dirty = 0 WHERE id = ?').run(legacy.id)
      raw.prepare(`UPDATE messages SET meta = '{' WHERE conversation_id = ?`).run(broken.id)
      await raw.close()
      db = new VoiceChatDb(file)

      await db.ready
      const restored = new Map((await db.chat.listConversations(U)).map((conversation) => [conversation.id, conversation]))
      expect(restored.get(legacy.id)).toMatchObject({ costUsd: 0.003, costStatus: 'partial' })
      expect(restored.get(valid.id)).toMatchObject({ costUsd: 0.003, costStatus: 'known' })
      expect(restored.get(broken.id)).toMatchObject({ costUsd: null, costStatus: 'unknown' })
      expect((await db.chat.searchConversations(U, 'Валидный'))[0]).toMatchObject({ costUsd: 0.003, costStatus: 'known' })
    } finally {
      await db.close()
      rmSync(dir, { recursive: true, force: true })
      db = makeDb()
    }
  })

  it('сохраняет режим прав разговора; мусор в колонке читается как null', async () => {
    const conversation = await db.chat.createConversation(U, 'Проект')
    expect(conversation.permissionMode).toBeNull()

    await db.chat.setConversationExecTarget(U, conversation.id, null, undefined, undefined, undefined, undefined, 'plan')
    expect((await db.chat.getConversation(U, conversation.id))?.permissionMode).toBe('plan')

    // null — вернуться к «из общих настроек».
    await db.chat.setConversationExecTarget(U, conversation.id, null, undefined, undefined, undefined, undefined, null)
    expect((await db.chat.getConversation(U, conversation.id))?.permissionMode).toBeNull()

    // Прямо в БД оказался мусор (например, откат версии) — маппинг терпит.
    await db.chat.setConversationExecTarget(U, conversation.id, null, undefined, undefined, undefined, undefined, 'yolo' as never)
    expect((await db.chat.getConversation(U, conversation.id))?.permissionMode).toBeNull()
  })

  it('список показывает цель последнего сообщения отдельно от текущей цели чата', async () => {
    const c = await db.chat.createConversation(U, 'История')
    await db.chat.setConversationExecTarget(U, c.id, 'machine-next')
    await db.chat.addMessage(U, c.id, 'u1', 'вопрос', '10:00', undefined, undefined, 'machine-last')

    expect((await db.chat.listConversations(U))[0]).toMatchObject({
      execTarget: 'machine-next',
      workdir: null,
      skillNames: [],
      lastExecTarget: 'machine-last'
    })
  })

  it('переименование меняет заголовок', async () => {
    const c = await db.chat.createConversation(U, 'Старое')
    await db.chat.renameConversation(U, c.id, 'Новое')
    expect((await db.chat.getConversation(U, c.id))?.title).toBe('Новое')
  })

  it('getConversation возвращает null для несуществующего', async () => {
    expect(await db.chat.getConversation(U, 'нет-такого')).toBeNull()
  })

  it('атомарно создаёт черновик с первой репликой и идемпотентно повторяет его', async () => {
    const args = { role: 'u1' as const, text: 'Первая реплика', time: '10:00' }
    const first = await db.chat.createConversationDraft(U, 'request-1', 'Первая реплика', null, args)
    const replay = await db.chat.createConversationDraft(U, 'request-1', 'Другое название', null, args)

    expect(replay.conversation.id).toBe(first.conversation.id)
    expect(await db.chat.listConversations(U)).toHaveLength(1)
    expect(first.conversation.title).toBe('Первая реплика')
    expect(first.messages).toHaveLength(1)
    expect(first.messages[0].text).toBe('Первая реплика')
  })

  it('атомарно создаёт Make handoff и не дублирует его при повторе', async () => {
    const project = await db.projects.createProject(U, { name: 'Витрина' })
    const args = { role: 'u1' as const, text: 'Собери лендинг', time: '10:00' }
    const first = await db.chat.createConversationDraft(U, 'make-handoff-1', 'Лендинг', project.id, args, undefined, 'make')
    const replay = await db.chat.createConversationDraft(U, 'make-handoff-1', 'Дубликат', project.id, args, undefined, 'make')

    expect(first.created).toBe(true)
    expect(replay.created).toBe(false)
    expect(replay.conversation.id).toBe(first.conversation.id)
    expect(first.conversation).toMatchObject({ assistantKind: 'make', scope: 'make', projectId: project.id, messageCount: 1 })
    expect(await db.chat.listConversations(U, { scope: 'make' })).toHaveLength(1)
  })

  it('поиск находит по названию и по тексту сообщения (регистронезависимо)', async () => {
    const a = await db.chat.createConversation(U, 'Поездка в Лиссабон')
    const b = await db.chat.createConversation(U, 'Рецепты')
    await db.chat.addMessage(U, b.id, 'u1', 'Как приготовить ПАЭЛью?', '10:00')
    const c = await db.chat.createConversation(U, 'Погода')

    // по названию (другой регистр)
    expect((await db.chat.searchConversations(U, 'лиссабон')).map((x) => x.id)).toEqual([a.id])
    // по тексту сообщения (другой регистр)
    expect((await db.chat.searchConversations(U, 'паэлью')).map((x) => x.id)).toEqual([b.id])
    // пустой запрос → все
    expect((await db.chat.searchConversations(U, '  ')).map((x) => x.id).sort()).toEqual([a.id, b.id, c.id].sort())
    // ничего не найдено
    expect(await db.chat.searchConversations(U, 'зззз')).toEqual([])
  })
})

describe.skipIf(ON_POSTGRES)('conversations: summary storage migration', () => {
  it('adds rolling-summary columns to an existing conversations table', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vc-summary-migration-'))
    const path = join(dir, 'old.sqlite')
    const raw = new Database(path)
    raw.exec(SCHEMA_SQL)
    raw.exec(`ALTER TABLE conversations DROP COLUMN summary_text;
      ALTER TABLE conversations DROP COLUMN summary_covers_message_id;
      ALTER TABLE conversations DROP COLUMN summary_updated_at;`)
    raw.close()
    const migrated = new VoiceChatDb(path)
    await migrated.ready
    const columns = ((migrated as unknown as { db: Database.Database }).db.prepare('PRAGMA table_info(conversations)').all() as Array<{ name: string }>).map(row => row.name)
    expect(columns).toEqual(expect.arrayContaining(['summary_text', 'summary_covers_message_id', 'summary_updated_at']))
    await migrated.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('VoiceChatDb — изоляция по пользователю', () => {
  let db: VoiceChatDb
  beforeEach(() => {
    db = makeDb()
  })
  afterEach(() => db.close())

  it('разговоры и сообщения одного пользователя не видны другому', async () => {
    const a = await db.chat.createConversation('admin', 'A-разговор')
    await db.chat.addMessage('admin', a.id, 'u1', 'секрет админа', '10:00')
    const u = await db.chat.createConversation('user', 'U-разговор')

    // Списки не пересекаются.
    expect((await db.chat.listConversations('admin')).map((c) => c.id)).toEqual([a.id])
    expect((await db.chat.listConversations('user')).map((c) => c.id)).toEqual([u.id])
    // Чужой разговор не читается по id.
    expect(await db.chat.getConversation('user', a.id)).toBeNull()
    expect(await db.chat.listMessages('user', a.id)).toEqual([])
    // Поиск не находит чужого.
    expect(await db.chat.searchConversations('user', 'секрет')).toEqual([])
  })

  it('нельзя добавить сообщение в чужой разговор', async () => {
    const a = await db.chat.createConversation('admin', 'A')
    await expect(async () => await db.chat.addMessage('user', a.id, 'u1', 'вторжение', '10:00')).rejects.toThrow()
  })

  it('настройки раздельны у пользователей', async () => {
    await db.settings.saveSettings('admin', { ...DEFAULT_SETTINGS, model: 'opus[1m]' })
    await db.settings.saveSettings('user', { ...DEFAULT_SETTINGS, model: 'sonnet' })
    expect((await db.settings.getSettings('admin')).model).toBe('opus[1m]')
    expect((await db.settings.getSettings('user')).model).toBe('sonnet')
  })

  it('машины-агенты раздельны у пользователей', async () => {
    const a = await db.machines.createAgent('admin', 'AdminBox')
    await db.machines.createAgent('user', 'UserBox')
    expect((await db.machines.listAgents('admin')).map((x) => x.name)).toEqual(['AdminBox'])
    expect((await db.machines.listAgents('user')).map((x) => x.name)).toEqual(['UserBox'])
    // Чужого агента нельзя удалить.
    await db.machines.deleteAgent('user', a.id)
    expect((await db.machines.listAgents('admin')).map((x) => x.name)).toEqual(['AdminBox'])
  })
})

describe('VoiceChatDb — сообщения', () => {
  let db: VoiceChatDb
  beforeEach(() => {
    db = makeDb()
  })
  afterEach(() => db.close())

  it('добавляет сообщения и считает их в messageCount', async () => {
    const c = await db.chat.createConversation(U, 'Чат')
    await db.chat.addMessage(U, c.id, 'u1', 'Привет', '14:02')
    await db.chat.addMessage(U, c.id, 'ai', 'Здравствуйте!', '14:02')

    const msgs = await db.chat.listMessages(U, c.id)
    expect(msgs).toHaveLength(2)
    expect(msgs[0].text).toBe('Привет')
    expect(msgs[0].role).toBe('u1')
    expect(msgs[1].role).toBe('ai')

    expect((await db.chat.getConversation(U, c.id))?.messageCount).toBe(2)
  })

  it('сохраняет и читает meta ответа (токены/детали запроса)', async () => {
    const c = await db.chat.createConversation(U, 'Чат')
    const meta = {
      durationMs: 4200,
      inputTokens: 1500,
      outputTokens: 300,
      model: 'sonnet',
      request: {
        provider: 'claude' as const,
        model: 'sonnet',
        prompt: 'привет',
        promptChars: 6,
        resumed: false,
        tools: ['Bash', 'Read']
      }
    }
    await db.chat.addMessage(U, c.id, 'ai', 'ответ', '14:02', 'claude', meta)
    const [m] = await db.chat.listMessages(U, c.id)
    const { request, ...light } = meta
    expect(m.meta).toMatchObject(light)
    expect(m.meta?.request).toBeUndefined()
    expect((await db.chat.messageServiceData(U, c.id, m.id))?.request).toEqual(request)
    expect(m.engine).toBe('claude')
  })

  it('без meta сообщение не содержит поля meta', async () => {
    const c = await db.chat.createConversation(U, 'Чат')
    await db.chat.addMessage(U, c.id, 'u1', 'вопрос', '14:00')
    expect((await db.chat.listMessages(U, c.id))[0].meta).toBeUndefined()
  })

  it('сообщения возвращаются в хронологическом порядке', async () => {
    const c = await db.chat.createConversation(U, 'Чат')
    await db.chat.addMessage(U, c.id, 'u1', 'первое', '14:00')
    await db.chat.addMessage(U, c.id, 'u2', 'второе', '14:01')
    await db.chat.addMessage(U, c.id, 'ai', 'третье', '14:02')
    expect((await db.chat.listMessages(U, c.id)).map((m) => m.text)).toEqual(['первое', 'второе', 'третье'])
  })

  it('добавление сообщения обновляет updated_at разговора', async () => {
    const c = await db.chat.createConversation(U, 'Чат')
    const before = (await db.chat.getConversation(U, c.id))!.updatedAt
    await db.chat.addMessage(U, c.id, 'u1', 'x', '14:00')
    const after = (await db.chat.getConversation(U, c.id))!.updatedAt
    expect(after).toBeGreaterThan(before)
  })

  it('запекает движок в сообщение (engine) и читает обратно; без движка — поле отсутствует', async () => {
    const c = await db.chat.createConversation(U, 'Чат')
    await db.chat.addMessage(U, c.id, 'u1', 'вопрос', '14:00')
    await db.chat.addMessage(U, c.id, 'ai', 'ответ codex', '14:01', 'codex')
    await db.chat.addMessage(U, c.id, 'ai', 'ответ claude', '14:02', 'claude')
    const msgs = await db.chat.listMessages(U, c.id)
    expect(msgs[0].engine).toBeUndefined() // реплика пользователя
    expect(msgs[1].engine).toBe('codex')
    expect(msgs[2].engine).toBe('claude')
  })
})

describe('VoiceChatDb — миграция и очистка legacy', () => {
  it.skipIf(ON_POSTGRES)('одноразовая очистка удаляет только однозначный пустой ручной черновик', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vc-empty-drafts-'))
    const file = join(dir, 'data.db')
    const seed = new VoiceChatDb(file)
    await seed.ready
    const abandoned = await seed.chat.createConversation(U)
    const renamed = await seed.chat.createConversation(U, 'Переименованный')
    const webReader = await seed.chat.createConversation(U, 'Новый разговор', 'web-recorder')
    const resumed = await seed.chat.createConversation(U)
    seed.chat.setClaudeSession(U, resumed.id, 'session-1')
    await seed.close()
    const raw = new Database(file)
    raw.prepare(`DELETE FROM schema_migrations WHERE name = 'cleanup-empty-manual-drafts-v1'`).run()
    await raw.close()
    const migrated = new VoiceChatDb(file)

    await migrated.ready
    expect(await migrated.chat.getConversation(U, abandoned.id)).toBeNull()
    expect(await migrated.chat.getConversation(U, renamed.id)).not.toBeNull()
    expect(await migrated.chat.getConversation(U, webReader.id)).not.toBeNull()
    expect(await migrated.chat.getConversation(U, resumed.id)).not.toBeNull()
    await migrated.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it.skipIf(ON_POSTGRES)('CHECK по scope без images пересобирается и пускает студию картинок', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vc-scope-check-'))
    const file = join(dir, 'data.db')
    const seed = new VoiceChatDb(file)
    await seed.ready
    const kept = await seed.chat.createConversation(U, 'Обычный')
    await seed.close()
    // Возвращаем таблице «старый» CHECK без 'images' — как в БД, созданных
    // из schema.ts до появления студии.
    const raw = new Database(file)
    const ddl = (raw.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='conversations'`).get() as { sql: string }).sql
    const oldDdl = ddl
      .replace(/scope IN \([^)]*\)/, `scope IN ('chat','kanban','make','console','playwright-reader','web-reader')`)
      .replace(/^CREATE TABLE ("conversations"|conversations)/, 'CREATE TABLE conversations_old')
    raw.exec('PRAGMA foreign_keys=OFF')
    // В БД тех времён не было и триггеров кэша стоимости: с ними RENAME не пройдёт.
    for (const suffix of ['ins', 'upd', 'del']) raw.exec(`DROP TRIGGER IF EXISTS trg_messages_cost_dirty_${suffix}`)
    raw.exec(oldDdl)
    raw.exec(`INSERT INTO conversations_old SELECT * FROM conversations`)
    raw.exec(`DROP TABLE conversations`)
    raw.exec(`ALTER TABLE conversations_old RENAME TO conversations`)
    await raw.close()
    const migrated = new VoiceChatDb(file)

    await migrated.ready
    const studio = await migrated.chat.createConversation(U, 'Картинки 1', 'images')
    expect(studio.scope).toBe('images')
    expect(studio.assistantKind).toBe('images')
    expect((await migrated.chat.getConversation(U, kept.id))?.title).toBe('Обычный')
    await migrated.close()
    rmSync(dir, { recursive: true, force: true })
  })

  // @testCase TC-REG-01
  it.skipIf(ON_POSTGRES)('ALTER adds reasoning defaults for legacy conversations and removes ownerless rows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vc-mig-'))
    const file = join(dir, 'legacy.db')
    // Готовим «старую» однопользовательскую БД: без engine и без user_id.
    const raw = new Database(file)
    raw.exec(`CREATE TABLE conversations (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, claude_session_id TEXT)`)
    raw.exec(`CREATE TABLE messages (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL,
      text TEXT NOT NULL, time TEXT NOT NULL, created_at INTEGER NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE)`)
    raw.exec(`CREATE TABLE agents (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL, last_seen INTEGER, policy TEXT)`)
    raw.prepare(`INSERT INTO conversations (id,title,created_at,updated_at) VALUES (?,?,?,?)`)
      .run('c1', 'старый', 1, 1)
    raw.prepare(
      `INSERT INTO messages (id, conversation_id, role, text, time, created_at) VALUES (?,?,?,?,?,?)`
    ).run('m1', 'c1', 'ai', 'старый ответ', '10:00', 1)
    raw.prepare(`INSERT INTO agents (id,name,token_hash,created_at) VALUES (?,?,?,?)`)
      .run('a1', 'oldbox', 'hash', 1)
    await raw.close()
    // Открываем через VoiceChatDb → migrate() добавляет колонки и чистит legacy.
    const db = new VoiceChatDb(file)
    await db.ready
    const cols = (db as unknown as { db: Database.Database }).db
      .prepare(`PRAGMA table_info(messages)`)
      .all() as Array<{ name: string }>
    expect(cols.some((c) => c.name === 'engine')).toBe(true)
    const conversationCols = (db as unknown as { db: Database.Database }).db
      .prepare(`PRAGMA table_info(conversations)`)
      .all() as Array<{ name: string; dflt_value: string | null }>
    expect(conversationCols.find((c) => c.name === 'reasoning_effort')?.dflt_value).toBe("'medium'")
    expect(conversationCols.find((c) => c.name === 'deep_thinking')?.dflt_value).toBe('0')
    // Legacy без владельца — удалены (чистый старт многопользовательского режима).
    expect(await db.chat.listConversations('admin')).toHaveLength(0)
    expect(await db.chat.listMessages('admin', 'c1')).toHaveLength(0)
    expect(await db.machines.listAgents('admin')).toHaveLength(0)
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('VoiceChatDb — каскадное удаление', () => {
  let db: VoiceChatDb
  beforeEach(() => {
    db = makeDb()
  })
  afterEach(() => db.close())

  it('удаление разговора удаляет его сообщения', async () => {
    const c = await db.chat.createConversation(U, 'Чат')
    await db.chat.addMessage(U, c.id, 'u1', 'x', '14:00')
    await db.chat.addMessage(U, c.id, 'ai', 'y', '14:00')
    await db.chat.deleteConversation(U, c.id)
    expect(await db.chat.getConversation(U, c.id)).toBeNull()
    expect(await db.chat.listMessages(U, c.id)).toHaveLength(0)
    expect(await db.chat.listConversations(U)).toHaveLength(0)
  })
})

describe('VoiceChatDb — session-id Claude', () => {
  let db: VoiceChatDb
  beforeEach(() => {
    db = makeDb()
  })
  afterEach(() => db.close())

  it('сохраняет и обнуляет session-id', async () => {
    const c = await db.chat.createConversation(U, 'Чат')
    await db.chat.setClaudeSession(U, c.id, 'sess-abc')
    expect((await db.chat.getConversation(U, c.id))?.claudeSessionId).toBe('sess-abc')
    await db.chat.setClaudeSession(U, c.id, null)
    expect((await db.chat.getConversation(U, c.id))?.claudeSessionId).toBeNull()
  })
})

describe('VoiceChatDb — настройки', () => {
  let db: VoiceChatDb
  beforeEach(() => {
    db = makeDb()
  })
  afterEach(() => db.close())

  it('без сохранённых настроек возвращает дефолты', async () => {
    expect(await db.settings.getSettings(U)).toEqual(DEFAULT_SETTINGS)
  })

  it('сохраняет и читает настройки', async () => {
    await db.settings.saveSettings(U, {
      ...DEFAULT_SETTINGS,
      model: 'opus[1m]',
      whisperModel: 'medium',
      diarization: false,
      voice: 'dmitri',
      micDeviceId: 'mic-123',
      autoSpeak: true,
      showConsole: true,
      theme: 'dark',
      onboarded: true,
      permissionMode: 'plan',
      workdir: '/tmp/proj',
      bargeIn: true,
      handsFree: true,
      execTarget: 'agent-1',
      llmProvider: 'claude',
      codexModel: '',
      defaultAgentId: null
    })
    expect(await db.settings.getSettings(U)).toEqual({
      chatFilesBackend: 'storage',
      model: 'opus[1m]',
      whisperModel: 'medium',
      diarization: false,
      voice: 'dmitri',
      micDeviceId: 'mic-123',
      autoSpeak: true,
      showConsole: true,
      theme: 'dark',
      onboarded: true,
      machineCommandNotices: 'failures',
      machineCommandNoticeSeconds: 8,
      machineCommandSystemNotifications: true,
      permissionMode: 'plan',
      workdir: '/tmp/proj',
      bargeIn: true,
      handsFree: true,
      execTarget: 'agent-1',
      llmEngineId: null,
      llmProvider: 'claude',
      reasoningEffort: 'medium',
      deepThinking: false,
      codexModel: '',
      defaultAgentId: null,
      aiAssistProvider: 'claude',
      aiAssistModel: 'haiku',
      aiAssistPrompts: DEFAULT_SETTINGS.aiAssistPrompts,
      generatedFilesTtlDays: 30,
      personalization: DEFAULT_SETTINGS.personalization,
      // Новых полей в сохранённом конфиге нет — безопасные значения включены по умолчанию.
      chatInstructions: DEFAULT_SETTINGS.chatInstructions,
      directCodeChange: true,
      planApprovalUsd: 0.3,
      loginNewDeviceEmails: true,
      contextPresets: [],
      defaultContextPresetId: null,
      requiredContextItems: []
    })
  })

  it('сохраняет зелёную тему между чтениями настроек', async () => {
    await db.settings.saveSettings(U, { ...DEFAULT_SETTINGS, theme: 'green' })
    expect((await db.settings.getSettings(U)).theme).toBe('green')
  })

  it('мержит с дефолтами при частичном/битом конфиге', async () => {
    await db.settings.saveSettings(U, { ...DEFAULT_SETTINGS, model: 'opus[1m]' })
    const s = await db.settings.getSettings(U)
    expect(s.model).toBe('opus[1m]')
    expect(s.voice).toBe(DEFAULT_SETTINGS.voice)
  })
})

describe('VoiceChatDb — агенты', () => {
  let db: VoiceChatDb
  beforeEach(() => {
    db = makeDb()
  })
  afterEach(() => db.close())

  it('создаёт агента, отдаёт токен один раз и хранит только хэш', async () => {
    const created = await db.machines.createAgent(U, 'MacBook')
    expect(created.name).toBe('MacBook')
    expect(created.token).toMatch(/^[0-9a-f]{48}$/)

    const found = await db.machines.findAgentByTokenHash(hashAgentToken(created.token))
    expect(found?.id).toBe(created.id)
    expect(found?.name).toBe('MacBook')
    expect(found?.userId).toBe(U)
    // Неверный токен не находится.
    expect(await db.machines.findAgentByTokenHash(hashAgentToken('другой'))).toBeNull()
  })

  it('list и delete', async () => {
    const a = await db.machines.createAgent(U, 'A')
    const b = await db.machines.createAgent(U, 'B')
    expect((await db.machines.listAgents(U)).map((x) => x.name)).toEqual(['A', 'B'])
    await db.machines.deleteAgent(U, a.id)
    expect((await db.machines.listAgents(U)).map((x) => x.id)).toEqual([b.id])
  })

  it('touchAgent обновляет last_seen', async () => {
    const a = await db.machines.createAgent(U, 'A')
    expect((await db.machines.listAgents(U))[0].lastSeen).toBeNull()
    await db.machines.touchAgent(a.id)
    expect((await db.machines.listAgents(U))[0].lastSeen).not.toBeNull()
  })

  it('новый агент имеет дефолтную политику', async () => {
    await db.machines.createAgent(U, 'A')
    const p = (await db.machines.listAgents(U))[0].policy
    expect(p.allowNetwork).toBe(true)
    expect(p.allowWrite).toBe(true)
    expect(p.allowedDirs).toEqual([])
  })

  it('setAgentPolicy сохраняет и читается', async () => {
    const a = await db.machines.createAgent(U, 'A')
    await db.machines.setAgentPolicy(U, a.id, {
      allowedDirs: ['/tmp'],
      allowNetwork: false,
      allowWrite: false,
      denyPatterns: ['sudo'],
      allowPatterns: [],
      skills: [{ name: 'build', command: 'npm run build' }]
    })
    const p = (await db.machines.listAgents(U))[0].policy
    expect(p.allowNetwork).toBe(false)
    expect(p.allowedDirs).toEqual(['/tmp'])
    expect(p.skills[0]).toEqual({ name: 'build', command: 'npm run build' })
  })

  it('regenerateAgentToken делает старый токен недействительным', async () => {
    const created = await db.machines.createAgent(U, 'A')
    const oldHash = hashAgentToken(created.token)
    expect((await db.machines.findAgentByTokenHash(oldHash))?.id).toBe(created.id)
    const { token } = await db.machines.regenerateAgentToken(U, created.id)
    expect(await db.machines.findAgentByTokenHash(oldHash)).toBeNull()
    expect((await db.machines.findAgentByTokenHash(hashAgentToken(token)))?.id).toBe(created.id)
  })
})

describe('VoiceChatDb — импорт desktop', () => {
  it('сохраняет id/даты и повторно ничего не дублирует', async () => {
    const db = makeDb()
    const bundle = { conversations: [{ conversation: { id: 'legacy-c', title: 'Старый чат', createdAt: 100, updatedAt: 200, claudeSessionId: 'sess', execTarget: null }, messages: [{ id: 'legacy-m', conversationId: 'legacy-c', role: 'u1' as const, text: 'привет', time: '10:00', createdAt: 150 }] }] }
    expect(await db.chat.importDesktopData('alice', bundle)).toEqual({ conversationsImported: 1, messagesImported: 1 })
    expect(await db.chat.importDesktopData('alice', bundle)).toEqual({ conversationsImported: 0, messagesImported: 0 })
    expect(await db.chat.getConversation('alice', 'legacy-c')).toMatchObject({ title: 'Старый чат', createdAt: 100, updatedAt: 200 })
    expect((await db.chat.listMessages('alice', 'legacy-c'))[0]).toMatchObject({ id: 'legacy-m', createdAt: 150 })
    expect(await db.chat.getConversation('bob', 'legacy-c')).toBeNull()
    await db.close()
  })
})

describe('VoiceChatDb — пользователи и админ-данные', () => {
  let db: VoiceChatDb
  beforeEach(() => {
    db = makeDb()
  })
  afterEach(() => db.close())

  it('deleteUserData стирает разговоры/агентов/настройки и учётку', async () => {
    await db.identity.createUser('bob', '', 'developer')
    const c = await db.chat.createConversation('bob', 'Чат')
    await db.chat.addMessage('bob', c.id, 'u1', 'привет', '10:00')
    await db.machines.createAgent('bob', 'BobBox')
    await db.settings.saveSettings('bob', { ...DEFAULT_SETTINGS, model: 'sonnet' })

    await db.identity.deleteUserData('bob')
    expect(await db.identity.getUser('bob')).toBeNull()
    expect(await db.chat.listConversations('bob')).toEqual([])
    expect(await db.machines.listAgents('bob')).toEqual([])
    // Настройки вернулись к дефолту (строка удалена).
    expect((await db.settings.getSettings('bob')).model).toBe(DEFAULT_SETTINGS.model)
  })

  it('usageReport считает прерванные ходы: доли «успешных» в системе нет', async () => {
    await db.identity.createUser('bob', '', 'developer')
    const c = await db.chat.createConversation('bob', 'Чат')
    await db.chat.addMessage('bob', c.id, 'ai', 'ответ', '10:01', 'claude', { inputTokens: 10, outputTokens: 2, model: 'opus' })
    await db.chat.addMessage('bob', c.id, 'ai', 'обрыв', '10:02', 'claude', { inputTokens: 5, outputTokens: 1, model: 'opus', interrupted: true })
    expect((await db.chat.usageReport('bob', 'day')).totals.messages).toBe(2)
    expect((await db.chat.usageReport('bob', 'day')).totals.interrupted).toBe(1)
    expect((await db.chat.usageSummary()).find((u) => u.name === 'bob')?.totals.interrupted).toBe(1)
  })

  it('sessionActivity и conversationCounts отдают агрегаты одним проходом', async () => {
    await db.chat.createConversation('bob', 'Первый')
    await db.chat.createConversation('bob', 'Второй')
    expect((await db.chat.conversationCounts()).get('bob')).toBe(2)
    expect(await db.chat.conversationCount('bob')).toBe(2)
    expect(await db.chat.conversationCount('missing')).toBe(0)
    // Без живых сессий пользователя в карте активности нет — «активен сейчас» ложным не станет.
    expect((await db.identity.sessionActivity()).get('bob')).toBeUndefined()
    expect(await db.identity.sessionActivityForUser('bob')).toBeNull()
  })

  it('usageReport суммирует токены ai-сообщений по моделям', async () => {
    const c = await db.chat.createConversation('bob', 'Чат')
    const meta = (model: string, inTok: number, outTok: number) => ({
      inputTokens: inTok,
      outputTokens: outTok,
      costUsd: 0.01,
      model
    })
    await db.chat.addMessage('bob', c.id, 'u1', 'вопрос', '10:00')
    await db.chat.addMessage('bob', c.id, 'ai', 'ответ1', '10:01', 'claude', meta('opus', 100, 20))
    await db.chat.addMessage('bob', c.id, 'ai', 'ответ2', '10:02', 'claude', meta('opus', 50, 10))
    await db.chat.addMessage('bob', c.id, 'ai', 'ответ3', '10:03', 'claude', meta('sonnet', 30, 5))

    const rep = await db.chat.usageReport('bob', 'day')
    expect(rep.totals.inputTokens).toBe(180)
    expect(rep.totals.outputTokens).toBe(35)
    expect(rep.totals.messages).toBe(3)
    const opus = rep.byModel.find((m) => m.model === 'opus')!
    expect(opus.inputTokens).toBe(150)
    expect(opus.outputTokens).toBe(30)
    // Изоляция: у другого пользователя пусто.
    expect((await db.chat.usageReport('alice', 'day')).totals.messages).toBe(0)
  })

  // @testCase TC-NEG-1
  it('usageReport фильтрует разговор и оценивает Codex по таблице цен БД', async () => {
    const priced = await db.chat.createConversation('bob', 'Codex')
    const other = await db.chat.createConversation('bob', 'Другой чат')
    // meta.inputTokens is the input without the cached part (Codex replies are
    // normalized by the TurnManager before they are saved).
    await db.chat.addMessage('bob', priced.id, 'ai', 'ответ', '10:01', 'codex', {
      model: 'gpt-5.4', inputTokens: 800_000, cacheReadTokens: 200_000, outputTokens: 100_000
    })
    await db.chat.addMessage('bob', other.id, 'ai', 'ответ', '10:02', 'codex', {
      model: 'unknown-codex', inputTokens: 9_000_000, outputTokens: 9_000_000
    })

    const report = await db.chat.usageReport('bob', 'day', undefined, undefined, priced.id)
    expect(report.conversationId).toBe(priced.id)
    expect(report.totals.messages).toBe(1)
    // Standard: (800k × $2.50 + 200k × $0.25 + 100k × $15) / 1M.
    expect(report.totals.costUsd).toBe(0)
    expect(report.totals.costFromPrices).toBeCloseTo(3.55, 6)
    expect(report.byConversation).toHaveLength(2)
    const unknown = report.byConversation.find((row) => row.conversationId === other.id)
    // Неизвестную Codex-модель не оцениваем по похожему семейству и помечаем,
    // что $0 — только известная часть агрегата, а не цена ответа.
    expect(unknown?.costUsd).toBe(0)
    expect(unknown?.costIncomplete).toBe(true)
  })
})

describe('VoiceChatDb — режим базы знаний разговора', () => {
  it('по умолчанию auto и сохраняет manual/off', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser('kb-user', '', 'developer')
    const conversation = await db.chat.createConversation('kb-user', 'KB')
    expect(conversation.kbContextMode).toBe('auto')
    expect((await db.chat.setConversationKbContextMode('kb-user', conversation.id, 'manual'))?.kbContextMode).toBe('manual')
    expect((await db.chat.setConversationKbContextMode('kb-user', conversation.id, 'off'))?.kbContextMode).toBe('off')
    await db.close()
  })
})


describe('VoiceChatDb — резолв исполнителя LLM', () => {
  it('выбирает запрошенный доступный и заменяет закрытый на default роли', async () => {
    const db = makeDb()
    const def = await db.llm.createLlmEngine({ name: 'Рабочий', kind: 'claude', baseUrl: 'http://work', token: '', enabled: true, allowedRoles: ['admin', 'developer'], isDefault: true })
    const personal = await db.llm.createLlmEngine({ name: 'Личный', kind: 'claude', baseUrl: 'http://personal', token: '', enabled: true, allowedRoles: ['admin'], isDefault: false })
    expect(await db.llm.resolveLlmEngine(personal.id, 'claude', 'admin')).toMatchObject({ engine: { id: personal.id }, substituted: false })
    expect(await db.llm.resolveLlmEngine(personal.id, 'claude', 'developer')).toMatchObject({ engine: { id: def.id }, substituted: true })
    expect((await db.llm.listLlmEnginesForRole('developer')).map((engine) => engine.id)).toEqual([def.id])
    await db.close()
  })
})


describe('VoiceChatDb — миграции', () => {
  it.skipIf(ON_POSTGRES)('добавляет llm_engines в существующую БД без потери разговоров', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vc-db-migrate-'))
    const file = join(dir, 'voicechat.db')
    const raw = new Database(file)
    raw.exec(`
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        claude_session_id TEXT,
        user_id TEXT,
        exec_target TEXT,
        workdir TEXT,
        skill_names TEXT NOT NULL DEFAULT '[]',
        llm_provider TEXT,
        llm_model TEXT,
        permission_mode TEXT,
        kb_context_mode TEXT NOT NULL DEFAULT 'auto',
        project_id TEXT,
        task_id TEXT,
        assistant_kind TEXT,
        status TEXT NOT NULL DEFAULT 'developing'
      );
      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        time TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        engine TEXT,
        meta TEXT,
        exec_target TEXT
      );
      CREATE TABLE speakers (
        conversation_id TEXT NOT NULL,
        speaker_id INTEGER NOT NULL,
        label TEXT NOT NULL,
        PRIMARY KEY (conversation_id, speaker_id)
      );
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen INTEGER,
        policy TEXT,
        user_id TEXT
      );
      CREATE TABLE users (
        name TEXT PRIMARY KEY,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL,
        blocked INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
    `)
    raw.prepare(`INSERT INTO users (name, password_hash, role, blocked, created_at) VALUES ('admin', 'x', 'admin', 0, 1)`).run()
    const insert = raw.prepare(`INSERT INTO conversations (id, title, created_at, updated_at, user_id, skill_names, kb_context_mode, assistant_kind, project_id, status) VALUES (?, ?, 1, 2, 'admin', '[]', 'auto', ?, ?, 'developing')`)
    insert.run('c1', 'legacy', null, null)
    insert.run('c2', 'make', 'make', null)
    insert.run('c3', 'console', 'console-reader', null)
    insert.run('c4', 'web', 'web-recorder', null)
    insert.run('c5', 'unknown', 'future-kind', null)
    insert.run('c6', 'kanban-invalid', 'kanban', null)
    insert.run('c7', 'kanban-valid', 'kanban', 'p1')
    await raw.close()
    const db = new VoiceChatDb(file)
    await db.ready
    try {
      expect(await db.chat.getConversation('admin', 'c1')).toMatchObject({ title: 'legacy', scope: 'chat' })
      expect((await db.chat.getConversation('admin', 'c2'))?.scope).toBe('make')
      expect((await db.chat.getConversation('admin', 'c3'))?.scope).toBe('console')
      expect((await db.chat.getConversation('admin', 'c4'))?.scope).toBe('web-reader')
      expect((await db.chat.getConversation('admin', 'c5'))?.scope).toBe('chat')
      expect((await db.chat.getConversation('admin', 'c6'))?.scope).toBe('chat')
      expect((await db.chat.getConversation('admin', 'c7'))?.scope).toBe('kanban')
      expect((await db.chat.listConversations('admin', { scope: 'make' })).map((item) => item.id)).toEqual(['c2'])
      expect((await db.chat.listConversations('admin', { scope: 'kanban', projectId: 'p1' })).map((item) => item.id)).toEqual(['c7'])
      expect(await db.chat.listConversations('admin', { scope: 'kanban', projectId: 'p2' })).toEqual([])
      expect(await db.llm.listLlmEngines()).toEqual([])
    } finally {
      await db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.skipIf(ON_POSTGRES)('preserves Make machine settings through database initialization and updates', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vc-db-make-machine-'))
    const file = join(dir, 'voicechat.db')
    const raw = new Database(file)
    raw.exec(`
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        claude_session_id TEXT,
        user_id TEXT,
        exec_target TEXT,
        workdir TEXT,
        skill_names TEXT NOT NULL DEFAULT '[]',
        llm_provider TEXT,
        llm_model TEXT,
        permission_mode TEXT,
        kb_context_mode TEXT NOT NULL DEFAULT 'auto',
        project_id TEXT,
        task_id TEXT,
        assistant_kind TEXT,
        status TEXT NOT NULL DEFAULT 'developing'
      );
      CREATE TABLE messages (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL,
        time TEXT NOT NULL, created_at INTEGER NOT NULL, engine TEXT, meta TEXT, exec_target TEXT
      );
      CREATE TABLE speakers (conversation_id TEXT NOT NULL, speaker_id INTEGER NOT NULL, label TEXT NOT NULL, PRIMARY KEY (conversation_id, speaker_id));
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER, policy TEXT, user_id TEXT);
      CREATE TABLE users (name TEXT PRIMARY KEY, password_hash TEXT NOT NULL, role TEXT NOT NULL, blocked INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
    `)
    raw.prepare(`INSERT INTO users (name, password_hash, role, blocked, created_at) VALUES ('admin', 'x', 'admin', 0, 1)`).run()
    const insert = raw.prepare(`INSERT INTO conversations (id, title, created_at, updated_at, user_id, skill_names, kb_context_mode, assistant_kind, exec_target, workdir, status) VALUES (?, ?, 1, 2, 'admin', '[]', 'auto', ?, ?, ?, 'developing')`)
    insert.run('m1', 'make с машиной', 'make', 'agent-1', '/Users/dev/ChatAI/projects/p1/worktree')
    insert.run('m2', 'make без машины', 'make', 'none', null)
    insert.run('c1', 'обычный чат', null, 'agent-1', '/repo')
    await raw.close()
    const db = new VoiceChatDb(file)

    await db.ready
    try {
      expect(await db.chat.getConversation('admin', 'm1')).toMatchObject({ execTarget: 'agent-1', workdir: '/Users/dev/ChatAI/projects/p1/worktree' })
      // Явное «без машины» — осознанный выбор пользователя, он сохраняется.
      expect((await db.chat.getConversation('admin', 'm2'))?.execTarget).toBe('none')
      // Обычный чат работает на машине: его привязка не трогается.
      expect(await db.chat.getConversation('admin', 'c1')).toMatchObject({ execTarget: 'agent-1', workdir: '/repo' })

      // Explicit settings survive subsequent API updates.
      const machine = await db.machines.createAgent('admin', 'Ноутбук')
      await db.chat.setConversationExecTarget('admin', 'm1', machine.id, '/repo')
      expect(await db.chat.getConversation('admin', 'm1')).toMatchObject({ execTarget: machine.id, workdir: '/repo' })
      // Прочие настройки того же вызова сохраняются.
      await db.chat.setConversationExecTarget('admin', 'm1', machine.id, '/repo', undefined, undefined, undefined, 'plan')
      expect(await db.chat.getConversation('admin', 'm1')).toMatchObject({ execTarget: machine.id, permissionMode: 'plan' })
    } finally {
      await db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('VoiceChatDb — хранилища машин', () => {
  it('keeps stable storage ids and portable chat bindings', async () => {
    const db = makeDb()
    await db.identity.createUser(U, '', 'admin')
    const machine = await db.machines.createAgent(U, 'MacBook')
    const first = await db.machines.saveMachineStorage(U, machine.id, '/Users/admin/ChatAI/', 1)
    const replay = await db.machines.saveMachineStorage(U, machine.id, '/Users/admin/ChatAI', 1)
    expect(replay.id).toBe(first.id)
    expect(await db.machines.listMachineStorages(U, machine.id)).toEqual([first])

    const conversation = await db.chat.createConversation(U, 'Storage')
    const binding = await db.machines.saveChatStorageBinding(U, {
      conversationId: conversation.id,
      machineId: machine.id,
      storageId: first.id,
      relativePath: 'chats/chat-1/'
    })
    expect(binding.relativePath).toBe('chats/chat-1')
    expect(await db.machines.getChatStorageBinding(U, conversation.id)).toEqual(binding)
    await expect(async () => await db.machines.saveChatStorageBinding(U, { ...binding, relativePath: '../outside' })).rejects.toThrow()
    await db.close()
  })

  it.skipIf(ON_POSTGRES)('атомарно удаляет машину с RESTRICT-связями и сбрасывает логические цели', async () => {
    const db = makeDb()
    await db.identity.createUser(U, '', 'admin')
    const machine = await db.machines.createAgent(U, 'MacBook')
    const storage = await db.machines.saveMachineStorage(U, machine.id, '/Users/admin/ChatAI', 1)
    const conversation = await db.chat.createConversation(U, 'Storage')
    const project = await db.projects.createProject(U, { name: 'Project' })
    await db.machines.linkMachine(U, project.id, machine.id, storage.id)
    await dbSeed.setProjectDefaultMachine(db, U, project.id, machine.id)
    await db.machines.saveChatStorageBinding(U, {
      conversationId: conversation.id,
      machineId: machine.id,
      storageId: storage.id,
      relativePath: 'chats/chat-1'
    })
    await db.settings.saveSettings(U, { ...DEFAULT_SETTINGS, execTarget: machine.id, defaultAgentId: machine.id })

    const raw = (db as unknown as { db: Database.Database }).db
    raw.prepare(`UPDATE conversations SET exec_target=? WHERE id=?`).run(machine.id, conversation.id)
    raw.prepare(
      `INSERT INTO conversation_workspaces
       (conversation_id,project_id,machine_id,storage_id,mode,base_sha,branch,repository_path,state,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    ).run(conversation.id, project.id, machine.id, storage.id, 'task', 'abc', 'CHAT-395', '/repo/task', 'active', 1)

    expect(await db.machines.deleteAgent(U, machine.id)).toBe(true)
    expect(await db.machines.deleteAgent(U, machine.id)).toBe(false)
    expect(await db.machines.listAgents(U)).toEqual([])
    expect(await db.machines.listMachineStorages(U, machine.id)).toEqual([])
    expect(await db.machines.getChatStorageBinding(U, conversation.id)).toBeNull()
    expect(await db.chat.getConversation(U, conversation.id)).toMatchObject({ id: conversation.id, execTarget: null })
    expect(await db.projects.getProject(U, project.id)).toMatchObject({ id: project.id, defaultAgentId: null, machines: [] })
    expect(await db.settings.getSettings(U)).toMatchObject({ execTarget: null, defaultAgentId: null })
    expect(raw.prepare(`SELECT 1 FROM conversation_workspaces WHERE conversation_id=?`).get(conversation.id)).toBeUndefined()
    expect(raw.prepare(`PRAGMA foreign_key_check`).all()).toEqual([])
    await db.close()
  })

  it.skipIf(ON_POSTGRES)('откатывает очистку связей, если финальное удаление машины падает', async () => {
    const db = makeDb()
    await db.identity.createUser(U, '', 'admin')
    const machine = await db.machines.createAgent(U, 'MacBook')
    const storage = await db.machines.saveMachineStorage(U, machine.id, '/Users/admin/ChatAI', 1)
    const conversation = await db.chat.createConversation(U, 'Storage')
    await db.machines.saveChatStorageBinding(U, {
      conversationId: conversation.id,
      machineId: machine.id,
      storageId: storage.id,
      relativePath: 'chats/chat-1'
    })
    const raw = (db as unknown as { db: Database.Database }).db
    raw.exec(`CREATE TRIGGER fail_agent_delete BEFORE DELETE ON agents BEGIN SELECT RAISE(ABORT, 'forced'); END`)

    await expect(async () => await db.machines.deleteAgent(U, machine.id)).rejects.toThrow('forced')
    expect(await db.machines.listAgents(U)).toHaveLength(1)
    expect(await db.machines.listMachineStorages(U, machine.id)).toHaveLength(1)
    expect(await db.machines.getChatStorageBinding(U, conversation.id)).not.toBeNull()
    expect(raw.prepare(`PRAGMA foreign_key_check`).all()).toEqual([])
    await db.close()
  })
})

describe('VoiceChatDb — группы бесед', () => {
  // @testCase TC-INT-07
  it.skipIf(ON_POSTGRES)('сохраняет порядок, членство и архив после рестарта', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'voicechat-groups-'))
    const file = join(dir, 'db.sqlite')
    let db = new VoiceChatDb(file)
    await db.identity.createUser(U, '', 'admin')
    const tenantId = (await db.identity.getAccountAccess(U))!.tenant.id
    const active = await db.chat.createConversation(U, 'active', null, null, 'chat', tenantId)
    const archived = await db.chat.createConversation(U, 'archived', null, null, 'chat', tenantId)
    const first = await db.chat.createConversationGroup(U, tenantId, 'First')
    const second = await db.chat.createConversationGroup(U, tenantId, 'Second')
    await db.chat.setConversationMembership(U, tenantId, active.id, { groupIds: [first.id, second.id], archived: false })
    await db.chat.setConversationMembership(U, tenantId, archived.id, { groupIds: [], archived: true })
    await db.close()

    db = new VoiceChatDb(file)
    await db.ready
    expect(await db.chat.listConversationGroups(U, tenantId)).toMatchObject([
      { id: first.id, position: 0, conversationCount: 1 },
      { id: second.id, position: 1, conversationCount: 1 }
    ])
    expect(await db.chat.getConversation(U, active.id)).toMatchObject({ groupIds: [first.id, second.id], archivedAt: null })
    expect(await db.chat.getConversation(U, archived.id)).toMatchObject({ groupIds: [], archivedAt: expect.any(Number) })
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  })
})

describe('VoiceChatDb — персистентная очередь ходов', () => {
  it.skipIf(ON_POSTGRES)('дедуплицирует повторную доставку, сохраняет порядок и переживает restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'voicechat-queue-'))
    const file = join(dir, 'db.sqlite')
    let db = new VoiceChatDb(file)
    await db.identity.createUser(U, '', 'admin')
    const conversation = await db.chat.createConversation(U, 'queue')
    const first = await db.chat.addMessage(U, conversation.id, 'u1', 'Первый', '10:00')
    const second = await db.chat.addMessage(U, conversation.id, 'u1', 'Второй', '10:01')
    await db.chat.enqueueTurn(U, conversation.id, first.id, { segments: [{ speakerId: 1, text: 'Первый' }], attachments: ['a1'] })
    await db.chat.enqueueTurn(U, conversation.id, first.id, { segments: [{ speakerId: 1, text: 'ДУБЛЬ' }] })
    await db.chat.enqueueTurn(U, conversation.id, second.id, { segments: [{ speakerId: 1, text: 'Второй' }] })
    expect((await db.chat.listQueuedTurns(U, conversation.id)).map((item) => item.text)).toEqual(['Первый', 'Второй'])
    expect(await db.chat.listMessages(U, conversation.id)).toEqual([])
    await db.close()
    db = new VoiceChatDb(file)

    await db.ready
    expect(await db.chat.listQueuedTurns(U, conversation.id)).toMatchObject([
      { messageId: first.id, position: 1, attachments: ['a1'] },
      { messageId: second.id, position: 2 }
    ])
    expect(await db.chat.listMessages(U, conversation.id)).toEqual([])
    const dispatched = await db.chat.takeQueuedTurn(U, conversation.id)
    expect(dispatched?.message.id).toBe(first.id)
    expect((await db.chat.listMessages(U, conversation.id)).map((message) => message.id)).toEqual([first.id])
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('runs a queued item whose message moved to another branch and drops one whose message is gone', async () => {
    const db = makeDb()
    await db.identity.createUser(U, '', 'admin')
    const conversation = await db.chat.createConversation(U, 'queue')
    const payload = { segments: [{ speakerId: 1, text: 'x' }] }
    const root = await db.chat.addMessage(U, conversation.id, 'u1', 'Начало', '10:00')
    const returned = await db.chat.addMessage(U, conversation.id, 'u1', 'Возвращён в очередь', '10:01')
    const lost = await db.chat.addMessage(U, conversation.id, 'u1', 'Удалён', '10:02')
    const last = await db.chat.addMessage(U, conversation.id, 'u1', 'Последний', '10:03')
    for (const message of [lost, returned, last]) await db.chat.enqueueTurn(U, conversation.id, message.id, payload)
    const sql = (db.chat as unknown as { sql: { run(query: string, args: unknown[]): Promise<unknown> } }).sql
    await sql.run("UPDATE messages SET state = 'branched', history_position = 2, branch_selected = 0 WHERE id = ?", [returned.id])
    await sql.run('DELETE FROM messages WHERE id = ?', [lost.id])
    expect((await db.chat.takeQueuedTurn(U, conversation.id))?.messageId).toBe(returned.id)
    expect((await db.chat.takeQueuedTurn(U, conversation.id))?.messageId).toBe(last.id)
    expect(await db.chat.takeQueuedTurn(U, conversation.id)).toBeNull()
    expect((await db.chat.listMessages(U, conversation.id)).map(message => message.id)).toEqual([root.id, returned.id, last.id])
    await db.close()
  })

  it('редактирует на месте, удаляет без возможности последующего запуска и хранит паузу', async () => {
    const db = makeDb()
    await db.identity.createUser(U, '', 'admin')
    const conversation = await db.chat.createConversation(U, 'queue')
    const message = await db.chat.addMessage(U, conversation.id, 'u1', 'Старый', '10:00')
    const [queued] = await db.chat.enqueueTurn(U, conversation.id, message.id, { segments: [{ speakerId: 1, text: 'Старый' }] })
    await db.chat.updateQueuedTurn(U, conversation.id, queued.id, 'Новый', { segments: [{ speakerId: 1, text: 'Новый' }] })
    expect(await db.chat.listQueuedTurns(U, conversation.id)).toMatchObject([{ id: queued.id, text: 'Новый', position: 1 }])
    await db.chat.setTurnQueuePaused(U, conversation.id, true)
    expect(await db.chat.isTurnQueuePaused(U, conversation.id)).toBe(true)
    await db.chat.deleteQueuedTurn(U, conversation.id, queued.id)
    expect(await db.chat.takeQueuedTurn(U, conversation.id)).toBeNull()
    expect(await db.chat.listMessages(U, conversation.id)).toEqual([])
    await db.close()
  })

  it('повышает приоритет атомарно и сохраняет текст с вложениями', async () => {
    const db = makeDb()
    await db.identity.createUser(U, '', 'admin')
    const conversation = await db.chat.createConversation(U, 'queue')
    const first = await db.chat.addMessage(U, conversation.id, 'u1', 'Первый', '10:00')
    const second = await db.chat.addMessage(U, conversation.id, 'u1', 'Второй', '10:01', undefined, undefined, undefined, [
      { uploadId: 'a1', path: '/tmp/image.png', name: 'image.png', mimeType: 'image/png', size: 10 }
    ])
    await db.chat.enqueueTurn(U, conversation.id, first.id, { segments: [{ speakerId: 1, text: first.text }] })
    const queued = (await db.chat.enqueueTurn(U, conversation.id, second.id, { segments: [{ speakerId: 1, text: second.text }], attachments: ['a1'] }))[1]

    await db.chat.updateQueuedTurn(U, conversation.id, queued.id, 'Исправленный', { segments: [{ speakerId: 1, text: 'Исправленный' }], attachments: ['a1'] })
    await db.chat.prioritizeQueuedTurn(U, conversation.id, queued.id)
    await db.chat.prioritizeQueuedTurn(U, conversation.id, queued.id)

    expect(await db.chat.listQueuedTurns(U, conversation.id)).toMatchObject([
      { id: queued.id, messageId: second.id, text: 'Исправленный', position: 1, attachments: ['a1'], attachmentDetails: [{ name: 'image.png', mimeType: 'image/png' }] },
      { messageId: first.id, position: 2 }
    ])
    await db.close()
  })
})


describe('блокировка после неудачных входов (auth-roadmap п.3)', () => {
  it('5 неудач → замок на 15 минут, 10 → blocked/auto; сброс и ручная разблокировка чистят счётчик', async () => {
    const db = makeDb()
    await db.identity.createUser('locky', 'x', 'developer')
    for (let i = 0; i < 4; i++) await db.identity.recordLoginFailure('locky')
    expect((await db.identity.getUser('locky'))!.lockedUntil).toBeNull()
    const fifth = (await db.identity.recordLoginFailure('locky'))!
    expect(fifth.lockedUntil).toBeGreaterThan(Date.now())
    expect((await db.identity.getUser('locky'))!.lockedUntil).toBe(fifth.lockedUntil)
    await db.identity.resetLoginFailures('locky')
    expect(await db.identity.getUser('locky')).toMatchObject({ failedLogins: 0, lockedUntil: null })
    for (let i = 0; i < 10; i++) await db.identity.recordLoginFailure('locky')
    expect(await db.identity.getUser('locky')).toMatchObject({ blocked: true, lockReason: 'auto' })
    await db.identity.setUserBlocked('locky', false)
    expect(await db.identity.getUser('locky')).toMatchObject({ blocked: false, failedLogins: 0, lockReason: null })
    expect(await db.identity.recordLoginFailure('ghost')).toBeNull()
    await db.close()
  })
})

describe('обслуживание учёток (auth-roadmap п.18)', () => {
  it('blockInactiveUsers блокирует давно не входивших (кроме admin) с причиной inactive; pruneInvites чистит истёкшие', async () => {
    const db = makeDb()
    await db.identity.createUser('old', 'x', 'developer')
    await db.identity.createUser('fresh', 'x', 'developer')
    await db.identity.markLogin('fresh')
    // created_at у тестовых часов маленькое → «давно»; у fresh есть свежий вход.
    const blocked = await db.identity.blockInactiveUsers(30)
    expect(blocked).toEqual(['old'])
    expect(await db.identity.getUser('old')).toMatchObject({ blocked: true, lockReason: 'inactive' })
    expect((await db.identity.getUser('fresh'))!.blocked).toBe(false)
    await db.identity.createInvite({ token: 'expired', role: 'tester', createdBy: 'admin', ttlMs: -8 * 24 * 60 * 60_000, maxUses: 1 })
    await db.identity.createInvite({ token: 'alive', role: 'tester', createdBy: 'admin', ttlMs: 60_000, maxUses: 1 })
    expect(await db.identity.pruneInvites()).toBe(1)
    expect(await db.identity.getInvite('alive')).not.toBeNull()
    await db.close()
  })
})

// «Поле появилось в релизе» и «человек выбрал такое значение» должны быть
// различимы: иначе смена дефолта в следующем релизе молча переедет всем, кто
// ничего не менял. Поэтому чтение дозаполняет запись один раз.
describe('VoiceChatDb — дефолты настроек фиксируются в записи', () => {
  it.skipIf(ON_POSTGRES)('дозаполняет отсутствующие поля и не трогает выбранные', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vc-settings-defaults-'))
    const file = join(dir, 'settings.db')
    const db = new VoiceChatDb(file)
    await db.ready
    const raw = new Database(file)
    // Запись «старого релиза»: только тема, остальных полей ещё не существовало.
    raw.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)`).run('app:ann', JSON.stringify({ theme: 'dark' }))

    const read = await db.settings.getSettings('ann')

    expect(read.theme).toBe('dark')
    const stored = JSON.parse((raw.prepare(`SELECT value FROM settings WHERE key = ?`).get('app:ann') as { value: string }).value)
    expect(stored).toMatchObject({ theme: 'dark', llmProvider: 'claude', permissionMode: 'bypassPermissions' })
    await raw.close()
    await db.close()
    rmSync(dir, { recursive: true, force: true })
  })
})
