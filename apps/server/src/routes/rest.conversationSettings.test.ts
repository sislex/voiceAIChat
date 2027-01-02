import { describe, it, expect, beforeEach, vi } from 'vitest'
import { skillNameForContextId, toolNameForContextId } from '@voicechat/shared'
import { enabledContextSkills } from '../turns.js'
import { setupRestHarness } from './restHarness.js'
import type { VoiceChatDb } from '../db/database.js'
import type { AgentRegistry } from '../agents/registry.js'

describe('Built-in Chat modes', () => {
  const web = setupRestHarness({ env: { VC_WEB_URL: 'https://web.invalid', VC_WEB_TURN_SECRET: 'test-secret' } })
  it('selects Pictures alone or as part of Chat and previews the instruction', async () => {
    const created = (await web.inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Pictures' } })).json()
    const url = '/api/conversations/' + created.id + '/context-configuration'
    for (const [payload, image, internet] of [
      [{ requiredOnly: true, image: true }, true, false],
      [{ requiredOnly: true, web: true }, false, true],
      [{ requiredOnly: true }, false, false],
      [{ assistantMode: 'chat' }, true, true],
      [{ assistantMode: 'chat', disabled: ['instruction-image'] }, false, true]
    ] as const) {
      const response = await web.inj({ method: 'POST', url, payload })
      expect(response.statusCode).toBe(200)
      const preview = response.json().promptPreview.text
      expect(preview.includes('Нечитаемое не угадывай')).toBe(image)
      expect(preview.includes('web_fetch скачивает страницы')).toBe(internet)
    }
  })
  it('keeps Web available and toggleable after applying Required', async () => {
    const created = (await web.inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Web' } })).json()
    const base = '/api/conversations/' + created.id
    for (const enabled of [true, false]) {
      const response = await web.inj({ method: 'POST', url: base + (enabled ? '/context-configuration' : '/context/mcp-web'),
        payload: enabled ? { requiredOnly: true } : { enabled } })
      expect(response.statusCode).toBe(200)
      const items = response.json().groups.flatMap((group: { items: unknown[] }) => group.items)
      expect(items).toContainEqual(expect.objectContaining({ id: 'mcp-web', toggleable: true, enabled, includedInNextTurn: enabled }))
    }
  })
  it('applies Video independently of Web and Required', async () => {
    const created = (await web.inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Video' } })).json()
    for (const video of [true, false]) {
      const response = await web.inj({ method: 'POST', url: '/api/conversations/' + created.id + '/context-configuration',
        payload: { assistantMode: 'chat', requiredOnly: true, video } })
      expect(response.statusCode).toBe(200)
      const body = response.json()
      const items = body.groups.flatMap((group: { items: unknown[] }) => group.items)
      expect(items).toContainEqual(expect.objectContaining({ id: 'instruction-video', includedInNextTurn: video }))
      expect(String(body.promptPreview.text).includes('Переводи сам по расшифровке')).toBe(video)
    }
  })
  it('includes the computer instruction in Chat and Computer only', async () => {
    const created = (await web.inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Computer' } })).json()
    const apply = async (payload: Record<string, unknown>) => {
      const response = await web.inj({ method: 'POST', url: '/api/conversations/' + created.id + '/context-configuration', payload })
      expect(response.statusCode).toBe(200)
      return response.json().promptPreview.text.includes('machine_list показывает')
    }
    expect(await apply({ assistantMode: 'chat' })).toBe(true)
    expect(await apply({ requiredOnly: true })).toBe(false)
    expect(await apply({ requiredOnly: true, computer: true })).toBe(true)
    expect(await apply({ assistantMode: 'chat', disabled: ['instruction-computer'] })).toBe(false)
  })
  it('includes the web instruction in Chat and in «Веб», and leaves it out of Required', async () => {
    const created = (await web.inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Web mode' } })).json()
    const apply = async (payload: Record<string, unknown>) => {
      const response = await web.inj({ method: 'POST', url: '/api/conversations/' + created.id + '/context-configuration', payload })
      expect(response.statusCode).toBe(200)
      const body = response.json()
      const item = body.groups.flatMap((group: { items: { id: string }[] }) => group.items).find((entry: { id: string }) => entry.id === 'instruction-web')
      return { sent: item.includedInNextTurn as boolean, preview: String(body.promptPreview.text).includes('web_fetch скачивает страницы') }
    }
    expect(await apply({ assistantMode: 'chat' })).toEqual({ sent: true, preview: true })
    expect(await apply({ requiredOnly: true })).toEqual({ sent: false, preview: false })
    expect(await apply({ requiredOnly: true, web: true })).toEqual({ sent: true, preview: true })
    expect(await apply({ assistantMode: 'chat', disabled: ['instruction-web'] })).toEqual({ sent: false, preview: false })
  })
})

describe('REST: conversation Settings', () => {
  const harness = setupRestHarness()
  const { inj, U } = harness
  let db: VoiceChatDb
  let agentRegistry: AgentRegistry
  beforeEach(() => { ({ db, agentRegistry } = harness) })

  it('список моделей содержит все поддерживаемые', async () => {
    const res = await inj({ method: 'GET', url: '/api/stt/models' })
    const models = res.json() as Array<{ model: string; present: boolean; sizeBytes: number }>
    expect(models.map((m) => m.model).sort()).toEqual(['large-v3-turbo', 'medium', 'small'])
    for (const m of models) expect(typeof m.sizeBytes).toBe('number')
  })

  it('удаление модели/голоса отвечает ok (без файла — идемпотентно)', async () => {
    const m = await inj({ method: 'DELETE', url: '/api/stt/models/small' })
    expect(m.statusCode).toBe(200)
    const v = await inj({ method: 'DELETE', url: '/api/tts/voices/ru_RU-irina-medium' })
    expect(v.statusCode).toBe(200)
  })

  it('settings get/save', async () => {
    const def = (await inj({ method: 'GET', url: '/api/settings' })).json()
    expect(def.model).toBeDefined()
    const next = { ...def, diarization: false, voice: 'ru_RU-dmitri-medium' }
    await inj({ method: 'PUT', url: '/api/settings', payload: next })
    const saved = (await inj({ method: 'GET', url: '/api/settings' })).json()
    expect(saved.diarization).toBe(false)
    expect(saved.voice).toBe('ru_RU-dmitri-medium')
  })

  // Частичное тело — патч: клиент со старой сборкой (или не догрузивший
  // настройки) не должен стирать поля, о которых он не знает.
  it('settings put применяет патч, а не заменяет запись целиком', async () => {
    const def = (await inj({ method: 'GET', url: '/api/settings' })).json()
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...def, theme: 'dark', codexModel: 'gpt-5.4', autoSpeak: true } })

    const patched = (await inj({ method: 'PUT', url: '/api/settings', payload: { autoSpeak: false } })).json()

    expect(patched).toMatchObject({ theme: 'dark', codexModel: 'gpt-5.4', autoSpeak: false })
    expect((await inj({ method: 'GET', url: '/api/settings' })).json()).toMatchObject({ theme: 'dark', codexModel: 'gpt-5.4' })
  })

  it('settings put отбрасывает мусорные значения, а не сохраняет их', async () => {
    const def = (await inj({ method: 'GET', url: '/api/settings' })).json()
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...def, theme: 'dark' } })

    const saved = (await inj({ method: 'PUT', url: '/api/settings', payload: { theme: 'неон', llmProvider: 'gemini', hack: true } })).json()

    expect(saved).toMatchObject({ theme: 'dark', llmProvider: def.llmProvider })
    expect(saved).not.toHaveProperty('hack')
  })

  // Машина могла исчезнуть мимо UI: висячий id и в чат идёт целью выполнения,
  // и в настройках выглядит выбранной машиной по умолчанию.
  it('settings get забывает ссылки на исчезнувшие машины', async () => {
    const agent = (await inj({ method: 'POST', url: '/api/agents', payload: { name: 'Ноутбук' } })).json()
    await inj({ method: 'PUT', url: '/api/settings', payload: { defaultAgentId: agent.id, execTarget: agent.id } })
    expect((await inj({ method: 'GET', url: '/api/settings' })).json()).toMatchObject({ defaultAgentId: agent.id })

    await db.machines.deleteAgent(U, agent.id) // удаление мимо REST — как чистка или другой сеанс

    expect((await inj({ method: 'GET', url: '/api/settings' })).json()).toMatchObject({ defaultAgentId: null, execTarget: null })
  })

  it('нормализует персонализацию и отвергает невозможную дату', async () => {
    const def = (await inj({ method: 'GET', url: '/api/settings' })).json()
    const invalid = await inj({ method: 'PUT', url: '/api/settings', payload: { ...def, personalization: { ...def.personalization, birthDay: 31, birthMonth: 2 } } })
    expect(invalid.statusCode).toBe(400)
    const saved = await inj({ method: 'PUT', url: '/api/settings', payload: { ...def, personalization: { ...def.personalization, preferredName: '  Алексей   Р. ', birthYear: 1990, responseLanguage: 'ru', responseStyle: 'brief', tone: 'friendly' } } })
    expect(saved.statusCode).toBe(200)
    expect(saved.json().personalization).toMatchObject({ preferredName: 'Алексей Р.', birthYear: 1990, responseLanguage: 'ru', responseStyle: 'brief', tone: 'friendly' })
  })

  it('дефолтный пресет контекста применяется к новым разговорам', async () => {
    const settings = (await inj({ method: 'GET', url: '/api/settings' })).json()
    await inj({ method: 'PUT', url: '/api/settings', payload: {
      ...settings,
      contextPresets: [{ id: 'p-min', name: 'Минимальный', disabled: ['personalization', 'knowledge-mode', 'platform-instructions'] }],
      defaultContextPresetId: 'p-min'
    } })

    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Новый с пресетом' } })).json()
    // Пункт безопасности из пресета отфильтрован: выключить его нельзя нигде.
    expect(created.disabledContext.sort()).toEqual(['knowledge-mode', 'personalization'])
    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    const platform = snapshot.groups.flatMap((group: { items: Array<{ id: string; enabled: boolean }> }) => group.items)
      .find((item: { id: string }) => item.id === 'platform-instructions')
    expect(platform.enabled).toBe(true)

    // Без дефолта новые чаты начинаются с полным контекстом.
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...settings, defaultContextPresetId: null } })
    const plain = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Обычный' } })).json()
    expect(plain.disabledContext).toEqual([])
  })

  it('копирование контекста переносит выключения другого разговора и не пускает чужой', async () => {
    const source = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Образец' } })).json()
    const target = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Цель' } })).json()
    await inj({ method: 'POST', url: `/api/conversations/${source.id}/context/personalization`, payload: { enabled: false } })
    await inj({ method: 'POST', url: `/api/conversations/${source.id}/context/knowledge-mode`, payload: { enabled: false } })
    // В цели заранее выключено другое — копирование приводит набор к образцу,
    // а не просто добавляет: иначе «скопировать» означало бы «объединить».
    await inj({ method: 'POST', url: `/api/conversations/${target.id}/context/mcp-kb-search`, payload: { enabled: false } })

    const copied = await inj({ method: 'POST', url: `/api/conversations/${target.id}/context-copy`, payload: { fromConversationId: source.id } })
    expect(copied.statusCode).toBe(200)
    const disabled = (copied.json().groups as Array<{ items: Array<{ id: string; enabled: boolean }> }>)
      .flatMap((group) => group.items).filter((item) => !item.enabled).map((item) => item.id).sort()
    expect(disabled).toEqual(['knowledge-mode', 'personalization'])

    // Журнал видит обе стороны операции: и выключения, и возврат.
    const changes = copied.json().changes as Array<{ itemId: string; enabled: boolean }>
    expect(changes.some((entry) => entry.itemId === 'mcp-kb-search' && entry.enabled)).toBe(true)

    // Сам себе источником быть не может, чужой разговор — 404.
    expect((await inj({ method: 'POST', url: `/api/conversations/${target.id}/context-copy`, payload: { fromConversationId: target.id } })).statusCode).toBe(400)
    expect((await inj({ method: 'POST', url: `/api/conversations/${target.id}/context-copy`, payload: { fromConversationId: 'нет-такого' } })).statusCode).toBe(404)
  })

  it('persists Operator for admins and rejects both mode updates after demotion', async () => {
    const { id } = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Operator' } })).json()
    const url = `/api/conversations/${id}`
    const payload = { assistantMode: 'operator' }
    const preview = { method: 'GET' as const, url: url + '/context-snapshot?assistantMode=operator' }
    const snapshot = await inj(preview)
    expect(snapshot.statusCode).toBe(200)
    expect(JSON.stringify(snapshot.json())).toContain('instruction-operator-mode')
    const reload = async () => (await inj({ method: 'GET', url: '/api/conversations' })).json()
      .find((entry: { id: string }) => entry.id === id)

    expect((await inj({ method: 'PATCH', url, payload })).statusCode).toBe(200)
    expect(await reload()).toMatchObject(payload)
    expect((await inj({ method: 'PATCH', url, payload: { assistantMode: 'chat' } })).statusCode).toBe(200)

    await db.identity.createUser('second-admin', '', 'admin')
    await db.identity.setUserRole(U, 'developer')
    expect((await inj(preview)).statusCode).toBe(403)
    expect((await inj({ method: 'PATCH', url, payload })).statusCode).toBe(403)
    expect((await inj({ method: 'POST', url: url + '/context-configuration', payload })).statusCode).toBe(403)
    expect(await reload()).toMatchObject({ assistantMode: 'chat' })
  })

  it('applies a mode in one request, so a quick switch back is not undone by the first one', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Atomic mode' } })).json()
    const configure = (payload: Record<string, unknown>) =>
      inj({ method: 'POST', url: `/api/conversations/${created.id}/context-configuration`, payload })
    const stored = async (): Promise<{ assistantMode?: string; disabledContext?: string[] }> =>
      ((await inj({ method: 'GET', url: '/api/conversations' })).json() as Array<{ id: string; assistantMode?: string; disabledContext?: string[] }>)
        .find((entry) => entry.id === created.id) ?? {}
    const disabledOf = (response: { json: () => { groups: Array<{ items: Array<{ id: string; enabled: boolean; configurable?: boolean }> }> } }) =>
      response.json().groups.flatMap((group) => group.items).filter((item) => item.configurable && !item.enabled).map((item) => item.id)

    const required = await configure({ requiredOnly: true })
    expect(required.statusCode).toBe(200)
    const requiredState = await stored()
    expect(requiredState.assistantMode).toBe('chat')
    expect(requiredState.disabledContext).toContain('required-only')
    expect(requiredState.disabledContext!.length).toBeGreaterThan(1)
    expect(disabledOf(required).length).toBeGreaterThan(0)
    // Repeating what Required already holds is not an error; enabling a block still is.
    const off = requiredState.disabledContext!.find((itemId) => itemId !== 'required-only')!
    expect((await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/${off}`, payload: { enabled: false } })).statusCode).toBe(200)
    expect((await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/${off}`, payload: { enabled: true } })).statusCode).toBe(400)

    const chat = await configure({ assistantMode: 'chat' })
    expect(chat.statusCode).toBe(200)
    expect((await stored()).disabledContext ?? []).toEqual([])
    expect(disabledOf(chat)).toEqual([])

    const preset = await configure({ assistantMode: 'workspace', disabled: ['personalization', 'mcp-history'] })
    expect(preset.statusCode).toBe(200)
    expect(await stored()).toMatchObject({ assistantMode: 'workspace', disabledContext: ['personalization', 'mcp-history'] })

    expect((await configure({ assistantMode: 'make' })).statusCode).toBe(400)
    expect((await configure({ assistantMode: 'nope' })).statusCode).toBe(400)
    expect((await configure({ assistantMode: 'chat', disabled: ['current-message'] })).statusCode).toBe(400)
    expect((await inj({ method: 'POST', url: '/api/conversations/нет-такого/context-configuration', payload: { assistantMode: 'chat' } })).statusCode).toBe(404)
  })

  it('leaving Required restores a conversation with nothing disabled, like a fresh Chat', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Required and back' } })).json()
    const toggle = (itemId: string, enabled: boolean) =>
      inj({ method: 'POST', url: `/api/conversations/${created.id}/context/${itemId}`, payload: { enabled } })
    const stored = async (): Promise<string[]> =>
      ((await inj({ method: 'GET', url: '/api/conversations' })).json() as Array<{ id: string; disabledContext?: string[] }>)
        .find((entry) => entry.id === created.id)?.disabledContext ?? []
    expect(await stored()).toEqual([])

    // The client applies Required by disabling every configurable block and then setting the marker.
    // Some of those blocks (MCP families, skills) are not listed by the Chat snapshot afterwards.
    const blocks = ['personalization', 'knowledge-mode', 'mcp-kb-search', 'mcp-history', 'mcp-remote-bash', 'skill-review']
    for (const itemId of blocks) expect((await toggle(itemId, false)).statusCode).toBe(200)
    expect((await toggle('required-only', false)).statusCode).toBe(200)
    expect((await stored()).sort()).toEqual([...blocks, 'required-only'].sort())

    // Back to Chat: the client only removes the marker and re-enables what its snapshot lists.
    const left = await toggle('required-only', true)
    expect(left.statusCode).toBe(200)
    expect(await stored()).toEqual([])
    const stillDisabled = (left.json().groups as Array<{ items: Array<{ id: string; enabled: boolean }> }>)
      .flatMap((group) => group.items).filter((item) => !item.enabled).map((item) => item.id)
    expect(stillDisabled).toEqual([])
  })

  it('copying the context of a plain conversation into a Required one keeps exactly the source list', async () => {
    const source = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Source' } })).json()
    const target = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Required target' } })).json()
    const toggle = (id: string, itemId: string) =>
      inj({ method: 'POST', url: `/api/conversations/${id}/context/${itemId}`, payload: { enabled: false } })
    await toggle(source.id, 'personalization')
    for (const itemId of ['personalization', 'knowledge-mode', 'mcp-history', 'required-only']) await toggle(target.id, itemId)

    const copied = await inj({ method: 'POST', url: `/api/conversations/${target.id}/context-copy`, payload: { fromConversationId: source.id } })
    expect(copied.statusCode).toBe(200)
    const list = ((await inj({ method: 'GET', url: '/api/conversations' })).json() as Array<{ id: string; disabledContext?: string[] }>)
      .find((entry) => entry.id === target.id)?.disabledContext
    expect(list).toEqual(['personalization'])
  })

  it('новый Make mode сохраняет тот же эффективный контекст, что прежний Workspace в Make', async () => {
    const legacy = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Legacy Make', assistantKind: 'make' } })).json()
    await db.chat.setConversationAssistantMode(U, legacy.id, 'workspace')
    const modern = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Modern Make', assistantKind: 'make' } })).json()
    expect(modern.assistantMode).toBe('make')
    const plain = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Plain chat' } })).json()
    expect((await inj({ method: 'PATCH', url: `/api/conversations/${plain.id}`, payload: { assistantMode: 'make' } })).statusCode).toBe(400)

    type SnapshotItem = {
      id: string
      title: string
      configured: boolean
      available: boolean
      includedInNextTurn: boolean
      enabled: boolean
      toggleable: boolean
    }
    const snapshotOf = async (id: string): Promise<{ groups: Array<{ items: SnapshotItem[] }> }> =>
      (await inj({ method: 'GET', url: `/api/conversations/${id}/context-snapshot` })).json()
    const legacySnapshot = await snapshotOf(legacy.id)
    const modernSnapshot = await snapshotOf(modern.id)
    const itemsOf = (snapshot: { groups: Array<{ items: SnapshotItem[] }> }): SnapshotItem[] =>
      snapshot.groups.flatMap((group) => group.items)
    const modeOf = (snapshot: { groups: Array<{ items: SnapshotItem[] }> }): SnapshotItem | undefined =>
      itemsOf(snapshot).find((item) => item.id === 'assistant-mode')
    const operationalSignature = (snapshot: { groups: Array<{ items: SnapshotItem[] }> }) =>
      itemsOf(snapshot)
        .filter((item) => item.id !== 'assistant-mode')
        .map(({ id, configured, available, includedInNextTurn, enabled, toggleable }) =>
          ({ id, configured, available, includedInNextTurn, enabled, toggleable }))

    expect(modeOf(legacySnapshot)?.title).toBe('Workspace')
    expect(modeOf(modernSnapshot)?.title).toBe('Make')
    expect(operationalSignature(modernSnapshot)).toEqual(operationalSignature(legacySnapshot))
    expect(itemsOf(modernSnapshot).find((item) => item.id === 'mcp-make-files')?.includedInNextTurn).toBe(true)
    expect(itemsOf(modernSnapshot).find((item) => item.id === 'make-context')?.includedInNextTurn).toBe(true)
  })

  it('новый Console mode сохраняет тот же эффективный контекст, что прежний Workspace в консоли', async () => {
    const legacy = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Legacy Console', assistantKind: 'console-reader' } })).json()
    await db.chat.setConversationAssistantMode(U, legacy.id, 'workspace')
    const modern = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Modern Console', assistantKind: 'console-reader' } })).json()
    expect(modern.assistantMode).toBe('console')
    const plain = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Plain chat' } })).json()
    expect((await inj({ method: 'PATCH', url: `/api/conversations/${plain.id}`, payload: { assistantMode: 'console' } })).statusCode).toBe(400)

    type SnapshotItem = {
      id: string
      title: string
      configured: boolean
      available: boolean
      includedInNextTurn: boolean
      enabled: boolean
      toggleable: boolean
    }
    const snapshotOf = async (id: string): Promise<{ groups: Array<{ items: SnapshotItem[] }> }> =>
      (await inj({ method: 'GET', url: `/api/conversations/${id}/context-snapshot` })).json()
    const legacySnapshot = await snapshotOf(legacy.id)
    const modernSnapshot = await snapshotOf(modern.id)
    const itemsOf = (snapshot: { groups: Array<{ items: SnapshotItem[] }> }): SnapshotItem[] =>
      snapshot.groups.flatMap((group) => group.items)
    const modeOf = (snapshot: { groups: Array<{ items: SnapshotItem[] }> }): SnapshotItem | undefined =>
      itemsOf(snapshot).find((item) => item.id === 'assistant-mode')
    const operationalSignature = (snapshot: { groups: Array<{ items: SnapshotItem[] }> }) =>
      itemsOf(snapshot)
        .filter((item) => item.id !== 'assistant-mode')
        .map(({ id, configured, available, includedInNextTurn, enabled, toggleable }) =>
          ({ id, configured, available, includedInNextTurn, enabled, toggleable }))

    expect(modeOf(legacySnapshot)?.title).toBe('Workspace')
    expect(modeOf(modernSnapshot)?.title).toBe('Console')
    expect(operationalSignature(modernSnapshot)).toEqual(operationalSignature(legacySnapshot))
  })

  it('в режиме планирования инструменты вида чата честно обещают только чтение', async () => {
    // Ход подключает консоль, Make и канбан с &ro=1 в режиме «Только
    // планирование» (turns.ts): чтение работает, запись отклоняется. Пункт
    // инструмента обязан сказать это до отправки, а не обещать полный доступ.
    const make = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Витрина', assistantKind: 'make' } })).json()
    const makeItem = async (): Promise<{ explanation: string; details?: Record<string, unknown> }> => {
      const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${make.id}/context-snapshot` })).json()
      return snapshot.groups.flatMap((group: { items: Array<{ id: string }> }) => group.items).find((item: { id: string }) => item.id === 'mcp-make-files')
    }
    // Make-чат без машины у админа идёт в выбранном режиме — по умолчанию не план.
    const before = await makeItem()
    expect(before.details?.['В режиме планирования']).toBe('только чтение')

    await inj({ method: 'PATCH', url: `/api/conversations/${make.id}`, payload: { execTarget: null, permissionMode: 'plan' } })
    const after = await makeItem()
    expect(after.explanation).toContain('только на чтение — запись отклоняется')
  })

  it('список выключаемых пунктов зафиксирован: новый тумблер требует решения', async () => {
    // «Фальшивый тумблер» ловится не поведением, а составом: пункт, который ход
    // не читает, всё равно попадает в disabledContext и выглядит рабочим.
    // Поэтому набор выключаемого зафиксирован здесь; расширяя его, надо сначала
    // научить ход (`turns.ts`) читать новый id — иначе тумблер будет врать.
    const project = await db.projects.createProject(U, { name: 'Состав тумблеров' })
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Состав', projectId: project.id } })).json()
    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    const ids = snapshot.groups
      .flatMap((group: { items: Array<{ id: string; toggleable: boolean }> }) => group.items)
      .filter((item: { toggleable: boolean }) => item.toggleable)
      .map((item: { id: string }) => item.id)
      .sort()
    expect(ids).toEqual([
      'instruction-console', 'instruction-explorer', 'instruction-git', 'instruction-image', 'instruction-questions', 'instruction-taskLaunch', 'instruction-video',
      'knowledge-mode',
      // Surface tools: turns.ts skips the server and denies the wildcard (browserToolsEnabled & co.).
      'mcp-browser-preview', 'mcp-console-pty',
      // mcp-history: turns.ts reads it (historyEnabled), see turns.test «honours the mcp-history context toggle».
      'mcp-history',
      'mcp-kanban-board',
      'mcp-kb-document', 'mcp-kb-search', 'mcp-kb-topics',
      'mcp-make-design', 'mcp-make-files',
      'mcp-remote-bash', 'mcp-remote-edit', 'mcp-remote-machines', 'mcp-remote-read',
      'personalization', 'project-binding', 'task-context'
    ])
  })

  type ToggleItem = {
    id: string
    toggleable: boolean
    enabled: boolean
    available: boolean
    includedInNextTurn: boolean
    effect?: 'prompt-block' | 'tool' | 'skill' | null
  }
  type ToggleSnapshot = { items: ToggleItem[]; blocks: string[]; disallowed: string[] }

  const assertDeclaredToggleEffect = (
    item: ToggleItem,
    before: ToggleSnapshot,
    after: ToggleSnapshot,
    selectedSkills: string[],
    disabledIds: Iterable<string>
  ): void => {
    expect(item.effect, `тумблер «${item.id}» не объявил effect`).toBeTruthy()
    if (item.effect === 'tool') {
      const tool = toolNameForContextId(item.id)
      if (tool) {
        expect(after.disallowed, `тумблер «${item.id}» не запретил инструмент ${tool}`).toContain(tool)
        return
      }
      const beforeKb = before.items.filter((entry) => entry.id.startsWith('mcp-kb-') && entry.includedInNextTurn)
      const afterIds = new Set(after.items.filter((entry) => entry.includedInNextTurn).map((entry) => entry.id))
      expect(beforeKb.length > 0 && beforeKb.every((entry) => !afterIds.has(entry.id)), `тумблер «${item.id}» не отключил инструменты БЗ`).toBe(true)
      return
    }
    if (item.effect === 'skill') {
      const skill = skillNameForContextId(item.id)
      expect(skill, `тумблер «${item.id}» не содержит имя навыка`).toBeTruthy()
      expect(enabledContextSkills(selectedSkills, disabledIds), `тумблер «${item.id}» не исключил навык ${skill}`).not.toContain(skill)
      return
    }
    if (item.effect === 'prompt-block' && before.blocks.includes(item.id)) {
      // Настроенный пункт может не дать блока из-за пустых пользовательских
      // данных. Но если блок был, после выключения именно этого id его быть не должно.
      expect(after.blocks.includes(item.id), `тумблер «${item.id}» не убрал блок промпта`).toBe(false)
    }
  }

  // @testCase TC-2
  it('инвариант тумблеров называет id пункта с ложным эффектом', () => {
    const item: ToggleItem = { id: 'broken-item', toggleable: true, enabled: true, available: true, includedInNextTurn: true, effect: 'prompt-block' }
    const snapshot: ToggleSnapshot = { items: [item], blocks: ['broken-item'], disallowed: [] }
    expect(() => assertDeclaredToggleEffect(item, snapshot, snapshot, [], [])).toThrow('broken-item')
  })

  // @testCase TC-1
  // @testCase TC-3
  it('каждый тумблер снимка делает ровно то, что объявил', async () => {
    // Инвариант против «фальшивых тумблеров»: проверяем не служебный
    // includedInNextTurn, а реальную поверхность каждого объявленного эффекта.
    const selectedSkills = ['typescript']
    const project = await db.projects.createProject(U, { name: 'Проект инварианта', skills: selectedSkills })
    const agent = await db.machines.createAgent(U, 'Машина инварианта')
    await db.machines.setAgentPolicy(U, agent.id, {
      allowedDirs: ['/repo'],
      allowNetwork: true,
      allowWrite: true,
      denyPatterns: [],
      allowPatterns: [],
      skills: [{ name: selectedSkills[0], command: 'npm test' }]
    })
    await db.machines.linkMachine(U, project.id, agent.id)
    await db.machines.setProjectMachinePath(U, project.id, agent.id, '/repo')
    vi.spyOn(agentRegistry, 'isOnline').mockReturnValue(true)
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Все тумблеры', projectId: project.id } })).json()
    const snapshotOf = async (): Promise<ToggleSnapshot> => {
      const value = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
      return {
        items: value.groups.flatMap((group: { items: ToggleItem[] }) => group.items),
        blocks: (value.promptPreview.blocks as Array<{ itemIds: string[] }>).flatMap((block) => block.itemIds),
        disallowed: value.disallowedTools as string[]
      }
    }
    const before = await snapshotOf()
    const toggleable = before.items.filter((item) => item.toggleable && item.enabled)
    expect(toggleable.length).toBeGreaterThan(3)
    expect(toggleable.some((item) => item.effect === 'prompt-block')).toBe(true)
    expect(toggleable.some((item) => item.effect === 'tool')).toBe(true)
    expect(toggleable.some((item) => item.effect === 'skill')).toBe(true)

    // knowledge-mode проверяем отдельно: массовое выключение mcp-kb-* иначе
    // могло бы замаскировать его собственный эффект.
    const knowledge = toggleable.find((item) => item.id === 'knowledge-mode')
    expect(knowledge).toBeDefined()
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/knowledge-mode`, payload: { enabled: false } })
    const withoutKnowledge = await snapshotOf()
    assertDeclaredToggleEffect(knowledge!, before, withoutKnowledge, selectedSkills, ['knowledge-mode'])
    await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/knowledge-mode`, payload: { enabled: true } })

    // POST остаются последовательными: один разговор не должен получать гонку
    // disabledContext. Полный дорогой снимок после каждого POST больше не нужен.
    for (const item of toggleable) {
      const response = await inj({ method: 'POST', url: `/api/conversations/${created.id}/context/${item.id}`, payload: { enabled: false } })
      expect(response.statusCode, `не удалось выключить тумблер «${item.id}»`).toBe(200)
    }
    const after = await snapshotOf()
    const disabledIds = toggleable.map((item) => item.id)
    for (const item of toggleable) {
      if (item.id !== 'knowledge-mode') assertDeclaredToggleEffect(item, before, after, selectedSkills, disabledIds)
    }
  })

  it('показывает автопилот ассистента и следует за его переключением', async () => {
    const project = await db.projects.createProject(U, { name: 'Проект автопилота' })
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'С доской', projectId: project.id } })).json()
    const autonomyItem = async (): Promise<{ title: string; details?: Record<string, unknown> } | undefined> => {
      const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
      return snapshot.groups
        .flatMap((group: { items: Array<{ id: string; title: string; details?: Record<string, unknown> }> }) => group.items)
        .find((item: { id: string }) => item.id === 'assistant-autonomy')
    }
    // По умолчанию автопилот включён — так же читает и сам kanban-MCP.
    expect((await autonomyItem())?.title).toContain('изменения без подтверждения')

    await inj({ method: 'POST', url: `/api/conversations/${created.id}/assistant-autonomy`, payload: { autonomy: 'confirm' } })
    const after = await autonomyItem()
    expect(after?.title).toContain('каждое изменение спрашивается')
    expect(after?.details?.['Значение']).toBe('confirm')
  })

  it('в чате без проекта автопилота нет: доски у него не бывает', async () => {
    const created = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Без проекта' } })).json()
    const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${created.id}/context-snapshot` })).json()
    const items = snapshot.groups.flatMap((group: { items: Array<{ id: string }> }) => group.items)
    expect(items.some((item: { id: string }) => item.id === 'assistant-autonomy')).toBe(false)
  })

  it('перечисляет инструменты вида чата и позволяет исключить их из режима', async () => {
    const plain = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Обычный' } })).json()
    const make = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'Витрина', assistantKind: 'make' } })).json()
    const tools = async (id: string): Promise<Record<string, { available: boolean; toggleable: boolean; lockReason?: string | null }>> => {
      const snapshot = (await inj({ method: 'GET', url: `/api/conversations/${id}/context-snapshot` })).json()
      const items = snapshot.groups.flatMap((group: { items: Array<{ id: string; available: boolean; toggleable: boolean; lockReason?: string | null }> }) => group.items)
      return Object.fromEntries(items.filter((item: { id: string }) => item.id.startsWith('mcp-'))
        .map((item: { id: string; available: boolean; toggleable: boolean; lockReason?: string | null }) => [item.id, item]))
    }

    const plainTools = await tools(plain.id)
    // В обычном чате модель ходит браузером превью, но не правит файлы Make.
    expect(plainTools['mcp-browser-preview']?.available).toBe(true)
    expect(plainTools['mcp-make-files']?.available).toBe(false)
    expect(plainTools['mcp-console-pty']?.available).toBe(false)

    const makeTools = await tools(make.id)
    // В Make: файлы проекта — да; браузер доступен через окно стенда, привязанное к Chromium.
    expect(makeTools['mcp-make-files']?.available).toBe(true)
    expect(makeTools['mcp-browser-preview']?.available).toBe(true)

    // Вид чата определяет доступность, а мод/разговор — включён ли
    // доступный инструмент. Это обычный источник, пока его явно не добавили
    // в Required.
    expect(plainTools['mcp-browser-preview']).toMatchObject({ toggleable: true, lockReason: null })
    const attempt = await inj({ method: 'POST', url: `/api/conversations/${plain.id}/context/mcp-browser-preview`, payload: { enabled: false } })
    expect(attempt.statusCode).toBe(200)
    const after = (await attempt.json()).groups
      .flatMap((group: { items: Array<{ id: string; enabled: boolean; includedInNextTurn: boolean }> }) => group.items)
      .find((item: { id: string }) => item.id === 'mcp-browser-preview')
    expect(after).toMatchObject({ enabled: false, includedInNextTurn: false })
    expect((await attempt.json()).disallowedTools).toContain('mcp__browser__*')

    // Required без явно выбранных MCP разворачивается в реальный deny-list,
    // а не только рисует выключенные строки в инспекторе.
    await inj({ method: 'POST', url: `/api/conversations/${plain.id}/context/mcp-browser-preview`, payload: { enabled: true } })
    const required = await inj({ method: 'POST', url: `/api/conversations/${plain.id}/context/required-only`, payload: { enabled: false } })
    expect(required.statusCode).toBe(200)
    expect(required.json().disallowedTools).toEqual(expect.arrayContaining([
      'mcp__remote__machines',
      'mcp__remote__read',
      'mcp__remote__edit',
      'mcp__remote__bash',
      'mcp__browser__*',
      'mcp__console__*',
      'mcp__make__*',
      'mcp__make_design_*__*',
      'mcp__kanban__*'
    ]))

    // Только явный выбор в Required делает MCP обязательным и снимает deny.
    const settings = await db.settings.getSettings(U)
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...settings, requiredContextItems: ['mcp-browser-preview'] } })
    const inherited = (await inj({ method: 'GET', url: `/api/conversations/${plain.id}/context-snapshot` })).json()
    expect(inherited.disallowedTools).not.toContain('mcp__browser__*')
    expect(inherited.groups.flatMap((group: { items: Array<{ id: string }> }) => group.items)
      .find((item: { id: string }) => item.id === 'mcp-browser-preview'))
      .toMatchObject({ configurable: true, toggleable: false, enabled: true, lockReason: 'required' })
  })

})
