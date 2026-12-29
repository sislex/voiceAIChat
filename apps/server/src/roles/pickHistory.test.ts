import { expect, it, vi } from 'vitest'
import type { LlmClient, TurnMeta } from '@voicechat/shared'
import { chooseHistory, historyCandidates, type HistoryMessage } from '../prompt/chosenHistory.js'
import { TurnBudget } from '../turnRecovery.js'
import { TurnStages } from '../turnStages.js'
import { pickHistory } from './pickHistory.js'

const before: HistoryMessage[] = [
  { role: 'u1', text: 'Адрес стенда поменяли на 29273.' }, { role: 'u1', text: 'Старый адрес стенда был 25273.' }, { role: 'ai', text: 'Про адрес стенда ничего нового.' },
  ...Array.from({ length: 4 }, (_, index) => ({ role: 'u1' as const, text: 'Свежее ' + index }))
]

function setup(reply: string) {
  const send = vi.fn<LlmClient['send']>((_, handlers) => {
    if (reply === 'error') handlers.onError('offline')
    else void handlers.onDone(reply, { costUsd: 0.001 })
    return { cancel() {} }
  })
  const budget = new TurnBudget(), usage: TurnMeta = {}
  const picked = pickHistory({ userId: 'u', budget, stages: new TurnStages('c', 't', async () => {}, () => {}), builtin: () => '' }, { provider: 'codex', model: 'luna', client: { send } },
    'На каком адресе стенд?', historyCandidates(before, 'адрес стенда'), usage)
  return { picked, send, usage }
}

it('hands over only the passages the cheap model picked, in the order of the conversation', async () => {
  const { picked, send, usage } = setup('{"ids":[2,1]}')
  const chosen = chooseHistory(before, { history: 'search', find: 'адрес стенда' }, await picked)
  expect(chosen.map(item => item.text).slice(0, -4)).toEqual([before[0]!.text, before[1]!.text])
  expect(send.mock.calls[0]![0].prompt).toContain('[1] User: Адрес стенда поменяли на 29273.')
  expect(usage.costUsd).toBe(0.001)
})

it.each(['error', 'не JSON', '{"ids":[]}', '{"ids":[99]}'])('keeps the order of the server when the model gives %s', async reply => {
  const picked = await setup(reply).picked
  expect(picked).toBeUndefined()
  expect(chooseHistory(before, { history: 'search', find: 'адрес стенда' }, picked)).toHaveLength(7)
})
