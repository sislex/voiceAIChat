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
  expect(result.basis).toBe('formula')
  expect(result.costUsd).toBeCloseTo(8 * 2 * (4001 * 2 + 1024 * 10) / 1e6, 5)
  expect(result.minCostUsd).toBeLessThan(result.costUsd)
  expect(result.maxCostUsd).toBeGreaterThan(result.costUsd)
  expect(estimateLab({ ...spec, variants: spec.variants.slice(1) }).maxCostUsd).toBe(0)
})

it('quotes a range for up to 30 role calls without borrowing normal history', () => {
  const ordinary = estimateLab(spec)
  const roles = estimateLab({ ...spec, variants: [{ ...spec.variants[0]!, processing: 'roles' }] }, [sample])
  expect(roles.basis).toBe('formula')
  expect(roles.minCostUsd).toBe(ordinary.minCostUsd)
  expect(roles.maxCostUsd).toBeCloseTo(ordinary.maxCostUsd * 30, 4)
  expect(roles.costUsd).toBeGreaterThan(ordinary.costUsd)
  expect(roles.costUsd).toBeLessThan(roles.maxCostUsd)
})

it('requires a positive confirmation even for unknown paid aliases', () => {
  const estimate = estimateLab({ ...spec, variants: [{ ...spec.variants[0]!, provider: 'codex', model: 'unknown' }] })
  expect(estimate.runs.codex).toBe(2)
  expect(estimate.maxCostUsd).toBeGreaterThan(0)
})

const sample = { provider: 'claude', model: 'sonnet', mode: 'chat', shared: '', cost: 0.01 }

it('uses the median and maximum per task and repeat and keeps local runs free', () => {
  const tasks = [...spec.tasks, { ...spec.tasks[0]!, id: 'second' }]
  const rows = [0.09, 0.01, 0.02, 0.04].map(cost => ({ ...sample, cost }))
  const estimate = estimateLab({ ...spec, tasks }, rows)
  expect(estimate).toMatchObject({ basis: 'history', paidRuns: 4, minCostUsd: 0.04, costUsd: 0.12, maxCostUsd: 0.36 })
  expect(estimateLab(spec, rows.slice(0, 3)).costUsd).toBe(0.04)
})

it('separates providers, models and modes and only falls back for missing variants', () => {
  const rows = [{ ...sample, model: 'haiku' }, { ...sample, provider: 'codex' },
    { ...sample, mode: 'workspace' }, { ...sample, shared: 'custom' }, { ...sample, cost: NaN }]
  expect(estimateLab(spec, rows)).toEqual(estimateLab(spec))
  const other = { ...spec.variants[0]!, id: 'other', model: 'haiku' }
  const fallback = estimateLab({ ...spec, variants: [other] })
  const mixed = estimateLab({ ...spec, variants: [...spec.variants, other] }, [sample])
  expect(mixed.basis).toBe('formula')
  expect(mixed.maxCostUsd).toBeCloseTo(0.02 + fallback.maxCostUsd, 5)
})
