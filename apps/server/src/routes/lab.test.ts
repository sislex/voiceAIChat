import { describe, expect, it } from 'vitest'
import { labSpecSchema } from './lab.js'

const spec = (pattern: string) => ({
  name: 'check', projectId: 'p1',
  tasks: [{ id: 't1', title: 'Задача', prompt: 'Вопрос', checks: [{ kind: 'regex', pattern }] }],
  variants: [{ id: 'v1', provider: 'codex', model: 'gpt-6-luna', assistantMode: 'operator' }]
})

describe('laboratory spec', () => {
  it('rejects a regex check that does not compile', () => {
    expect(labSpecSchema.safeParse(spec('merged|слит')).success).toBe(true)
    // An inline flag is not JavaScript: every run would count as failed.
    expect(labSpecSchema.safeParse(spec('(?i)merged|слит')).success).toBe(false)
  })
})
