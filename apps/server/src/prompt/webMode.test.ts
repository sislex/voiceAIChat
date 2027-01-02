import { describe, expect, it } from 'vitest'
import { IMAGE_MODE_CONTEXT_ID, IMAGE_INSTRUCTION_CONTEXT_ID, effectiveChatInstructions, isContextDisabled, REQUIRED_ONLY_CONTEXT_ID, WEB_INSTRUCTION_CONTEXT_ID, WEB_MODE_CONTEXT_ID } from '@voicechat/shared'
import { applyChatModes, withChatModes } from './webMode.js'

const chat = { assistantKind: null, assistantMode: 'chat' as const }
const ids = (stored: string[], conversation: Parameters<typeof withChatModes>[1] = chat, enabled = true) => {
  const disabled = new Set(stored)
  applyChatModes(disabled, disabled.has(REQUIRED_ONLY_CONTEXT_ID), new Set())
  return effectiveChatInstructions(withChatModes([], conversation, enabled, disabled), disabled).map(item => item.id)
}

describe('built-in web mode', () => {
  it('belongs to Chat and to «Веб», and not to Required', () => {
    expect(ids([])).toEqual(['web', 'image'])
    expect(ids([REQUIRED_ONLY_CONTEXT_ID, WEB_MODE_CONTEXT_ID])).toEqual(['web'])
    expect(ids([REQUIRED_ONLY_CONTEXT_ID])).toEqual([])
    expect(isContextDisabled([REQUIRED_ONLY_CONTEXT_ID, WEB_MODE_CONTEXT_ID], WEB_INSTRUCTION_CONTEXT_ID)).toBe(false)
    expect(isContextDisabled([REQUIRED_ONLY_CONTEXT_ID], WEB_INSTRUCTION_CONTEXT_ID)).toBe(true)
  })

  it('keeps Image independent of Web and respects manual disabling', () => {
    const image = [REQUIRED_ONLY_CONTEXT_ID, IMAGE_MODE_CONTEXT_ID]
    expect(ids(image)).toEqual(['image'])
    expect(ids([IMAGE_INSTRUCTION_CONTEXT_ID])).toEqual(['web'])
    expect(isContextDisabled(image, IMAGE_INSTRUCTION_CONTEXT_ID)).toBe(false)
    expect(isContextDisabled(image, WEB_INSTRUCTION_CONTEXT_ID)).toBe(true)
  })

  it('is absent without web tools, when a person turned it off, and in other modes', () => {
    expect(ids([], chat, false)).toEqual(['image'])
    expect(ids(['mcp-web'])).toEqual(['image'])
    expect(ids([WEB_INSTRUCTION_CONTEXT_ID])).toEqual(['image'])
    expect(ids([], { ...chat, assistantMode: 'workspace' })).toEqual([])
    expect(ids([], { ...chat, assistantKind: 'make' })).toEqual([])
  })
})
