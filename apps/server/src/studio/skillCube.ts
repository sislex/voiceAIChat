import type { StudioCubeComparison, StudioCubeDraft, StudioCubeResult } from '@voicechat/shared'
import type { Skill } from './skills.js'

// Compile only the supported numeric method. No source text, tool handles or work context.
export function cubeDraft({ method, version, text }: Skill): StudioCubeDraft | null {
  if (method.output !== 'total' || !['cart', 'order', 'table'].includes(method.input) ||
      !/^read,(validate,)?(deduplicate,)?sum(,compare)?$/.test(method.algorithm.join(','))) return null
  return {
    version, method, text, permissions: method.tools, isolated: true, workData: false,
    examples: [
      { kind: 'positive', values: [12, 30], expected: 42 },
      { kind: 'error', values: [12, '30'], expected: 'invalid' },
      { kind: 'boundary', values: [], expected: 0 }
    ]
  }
}

// One step per visited element. The original validates the input before summing.
// The compiled version validates while accumulating and cannot invoke external tools.
const budget = 200
export function runCube(values: unknown[], draft?: StudioCubeDraft) {
  const baseline = !draft
  const seen = draft?.method.algorithm.includes('deduplicate') ? new Set<number>() : null
  let steps = 0
  let total = 0
  const valid = (value: unknown) => Number.isSafeInteger(value) && Math.abs(Number(value)) <= 1_000_000
  const finish = (result: StudioCubeResult) => ({ result, steps })
  if (baseline) {
    for (const value of values) {
      if (++steps > budget || !valid(value)) return finish('invalid')
    }
  }
  for (const value of values) {
    if (++steps > budget || (!baseline && !valid(value))) return finish('invalid')
    if (seen?.has(Number(value))) continue
    seen?.add(Number(value))
    total += Number(value)
  }
  return finish(total)
}

// Reference results are fixed independently of both implementations.
const heldOut: [unknown[], StudioCubeResult][] = [
  [[13, -4, 17], 26], [[0], 0], [[null], 'invalid'], [[1.5], 'invalid'],
  [[1_000_001], 'invalid'], [Array(100).fill(1_000_000), 100_000_000]
]

export function compareCube(draft: StudioCubeDraft): StudioCubeComparison {
  const isolationPassed = draft.permissions.every(tool => tool === 'calculator') &&
    !draft.method.conditions.includes('online')
  let baselineSteps = 0
  let candidateSteps = 0
  let independentPassed = true
  const newErrors: number[] = []
  for (const [index, [values, expected]] of heldOut.entries()) {
    const original = runCube(values)
    const candidate = runCube(values, draft)
    baselineSteps += original.steps
    candidateSteps += candidate.steps
    if (candidate.result !== expected) {
      independentPassed = false
      if (original.result === expected) newErrors.push(index)
    }
  }
  return { tasks: heldOut.length, budgetPerTask: budget, baselineSteps, candidateSteps,
    savedSteps: baselineSteps - candidateSteps, newErrors, independentPassed, isolationPassed,
    eligible: independentPassed && isolationPassed }
}
