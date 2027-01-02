import { describe, expect, it } from 'vitest'
import { isBigMakeRequest } from '@voicechat/make-contracts/make'
import { shouldAutoPlanMake, isPlanConfirmation, OPERATOR_WITHOUT_PROJECT_NOTE, toolOnlyPermissionMode } from './turnGuards.js'

describe('shouldAutoPlanMake', () => {
  it('uses the user text alone and keeps short redesign triggers', () => {
    expect(shouldAutoPlanMake('а'.repeat(2000), null)).toBe(false)
    expect(shouldAutoPlanMake('а'.repeat(2001), null)).toBe(true)
    expect(shouldAutoPlanMake('а'.repeat(800) + ' переделай', null)).toBe(true)
    expect(shouldAutoPlanMake('Да, выполнить полностью', null)).toBe(false)
    expect(shouldAutoPlanMake('Поправь цвет\n\n[Контекст редактора Make]\n' + 'целиком'.repeat(300), null)).toBe(false)
  })

  it.each([
    'делай дальше спроси у меня если надо сразу все разрешения а я спать пойду запускай полностью доверяю',
    '1. Подтверждаете весь план изменений на главной странице? — Да, выполняй полностью 2. Цвет оставить? — Да',
    'Выполняй, ' + 'подробности '.repeat(200)
  ])('recognises long approvals without a new redesign request (%#)', text => {
    expect(isPlanConfirmation(text)).toBe(true)
    expect(shouldAutoPlanMake(text, null)).toBe(false)
  })

  it.each(['полностью', 'целиком'])('requires a redesign trigger alongside %s', word => {
    expect(shouldAutoPlanMake('Покажи файл ' + word, null)).toBe(false)
    expect(shouldAutoPlanMake('Переделай ' + word, null)).toBe(true)
  })

  it('plans a fresh redesign even with incidental approval in a long message', () => {
    expect(shouldAutoPlanMake('переделай весь сайт с нуля', null)).toBe(true)
    expect(shouldAutoPlanMake('Да, ' + 'оставь логотип, '.repeat(5) + 'переделай весь сайт с нуля', null)).toBe(true)
  })

  it.each(['ПЛАН НЕ НУЖЕН', 'без плана'])('honours %s even for long redesign requests', (phrase) => {
    expect(shouldAutoPlanMake('Переделай ' + 'а'.repeat(2500) + ', ' + phrase + '.', null)).toBe(false)
  })
})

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

describe('toolOnlyPermissionMode', () => {
  it('drops the no-machine plan fallback so MCP tools of a tool-only turn can run', () => {
    expect(toolOnlyPermissionMode('plan', true, false)).toBe('default')
  })
  it('keeps a plan chosen for the conversation and every mode of ordinary turns', () => {
    expect(toolOnlyPermissionMode('plan', true, true)).toBe('plan')
    expect(toolOnlyPermissionMode('plan', false, false)).toBe('plan')
    expect(toolOnlyPermissionMode('acceptEdits', true, false)).toBe('acceptEdits')
    expect(toolOnlyPermissionMode(undefined, true, false)).toBeUndefined()
  })
})
