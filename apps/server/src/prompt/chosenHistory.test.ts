import { describe, expect, it } from 'vitest'
import { chooseHistory, userLimits, type HistoryMessage } from './chosenHistory.js'

const talk: HistoryMessage[] = [
  { role: 'u1', text: 'Стенд 6 не перезапускай, там идёт запись. Сделай шапку уже.' }, { role: 'ai', text: 'Предлагаю сделать кнопку поиска синей, 32 пикселя, справа от заголовка.' },
  { role: 'u1', text: 'Да, давай так с кнопкой поиска.' }, ...Array.from({ length: 12 }, (_, index) => ({ role: index % 2 ? 'ai' as const : 'u1' as const, text: 'Сообщение про отчёты ' + index }))
]

describe('history chosen by the dispatcher', () => {
  it('gives nothing, the latest messages or the found decision with the proposal before it', () => {
    expect(chooseHistory(talk, { history: 'none', find: '' })).toEqual([])
    expect(chooseHistory(talk, { history: 'recent', find: '' }).map(item => item.text)).toEqual(talk.slice(-6).map(item => item.text))
    const found = chooseHistory(talk, { history: 'search', find: 'решение о кнопке поиска' }).map(item => item.text)
    expect(found.slice(0, 2)).toEqual([talk[1]!.text, talk[2]!.text])
    expect(found).toHaveLength(6)
  })

  it('takes only the matching passage of a long message and prefers rare words', () => {
    const long = ['Отчёт о кнопках. '.repeat(30), 'Локальные правила узнают только 9 % просьб, поэтому диспетчер остаётся.', 'Ещё про кнопки. '.repeat(40)].join('\n')
    const found = chooseHistory([{ role: 'u1', text: long }, ...talk], { history: 'search', find: 'почему диспетчер остаётся, правила, просьбы' })
    const passage = found.find(item => item.text.includes('9 %'))!
    expect(passage.text.length).toBeLessThan(700)
  })

  it('shortens a long message but keeps its end', () => {
    const [item] = chooseHistory([{ role: 'ai', text: 'а'.repeat(9_000) + 'вывод' }], { history: 'recent', find: '' })
    expect(item!.text.length).toBeLessThan(3_100)
    expect(item!.text.endsWith('вывод')).toBe(true)
  })

  it('keeps the prohibitions of the user word for word and ignores those of the assistant', () => {
    expect(userLimits([...talk, { role: 'ai', text: 'Я не трогаю базу.' }, { role: 'u1', text: 'Теперь можно перезапускать стенд 6.' }, { role: 'u1', text: 'Поменяй цвет' }]))
      .toEqual(['Стенд 6 не перезапускай, там идёт запись.', 'Теперь можно перезапускать стенд 6.'])
  })
})
