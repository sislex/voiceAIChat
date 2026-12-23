import { describe, expect, it } from 'vitest'
import { DEFAULT_CHAT_INSTRUCTIONS } from '@voicechat/shared'
import { instructionsForMakeTesting, kanbanAutopilot, turnChatInstructions } from './chatInstructionFilter.js'

const kinds = (items: ReturnType<typeof turnChatInstructions>): Array<string | undefined> => items.map((item) => item.kind)

describe('turnChatInstructions', () => {
  it('drops task-launch only for a Kanban turn with autopilot on', () => {
    expect(kinds(turnChatInstructions(DEFAULT_CHAT_INSTRUCTIONS, { assistantKind: 'kanban', assistantAutonomy: 'auto' }, true))).not.toContain('taskLaunch')
    expect(kinds(turnChatInstructions(DEFAULT_CHAT_INSTRUCTIONS, { assistantKind: 'kanban', assistantAutonomy: 'confirm' }, true))).toContain('taskLaunch')
    // The same conversation outside the assistant panel is an ordinary chat turn.
    expect(kinds(turnChatInstructions(DEFAULT_CHAT_INSTRUCTIONS, { assistantKind: 'kanban', assistantAutonomy: 'auto' }, false))).toContain('taskLaunch')
    expect(kinds(turnChatInstructions(DEFAULT_CHAT_INSTRUCTIONS, null, false))).toContain('taskLaunch')
  })

  it('keeps the per-kind filter', () => {
    expect(kinds(turnChatInstructions(DEFAULT_CHAT_INSTRUCTIONS, { assistantKind: 'make' }, false))).not.toContain('taskLaunch')
  })

  it('treats a missing autonomy as autopilot, like the repository', () => {
    expect(kanbanAutopilot({})).toBe(true)
    expect(kanbanAutopilot({ assistantAutonomy: 'confirm' })).toBe(false)
  })
})

describe('instructionsForMakeTesting', () => {
  const qa = { assistantMode: 'make', assistantKind: 'make', disabledContext: ['make-ui-test'] } as const
  const make = { ...qa, disabledContext: [...qa.disabledContext] }
  it('only adds QA guidance in opt-in Make chats', () => {
    const result = instructionsForMakeTesting([], make)
    expect(result.map(item => item.id)).toEqual(['make-ui-qa'])
    for (const phrase of [
      'существующие компоненты', 'шрифтов', 'отступов', 'цветов', 'CSS-переменные',
      '320×568', '844×390', 'обе ориентации', 'не наезжают', 'горизонтальной прокрутки'
    ]) {
      expect(result[0]?.text).toContain(phrase)
    }
    expect(instructionsForMakeTesting([], { ...make, disabledContext: [] })).toEqual([])
    expect(instructionsForMakeTesting([], { ...make, assistantMode: 'chat' })).toEqual([])
    expect(instructionsForMakeTesting([], { ...make, disabledContext: ['required-only', 'make-ui-test'] })).toEqual([])
  })

  it('adds the text of the shared mode applied to the conversation', () => {
    const items = instructionsForMakeTesting([], { assistantKind: 'project', assistantMode: 'workspace', disabledContext: [] }, { name: 'Ревью', instructions: ' Проверяй тесты. ' })
    expect(items).toEqual([expect.objectContaining({ id: 'shared-mode', title: 'Мод «Ревью»', text: 'Проверяй тесты.', enabled: true })])
    expect(instructionsForMakeTesting([], { assistantKind: 'project', assistantMode: 'workspace', disabledContext: [] }, { name: 'Пустой', instructions: ' ' })).toEqual([])
    // An operator conversation keeps the operator instruction next to the mode text.
    expect(instructionsForMakeTesting([], { assistantKind: 'project', assistantMode: 'operator', disabledContext: [] }, { name: 'Sislexa: оператор', instructions: 'Сначала m6.' }).map(item => item.id))
      .toEqual(['shared-mode', 'operator-mode'])
  })

})
