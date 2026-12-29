import { describe, expect, it, vi } from 'vitest'
import type { LlmAttachment, LlmClient, LlmRequest, StageRequest } from '@voicechat/shared'
import { TurnBudget } from '../turnRecovery.js'
import { TurnStages } from '../turnStages.js'
import { THREAD_BUSY_MESSAGE } from '../llm/sinks.js'
import { changeCode, pageNames, earlierLogin, loginOf, parseEdits, pinnedPlaces, reviewText, worthOneCall, writesWholeEdits, type StandCodeAccess } from './codeChange.js'

const EDIT = '@@@ src/a.ts\n<<<<<<< НАЙТИ\none\n=======\ntwo\n>>>>>>>\nИТОГ: Готово.\nСТРАНИЦА: открой главную'
const GATE = '{"kind":"change","stand":2,"context":"не трогай b","check":true}'
const FIRST = '{"files":["src/a.ts"],"patterns":["one"]}'
const PLACES = '{"summary":"s","places":[{"path":"src/a.ts","from":1,"to":2}],"texts":[],"missing":[]}'

function setup(answers: Record<string, string[]>, access: Partial<StandCodeAccess> = {}, page?: string[], text = 'Поменяй one на two', conversationId?: string, images?: () => Promise<LlmAttachment[] | undefined>, sure?: boolean) {
  const requests: LlmRequest[] = [], rows: Array<{ title?: string; request?: StageRequest }> = []
  // Most cases are about other steps: there the second look finds nothing.
  const target = (model: string) => {
    let calls = 0
    const client: LlmClient = { send(request, handlers) {
      const review = request.prompt === reviewText && !answers[model]?.[0]?.startsWith('СВЕРКА:')
      if (!review) requests.push(request)
      const text = review ? 'ГОТОВО' : answers[model]?.shift()?.replace(/^СВЕРКА:/, '')
      if (text === 'ОБРЫВ') { handlers.onSession?.('lost'); handlers.onError('Соединение с исполнителем Codex оборвалось до конца ответа — ход остановлен.'); return { cancel() {} } }
      if (text === 'ЗАНЯТ') { handlers.onError(THREAD_BUSY_MESSAGE); return { cancel() {} } }
      if (text === '429') { handlers.onError('Reconnecting... 1/5 (exceeded retry limit, last status: 429 Too Many Requests)'); return { cancel() {} } }
      if (text === undefined || text === 'ОШИБКА') { handlers.onError('no answer'); return { cancel() {} } }
      calls++
      handlers.onSession?.('session-' + model)
      const thread = { inputTokens: 100 * calls, cacheReadTokens: 50 * (calls - 1), outputTokens: 10 * calls, cacheCreationTokens: 0 }
      handlers.onDone(text, { ...thread, codexThreadUsage: thread })
      return { cancel() {} }
    } }
    return { provider: 'codex' as const, model, client }
  }
  const code = vi.fn<StandCodeAccess['code']>(async (_user, _stand, input) => input.op === 'apply' ? { done: input.edits.map(item => item.path), bad: [] } : { text: 'код', hits: '', tree: '' })
  const check = vi.fn<StandCodeAccess['check']>(async () => ({ ok: true, runs: [{ check: 'tests', dir: '.', status: 'ok', total: 3 }] }))
  const look = page && vi.fn(async () => ({ status: 'done' as const, text: page.shift()! }))
  const result = changeCode({
    userId: 'u', text, conversationId, images, sure, busyPauseMs: 1, history: '', stands: [{ number: 2, name: 'Стенд', machineId: 'm', folder: '/s' }],
    access: { code, check, ...access }, dispatcher: target('luna'), reader: target('terra'), editor: target('astra'), page: look,
    stages: new TurnStages('c', 't', async stage => { rows.push(stage) }, () => {}), budget: new TurnBudget(), builtin: () => '', mask: value => value
  })
  return { result, requests, rows, code, check, look }
}

