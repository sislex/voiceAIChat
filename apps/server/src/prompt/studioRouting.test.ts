import { expect, it } from 'vitest'
import type { ModeCapabilities } from '@voicechat/shared'
import { routingCandidates, routeRequest } from './studioRouting.js'

const capabilities: ModeCapabilities = {
  dispatcher: { enabled: true, model: '', fastRouting: true }, instructions: [], skills: [],
  scenarios: ['first', 'second'].map(id => ({
    id, title: id, when: 'check cart', inputs: [], skills: [], steps: ['check'], done: 'checked', tools: [], models: []
  }))
}
const sample = (id: string, successes: number, cost: number | null, sent = 4) => ({
  itemId: 'instruction-mode-scenario-' + id, sent, stats: { outcomes: 4, successes, itemCostEstimateUsd: cost }
})

it('only breaks keyword ties using comparable quality and then mean cost', () => {
  const text = 'check cart'
  const run = (...history: ReturnType<typeof sample>[]) => routeRequest({ id: 'm', name: 'Mode' },
    capabilities, text, routingCandidates(capabilities, text), history)
  expect(run(sample('first', 3, 1), sample('second', 4, 2)).routing)
    .toMatchObject({ scenario: { id: 'second' }, reason: 'higher_quality' })
  const cheaper = run(sample('first', 4, 1, 1), sample('second', 4, 2))
  expect(cheaper.routing).toMatchObject({ scenario: { id: 'second' }, reason: 'lower_cost' })
  expect(cheaper.candidates.map(item => item.result)).toEqual(['rejected', 'selected'])
  expect(run(sample('second', 4, 0)).selected?.id).toBe('first')
  expect(run(sample('first', 4, null), sample('second', 4, 0)).selected?.id).toBe('first')
})
