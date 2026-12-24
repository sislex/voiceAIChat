import { describe, expect, it } from 'vitest'
import {
  capabilityCatalogText, capabilityInstructions, capabilityText, dispatcherPrompt, modeHasCapabilities,
  parseDispatcherAnswer, parseModeCapabilities, type ModeCapabilities
} from './capabilities'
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
      .toEqual({ scenarioId: 'ship', skillIds: ['board'], instructionsOff: ['numbers'], model: 'claude:haiku', reason: 'выпуск' })
    expect(parseDispatcherAnswer(capabilities, '{"scenario":null,"skills":[],"instructionsOff":[]}')).toEqual({ skillIds: [], instructionsOff: [] })
    expect(parseDispatcherAnswer(capabilities, 'не знаю')).toBeNull()
    expect(parseDispatcherAnswer(capabilities, '{broken')).toBeNull()
  })
})