describe('one-call code change', () => {
  it.each([['Сделай кнопку синей, остальное не меняй', true], ['Поправь отступ в шапке', true], ['Объясни, как это устроено. Код не меняй.', false],
    ['Почему кнопка серая?', false], ['да', false], ["Explain it, don't change the code", false]])('asks the gate about «%s»: %s', (text, worth) => {
    expect(worthOneCall(text)).toBe(worth)
  })

  it('trusts whole edits only to the measured families of models', () => {
    expect(['gpt-6.3-astra', 'opus[1m]', 'claude-sonnet-5-6', 'gemma-4-31b', 'inkling-2-mini-direct', ''].map(writesWholeEdits)).toEqual([true, true, true, false, false, false])
  })

  it('reads edits, also for a new file', () => {
    expect(parseEdits('@@@ a.ts\n<<<<<<< НАЙТИ\nx\n=======\n>>>>>>>\n@@@ b.ts\n<<<<<<< НАЙТИ\n=======\ny\n>>>>>>>')).toEqual([
      { path: 'a.ts', find: 'x\n', put: '' }, { path: 'b.ts', find: '', put: 'y\n' }])
    expect(parseEdits('@@@ a.ts\n<<<<<<< НАЙТИ ВСЕ\nx\n=======\ny\n>>>>>>>')).toEqual([{ path: 'a.ts', find: 'x\n', put: 'y\n', all: true }])
  })

  it('tells the page check how to sign in, wherever the request says it', async () => {
    const text = 'Сделай кнопку синей. ' + 'Подробности просьбы. '.repeat(90) + 'Работай только в стенде 2. Приложение уже запущено, тестовый вход admin / 123; других нет.'
    const run = setup({ luna: [GATE], terra: [FIRST, PLACES], astra: [EDIT] }, {}, ['ПРОШЛО: видно'], text)
    expect(await run.result).toMatchObject({ done: true })
    expect(run.look).toHaveBeenCalledWith(expect.objectContaining({ task: expect.stringContaining('тестовый вход admin / 123') }))
    expect(loginOf('Сделай кнопку синей. Добавь тест.')).toBe('')
  })

  it('takes the login given earlier only for the same stand', () => {
    const said = ['Покажи список', 'На проде пароль другой: secret-1.', 'Стенд 12. Тестовый вход other / 9.', 'Объясни список бесед в стенде №2.\nТестовый вход admin / 123; перезапуск не нужен.']
    expect(earlierLogin(said, { number: 2 })).toBe('Тестовый вход admin / 123;')
    expect(earlierLogin(said, { number: 1 })).toBe('')
    expect(earlierLogin(['http://localhost:31273 — пароль 123'], { number: 7, url: 'http://localhost:31273/#/chat' })).toContain('123')
  })

  it('finds, edits and checks in four calls without the conversation', async () => {
    const run = setup({ luna: [GATE], terra: [FIRST, PLACES], astra: [EDIT] }, {}, ['ПРОШЛО: видно'])
    const result = await run.result
    expect(result).toMatchObject({ done: true })
    expect(result.done && result.text).toContain('пройдено тестов: 3')
    expect(run.requests.map(item => item.model)).toEqual(['luna', 'terra', 'terra', 'astra'])
    expect(run.requests[3]!.prompt).toContain('не трогай b')
    // The login and the address may have been given in an earlier message.
    expect(run.look).toHaveBeenCalledWith(expect.objectContaining({ task: expect.stringContaining('не трогай b') }))
    expect(run.rows.map(row => row.title)).toEqual(['Разбор просьбы', 'Поиск: какие файлы смотреть', 'Поиск: точные места', 'Правка', 'Сверка с просьбой'])
    const given = run.rows.map(row => row.request!)
    expect(given.map(item => item.history)).toEqual([true, false, false, false, false])
    // The check continues the thread of the edit: the request and the instructions are already there.
    expect(given.map(item => item.userMessage)).toEqual([true, true, true, true, false])
    expect(given.map(item => item.continued)).toEqual([false, false, false, false, true])
    expect(given[1].instructions).toBe(given[2].instructions)
    expect(given[3].instructions).toBe(given[4].instructions)
    expect(new Set(given.map(item => item.instructions)).size).toBe(3)
    expect(run.requests.every(item => item.textOnly && item.executionDisabled)).toBe(true)
    expect(run.requests.map(item => !!item.keepSession)).toEqual([false, false, false, true])
  })

  it('starts the first search together with the gate once the dispatcher chose a change', async () => {
    const run = setup({ luna: [GATE], terra: [FIRST, PLACES], astra: [EDIT] }, {}, ['ПРОШЛО: видно'], undefined, undefined, undefined, true)
    expect(await run.result).toMatchObject({ done: true })
    // The search did not wait for the context of the gate; the steps after it got it.
    expect(run.requests.map(item => item.model)).toEqual(['luna', 'terra', 'terra', 'astra'])
    expect(run.requests[1]!.prompt).not.toContain('не трогай b')
    expect(run.requests[2]!.prompt).toContain('не трогай b')
    const refused = setup({ luna: ['{"kind":"forward","reason":"вопрос"}'], terra: [FIRST] }, {}, undefined, undefined, undefined, undefined, true)
    // The search that turned out unneeded is still paid for in the turn.
    expect(await refused.result).toMatchObject({ done: false, usage: { inputTokens: 200 } })
    expect(refused.requests).toHaveLength(2)
    // The number in the request names another stand, so there is nothing to start early.
    const other = setup({ luna: ['{"kind":"forward"}'], terra: [FIRST] }, {}, undefined, 'Стенд 7. Поменяй one на two', undefined, undefined, true)
    await other.result
    expect(other.requests).toHaveLength(1)
  })

  it('completes the edit when the second look finds a missed part and checks it again', async () => {
    const run = setup({ luna: [GATE], terra: [FIRST, PLACES], astra: [EDIT, 'СВЕРКА:ПУТЬ:\nсервер: steps → summary\nНУЖНО: src/b.ts', EDIT.replace('ИТОГ: ', 'ИТОГ: Полностью. ')] }, {}, ['ПРОШЛО'])
    const result = await run.result
    expect(result.done && result.text).toContain('Полностью.')
    expect(run.requests.at(-2)!.prompt).toBe(reviewText)
    expect(run.check).toHaveBeenCalledTimes(1)
    expect(run.look).toHaveBeenCalledTimes(1)
  })

  it('continues the thread of the last change and shows what others changed since', async () => {
    const code = vi.fn<StandCodeAccess['code']>(async (_user, _stand, input) => input.op === 'apply' ? { done: input.edits.map(item => item.path), bad: [] }
      : input.op === 'since' ? { files: ['src/a.ts'], text: '=== src/a.ts\n+мой текст' } : { text: '=== src/b.ts:1-9\nкод', hits: '', tree: '' })
    expect(await setup({ luna: [GATE], terra: [FIRST, PLACES], astra: [EDIT] }, { code }, undefined, undefined, 'same').result).toMatchObject({ done: true })
    expect(code).toHaveBeenLastCalledWith('u', expect.anything(), { op: 'mark', key: 'same', files: ['src/a.ts', 'src/b.ts'] })
    const next = setup({ luna: [GATE.replace('}', ',"same":true}')], astra: [EDIT] }, { code }, undefined, 'Теперь три', 'same')
    expect(await next.result).toMatchObject({ done: true })
    expect(next.requests.map(item => item.model)).toEqual(['luna', 'astra'])
    expect(next.requests[0]!.prompt).toContain('прошлая правка: Готово. Файлы: src/a.ts')
    expect(next.requests[1]).toMatchObject({ sessionId: 'session-astra', prompt: expect.stringContaining('+мой текст') })
    // Another conversation knows nothing about it, and another place is searched anew.
    expect(setup({ luna: [GATE.replace('}', ',"same":true}')], terra: [FIRST, PLACES], astra: [EDIT] }, { code }, undefined, undefined, 'other').requests[0]!.prompt).not.toContain('прошлая правка')
    const elsewhere = setup({ luna: [GATE], terra: [FIRST, PLACES], astra: [EDIT] }, { code }, undefined, undefined, 'same')
    await elsewhere.result
    expect(elsewhere.requests.at(-1)!.sessionId).toBeNull()
  })

  it('searches again when the thread of the last change is lost', async () => {
    const code = vi.fn<StandCodeAccess['code']>(async (_user, _stand, input) => input.op === 'apply' ? { done: input.edits.map(item => item.path), bad: [] }
      : input.op === 'since' ? { files: [], text: '' } : { text: 'код', hits: '', tree: '' })
    await setup({ luna: [GATE], terra: [FIRST, PLACES], astra: [EDIT] }, { code }, undefined, undefined, 'lost').result
    const next = setup({ luna: [GATE.replace('}', ',"same":true}')], terra: [FIRST, PLACES], astra: ['ОШИБКА', EDIT] }, { code }, undefined, undefined, 'lost')
    expect(await next.result).toMatchObject({ done: true })
    expect(next.requests.map(item => [item.model, item.sessionId])).toEqual([['luna', null], ['astra', 'session-astra'], ['terra', null], ['terra', null], ['astra', null]])
  })

  it('waits for the thread of the last change instead of searching again', async () => {
    const code = vi.fn<StandCodeAccess['code']>(async (_user, _stand, input) => input.op === 'apply' ? { done: input.edits.map(item => item.path), bad: [] }
      : input.op === 'since' ? { files: [], text: '' } : { text: 'код', hits: '', tree: '' })
    await setup({ luna: [GATE], terra: [FIRST, PLACES], astra: [EDIT] }, { code }, undefined, undefined, 'ending').result
    const next = setup({ luna: [GATE.replace('}', ',"same":true}')], astra: ['ЗАНЯТ', EDIT] }, { code }, undefined, undefined, 'ending')
    expect(await next.result).toMatchObject({ done: true })
    expect(next.requests.map(item => [item.model, item.sessionId])).toEqual([['luna', null], ['astra', 'session-astra'], ['astra', 'session-astra']])
  })

  it('repeats a step once when the connection lost its answer', async () => {
    const run = setup({ luna: [GATE], terra: [FIRST, 'ОБРЫВ', PLACES], astra: ['ОБРЫВ', EDIT] })
    expect(await run.result).toMatchObject({ done: true })
    expect(run.requests.map(item => [item.model, item.sessionId])).toEqual([['luna', null], ['terra', null], ['terra', null], ['terra', null], ['astra', null], ['astra', null]])
    const down = setup({ luna: [GATE], terra: [FIRST, 'ОБРЫВ', 'ОБРЫВ', 'ОБРЫВ'], astra: ['ОБРЫВ', 'ОБРЫВ', PLACES, EDIT] })
    expect(await down.result).toMatchObject({ done: false })
    expect(down.code).not.toHaveBeenCalledWith('u', expect.anything(), expect.objectContaining({ op: 'apply' }))
  })

  it('repeats a refused second look and says when it did not happen', async () => {
    const again = setup({ luna: [GATE], terra: [FIRST, PLACES], astra: [EDIT, 'СВЕРКА:429', 'СВЕРКА:' + EDIT.replace('ИТОГ: ', 'ИТОГ: Полностью. ')] })
    const done = await again.result
    expect(done.done && done.text).toContain('Полностью.')
    expect(done.done && done.text).not.toContain('не выполнена')
    expect(again.requests.filter(item => item.prompt === reviewText)).toHaveLength(2)
    const refused = setup({ luna: [GATE], terra: [FIRST, PLACES], astra: [EDIT, 'СВЕРКА:429', 'СВЕРКА:429'] })
    const result = await refused.result
    expect(result.done && result.text).toContain('Сверка правки с просьбой не выполнена')
  })

  const shot: LlmAttachment = { serverPath: 'storage:a.png', runnerName: 'input-0.jpg', dataBase64: '/9j/' }
  it('turns a screenshot into words once and never sends it to the editor', async () => {
    const run = setup({ luna: [GATE], terra: ['{"clear":true,"text":"Раздел «Чаты», кнопка «Новый чат»"}', FIRST, PLACES], astra: [EDIT] }, {}, undefined, 'Поправь отступ, как на снимке', undefined, async () => [shot])
    expect(await run.result).toMatchObject({ done: true })
    // The gate starts beside the picture and knows there is one; only the reader receives it.
    expect(run.requests.map(item => [item.model, item.attachments?.length ?? 0])).toEqual([['luna', 0], ['terra', 1], ['terra', 0], ['terra', 0], ['astra', 0]])
    expect(run.requests[0]!.prompt).toContain('приложен снимок')
    expect(run.code.mock.calls[0]![2]).toMatchObject({ op: 'map', task: expect.stringContaining('кнопка «Новый чат»') })
  })
  it.each([['the picture itself is needed', async () => [shot], ['{"clear":false}']], ['the attachment is not a picture', async () => undefined, []]])('goes the ordinary way when %s', async (_name, images, terra) => {
    const run = setup({ luna: [GATE], terra: [...terra] }, {}, undefined, 'Сделай как на снимке', undefined, images)
    expect(await run.result).toMatchObject({ done: false })
    expect(run.code).not.toHaveBeenCalled()
  })

  it('leaves unclear requests to the ordinary route before reading any code', async () => {
    const run = setup({ luna: ['{"kind":"forward","reason":"вопрос"}'] })
    expect(await run.result).toMatchObject({ done: false, reason: 'вопрос', note: undefined })
    expect(run.code).not.toHaveBeenCalled()
  })

  it('asks the chosen model when the cheap one finds nothing', async () => {
    const run = setup({ luna: [GATE], terra: [FIRST, '{"places":[]}'], astra: [PLACES, EDIT] })
    expect(await run.result).toMatchObject({ done: true })
    expect(run.requests.map(item => item.model)).toEqual(['luna', 'terra', 'terra', 'astra', 'astra'])
  })

  it('shows the files the cheap model names before asking the chosen one', async () => {
    const run = setup({ luna: [GATE], terra: [FIRST, '{"places":[],"missing":["ui/List.tsx — разметка","стили"]}', PLACES], astra: [EDIT] }, {
      code: vi.fn<StandCodeAccess['code']>(async (_user, _stand, input) => input.op === 'apply' ? { done: ['src/a.ts'], bad: [] } : { text: input.op === 'look' ? 'вид ' + input.files : 'код', files: input.op === 'look' ? input.files : undefined }) })
    expect(await run.result).toMatchObject({ done: true })
    expect(run.requests.map(item => item.model)).toEqual(['luna', 'terra', 'terra', 'terra', 'astra'])
    expect(run.requests[3]).toMatchObject({ sessionId: 'session-terra', prompt: expect.stringContaining('вид ui/List.tsx') })
  })

  it('opens the picked element without the first search call', async () => {
    const text = 'Измени элемент main#app > div.vinner > div.mode-menu.model-speed-menu:nth-of-type(2) («gpt») (VoiceBar, packages/ui/src/VoiceBar.tsx:1446): открывай справа'
    expect(pinnedPlaces(text)).toEqual([{ path: 'packages/ui/src/VoiceBar.tsx', line: 1446 }])
    expect(pageNames(text)).toEqual(['VoiceBar', 'model-speed-menu', 'mode-menu', 'vinner'])
    const run = setup({ luna: [GATE], terra: [PLACES], astra: [EDIT] }, {
      code: vi.fn<StandCodeAccess['code']>(async (_user, _stand, input) => input.op === 'apply' ? { done: ['src/a.ts'], bad: [] } : { text: input.op === 'fetch' ? 'меню' : 'код', files: input.op === 'look' ? input.files : undefined }) }, undefined, text)
    expect(await run.result).toMatchObject({ done: true })
    expect(run.requests.map(item => item.model)).toEqual(['luna', 'terra', 'astra'])
    expect(run.requests[1]!.prompt).toContain('указал пользователь:\nменю')
  })

  it('continues one thread for missing code and failed checks and counts it once', async () => {
    const check = vi.fn<StandCodeAccess['check']>().mockResolvedValueOnce({ ok: false, failures: [{ path: 'src/a.test.ts', line: 3, test: 't', message: 'expected two' }] }).mockResolvedValue({ ok: true })
    const run = setup({ luna: [GATE], terra: [FIRST, PLACES], astra: ['НУЖНО: src/b.ts:1-5 ;; helper', EDIT, EDIT] }, { check })
    const result = await run.result
    expect(result).toMatchObject({ done: true })
    expect(run.code).toHaveBeenCalledWith('u', expect.anything(), expect.objectContaining({ op: 'fetch', asks: ['src/b.ts:1-5', 'helper'] }))
    expect(run.requests.slice(3).map(item => item.sessionId)).toEqual([null, 'session-astra', 'session-astra'])
    expect(run.requests[5]!.prompt).toContain('expected two')
    // astra: 300 total, 100 of them cached; luna 100; two separate terra threads: 100 and 200 with 50 cached.
    expect(result.usage).toMatchObject({ inputTokens: 600, cacheReadTokens: 200, outputTokens: 80 })
  })

  it('runs the changed tests when the related ones do not fit the limit', async () => {
    const check = vi.fn<StandCodeAccess['check']>()
      .mockResolvedValueOnce({ ok: false, runs: [{ check: 'types', dir: '.', status: 'ok' }, { check: 'tests', dir: '.', status: 'timeout' }] })
      .mockResolvedValue({ ok: true, runs: [{ check: 'tests', dir: '.', status: 'ok', total: 2 }] })
    const run = setup({ luna: [GATE], terra: [FIRST, PLACES], astra: [EDIT.replace('src/a.ts', 'src/a.test.ts')] }, {
      check, code: vi.fn<StandCodeAccess['code']>(async (_user, _stand, input) => input.op === 'apply' ? { done: ['src/a.test.ts'], bad: [] } : input.op === 'tests' ? { files: ['src/old.test.ts'] } : { text: 'код', hits: '', tree: '' })
    })
    const result = await run.result
    expect(result.done && result.text).toContain('типы проверены, пройдены только ближайшие к правке тесты: 2')
    expect(check).toHaveBeenLastCalledWith('u', expect.anything(), ['src/a.test.ts', 'src/old.test.ts'], ['tests'])
  })

  it('reports unfinished tests instead of doing the change again', async () => {
    const check = vi.fn<StandCodeAccess['check']>()
      .mockResolvedValue({ ok: false, runs: [{ check: 'types', dir: '.', status: 'ok' }, { check: 'tests', dir: '.', status: 'timeout' }] })
    const result = await setup({ luna: [GATE], terra: [FIRST, PLACES], astra: [EDIT.replace('src/a.ts', 'src/a.test.ts')] }, { check }).result
    expect(result.done && result.text).toContain('типы проверены, тесты не завершены')
    expect(result.done && result.text).not.toContain('пройдено тестов')
  })

  it('tells the ordinary route what is already written when checks keep failing', async () => {
    const check = vi.fn(async () => ({ ok: false, errors: [{ path: 'src/a.ts', line: 1, column: 1, code: 'TS1', message: 'bad', changed: true }] }))
    const result = await setup({ luna: [GATE], terra: [FIRST, PLACES], astra: [EDIT, EDIT, EDIT, EDIT] }, { check }).result
    expect(result).toMatchObject({ done: false, reason: 'Проверка не пройдена' })
    expect(!result.done && result.note).toMatch(/src\/a\.ts[\s\S]*bad/)
    expect(check).toHaveBeenCalledTimes(4)
  })

  it('repairs what the page check found', async () => {
    const run = setup({ luna: [GATE], terra: [FIRST, PLACES], astra: [EDIT, 'НУЖНО: src/c.ts', EDIT] }, {}, ['НЕ ПРОШЛО: пусто', 'ПРОШЛО'])
    expect(await run.result).toMatchObject({ done: true })
    expect(run.code).toHaveBeenCalledWith('u', expect.anything(), expect.objectContaining({ op: 'fetch', asks: ['src/c.ts'] }))
    expect(run.look).toHaveBeenCalledTimes(2)
  })

  it('reports a page that still fails instead of starting an expensive search', async () => {
    const run = setup({ luna: [GATE], terra: [FIRST, PLACES], astra: [EDIT, 'ИТОГ: На стенде выключены проекты.'] }, {}, ['НЕ ПРОШЛО: нет полей'])
    const result = await run.result
    expect(result.done && result.text).toMatch(/⚠️ Проверка страницы\. НЕ ПРОШЛО: нет полей[\s\S]*выключены проекты/)
    expect(run.look).toHaveBeenCalledTimes(1)
  })
})
