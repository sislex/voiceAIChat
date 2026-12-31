import { describe, expect, it, vi } from 'vitest'
import type { LlmClient, LlmRequest } from '@voicechat/shared'
import { TurnBudget } from '../turnRecovery.js'
import { TurnStages } from '../turnStages.js'
import { answerFromCode, answerFromPage, answerFromTalk, needsChromium, standOf } from './codeAnswer.js'
import type { StandCodeAccess } from './codeChange.js'

const stand = { number: 6, name: 'Стенд', machineId: 'm', folder: '/s' }
function setup(answers: Record<string, string[]>, text = 'Где в стенде 6 рисуется список?', stands = [stand]) {
  const requests: LlmRequest[] = []
  const target = (model: string) => ({ provider: 'codex' as const, model, client: { send(request, handlers) {
    requests.push(request)
    const text = answers[model]?.shift()
    if (text === undefined) handlers.onError('no answer')
    else { handlers.onSession?.('session-' + model); handlers.onDone(text, { inputTokens: 10, outputTokens: 1 }) }
    return { cancel() {} }
  } } satisfies LlmClient })
  const code = vi.fn<StandCodeAccess['code']>(async (_user, _stand, input) => ({ text: 'код ' + input.op, hits: '', tree: '' }))
  const result = answerFromCode({ userId: 'u', text, history: 'Из переписки:\nПользователь: ранее', style: 'Коротко', stands, access: { code }, reader: target('terra'), editor: target('astra'),
    stages: new TurnStages('c', 't', async () => {}, () => {}), budget: new TurnBudget(), builtin: () => '', mask: value => value })
  return { result, requests, code }
}
const FIRST = '{"files":["a.tsx"],"patterns":["list"]}', PLACES = '{"places":[{"path":"a.tsx","from":10,"to":400}],"missing":[]}'

