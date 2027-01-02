import { describe, expect, it } from 'vitest'
import { SHADOW_DISPATCHER_ID, type LlmClient, type LlmRequest, type TurnStage } from '@voicechat/shared'
import { TurnBudget } from '../turnRecovery.js'
import { TurnStages } from '../turnStages.js'
import { parseShadowChoice, shadowDispatch, shadowPrompt, shadowText, type ShadowInput } from './shadowDispatch.js'

const input: ShadowInput = {
  request: 'посмотри сейчас', recent: [{ role: 'u0', text: 'Поиск не открывается' }, { role: 'ai', text: 'Исправил, проверьте.' }], messages: 12,
  mode: { name: 'Разработка', capabilities: { instructions: [], scenarios: [], dispatcher: { enabled: true, model: '' }, skills: [{ id: 'page', title: 'Проверка страницы', when: 'Нужно открыть страницу', text: 'secret body', tools: [] }] } },
  modePinned: true, modes: [{ id: 'm2', name: 'Чат', description: 'Простые вопросы' }], attachments: 0
}
const ANSWER = '{"path":"worker","mode":"m2","skills":["page","ghost"],"data":["open_page","moon"],"history":"recent","find":"","format":"report","unsure":false,"reason":"нужно открыть страницу"}'

function setup(answer: string | Error, load: () => Promise<ShadowInput> = async () => input) {
  const rows: TurnStage[] = [], requests: LlmRequest[] = [], budget = new TurnBudget()
  const client: LlmClient = { send(request, handlers) {
    requests.push(request)
    if (answer instanceof Error) handlers.onError(answer.message)
    else handlers.onDone(answer, { inputTokens: 900, outputTokens: 60, cacheReadTokens: 0, cacheCreationTokens: 0 })
    return { cancel() {} }
  } }
  const stages = new TurnStages('c', 't', async row => { rows.push(row) }, () => {})
  return { rows, requests, budget, stages, run: (live = false) => shadowDispatch({ userId: 'u', budget, stages, live: live ? { stage: stages.main('dispatcher'), usage: {} } : undefined, target: { provider: 'codex', model: 'luna', client } }, load) }
}

describe('live Make dispatcher', () => {
  const dispatch = (request: string) => setup(
    JSON.stringify({ path: 'answer', history: 'none', answer: 'Описание интерфейса.' }),
    async () => ({ ...input, make: true, request, recent: [], messages: 1 })
  ).run(true)

  it.each([
    'Проверь, почему не выводится фото маяка?',
    'После публикации не выводятся новости кружка',
    'В админке не видно расписания',
    'Меню не появляется после входа',
    'Картинка вылезла за рамку',
    'В разделе афиши вылезло пустое окно',
    'Меню съехало вправо',
    'Картинка наезжает на подпись',
    'Меню перекрывает заголовок'
  ])('replaces a ready answer with a code change for %s', async request => {
    expect(await dispatch(request)).toMatchObject({ path: 'worker', format: 'code_change', answer: undefined })
  })

  it.each([
    'Почему не выводится фото маяка',
    'Зачем меню перекрывает заголовок?',
    'Почему так устроено',
    'Только проверь, почему не выводится фото маяка',
    'Просто проверь, почему не выводится фото маяка',
    'Проверь, почему не выводится фото маяка, без правок'
  ])('preserves the answer for %s', async request => {
    expect(await dispatch(request)).toMatchObject({ path: 'answer', answer: 'Описание интерфейса.' })
  })
})

