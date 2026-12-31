import { describe, expect, it } from 'vitest'
import { EMPTY_CAPABILITIES, capabilityCatalogText, capabilityInstructions, capabilityText, dispatcherPrompt, modeHasCapabilities, outlineText, parseDispatcherAnswer, parseModeCapabilities, type ModeCapabilities } from './capabilities'
import { parseSharedModeInput } from './sharedModes'

const raw = {
  instructions: [
    { id: 'secrets', title: 'Секреты', text: 'Не выводи токены.', required: true },
    { id: 'numbers', title: 'Числа', text: 'Называй точные числа.' }
  ],
  skills: [
    { id: 'prod', title: 'Прод', when: 'вопросы о состоянии прода', text: 'Сначала prod_status.', tools: ['prod_status'] },
    { id: 'board', title: 'Доска', when: 'карточки и очереди', text: 'Смотри kanban_operator_queue.' }
  ],
  scenarios: [{
    id: 'ship', title: 'Выпустить и выложить', when: 'просят довести dev до прода',
    inputs: [{ name: 'summary', description: 'описание выпуска', required: true }],
    steps: ['Вызови release_ship.', 'Жди release_ship_status.'], done: 'stage равен done', skills: ['prod'],
    tools: ['release_ship'], models: ['codex:gpt-6.2-sol', 'claude:haiku']
  }],
  dispatcher: { enabled: true, model: 'claude:haiku' }
}
const parsed = parseModeCapabilities(raw)
const capabilities = (parsed as { value: ModeCapabilities }).value

