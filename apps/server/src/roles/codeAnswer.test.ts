import { describe, expect, it, vi } from 'vitest'
import type { LlmClient, LlmRequest } from '@voicechat/shared'
import { TurnBudget } from '../turnRecovery.js'
import { TurnStages } from '../turnStages.js'
import { answerFromCode, standOf } from './codeAnswer.js'
import type { StandCodeAccess } from './codeChange.js'

const stand = { number: 6, name: 'Стенд', machineId: 'm', folder: '/s' }
function setup(answers: Record<string, string[]>, text = 'Где в стенде 6 рисуется список?', stands = [stand]) {
  const requests: LlmRequest[] = []
  const target = (model: string) => ({ provider: 'codex' as const, model, client: { send(request, handlers) {
    requests.push(request)
    const text = answers[model]?.shift()
    if (text === undefined) handlers.onError('no answer')
    else { handlers.onSession?.('session-' + model); handlers.onDone(text, { inputTokens: 10, outputTokens: 1 }) }
    return { cancel() {} }
  } } satisfies LlmClient })
  const code = vi.fn<StandCodeAccess['code']>(async (_user, _stand, input) => ({ text: 'код ' + input.op, hits: '', tree: '' }))
  const result = answerFromCode({ userId: 'u', text, history: 'Из переписки:\nПользователь: ранее', style: 'Коротко', stands, access: { code }, reader: target('terra'), editor: target('astra'),
    stages: new TurnStages('c', 't', async () => {}, () => {}), budget: new TurnBudget(), builtin: () => '', mask: value => value })
  return { result, requests, code }
}
const FIRST = '{"files":["a.tsx"],"patterns":["list"]}', PLACES = '{"places":[{"path":"a.tsx","from":10,"to":400}],"missing":[]}'

describe('answer from the code without tools', () => {
  it('finds with the cheap model and answers with the chosen one in one call', async () => {
    const { result, requests, code } = setup({ terra: [FIRST, PLACES], astra: ['Список рисует A.'] })
    expect(await result).toMatchObject({ done: true, text: 'Список рисует A.' })
    expect(requests.map(item => item.model)).toEqual(['terra', 'terra', 'astra'])
    // A place longer than allowed is cut.
    expect(code.mock.calls.at(-1)![2]).toMatchObject({ op: 'fetch', asks: ['a.tsx:10-170'] })
    expect(requests[2]!.prompt).toContain('ранее')
    expect(requests[2]!.systemPrompt).toContain('Коротко')
    expect(requests[2]!).toMatchObject({ textOnly: true, executionDisabled: true })
  })

  it('shows more code once and then leaves the question to the ordinary route', async () => {
    expect(await setup({ terra: [FIRST, PLACES], astra: ['НУЖНО: b.tsx:1-20', 'Рисует B.'] }).result).toMatchObject({ done: true, text: 'Рисует B.' })
    expect(await setup({ terra: [FIRST, PLACES], astra: ['НУЖНО: b.tsx:1-20', 'НУЖНО: нет'] }).result).toMatchObject({ done: false, usage: { inputTokens: expect.any(Number) } })
    expect(await setup({ terra: [FIRST, '{"places":[],"missing":[]}'] }).result).toMatchObject({ done: false })
    expect(await setup({ terra: ['не знаю'] }).result).toMatchObject({ done: false })
  })

  it('takes the named stand and never guesses between several', () => {
    const other = { ...stand, number: 7 }
    expect(standOf('Где список?', [stand])).toBe(stand)
    expect(standOf('Где список?', [stand, other])).toBeUndefined()
    expect(standOf('Список в стенде №7', [stand, other])).toBe(other)
    expect(standOf('Сравни стенд 6 и стенд 7', [stand, other])).toBeUndefined()
    expect(standOf('Список в стенде 8', [stand])).toBeUndefined()
  })
})
