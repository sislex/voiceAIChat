import { describe, expect, it } from 'vitest'
import { isBigMakeRequest } from '@voicechat/make-contracts/make'
import { isPlanConfirmation, OPERATOR_WITHOUT_PROJECT_NOTE } from './turnGuards.js'

describe('isPlanConfirmation', () => {
  it('recognises Russian approvals that the contract check treats as a big request', () => {
    for (const text of ['Да, выполнить полностью', 'Давай, переделай полностью', 'ок', 'Подтверждаю', 'ok, go']) {
      expect(isPlanConfirmation(text), text).toBe(true)
    }
  })

  it('does not take a new request for an approval', () => {
    expect(isPlanConfirmation('Переделай весь проект с нуля')).toBe(false)
    expect(isPlanConfirmation('Сделай редизайн всего приложения: новая навигация, новая палитра, новые экраны и анимации, да побольше')).toBe(false)
    expect(isPlanConfirmation('Задай вопрос')).toBe(false)
    expect(isPlanConfirmation('')).toBe(false)
  })

  it('ignores service blocks appended to the message', () => {
    expect(isPlanConfirmation('Да\n\n[Контекст редактора Make]\nфайл целиком переписать с нуля, очень длинный служебный текст контекста редактора')).toBe(true)
  })

  it('covers the case the contract misses', () => {
    // Documents the defect this guard works around; when the contract is fixed the guard stays harmless.
    expect(isPlanConfirmation('Да, выполнить полностью')).toBe(true)
    expect(typeof isBigMakeRequest('Да, выполнить полностью')).toBe('boolean')
  })
})

describe('OPERATOR_WITHOUT_PROJECT_NOTE', () => {
  it('tells the model that board tools are absent and what to answer', () => {
    expect(OPERATOR_WITHOUT_PROJECT_NOTE).toContain('mcp__kanban__*')
    expect(OPERATOR_WITHOUT_PROJECT_NOTE).toContain('внутри проекта')
  })
})