describe('dispatcher in the shadow', () => {
  it('shows the latest messages and the catalog without the bodies of the skills', () => {
    const prompt = shadowPrompt(input)
    expect(prompt).toContain('User: Поиск не открывается\nAssistant: Исправил, проверьте.')
    expect(prompt).toContain('Latest messages (2 of 12)')
    expect(prompt).toContain('Разработка (chosen by the user)')
    expect(prompt).toContain('- page: Проверка страницы — Нужно открыть страницу')
    expect(prompt).not.toContain('secret body')
    expect(shadowPrompt({ ...input, request: 'а'.repeat(9_000) }).length).toBeLessThan(5_000)
  })

  it('offers the skills of another mode and takes them only together with that mode', () => {
    const skill = { id: 'letter', title: 'Письма', when: '', content: '' }
    const modes = [{ id: 'm2', name: 'Тексты', description: 'Письма и посты', capabilities: { instructions: [], scenarios: [], dispatcher: { enabled: false, model: '' }, skills: [skill] } }]
    const wide = { ...input, modes } as unknown as ShadowInput
    expect(shadowPrompt(wide)).toContain('- m2: Тексты — Письма и посты\n  - skill letter: Письма')
    expect(parseShadowChoice('{"path":"worker","mode":"m2","skills":["letter","page"]}', wide)).toMatchObject({ mode: 'm2', skills: ['letter'] })
    expect(parseShadowChoice('{"path":"worker","mode":"","skills":["letter","page"]}', wide)).toMatchObject({ mode: '', skills: ['page'] })
  })

  it('keeps the first three known skills', () => {
    const skills = ['a', 'b', 'c', 'd'].map(id => ({ id, title: id, when: '', text: '', tools: [] }))
    const wide = { ...input, mode: { ...input.mode!, capabilities: { ...input.mode!.capabilities!, skills } } } as ShadowInput
    expect(parseShadowChoice('{"path":"worker","skills":["ghost","d","a","c","b"]}', wide)).toMatchObject({ skills: ['d', 'a', 'c'] })
  })

  it('offers the scenarios with their whole condition and gives the work of one to a worker', () => {
    const scenario = { id: 'cards', title: 'Карточки', when: 'просят завести карточки, ' + 'а'.repeat(200) + ' не для одной', steps: ['secret step'], done: '', skills: ['page'], tools: [], models: [] }
    const wide = { ...input, mode: { ...input.mode!, capabilities: { ...input.mode!.capabilities!, scenarios: [scenario] } } } as unknown as ShadowInput
    expect(shadowPrompt(wide)).toContain('- cards: Карточки — ' + scenario.when)
    expect(shadowPrompt(wide)).not.toContain('secret step')
    expect(shadowPrompt(input)).not.toContain('Scenarios of')
    const parts = '"parts":["a","b","c"],"data":["board"]'
    // The skill comes with the scenario, and a planner would not know its steps.
    expect(parseShadowChoice(`{"path":"plan","scenario":"cards","skills":["page"],${parts}}`, wide)).toMatchObject({ path: 'worker', scenario: 'cards', skills: [] })
    expect(parseShadowChoice(`{"path":"worker","scenario":"cards",${parts}}`, wide)).toMatchObject({ path: 'worker' })
    expect(parseShadowChoice(`{"path":"plan","scenario":"ghost",${parts}}`, wide)).toEqual(expect.not.objectContaining({ scenario: expect.anything() }))
  })

  it('drops unknown ids and refuses an answer without a route', () => {
    expect(parseShadowChoice(ANSWER, input)).toMatchObject({ path: 'worker', mode: 'm2', skills: [], data: ['open_page'], history: 'recent' })
    expect(parseShadowChoice('{"path":"guess","history":"none"}', input)).toBeNull()
    expect(parseShadowChoice('worker', input)).toBeNull()
    expect(parseShadowChoice('{"path":"worker"}', input)).toMatchObject({ history: 'recent', data: [] })
  })

  it('sends three separate areas with data to the planner, but not a text or two areas', () => {
    const path = (parts: unknown, data = ['project_code']) => parseShadowChoice(JSON.stringify({ path: 'worker', parts, data }), { modes: [] })?.path
    expect(path(['menu', 'settings', 'input'])).toBe('plan')
    expect(path(['menu', 'settings'])).toBe('worker')
    expect(path(['formal', 'warm', 'short'], [])).toBe('worker')
    expect(path('menu, settings, input')).toBe('worker')
  })

  it('records one tool-free call as its own stage', async () => {
    const run = setup(ANSWER)
    expect(await run.run()).toMatchObject({ path: 'worker' })
    expect(run.requests).toEqual([expect.objectContaining({ systemPrompt: shadowText, sessionId: null, textOnly: true, executionDisabled: true })])
    expect(run.rows).toEqual([expect.objectContaining({ stageId: SHADOW_DISPATCHER_ID, kind: 'dispatcher', status: 'completed', reason: 'нужно открыть страницу', inputTokens: 900 })])
  })

  it('still saves its row after the turn has closed', async () => {
    const run = setup(ANSWER, async () => { run.stages.close('completed', 'ok'); return input })
    await run.run()
    expect(run.rows.at(-1)).toMatchObject({ stageId: SHADOW_DISPATCHER_ID, status: 'completed' })
  })

  it.each([['a refused call', new Error('429 Too Many Requests')], ['an unreadable answer', 'не знаю']])('never fails the turn on %s', async (_name, answer) => {
    const run = setup(answer)
    expect(await run.run()).toBeNull()
    expect(run.rows).toEqual([expect.objectContaining({ status: 'error' })])
    expect(run.budget.stopped).toBe(false)
  })

  it('asks a live dispatcher once more when it answered without a choice', async () => {
    const run = (answers: string[]) => {
      const rows: TurnStage[] = [], budget = new TurnBudget(), stages = new TurnStages('c', 't', async row => { rows.push(row) }, () => {}), usage = {}
      const client: LlmClient = { send(_request, handlers) { handlers.onDone(answers.shift()!, { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheCreationTokens: 0 }); return { cancel() {} } } }
      return { rows, usage, result: shadowDispatch({ userId: 'u', budget, stages, target: { provider: 'codex', model: 'luna', client }, live: { stage: stages.main('dispatcher'), usage } }, async () => input) }
    }
    const again = run(['Слева и справа', ANSWER])
    expect(await again.result).toMatchObject({ path: 'worker' })
    expect(again.usage).toMatchObject({ inputTokens: 200, outputTokens: 20 })
    expect(again.rows.at(-1)).toMatchObject({ status: 'completed' })
    expect(await run(['нет', 'опять нет']).result).toBeNull()
  })

  it('does not answer from the end of a longer conversation', async () => {
    const say = async (history: string, messages: number) => {
      const { stages, budget, requests } = setup(''), usage = {}
      const client: LlmClient = { send(request, handlers) {
        requests.push(request); handlers.onDone(JSON.stringify({ path: 'answer', history, answer: 'Оставили план' }), {}); return { cancel() {} }
      } }
      return shadowDispatch({ userId: 'u', budget, stages, target: { provider: 'codex', model: 'luna', client }, live: { stage: stages.main('dispatcher'), usage } }, async () => ({ ...input, messages }))
    }
    expect(await say('recent', 12)).toMatchObject({ path: 'worker', history: 'search', answer: undefined })
    expect(await say('recent', 2)).toMatchObject({ path: 'answer', answer: 'Оставили план' })
    expect(await say('none', 12)).toMatchObject({ path: 'answer', answer: 'Оставили план' })
  })

  it('searches a longer conversation for every whole question', async () => {
    const say = async (request: string, messages = 12) => {
      const { stages, budget } = setup('')
      const client: LlmClient = { send(_, handlers) { handlers.onDone('{"path":"worker","history":"recent"}', {}); return { cancel() {} } } }
      return (await shadowDispatch({ userId: 'u', budget, stages, target: { provider: 'codex', model: 'luna', client }, live: { stage: stages.main('dispatcher'), usage: {} } }, async () => ({ ...input, request, messages })))?.history
    }
    expect(await say('Как теперь найти старую беседу без мыши?')).toBe('search')
    expect(await say('Как теперь найти старую беседу без мыши?', 2)).toBe('recent')
    expect(await say('Почему так?')).toBe('recent')
    expect(await say('Исправь это в настройках и в боковом меню')).toBe('recent')
  })

  it('records nothing when its input could not be read', async () => {
    const run = setup(ANSWER, async () => { throw new Error('db') })
    expect(await run.run()).toBeNull()
    expect(run.rows).toEqual([])
  })
})
