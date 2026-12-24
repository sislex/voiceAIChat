import { describe, expect, it } from 'vitest'
import { chatTitleStream, splitChatTitle } from './chatTitle.js'

describe('chat title service line', () => {
  it('takes the title from the first line', () => {
    expect(splitChatTitle('<chat-title>Красный круг</chat-title>\nКруг на белом фоне.')).toEqual({ body: 'Круг на белом фоне.', title: 'Красный круг', pending: false })
  })

  it('removes a service line written after an announcement of a tool call', () => {
    const raw = 'Открою приложенное изображение.<chat-title>Красный круг на картинке</chat-title>\nКрасный круг на белом фоне.'
    expect(splitChatTitle(raw)).toEqual({ body: 'Открою приложенное изображение. Красный круг на белом фоне.', title: 'Красный круг на картинке', pending: false })
    const stream = chatTitleStream()
    expect(stream.push('Открою приложенное изображение.')).toBe('Открою приложенное изображение.')
    expect(stream.finish(raw)).toEqual({ title: 'Красный круг на картинке', body: 'Открою приложенное изображение. Красный круг на белом фоне.' })
  })

  it('leaves an ordinary reply untouched', () => {
    expect(splitChatTitle('Просто ответ.')).toEqual({ body: 'Просто ответ.', title: '', pending: false })
  })
})
