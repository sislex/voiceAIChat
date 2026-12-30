import { describe, expect, it } from 'vitest'
import { effectiveChatInstructions, isContextDisabled, REQUIRED_ONLY_CONTEXT_ID, WEB_INSTRUCTION_CONTEXT_ID, WEB_MODE_CONTEXT_ID } from '@voicechat/shared'
import { applyWebMode, withWebMode } from './webMode.js'

const chat = { assistantKind: null, assistantMode: 'chat' as const }
const ids = (stored: string[], conversation: Parameters<typeof withWebMode>[1] = chat, enabled = true) => {
  const disabled = new Set(stored)
  applyWebMode(disabled, disabled.has(REQUIRED_ONLY_CONTEXT_ID))
  return effectiveChatInstructions(withWebMode([], conversation, enabled, disabled), disabled).map(item => item.id)
}

describe('built-in web mode', () => {
  it('belongs to Chat and to «Веб», and not to Required', () => {
    expect(ids([])).toEqual(['web'])
    expect(ids([REQUIRED_ONLY_CONTEXT_ID, WEB_MODE_CONTEXT_ID])).toEqual(['web'])
    expect(ids([REQUIRED_ONLY_CONTEXT_ID])).toEqual([])
    expect(isContextDisabled([REQUIRED_ONLY_CONTEXT_ID, WEB_MODE_CONTEXT_ID], WEB_INSTRUCTION_CONTEXT_ID)).toBe(false)
    expect(isContextDisabled([REQUIRED_ONLY_CONTEXT_ID], WEB_INSTRUCTION_CONTEXT_ID)).toBe(true)
  })

  it('is absent without web tools, when a person turned it off, and in other modes', () => {
    expect(ids([], chat, false)).toEqual([])
    expect(ids(['mcp-web'])).toEqual([])
    expect(ids([WEB_INSTRUCTION_CONTEXT_ID])).toEqual([])
    expect(ids([], { ...chat, assistantMode: 'workspace' })).toEqual([])
    expect(ids([], { ...chat, assistantKind: 'make' })).toEqual([])
  })
})