describe('answer from the code without tools', () => {
  it('finds with the cheap model and answers with the chosen one in one call', async () => {
    const { result, requests, code } = setup({ terra: [FIRST, PLACES], astra: ['Список рисует A.'] })
    expect(await result).toMatchObject({ done: true, text: 'Список рисует A.' })
    expect(requests.map(item => item.model)).toEqual(['terra', 'terra', 'astra'])
    // A place longer than allowed is cut.
    expect(code.mock.calls.at(-1)![2]).toMatchObject({ op: 'fetch', asks: ['a.tsx:10-170'] })
    expect(requests[2]!.prompt).toContain('ранее')
    expect(requests[2]!.systemPrompt).toContain('Коротко')
    expect(requests[2]!).toMatchObject({ textOnly: true, executionDisabled: true })
  })

  it('shows more code once and then leaves the question to the ordinary route', async () => {
    expect(await setup({ terra: [FIRST, PLACES], astra: ['НУЖНО: b.tsx:1-20', 'Рисует B.'] }).result).toMatchObject({ done: true, text: 'Рисует B.' })
    expect(await setup({ terra: [FIRST, PLACES], astra: ['НУЖНО: b.tsx:1-20', 'НУЖНО: нет'] }).result).toMatchObject({ done: false, usage: { inputTokens: expect.any(Number) } })
    expect(await setup({ terra: [FIRST, '{"places":[],"missing":[]}'] }).result).toMatchObject({ done: false })
    expect(await setup({ terra: ['не знаю'] }).result).toMatchObject({ done: false })
  })

  it('takes the named stand and never guesses between several', () => {
    const other = { ...stand, number: 7 }
    expect(standOf('Где список?', [stand])).toBe(stand)
    expect(standOf('Где список?', [stand, other])).toBeUndefined()
    expect(standOf('Список в стенде №7', [stand, other])).toBe(other)
    expect(standOf('Сравни стенд 6 и стенд 7', [stand, other])).toBeUndefined()
    expect(standOf('Список в стенде 8', [stand])).toBeUndefined()
  })

  it('answers about a page from the report of a cheap check and gives it the login named earlier', async () => {
    const run = (report: string, reply = 'Кнопка работает.') => {
      const requests: LlmRequest[] = [], page = vi.fn(async () => ({ status: 'done' as const, text: report }))
      const editor = { provider: 'codex' as const, model: 'astra', client: { send(request, handlers) { requests.push(request); handlers.onDone(reply); return { cancel() {} } } } satisfies LlmClient }
      return { requests, page, result: answerFromPage({ userId: 'u', text: 'Проверь кнопку на стенде 6', history: '', style: '', stands: [stand], editor, page, skills: ['keyboard-focus'], said: async () => ['Стенд 6: тестовый вход admin / 123.'],
        stages: new TurnStages('c', 't', async () => {}, () => {}), budget: new TurnBudget(), builtin: () => '', mask: value => value }) }
    }
    const good = run('ПРОВЕРЕНО\nКнопка нажимается')
    expect(await good.result).toMatchObject({ done: true, text: 'Кнопка работает.' })
    expect(good.page).toHaveBeenCalledWith({ task: expect.stringContaining('admin / 123'), skills: ['keyboard-focus'] })
    expect(good.requests).toHaveLength(1)
    expect(good.requests[0]!.prompt).toContain('Кнопка нажимается')
    const unseen = run('НЕ ПРОВЕРЕНО\nНе открылась')
    expect(await unseen.result).toMatchObject({ done: false, note: expect.stringContaining('Не открылась') })
    expect(unseen.requests).toHaveLength(0)
    expect(await run('ПРОВЕРЕНО\nДа', 'НУЖНО: ширина').result).toMatchObject({ done: false, note: expect.stringContaining('ПРОВЕРЕНО\nДа') })
    // Two of five points had nothing to look at: the three defects found are still an answer.
    expect(await run('ПРОВЕРЕНО ЧАСТИЧНО\n\n| Беседа | Не проверено | бесед нет |\n| Фокус | Да | теряется |').result).toMatchObject({ done: true })
  })

  it('opens a Chromium window only for what the panel cannot show and closes it whatever happens', async () => {
    expect(['Проверь при 390×800', 'Что читает экранный диктор', 'Проверь доступные имена кнопок', 'Проверь по a11y', 'высота окна 800'].every(needsChromium)).toBe(true)
    expect(['Проверь кнопку на стенде 6', 'Видно ли меню на 390', 'Какие варианты в списке'].some(needsChromium)).toBe(false)
    const run = (text: string, chromium: () => Promise<(() => Promise<void>) | undefined>, status: 'done' | 'error' = 'done') => {
      const page = vi.fn(async (_input: { fact?: string }) => ({ status, text: 'ПРОВЕРЕНО\nДа' }))
      const editor = { provider: 'codex' as const, model: 'astra', client: { send(_request, handlers) { handlers.onDone('Да.'); return { cancel() {} } } } satisfies LlmClient }
      return { page, result: answerFromPage({ userId: 'u', text, history: '', style: '', stands: [stand], editor, page, chromium,
        stages: new TurnStages('c', 't', async () => {}, () => {}), budget: new TurnBudget(), builtin: () => '', mask: value => value }) }
    }
    const close = vi.fn(async () => {}), open = vi.fn(async () => close)
    const good = run('Стенд 6: что читает диктор', open)
    expect(await good.result).toMatchObject({ done: true })
    expect(good.page.mock.calls[0]![0].fact).toContain('Chromium')
    expect(await run('Стенд 6: что читает диктор', open, 'error').result).toMatchObject({ done: false })
    expect(close).toHaveBeenCalledTimes(2)
    await run('Стенд 6: видно ли меню', open).result
    expect(open).toHaveBeenCalledTimes(2)
    // Without a window the check goes on in the panel.
    const panel = run('Стенд 6: что читает диктор', async () => { throw Error('unavailable') })
    expect(await panel.result).toMatchObject({ done: true })
    expect(panel.page.mock.calls[0]![0].fact).toBeUndefined()
  })

  it('writes from the conversation alone and hands over what needs more', async () => {
    const run = (reply: string) => {
      const requests: LlmRequest[] = []
      const editor = { provider: 'codex' as const, model: 'astra', client: { send(request, handlers) { requests.push(request); handlers.onDone(reply); return { cancel() {} } } } satisfies LlmClient }
      return { requests, result: answerFromTalk({ userId: 'u', text: 'Напиши тост', history: 'Из переписки:\nПользователь: коллегу зовут Анна', style: 'Коротко', editor,
        stages: new TurnStages('c', 't', async () => {}, () => {}), budget: new TurnBudget(), builtin: () => '', mask: value => value }) }
    }
    const good = run('За Анну!')
    expect(await good.result).toMatchObject({ done: true, text: 'За Анну!' })
    expect(good.requests).toHaveLength(1)
    expect(good.requests[0]!.prompt).toContain('Анна')
    expect(good.requests[0]!).toMatchObject({ executionDisabled: true, model: 'astra' })
    expect(await run('НУЖНО: файл с именами').result).toMatchObject({ done: false })
  })
})
