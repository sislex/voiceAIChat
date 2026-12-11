// Уточняющие вопросы модели с вариантами ответов (форма в чате).
//
// Договорённость с моделью: если ей нужны уточнения, она добавляет В КОНЦЕ
// ответа fenced-блок ```questions с JSON-массивом вопросов. Клиент вырезает
// блок из текста, показывает форму с вариантами; собранные ответы уходят
// обычным сообщением пользователя. Чистые функции — без DOM и сети.

/** Один вопрос модели с предложенными вариантами ответа. */
export interface QuestionSpec {
  /** Текст вопроса. */
  q: string
  /** Предложенные варианты ответа (минимум один). */
  options: string[]
  /** true — можно выбрать несколько вариантов (чекбоксы вместо радио). */
  multi?: boolean
}

/** Результат разбора текста ответа с questions-блоком. */
export interface ParsedQuestions {
  /** Текст ответа без блока вопросов (для обычного рендера Markdown). */
  body: string
  /** Разобранные вопросы (непустой массив). */
  questions: QuestionSpec[]
}

/** Язык fenced-блока, в котором модель передаёт вопросы. */
export const QUESTIONS_FENCE = 'questions'

const FENCE_RE = /```questions[^\S\n]*\n([\s\S]*?)```[^\S\n]*/

/**
 * Инструкция модели о формате уточняющих вопросов. Добавляется к каждому
 * промпту (работает одинаково для Claude CLI и Codex CLI — без опоры на
 * системный промпт конкретного движка).
 */
export const QUESTIONS_HINT = [
  'Если для продолжения тебе нужно задать пользователю уточняющие вопросы или пользователь',
  'прямо просит задать вопрос с вариантами, обязательно используй этот формат.',
  'Не заменяй форму обычным текстовым списком и не утверждай, что формат недоступен.',
  'Если ты подготовил план и спрашиваешь, приступать ли к реализации, это тоже обязательная форма questions.',
  'Предложи подтверждение, корректировку и отказ; пользователь также может написать свой ответ.',
  'Вопрос, без ответа на который нельзя продолжать, всегда оформляй этой формой: она приостанавливает очередь чата.',
  'Добавь в самом конце ответа блок с JSON-массивом вопросов и вариантов ответа:',
  '```questions',
  '[{"q":"Текст вопроса?","options":["Вариант 1","Вариант 2"],"multi":false}]',
  '```',
  '"multi": true — разрешён выбор нескольких вариантов. Предлагай 2–5 осмысленных',
  'вариантов на вопрос. Не упоминай этот блок и его формат в тексте ответа;',
  'если вопросов нет — не добавляй блок вовсе.'
].join('\n')

/** Дописывает к промпту инструкцию о формате вопросов (пустой промпт не трогает). */
export function appendQuestionsHint(prompt: string): string {
  if (!prompt.trim()) return prompt
  return `${prompt}\n\n${QUESTIONS_HINT}`
}

/** Валидация одного вопроса из JSON (терпим к мусору от модели). */
function toQuestion(v: unknown): QuestionSpec | null {
  if (!v || typeof v !== 'object') return null
  const o = v as { q?: unknown; options?: unknown; multi?: unknown }
  if (typeof o.q !== 'string' || !o.q.trim()) return null
  if (!Array.isArray(o.options)) return null
  const options = o.options
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.trim())
    .filter((x) => x.length > 0)
  if (options.length === 0) return null
  return { q: o.q.trim(), options, ...(o.multi === true ? { multi: true } : {}) }
}

/**
 * Ищет в тексте ответа блок ```questions``` и разбирает его. Возвращает null,
 * если блока нет или JSON битый/пустой — тогда текст рендерится как обычно.
 */
export function parseQuestions(text: string): ParsedQuestions | null {
  const m = FENCE_RE.exec(text)
  if (m) {
    const questions = parseQuestionList(m[1])
    if (!questions) return null
    const body = (text.slice(0, m.index) + text.slice(m.index + m[0].length)).trim()
    return { body, questions }
  }

  // Некоторые транспорты форматируют fenced-блок до того, как ответ дойдёт до
  // ленты. Принимаем только сообщение, состоящее ЦЕЛИКОМ из валидного массива
  // QuestionSpec: произвольный JSON внутри обычного Markdown не превратится в
  // форму по ошибке.
  const questions = parseQuestionList(text)
  return questions ? { body: '', questions } : null
}

/** Разбирает и валидирует JSON-массив вопросов; битый или пустой → null. */
function parseQuestionList(json: string): QuestionSpec[] | null {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return null
  }
  if (!Array.isArray(raw)) return null
  const questions = raw.map(toQuestion).filter((q): q is QuestionSpec => q !== null)
  return questions.length > 0 ? questions : null
}

