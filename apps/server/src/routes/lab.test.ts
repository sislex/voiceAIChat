import { describe, expect, it } from 'vitest'
import { labSpecSchema } from './lab.js'

const spec = (pattern: string) => ({
  name: 'check', projectId: 'p1',
  tasks: [{ id: 't1', title: 'Задача', prompt: 'Вопрос', checks: [{ kind: 'regex', pattern }] }],
  variants: [{ id: 'v1', provider: 'codex', model: 'gpt-6-luna', assistantMode: 'operator' }]
})

describe('laboratory spec', () => {
  it('accepts bounded user and AI history and rejects malformed entries', () => {
    const input = spec('ok')
    const parse = (history: unknown) => labSpecSchema.safeParse({ ...input, tasks: [{ ...input.tasks[0], history }] })
    const message = { role: 'user', text: 'x'.repeat(4000) }
    const history = [...Array(29).fill(message), { role: 'ai', text: 'ok' }]
    expect(parse(history).data?.tasks[0]?.history).toEqual(history)
    expect(parse([]).success).toBe(true)
    for (const invalid of [[...history, message], [{ ...message, text: message.text + 'x' }],
      [{ ...message, role: 'system' }], [{ role: 'user' }], [{ ...message, extra: true }], null]) {
      expect(parse(invalid).success).toBe(false)
    }
  })

  it('rejects a regex check that does not compile', () => {
    expect(labSpecSchema.safeParse(spec('merged|слит')).success).toBe(true)
    // An inline flag is not JavaScript: every run would count as failed.
    expect(labSpecSchema.safeParse(spec('(?i)merged|слит')).success).toBe(false)
  })
})
