import { describe, it, expect } from 'vitest'
import {
  appendQuestionsHint,
  ensurePlanConfirmation,
  ensureUserInputForm,
  formatAnswers,
  formatQuestionsBlock,
  parseQuestions,
  QUESTIONS_HINT,
  type QuestionSpec
} from './questions'

describe('parseQuestions', () => {
  it('вырезает блок и разбирает вопросы', () => {
    const text = [
      'Могу сделать двумя способами.',
      '',
      '```questions',
      '[{"q":"Какую БД использовать?","options":["SQLite","Postgres"]},',
      ' {"q":"Что включить?","options":["Тесты","Логи"],"multi":true}]',
      '```'
    ].join('\n')
    const parsed = parseQuestions(text)
    expect(parsed).not.toBeNull()
    expect(parsed!.body).toBe('Могу сделать двумя способами.')
    expect(parsed!.questions).toHaveLength(2)
    expect(parsed!.questions[0]).toEqual({
      q: 'Какую БД использовать?',
      options: ['SQLite', 'Postgres']
    })
    expect(parsed!.questions[1].multi).toBe(true)
  })

  it('блок в середине текста: тело склеивается без него', () => {
    const text = 'До.\n```questions\n[{"q":"В?","options":["а"]}]\n```\nПосле.'
    const parsed = parseQuestions(text)
    expect(parsed!.body).toBe('До.\n\nПосле.')
    expect(parsed!.questions[0].options).toEqual(['а'])
  })

  it('сообщение из одного JSON-массива вопросов принимает без fence', () => {
    const text = '[{"q":"Продолжить?","options":["Да","Нет"]}]'
    expect(parseQuestions(text)).toEqual({
      body: '',
      questions: [{ q: 'Продолжить?', options: ['Да', 'Нет'] }]
    })
  })

  it('JSON внутри обычного ответа без fence не превращает в форму', () => {
    expect(parseQuestions('Данные: [{"q":"В?","options":["Да"]}]')).toBeNull()
  })

  it('нет блока → null', () => {
    expect(parseQuestions('Обычный ответ с ```js\ncode\n```')).toBeNull()
  })

  it('битый JSON → null', () => {
    expect(parseQuestions('```questions\n[{"q": незакрыто\n```')).toBeNull()
  })

  it('пустой массив или вопросы без вариантов → null', () => {
    expect(parseQuestions('```questions\n[]\n```')).toBeNull()
    expect(parseQuestions('```questions\n[{"q":"В?","options":[]}]\n```')).toBeNull()
  })

  it('мусорные элементы отбрасываются, валидные остаются', () => {
    const text = '```questions\n[{"q":"В?","options":["а",42,""]}, "мусор", {"options":["б"]}]\n```'
    const parsed = parseQuestions(text)
    expect(parsed!.questions).toEqual([{ q: 'В?', options: ['а'] }])
  })
})

describe('appendQuestionsHint', () => {
  it('дописывает хинт к непустому промпту', () => {
    const out = appendQuestionsHint('Привет')
    expect(out.startsWith('Привет\n\n')).toBe(true)
    expect(out).toContain(QUESTIONS_HINT)
  })

  it('пустой промпт не трогает', () => {
    expect(appendQuestionsHint('')).toBe('')
    expect(appendQuestionsHint('  ')).toBe('  ')
  })

  it('хинт содержит пример блока и требует форму по явному запросу пользователя', () => {
    expect(QUESTIONS_HINT).toContain('```questions')
    expect(QUESTIONS_HINT).toContain('прямо просит задать вопрос с вариантами')
    expect(QUESTIONS_HINT).toContain('не утверждай, что формат недоступен')
  })
})

describe('formatAnswers', () => {
  it('один вопрос → просто ответ', () => {
    expect(formatAnswers([{ q: 'Какую БД?', answer: 'SQLite' }])).toBe('SQLite')
  })

  it('несколько вопросов → нумерованный список «вопрос — ответ»', () => {
    const out = formatAnswers([
      { q: 'Какую БД?', answer: 'SQLite' },
      { q: 'Что включить?', answer: 'Тесты; Логи' }
    ])
    expect(out).toBe('1. Какую БД? — SQLite\n2. Что включить? — Тесты; Логи')
  })

  it('пустые ответы отбрасываются', () => {
    expect(formatAnswers([{ q: 'В?', answer: '  ' }])).toBe('')
  })
})

describe('formatQuestionsBlock', () => {
  it('собранный блок читается обратно parseQuestions', () => {
    const questions: QuestionSpec[] = [
      { q: 'Какой режим?', options: ['План', 'Разработка'] },
      { q: 'Что затронуть?', options: ['UI', 'Сервер'], multi: true }
    ]
    const text = `Нужны уточнения.\n\n${formatQuestionsBlock(questions)}`
    const parsed = parseQuestions(text)
    expect(parsed).not.toBeNull()
    expect(parsed?.questions).toEqual(questions)
    expect(parsed?.body).toBe('Нужны уточнения.')
  })
})

describe('ensurePlanConfirmation', () => {
  it('repairs the prose-only approval shown by the chat without dropping its plan', () => {
    const text = 'План: исправить очередь.\n\nПодтверждаешь план исправления индикации ответа и очереди? (Да, реализуй / Нужно скорректировать план)'
    const parsed = parseQuestions(ensurePlanConfirmation(text))
    expect(parsed?.body).toBe('План: исправить очередь.')
    expect(parsed?.questions[0]).toEqual({
      q: 'Подтверждаешь план исправления индикации ответа и очереди?',
      options: ['Да, реализовать план', 'Нужно скорректировать план', 'Пока не реализовывать'], multi: false
    })
  })
  it('preserves valid forms and does not turn examples or statements into questions', () => {
    const form = formatQuestionsBlock([{ q: 'Реализовать план?', options: ['Да', 'Нет'] }])
    expect(ensurePlanConfirmation(form)).toBe(form)
    for (const text of ['План реализован.', 'Почему небо голубое?', '```text\nРеализовать план?\n```']) {
      expect(ensurePlanConfirmation(text)).toBe(text)
    }
  })
})

it('turns an explicit clarification request into a form with free-text support', () => {
  const parsed = parseQuestions(ensureUserInputForm('Нужны подробности.\n\nОпишите, пожалуйста, что на изображении.'))
  expect(parsed?.body).toBe('Нужны подробности.')
  expect(parsed?.questions[0].q).toBe('Опишите, пожалуйста, что на изображении.')
  expect(parsed?.questions[0].options).toHaveLength(2)
  expect(ensureUserInputForm('Почему небо голубое?')).toBe('Почему небо голубое?')
})

it('preserves the numbered alternatives from a prose-only choice request', () => {
  const result = parseQuestions(ensureUserInputForm('Выберите вариант: (1 / 2)'))
  expect(result?.questions).toEqual([{ q: 'Выберите вариант:', options: ['1', '2'], multi: false }])
})