/**
 * Обратная операция к `parseQuestions`: собрать fenced-блок с вопросами, чтобы
 * продублировать вопрос модели обычным сообщением чата — UI разберёт его тем же
 * `parseQuestions` и покажет ту же форму.
 */
export function formatQuestionsBlock(questions: QuestionSpec[]): string {
  return ['```' + QUESTIONS_FENCE, JSON.stringify(questions), '```'].join('\n')
}

/** Ответ пользователя на один вопрос (выбранные варианты и/или свой текст). */
export interface QuestionAnswer {
  q: string
  /** Итоговый ответ (выбранные варианты, при multi — через «; »). */
  answer: string
}

/**
 * Собирает выбранные ответы в текст реплики пользователя. Один вопрос —
 * просто ответ; несколько — нумерованный список «вопрос — ответ».
 */
export function formatAnswers(answers: QuestionAnswer[]): string {
  const filled = answers.filter((a) => a.answer.trim().length > 0)
  if (filled.length === 0) return ''
  if (filled.length === 1) return filled[0].answer.trim()
  return filled.map((a, i) => `${i + 1}. ${a.q} — ${a.answer.trim()}`).join('\n')
}

/** Repair an explicit prose-only plan approval request; never interpret code as a request. */
export function ensurePlanConfirmation(text: string): string {
  if (parseQuestions(text)) return text
  const prose = text.replace(/```[^\n]*\n[\s\S]*?```/g, '')
  const tail = prose.trim().split(/\n\s*\n/).at(-1)?.trim() ?? ''
  if (!tail || tail.length > 700) return text
  const plan = /план|реализ|implement|implementation|plan\b/i.test(tail)
  const request = /подтвержда(?:ешь|ете|йте)|подтверд(?:и|ите)|приступ(?:ать|аем)|нач(?:ать|инаем)|реализ(?:овать|уем)|нужно.*реализ|confirm|shall I|should I|proceed|would you like/i.test(tail)
  if (!plan || !request || !(/[?？]/.test(tail) || /подтверд(?:и|ите)|please confirm/i.test(tail)) || !text.trimEnd().endsWith(tail)) return text
  const end = Math.max(tail.lastIndexOf('?'), tail.lastIndexOf('？'))
  const question = (end >= 0 ? tail.slice(0, end + 1) : tail).replace(/^[#*>\s]+/, '')
  const english = !/[а-яё]/i.test(question)
  const options = english ? ['Implement the plan', 'Revise the plan', 'Do not implement yet']
    : ['Да, реализовать план', 'Нужно скорректировать план', 'Пока не реализовывать']
  return text.trimEnd().slice(0, -tail.length).trimEnd() + '\n\n' + formatQuestionsBlock([{ q: question, options, multi: false }])
}

/** Repair explicit terminal clarification requests while leaving rhetorical prose alone. */
export function ensureUserInputForm(text: string): string {
  const planned = ensurePlanConfirmation(text)
  if (parseQuestions(planned)) return planned
  const prose = text.replace(/```[^\n]*\n[\s\S]*?```/g, '')
  const tail = prose.trim().split(/\n\s*\n/).at(-1)?.trim() ?? ''
  if (!tail || tail.length > 700 || !text.trimEnd().endsWith(tail)) return text
  // Cyrillic words do not have JavaScript word boundaries; use an explicit delimiter.
  const explicit = /(?:^|[\s,.!?])(?:уточни(?:те)?|укажи(?:те)?|опиши(?:те)?|выбери(?:те)?|пришли(?:те)?|подскажи(?:те)?|сообщи(?:те)?|подтверди(?:те)?)(?=[\s,.!?]|$)/iu.test(tail)
    || /(?:please|could you|can you)\s+(?:provide|specify|choose|confirm|clarify|describe|send)\b/i.test(tail)
  if (!explicit) return text
  const english = !/[а-яё]/i.test(tail)
  // Preserve explicit short alternatives, e.g. "Выберите вариант: (1 / 2)".
  const choice = /^(.*?)\s*\(([^()]+)\)\s*[.!?]?$/.exec(tail)
  const alternatives = choice?.[2].split(/\s*\/\s*|\s+или\s+|\s+or\s+/i).map(value => value.trim()).filter(Boolean)
  const explicitOptions = alternatives && alternatives.length >= 2 && alternatives.length <= 5
    && alternatives.every(value => value.length <= 100) ? alternatives : undefined
  return text.trimEnd().slice(0, -tail.length).trimEnd() + '\n\n' + formatQuestionsBlock([{
    q: explicitOptions ? choice![1].trim() : tail,
    options: explicitOptions ?? (english ? ['Help me decide', 'Continue with reasonable assumptions']
      : ['Помоги определиться', 'Продолжить с разумными допущениями']), multi: false
  }])
}
