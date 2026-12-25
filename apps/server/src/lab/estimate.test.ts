import { expect, it } from 'vitest'
import type { LabExperimentSpec } from '@voicechat/shared'
import { estimateLab } from './estimate.js'

const spec: LabExperimentSpec = {
  name: 'price', projectId: null, repeats: 2,
  tasks: [{ id: 't', title: 'T', prompt: 'abc', checks: [] }],
  variants: [
    { id: 'a', provider: 'claude', model: 'sonnet', assistantMode: 'chat' },
    { id: 'b', provider: 'codex', model: 'gemma', assistantMode: 'chat' }
  ]
}

it('prices repeats at the Sonnet rate and excludes local runs', () => {
  const result = estimateLab(spec)
  expect(result.runs).toEqual({ claude: 2, codex: 0, gemma: 2 })
  expect(result.paidRuns).toBe(2)
  expect(result.costUsd).toBeCloseTo(2 * (4001 * 2 + 1024 * 10) / 1e6, 5)
  expect(result.minCostUsd).toBeLessThan(result.costUsd)
  expect(result.maxCostUsd).toBeGreaterThan(result.costUsd)
  expect(estimateLab({ ...spec, variants: spec.variants.slice(1) }).maxCostUsd).toBe(0)
})

it('requires a positive confirmation even for unknown paid aliases', () => {
  const estimate = estimateLab({ ...spec, variants: [{ ...spec.variants[0]!, provider: 'codex', model: 'unknown' }] })
  expect(estimate.runs.codex).toBe(2)
  expect(estimate.maxCostUsd).toBeGreaterThan(0)
})