describe('mode capabilities', () => {
  it('parses instructions, skills, scenarios and the dispatcher', () => {
    expect(parsed.ok).toBe(true)
    expect(capabilities.instructions.map(item => item.required)).toEqual([true, false])
    expect(capabilities.scenarios[0]).toMatchObject({ skills: ['prod'], models: ['codex:gpt-6.2-sol', 'claude:haiku'] })
    expect(modeHasCapabilities(capabilities)).toBe(true)
    expect(modeHasCapabilities(parseModeCapabilities(undefined).ok ? undefined : null)).toBe(false)
  })

  it('rejects broken input with a message for the editor', () => {
    const bad = (patch: object) => parseModeCapabilities({ ...raw, ...patch })
    expect(bad({ skills: [{ id: 'Prod', title: 'x', when: 'y', text: 'z' }] })).toMatchObject({ ok: false })
    expect(bad({ skills: [...raw.skills, { ...raw.skills[0] }] })).toMatchObject({ ok: false, error: expect.stringContaining('повторяется') })
    expect(bad({ scenarios: [{ ...raw.scenarios[0], skills: ['missing'] }] })).toMatchObject({ ok: false, error: expect.stringContaining('неизвестный навык') })
    expect(bad({ scenarios: [{ ...raw.scenarios[0], models: ['sol'] }] })).toMatchObject({ ok: false })
    expect(bad({ dispatcher: { enabled: true, model: 'haiku' } })).toMatchObject({ ok: false })
    expect(parseSharedModeInput({ name: 'Мод', assistantMode: 'chat', capabilities: { skills: 'x' } })).toMatchObject({ ok: false })
    const mode = parseSharedModeInput({ name: 'Мод', assistantMode: 'chat', capabilities: raw })
    expect(mode.ok && mode.value.capabilities?.skills).toHaveLength(2)
    const plain = parseSharedModeInput({ name: 'Мод', assistantMode: 'chat' })
    expect(plain.ok && 'capabilities' in plain.value).toBe(false)
  })

  it('sends every instruction and one line per skill and scenario when nothing was chosen', () => {
    const items = capabilityInstructions(capabilities, 'Мод')
    expect(items.map(item => item.id)).toEqual(['mode-instruction-secrets', 'mode-instruction-numbers', 'mode-catalog'])
    const catalog = items.at(-1)!.text!
    expect(catalog).toContain('capability_load')
    expect(catalog).toContain('сценарий ship — Выпустить и выложить: просят довести dev до прода')
    expect(catalog).not.toContain('Сначала prod_status')
    expect(capabilityCatalogText({ ...capabilities, skills: [], scenarios: [] })).toBe('')
  })

  it('keeps the original catalog without dispatch and on rollback', () => {
    const intro = () => 'Custom catalog'
    const rows = [
      '- сценарий ship — Выпустить и выложить: просят довести dev до прода',
      '- навык prod — Прод: вопросы о состоянии прода',
      '- навык board — Доска: карточки и очереди'
    ]
    expect(capabilityInstructions(capabilities, 'Мод', null, intro).at(-1)?.text)
      .toBe([intro(), ...rows].join('\n'))
    const selection = { scenarioId: 'ship', skillIds: [], instructionsOff: [] }
    expect(capabilityInstructions(capabilities, 'Мод', selection, intro, false).at(-1)?.text)
      .toBe([intro(), rows[2]].join('\n'))
    const items = capabilityInstructions(capabilities, 'Мод', selection, intro)
    expect(items.at(-2)?.text).toBe(capabilityText(capabilities, 'ship'))
    expect(items.at(-1)?.text?.split('\n')).toEqual([expect.stringContaining('capability_load'), 'board — Доска'])
  })

  it('cuts catalog bytes at least fivefold for 40 scenarios and skills after an empty selection', () => {
    const when = 'Пользователь просит проверить состояние тестового стенда и доступность сервисов. '.repeat(3)
    const ids = Array.from({ length: 20 }, (_, i) => i)
    const mode = {
      ...capabilities,
      scenarios: ids.map(i => ({ ...capabilities.scenarios[0]!, id: 'check-' + i, skills: [], when })),
      skills: ids.map(i => ({ ...capabilities.skills[0]!, id: 'status-' + i, when }))
    }
    const full = capabilityCatalogText(mode)
    const short = capabilityInstructions(mode, 'Мод', { skillIds: [], instructionsOff: [] }).at(-1)!.text!
    expect(short.split('\n').slice(1)).toEqual([...mode.scenarios, ...mode.skills].map(item => item.id + ' — ' + item.title))
    const bytes = (text: string) => new TextEncoder().encode(text).byteLength
    expect(bytes(short) * 5).toBeLessThanOrEqual(bytes(full))
  })

  it('keeps in a large scenario only the skills its steps name and lists the others', () => {
    const big = { ...capabilities, skills: capabilities.skills.map(skill => ({ ...skill, text: `${skill.text} ${'x'.repeat(6_000)}` })),
      scenarios: capabilities.scenarios.map(item => ({ ...item, skills: ['prod', 'board'], steps: ['Сверь прод по навыку prod.', 'Собери onboarding.'] })) }
    const text = capabilityText(big, 'ship')!
    expect(text).toContain('Сначала prod_status.')
    expect(text).not.toContain('Смотри kanban_operator_queue.')
    expect(text).toContain('- board — Доска. ')
    // The deferred skill stays in the catalog and can be loaded in full.
    expect(capabilityInstructions(big, 'Мод', { scenarioId: 'ship', skillIds: [], instructionsOff: [] }).at(-1)?.text).toContain('board — Доска')
    expect(capabilityInstructions(big, 'Мод', { scenarioId: 'ship', skillIds: ['board'], instructionsOff: [] }).map(item => item.id)).toContain('mode-skill-board')
    expect(capabilityText(big, 'board')).toContain('Смотри kanban_operator_queue.')
  })
  it('places the chosen scenario with its skills and leaves the rest in the catalog', () => {
    const items = capabilityInstructions(capabilities, 'Мод', { scenarioId: 'ship', skillIds: ['board', 'prod'], instructionsOff: ['numbers', 'secrets'] })
    expect(items.map(item => item.id)).toEqual(['mode-instruction-secrets', 'mode-scenario-ship', 'mode-skill-board'])
    const scenario = items[1]!.text!
    expect(scenario).toContain('1. Вызови release_ship.')
    expect(scenario).toContain('Готово, когда: stage равен done')
    expect(scenario).toContain('summary (обязательно)')
    expect(scenario).toContain('Сначала prod_status.')
    expect(capabilityText(capabilities, 'ship')).toBe(scenario)
    expect(capabilityText(capabilities, 'board')).toContain('Смотри kanban_operator_queue.')
    expect(capabilityText(capabilities, 'none')).toBeNull()
  })

  it('shows the dispatcher descriptions only and reads its answer strictly', () => {
    const prompt = dispatcherPrompt(capabilities, 'выложи dev на прод')
    expect(prompt).toContain('ship — Выпустить и выложить')
    expect(prompt).toContain('numbers — Числа')
    expect(prompt).not.toContain('secrets')
    expect(prompt).not.toContain('Сначала prod_status')
    const answer = 'Вот: {"scenario":"ship","skills":["prod","board","ghost"],"instructionsOff":["numbers","secrets"],"reason":"выпуск"}'
    expect(parseDispatcherAnswer(capabilities, answer, model => model === 'claude:haiku'))
      .toEqual({ scenarioId: 'ship', skillIds: ['board'], instructionsOff: ['numbers'], reason: 'выпуск' })
    expect(parseDispatcherAnswer(capabilities, '{"scenario":null,"skills":[],"instructionsOff":[]}')).toEqual({ skillIds: [], instructionsOff: [] })
    expect(parseDispatcherAnswer(capabilities, 'не знаю')).toBeNull()
    expect(parseDispatcherAnswer(capabilities, '{broken')).toBeNull()
  })
})

