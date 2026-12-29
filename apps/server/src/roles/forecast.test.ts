import { describe, expect, it } from 'vitest'
import type { PlanStage, TurnPlan } from '@voicechat/shared'
import { asksToWait, forecastPlan, namesPlan } from './forecast.js'

const stage = (id: string, needs: string[] = [], access?: 'write') => ({ id, title: id, task: id, needs, constraints: [],
  result: { type: 'text', requirements: [] }, ...(access ? { access } : {}) }) as PlanStage
const plan = (...stages: PlanStage[]): TurnPlan => ({ version: 1, goal: 'g', stages })
const past = (model: string, costUsd: number, count = 5) => Array.from({ length: count }, () => ({ model, costUsd, durationMs: 10_000 }))
const models = { read: 'cheap', write: 'chosen' }

describe('namesPlan', () => {
  it.each(['Составь план и исправь', 'Исправь всё по этапам', 'Ничего не меняй до моего подтверждения'])('keeps the planner: %s', text => expect(namesPlan(text)).toBe(true))
  it.each(['Исправь три кнопки', 'Поправь планировщик', 'Сделай планку уже'])('goes without it: %s', text => expect(namesPlan(text)).toBe(false))
})

describe('asksToWait', () => {
  it.each(['Сначала предложи план из трёх этапов на подтверждение.', 'До моего подтверждения ничего не выполняй', 'Не запускай этапы без моего согласования', 'Жди моего одобрения',
    'Согласуй со мной план', 'Do nothing until I confirm', 'Wait for my approval'])('waits for the user: %s', text => expect(asksToWait(text)).toBe(true))
  it.each(['Выполняй сразу, без подтверждения', 'Проверь три страницы и сведи в таблицу', 'Составь план и выполни его', 'Run it now'])('does not wait: %s', text => expect(asksToWait(text)).toBe(false))
})

describe('forecastPlan', () => {
  it('runs a cheap reading plan and shows an expensive one', () => {
    const three = plan(stage('a'), stage('b'), stage('c', ['a', 'b']))
    expect(forecastPlan(three, past('cheap', 0.05), models, 0.3)).toEqual({ ask: false,
      forecast: { reason: 'cheap', limitUsd: 0.3, costUsd: expect.closeTo(0.15), durationMs: 20_000, samples: 5 } })
    expect(forecastPlan(three, past('cheap', 0.2), models, 0.3)).toMatchObject({ ask: true, forecast: { reason: 'cost' } })
  })

  it('always shows a plan that changes something', () => {
    expect(forecastPlan(plan(stage('a', [], 'write')), past('chosen', 0.01), models, 0.3)).toMatchObject({ ask: true, forecast: { reason: 'writes', costUsd: 0.01 } })
    expect(forecastPlan(plan(stage('a', [], 'write')), [], models, 0.3)).toEqual({ ask: true, forecast: { reason: 'writes', limitUsd: 0.3 } })
  })

  it('gives no price without enough earlier stages of the same model', () => {
    expect(forecastPlan(plan(stage('a')), [...past('cheap', 1, 4), ...past('chosen', 1)], models, 0.3)).toEqual({ ask: false, forecast: { reason: 'unknown', limitUsd: 0.3 } })
  })

  it('finds a Claude model by its alias and ignores a single extreme stage', () => {
    const rows = [...past('claude-sonnet-5-6', 0.02), { model: 'claude-sonnet-5-6', costUsd: 9, durationMs: 10_000 }]
    expect(forecastPlan(plan(stage('a')), rows, { read: 'sonnet', write: 'opus' }, 0.3)).toMatchObject({ ask: false, forecast: { costUsd: 0.02 } })
  })
})
