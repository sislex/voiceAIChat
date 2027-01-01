import { expect, it } from 'vitest'
import { dispatcherPrompt, type ModeCapabilities } from '@voicechat/shared'
import { registry } from './builtinRegistry.js'
import { builtinHash, Builtins, invalidText, bindBuiltinTools, descriptionFor, pinBuiltinTools } from './builtinItems.js'
import { OPERATOR_CAPABILITY_SET } from '../operator/operatorCapabilities.js'
import { setCapabilityDraft, turnMode } from './capabilitySource.js'
import { instructionsForMakeTesting } from './chatInstructionFilter.js'
import { TOOL_FREE_TURN_HINT, USER_MESSAGE_MARK } from '../turns.js'

function row(id: string, text: string) {
  return { id, text, revision: 1, hash: builtinHash(text), author: 'admin', createdAt: 1, comment: '' }
}

it('indexes the Core catalog and validates every editable default', () => {
  const counts = { instruction: 0, modeText: 0, dispatcherPrompt: 0, toolDescription: 0 }
  for (const [id, def] of registry) {
    counts[def.kind]++
    expect(def.id).toBe(id)
    expect(def.defaultText.trim()).not.toBe('')
    if (def.editable) expect(invalidText(id, def.defaultText), id).toBeUndefined()
    else expect(def.reason).toBeTruthy()
    if (def.kind === 'toolDescription') expect(def.toolName).toBeTruthy()
  }
  expect(counts).toEqual({ instruction: 55, modeText: 81, dispatcherPrompt: 9, toolDescription: 101 })
})

it('keeps the Make browser permission rule locked in the mode catalog', () => {
  const id = 'builtin.mode.browser-lock'
  expect(registry.get(id)).toMatchObject({
    kind: 'modeText',
    editable: false,
    defaultText: expect.stringContaining('Разрешение действует на всю задачу'),
  })
  expect(new Builtins().text(id)).toContain('отдельное согласие пользователя на каждое такое действие')
})

it('preserves empty-store strings for chat, QA and dispatch', () => {
  const set = new Builtins()
  expect(set.text('builtin.message')).toBe(USER_MESSAGE_MARK)
  expect(set.text('builtin.mode.text') + set.text('builtin.no-tools-answer')).toBe(TOOL_FREE_TURN_HINT)
  const qa = { assistantMode: 'make', assistantKind: 'make', disabledContext: ['make-ui-test'] } as const
  const conversation = { ...qa, disabledContext: [...qa.disabledContext] }
  expect(instructionsForMakeTesting([], conversation, null, null, null, set.text))
    .toEqual(instructionsForMakeTesting([], conversation))
  expect(dispatcherPrompt(OPERATOR_CAPABILITY_SET, 'Hello', set.text('builtin.dispatch.rules')))
    .toBe(dispatcherPrompt(OPERATOR_CAPABILITY_SET, 'Hello'))
})

it('keeps laboratory drafts above the fallback operator set', () => {
  const set = new Builtins([row('builtin.operator.report', 'Answer briefly')])
  const conv = { id: 'draft-check', assistantMode: 'operator' as const }
  const report = (mode?: ModeCapabilities) => mode?.instructions.find(item => item.id === 'report')?.text
  expect(report(turnMode(conv, null, set)?.capabilities)).toBe('Answer briefly')
  const original = report(OPERATOR_CAPABILITY_SET)
  expect(original).not.toBe('Answer briefly')
  setCapabilityDraft(conv.id, OPERATOR_CAPABILITY_SET)
  try {
    expect(report(turnMode(conv, null, set)?.capabilities)).toBe(original)
  } finally { setCapabilityDraft(conv.id, null) }
})

it('renders dynamic limits without accepting new placeholders or mutating the next attempt', () => {
  const id = 'builtin.tool.remote.read'
  expect(invalidText(id, 'Read {{readLines}}')).toBe('missing_marker')
  expect(invalidText(id, '{{readLines}} {{readChars}} {{unknown}}')).toBe('unknown_marker')
  const set = new Builtins([row(id, 'Read {{readLines}} lines or {{readChars}} characters')])
  const request = { remote: { mcpUrl: 'https://example.invalid/mcp?turn=one' } }
  const release = pinBuiltinTools(set, request)
  const query = Object.fromEntries(new URL(request.remote.mcpUrl).searchParams)
  const server = {}
  try {
    bindBuiltinTools(server, query)
    expect(descriptionFor(server, id, 'Default', { readLines: 5, readChars: 50 })).toBe('Read 5 lines or 50 characters')
    expect(set.applied.get(id)?.revision).toBe('1')
  } finally { release?.() }
  const later = {}
  bindBuiltinTools(later, query)
  expect(descriptionFor(later, id, 'Default')).toBe('Default')
})
