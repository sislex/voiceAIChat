import { describe, expect, it, vi } from 'vitest'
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
    const items = instructionsForMakeTesting([], { assistantKind: null, assistantMode: 'workspace', disabledContext: [] }, { name: 'Ревью', instructions: ' Проверяй тесты. ' })
    expect(items).toEqual([expect.objectContaining({ id: 'shared-mode', title: 'Мод «Ревью»', text: 'Проверяй тесты.', enabled: true })])
    expect(instructionsForMakeTesting([], { assistantKind: null, assistantMode: 'workspace', disabledContext: [] }, { name: 'Пустой', instructions: ' ' })).toEqual([])
    // An operator conversation keeps the operator instruction next to the mode text.
    expect(instructionsForMakeTesting([], { assistantKind: null, assistantMode: 'operator', disabledContext: [] }, { name: 'Sislexa: оператор', instructions: 'Сначала m6.' }).map(item => item.id))
      .toEqual(['shared-mode', 'operator-mode'])
  })

})

describe('shared mode capabilities in a turn', () => {
  const capabilities = {
    instructions: [{ id: 'rule', title: 'Правило', text: 'Называй числа.', required: false }],
    skills: [{ id: 'prod', title: 'Прод', when: 'состояние прода', text: 'Сначала prod_status.', tools: [] }],
    scenarios: [], dispatcher: { enabled: false, model: '' }
  }
  const mode = { name: 'Мой мод', instructions: 'Общий текст.', capabilities }
  it('adds instructions and the catalog after the mode text', () => {
    const ids = instructionsForMakeTesting([], { assistantMode: 'chat' }, mode).map(item => item.id)
    expect(ids).toEqual(['shared-mode', 'mode-instruction-rule', 'mode-catalog'])
  })
  it('restores the original catalog on server rollback', () => {
    const catalog = (selection?: { skillIds: string[], instructionsOff: string[] }) =>
      instructionsForMakeTesting([], { assistantMode: 'chat' }, mode, null, selection).at(-1)?.text
    const choice = { skillIds: [], instructionsOff: [] }
    try {
      vi.stubEnv('VC_SHORT_CAPABILITY_CATALOG', undefined)
      const full = catalog()
      expect(full).toContain('состояние прода')
      expect(catalog(choice)).not.toContain('состояние прода')
      vi.stubEnv('VC_SHORT_CAPABILITY_CATALOG', 'false')
      expect(catalog(choice)).toBe(full)
    } finally { vi.unstubAllEnvs() }
  })
  it('uses the choice of the dispatcher', () => {
    const items = instructionsForMakeTesting([], { assistantMode: 'chat' }, mode, null, { skillIds: ['prod'], instructionsOff: ['rule'] })
    expect(items.map(item => item.id)).toEqual(['shared-mode', 'mode-skill-prod'])
    expect(items[1]!.text).toContain('Сначала prod_status.')
  })
  it('leaves a mode without capabilities as it was', () => {
    expect(instructionsForMakeTesting([], { assistantMode: 'chat' }, { name: 'Старый', instructions: 'Текст.' }).map(item => item.id)).toEqual(['shared-mode'])
  })
})
