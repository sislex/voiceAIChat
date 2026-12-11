import { describe, it, expect, beforeEach, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { setupRestHarness } from './restHarness.js'
import type { FastifyInstance } from 'fastify'
import type { VoiceChatDb } from '../db/database.js'

const harness = setupRestHarness()
const { inj, U } = harness
let app: FastifyInstance
let db: VoiceChatDb
beforeEach(() => { ({ app, db } = harness) })

describe('REST: conversation Messages', () => {
  it('POST /messages для ответа без engine/execTarget подставляет эффективные движок и машину разговора', async () => {
    const conv = await db.chat.createConversation(U, 'Диагностика')
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), llmProvider: 'codex' })
    const res = await inj({ method: 'POST', url: `/api/conversations/${conv.id}/messages`, payload: { role: 'ai', text: '✓ проверка', time: '10:00' } })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ role: 'ai', engine: 'codex', execTarget: null })
  })

  it('поиск /conversations/search находит по названию (статик-роут не конфликтует с :id)', async () => {
    await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Лиссабон' } })
    await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Погода' } })
    const res = await inj({ method: 'GET', url: '/api/conversations/search?q=лисс' })
    expect(res.statusCode).toBe(200)
    const found = res.json()
    expect(found.map((c: { title: string }) => c.title)).toEqual(['Лиссабон'])
  })

  it('добавление сообщения видно в get', async () => {
    const c = (await inj({ method: 'POST', url: '/api/conversations', payload: {} })).json()
    const m = (
      await inj({
        method: 'POST',
        url: `/api/conversations/${c.id}/messages`,
        payload: { role: 'u1', text: 'Привет', time: '10:00' }
      })
    ).json()
    expect(m.text).toBe('Привет')
    const got = (await inj({ method: 'GET', url: `/api/conversations/${c.id}` })).json()
    expect(got.messages).toHaveLength(1)
  })

  it('повторный POST с messageId возвращает исходное сообщение без дубля и изменения payload', async () => {
    const c = (await inj({ method: 'POST', url: '/api/conversations', payload: {} })).json()
    const url = `/api/conversations/${c.id}/messages`
    const first = (await inj({
      method: 'POST',
      url,
      payload: { messageId: 'client-message-1', role: 'u1', text: 'Исходный', time: '10:00' }
    })).json()
    const replay = (await inj({
      method: 'POST',
      url,
      payload: { messageId: 'client-message-1', role: 'u1', text: 'Дубликат', time: '11:00' }
    })).json()

    expect(replay).toEqual(first)
    expect(replay.text).toBe('Исходный')
    const got = (await inj({ method: 'GET', url: `/api/conversations/${c.id}` })).json()
    expect(got.messages).toHaveLength(1)
  })

  it('обновляет и сохраняет состояние списка task-launch в meta сообщения', async () => {
    const c = (await inj({ method: 'POST', url: '/api/conversations', payload: {} })).json()
    const m = (await inj({
      method: 'POST',
      url: `/api/conversations/${c.id}/messages`,
      payload: {
        role: 'ai',
        text: 'Выберите.',
        time: '10:00',
        meta: { taskLaunches: [
          { id: 'task-launch-1', title: 'Первая', description: 'Описание', acceptanceCriteria: 'Критерий' },
          { id: 'task-launch-2', title: 'Вторая', description: 'Описание', acceptanceCriteria: 'Критерий' }
        ] }
      }
    })).json()
    const meta = { ...m.meta, taskLaunches: m.meta.taskLaunches.map((item: { id: string }) => item.id === 'task-launch-2' ? { ...item, status: 'created' } : item) }
    const patched = await inj({ method: 'PATCH', url: `/api/conversations/${c.id}/messages/${m.id}`, payload: { meta } })
    expect(patched.statusCode).toBe(200)
    const got = (await inj({ method: 'GET', url: `/api/conversations/${c.id}` })).json()
    expect(got.messages[0].meta.taskLaunches[1].status).toBe('created')
    expect(got.messages[0].meta.taskLaunches[0].status).toBeUndefined()
  })

  it('удаление сообщения убирает его из истории', async () => {
    const c = (await inj({ method: 'POST', url: '/api/conversations', payload: {} })).json()
    const m = (
      await inj({
        method: 'POST',
        url: `/api/conversations/${c.id}/messages`,
        payload: { role: 'u1', text: 'удалить меня', time: '10:00' }
      })
    ).json()
    const del = await inj({
      method: 'DELETE',
      url: `/api/conversations/${c.id}/messages/${m.id}`
    })
    expect(del.statusCode).toBe(200)
    const got = (await inj({ method: 'GET', url: `/api/conversations/${c.id}` })).json()
    expect(got.messages).toHaveLength(0)
  })

  it('удаление сообщения сбрасывает сессию Claude (модель забывает удалённое)', async () => {
    const c = (await inj({ method: 'POST', url: '/api/conversations', payload: {} })).json()
    const m = (
      await inj({
        method: 'POST',
        url: `/api/conversations/${c.id}/messages`,
        payload: { role: 'u1', text: 'секрет', time: '10:00' }
      })
    ).json()
    await db.chat.setClaudeSession(U, c.id, 'sess-abc')
    expect((await db.chat.getConversation(U, c.id))?.claudeSessionId).toBe('sess-abc')

    await inj({ method: 'DELETE', url: `/api/conversations/${c.id}/messages/${m.id}` })
    expect((await db.chat.getConversation(U, c.id))?.claudeSessionId).toBeNull()
  })

  it('загрузка вложения возвращает id и имя', async () => {
    const res = await inj({
      method: 'POST',
      url: '/api/uploads',
      payload: { name: 'заметка.txt', dataBase64: Buffer.from('привет').toString('base64') }
    })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(typeof body.id).toBe('string')
    expect(body.id.length).toBeGreaterThan(0)
    expect(body.name).toBe('заметка.txt')
  })

  it('removes a draft upload for its owner and keeps one that a message already uses', async () => {
    const c = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Черновик' } })).json()
    const add = async (name: string) => (await inj({ method: 'POST', url: '/api/uploads',
      payload: { name, dataBase64: Buffer.from('привет').toString('base64'), conversationId: c.id } })).json() as { id: string; path: string; name: string; mimeType: string; size: number }
    const draft = await add('draft.txt')
    // The record is durable: a restarted Core still knows the draft attachment.
    await vi.waitFor(async () => expect((await db.chat.listUploadRecords()).map(row => [row.id, row.userId, row.conversationId])).toEqual([[draft.id, U, c.id]]))
    expect((await app.inject({ method: 'DELETE', url: `/api/uploads/${draft.id}` })).statusCode).toBe(401)
    expect((await inj({ method: 'DELETE', url: `/api/uploads/${draft.id}` })).json()).toEqual({ ok: true })
    await vi.waitFor(async () => expect(await db.chat.listUploadRecords()).toEqual([]))
    expect((await inj({ method: 'DELETE', url: `/api/uploads/${draft.id}` })).statusCode).toBe(404)

    const sent = await add('sent.txt')
    await db.chat.addMessage(U, c.id, 'u1', 'с файлом', '10:00', undefined, undefined, undefined,
      [{ uploadId: sent.id, path: sent.path, name: sent.name, mimeType: sent.mimeType, size: sent.size }])
    const refused = await inj({ method: 'DELETE', url: `/api/uploads/${sent.id}` })
    expect(refused.statusCode).toBe(409)
    expect(refused.json().error).toBe('upload_in_use')
  })

  it('restores the draft of a conversation, drops upload records with the conversation and names a deleted conversation', async () => {
    const c = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Черновик 2' } })).json()
    const add = async (name: string) => (await inj({ method: 'POST', url: '/api/uploads',
      payload: { name, dataBase64: Buffer.from('привет').toString('base64'), conversationId: c.id } })).json() as { id: string; path: string; name: string; mimeType: string; size: number }
    const draft = await add('draft.txt')
    const sent = await add('sent.txt')
    await db.chat.addMessage(U, c.id, 'u1', 'с файлом', '10:00', undefined, undefined, undefined,
      [{ uploadId: sent.id, path: sent.path, name: sent.name, mimeType: sent.mimeType, size: sent.size }])
    expect((await app.inject({ method: 'GET', url: `/api/conversations/${c.id}/draft-uploads` })).statusCode).toBe(401)
    const listed = (await inj({ method: 'GET', url: `/api/conversations/${c.id}/draft-uploads` })).json()
    // Only the attachment no message uses yet belongs to the draft.
    expect(listed.uploads).toEqual([{ id: draft.id, name: 'draft.txt', path: draft.path, mimeType: draft.mimeType, size: draft.size }])
    await vi.waitFor(async () => expect((await db.chat.listUploadRecords()).length).toBe(2))

    expect((await inj({ method: 'DELETE', url: `/api/conversations/${c.id}` })).json()).toEqual({ ok: true })
    await vi.waitFor(async () => expect(await db.chat.listUploadRecords()).toEqual([]))
    expect(existsSync(draft.path)).toBe(false)
    expect(existsSync(sent.path)).toBe(false)

    const gone = await inj({ method: 'GET', url: `/api/conversations/${c.id}/draft-uploads` })
    expect(gone.statusCode).toBe(404)
    const message = await inj({ method: 'POST', url: `/api/conversations/${c.id}/messages`, payload: { role: 'u1', text: 'в удалённую', time: '10:01' } })
    expect(message.statusCode).toBe(404)
    expect(message.json()).toEqual({ error: 'Беседа не найдена или удалена.', code: 'conversation_not_found', message: 'Беседа не найдена или удалена.' })
  })

  it('keeps binary bytes unchanged through every upload form', async () => {
    // Every byte value, repeated: periodic binary content must survive JSON, raw and multipart bodies.
    const source = Buffer.from(Array.from({ length: 4096 }, (_, index) => index % 256))
    const boundary = '----probe'
    const multipartBody = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="blue.png"\r\nContent-Type: image/png\r\n\r\n`),
      source, Buffer.from(`\r\n--${boundary}--\r\n`)])
    const forms = {
      json: await inj({ method: 'POST', url: '/api/uploads', payload: { name: 'blue.png', dataBase64: source.toString('base64') } }),
      raw: await inj({ method: 'POST', url: '/api/uploads?name=blue.png', headers: { 'content-type': 'image/png' }, payload: source }),
      multipart: await inj({ method: 'POST', url: '/api/uploads', headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: multipartBody })
    }
    for (const [form, res] of Object.entries(forms)) {
      expect([form, res.statusCode]).toEqual([form, 200])
      expect([form, readFileSync(res.json().path).equals(source)]).toEqual([form, true])
    }
  })

  it('refuses an upload by its declared length before the body arrives and closes the connection', async () => {
    const res = await inj({ method: 'POST', url: '/api/uploads?name=big.bin',
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(40 * 1024 * 1024) } })
    expect(res.statusCode).toBe(413)
    expect(res.json()).toMatchObject({ error: 'file_too_large', message: 'Файл больше допустимого размера вложения: 32 МБ', limitBytes: 32 * 1024 * 1024 })
    expect(res.headers.connection).toBe('close')
  })

})

describe('REST: GET /api/search — полнотекстовый поиск по сообщениям', () => {
  /** Беседа с сообщениями пользователя (по умолчанию — admin из токена). */
  const seed = async (user: string, title: string, texts: string[]): Promise<string> => {
    const conv = await db.chat.createConversation(user, title)
    for (const t of texts) await db.chat.addMessage(user, conv.id, 'u1', t, '12:00')
    return conv.id
  }

  it('без токена → 401', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/search?q=миграция' })).statusCode).toBe(401)
  })

  it('отдаёт ранжированные результаты со сниппетом и курсором', async () => {
    const id = await seed(U, 'Канбан', [
      'Обсудили миграцию канбана и схему БД',
      'Ещё раз про миграцию',
      'Совсем про другое'
    ])

    const first = await inj({ method: 'GET', url: '/api/search?q=миграцию%20&limit=1' })
    expect(first.statusCode).toBe(200)
    const page1 = first.json()
    expect(page1.hits).toHaveLength(1)
    expect(page1.hits[0].conversationId).toBe(id)
    expect(page1.hits[0].conversationTitle).toBe('Канбан')
    expect(page1.hits[0].snippet).toContain('<mark>')
    expect(typeof page1.nextCursor).toBe('string')

    const second = await inj({
      method: 'GET',
      url: `/api/search?q=${encodeURIComponent('миграцию ')}&limit=1&cursor=${encodeURIComponent(page1.nextCursor)}`
    })
    const page2 = second.json()
    expect(page2.hits).toHaveLength(1)
    expect(page2.hits[0].messageId).not.toBe(page1.hits[0].messageId)
  })

  it('не выдаёт сообщения другого пользователя', async () => {
    await db.identity.createUser('mallory', '', 'developer')
    const theirs = await seed('mallory', 'Чужая беседа', ['чужой секрет про миграцию'])
    await seed(U, 'Своя беседа', ['свой текст про миграцию'])

    const all = await inj({ method: 'GET', url: '/api/search?q=миграцию%20' })
    expect(all.json().hits.map((h: { conversationTitle: string }) => h.conversationTitle)).toEqual(['Своя беседа'])

    // Явная чужая беседа — тоже пусто, а не 403/500: чужого просто «не существует».
    const direct = await inj({ method: 'GET', url: `/api/search?q=миграцию%20&conversationId=${theirs}` })
    expect(direct.statusCode).toBe(200)
    expect(direct.json().hits).toEqual([])
  })

  it('сужает по проекту, projectId=none — только беседы без проекта', async () => {
    const project = await db.projects.createProject(U, { name: 'Проект' })
    const inProject = await seed(U, 'С проектом', ['миграция схемы'])
    await db.chat.setConversationProject(U, inProject, project.id)
    await seed(U, 'Без проекта', ['миграция схемы'])

    const byProject = await inj({ method: 'GET', url: `/api/search?q=миграция%20&projectId=${project.id}` })
    expect(byProject.json().hits.map((h: { conversationTitle: string }) => h.conversationTitle)).toEqual(['С проектом'])

    const none = await inj({ method: 'GET', url: '/api/search?q=миграция%20&projectId=none' })
    expect(none.json().hits.map((h: { conversationTitle: string }) => h.conversationTitle)).toEqual(['Без проекта'])
  })

  it('пробел в конце запроса приезжает и как «+» (URLSearchParams)', async () => {
    await seed(U, 'Канбан', ['миграция канбана'])

    // «мигра» — префикс, находит; «мигра+» — слово закончено, не находит.
    expect((await inj({ method: 'GET', url: '/api/search?q=мигра' })).json().hits).toHaveLength(1)
    expect((await inj({ method: 'GET', url: '/api/search?q=мигра+' })).json().hits).toHaveLength(0)
  })

  it('спецсимволы и мусорные параметры не дают 500', async () => {
    await seed(U, 'Канбан', ['миграция канбана'])

    const bad = ['', '*', '"', '-', 'NEAR(', '^)(', '%%%', 'a".."b', '\\\\', '(((']
    for (const q of bad) {
      const res = await inj({ method: 'GET', url: `/api/search?q=${encodeURIComponent(q)}` })
      expect(res.statusCode, `q=${JSON.stringify(q)}`).toBe(200)
      expect(Array.isArray(res.json().hits)).toBe(true)
    }
    // Мусор в limit/cursor тоже не ошибка.
    const res = await inj({ method: 'GET', url: '/api/search?q=миграция%20&limit=abc&cursor=%00%01' })
    expect(res.statusCode).toBe(200)
    expect(res.json().hits).toHaveLength(1)
  })
  it('журнал контекста пишет изменения (не нажатия) и попадает в снимок', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Журнал' } })).json()
    const changes = async (): Promise<Array<{ actor: string; itemId: string; enabled: boolean }>> =>
      (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json().changes

    expect(await changes()).toEqual([])
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/personalization`, payload: { enabled: false } })
    expect(await changes()).toMatchObject([{ actor: U, itemId: 'personalization', enabled: false }])

    // Повторное то же значение — не изменение: журнал не должен пухнуть от кликов.
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/personalization`, payload: { enabled: false } })
    expect(await changes()).toHaveLength(1)

    // Возврат пишется отдельной записью, новые сверху.
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/personalization`, payload: { enabled: true } })
    const list = await changes()
    expect(list).toHaveLength(2)
    expect(list[0]).toMatchObject({ itemId: 'personalization', enabled: true })

    // Пункт безопасности выключить нельзя — и в журнал он не попадает.
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/platform-instructions`, payload: { enabled: false } })
    expect(await changes()).toHaveLength(2)
  })

  it('крупная постоянная часть промпта даёт замечание о размере', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Размер' } })).json()
    const settings = (await inj({ method: 'GET', url: '/api/settings' })).json()
    const size = async (): Promise<{ approxTokens: number; warnings: Array<{ text: string }> }> => {
      const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
      return { approxTokens: snapshot.promptPreview.approxTokens, warnings: snapshot.warnings }
    }
    // Штатный набор инструкций — без замечания.
    const before = await size()
    expect(before.approxTokens).toBeLessThan(4000)
    expect(before.warnings.some((entry) => entry.text.includes('токенов — это много'))).toBe(false)

    await inj({ method: 'PUT', url: '/api/settings', payload: {
      ...settings,
      chatInstructions: [...settings.chatInstructions, { id: 'huge', title: 'Огромная', description: '', enabled: true, text: 'т'.repeat(20_000) }]
    } })
    const after = await size()
    expect(after.approxTokens).toBeGreaterThan(4000)
    expect(after.warnings.some((entry) => entry.text.includes('токенов — это много'))).toBe(true)
  })
})
