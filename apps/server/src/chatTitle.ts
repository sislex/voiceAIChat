export const CHAT_TITLE_INSTRUCTION = `Только для этого первого ответа начни с одной служебной строки:
<chat-title>Краткое название темы</chat-title>
Затем с новой строки дай обычный ответ. Заголовок на языке пользователя, 3–7 слов, до 60 символов.
Осмысли весь первый запрос. Назови конкретную цель или проблему с ключевыми уточнениями,
даже если вопрос задан в конце. Не пересказывай вступление, не включай личные данные,
кавычки или разметку. В следующих ответах служебную строку не повторяй.`

const open = '<chat-title>'
const close = '</chat-title>'

// Buffer only a possible service prefix. Ordinary replies pass through immediately.
export function splitChatTitle(raw: string, final = true) {
  const start = raw.trimStart()
  const plain = { body: raw, title: '', pending: false }
  const pending = { body: '', title: '', pending: true }
  if (!start.startsWith(open)) return !final && open.startsWith(start) ? pending : plain
  const end = start.indexOf(close, open.length)
  if (end < 0) {
    const line = start.indexOf('\n')
    if (line >= 0) return { ...plain, body: start.slice(line + 1) }
    return !final && start.length < 256 ? pending : { ...plain, body: start.slice(open.length) }
  }
  const body = start.slice(end + close.length).trimStart()
  if (!final && !body && raw.length < 512) return pending
  const candidate = start.slice(open.length, end).trim().replace(/^[«"“]|[»"”!.?]+$/gu, '').trim()
  const valid = candidate && !/[<>\p{Cc}\p{Cf}]/u.test(candidate) && Array.from(candidate).length <= 60
    && !/^(?:новый разговор|краткое название темы)$/iu.test(candidate)
  return { body, title: valid ? candidate : '', pending: false }
}

export function chatTitleStream() {
  let prefix = ''
  let done = false
  let title = ''
  return {
    push(delta: string) {
      if (done) return delta
      prefix += delta
      const part = splitChatTitle(prefix, false)
      if (part.pending) return ''
      done = true
      prefix = ''
      title = part.title
      return part.body
    },
    finish(text: string) {
      const result = splitChatTitle(text.trim() ? text : prefix)
      return { title: result.title || title, body: result.body }
    }
  }
}