describe('outline of a long request', () => {
  const request = 'Сделай в отчёте кнопку «Скачать». Файл должен быть в формате CSV, не больше 5000 строк. Старую ссылку не удаляй. ' + 'Пояснение к отчёту. '.repeat(20)
  const mode = (outline: boolean) => ({ ...EMPTY_CAPABILITIES, dispatcher: { enabled: true, model: '', outline } })

  it('is asked for only in hybrid mode 2 and only for a long request', () => {
    expect(dispatcherPrompt(mode(true), request)).toContain('"request":{"goal"')
    expect(dispatcherPrompt(mode(false), request)).not.toContain('"request":')
    expect(dispatcherPrompt(mode(true), 'Сделай кнопку «Скачать».')).not.toContain('"request":')
    expect(parseModeCapabilities(mode(true))).toMatchObject({ ok: true, value: { dispatcher: { outline: true } } })
  })

  it('keeps only what the request says', () => {
    const answer = JSON.stringify({ scenario: null, skills: [], instructionsOff: [], request: { goal: 'Кнопка «Скачать» в отчёте',
      limits: ['не больше 5000 строк.', 'Старую ссылку не удаляй', 'не больше 500 строк', 'добавь тесты'], done: 'Скачивается файл XLSX', unclear: ['Где стоит кнопка'] } })
    const { outline } = parseDispatcherAnswer(mode(true), answer, () => true, request)!
    // An invented limit, a changed number and another format must not reach the model.
    expect(outline).toEqual({ goal: 'Кнопка «Скачать» в отчёте', limits: ['не больше 5000 строк.', 'Старую ссылку не удаляй'], unclear: ['Где стоит кнопка'] })
    expect(outlineText(outline!)).toContain('верна просьба')
    expect(parseDispatcherAnswer(mode(false), answer, () => true, request)).not.toHaveProperty('outline')
    // A broken outline leaves the choice of skills as it was.
    expect(parseDispatcherAnswer(mode(true), '{"scenario":null,"skills":[],"instructionsOff":[],"request":"…"}', () => true, request)).toEqual({ skillIds: [], instructionsOff: [] })
  })
})
