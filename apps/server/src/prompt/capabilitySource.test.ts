import { DEFAULT_BLOCK_ORDER } from '@voicechat/shared'
import { afterEach, describe, expect, it } from 'vitest'
import { EMPTY_CAPABILITIES, SISLEXA_OPERATOR_MODE_ID, type ModeCapabilities, type SharedMode } from '@voicechat/shared'
import { mergeCapabilities, setCapabilityDraft, turnMode } from './capabilitySource.js'

const skill = (id: string, text = id) => ({ id, title: id, when: id, text, tools: [] })
const caps = (patch: Partial<ModeCapabilities>): ModeCapabilities => ({ ...EMPTY_CAPABILITIES, ...patch })
const mode = (capabilities?: ModeCapabilities) => ({ name: 'Мод', instructions: 'Текст', capabilities }) as SharedMode

describe('capabilities of a turn', () => {
  afterEach(() => setCapabilityDraft('c1', null))

  it('come from the shared mode, or not at all', () => {
    expect(turnMode({ id: 'c1', assistantMode: 'chat' }, null)).toBeNull()
    expect(turnMode({ id: 'c1', assistantMode: 'chat' }, mode())).toEqual({ name: 'Мод', instructions: 'Текст' })
    expect(turnMode({ id: 'c1', assistantMode: 'chat' }, mode(caps({ skills: [skill('a')] })))?.capabilities?.skills).toHaveLength(1)
  })

  it('a laboratory draft replaces them for its conversation only', () => {
    setCapabilityDraft('c1', caps({ skills: [skill('draft')] }))
    const drafted = turnMode({ id: 'c1', assistantMode: 'operator' }, mode(caps({ skills: [skill('saved')] })))
    expect(drafted).toMatchObject({ name: 'Мод', replacesOperatorText: true })
    expect(drafted?.capabilities?.skills.map(item => item.id)).toEqual(['draft'])
    expect(turnMode({ id: 'c2', assistantMode: 'chat' }, mode(caps({ skills: [skill('saved')] })))?.capabilities?.skills[0]?.id).toBe('saved')
    setCapabilityDraft('c1', null)
    expect(turnMode({ id: 'c1', assistantMode: 'chat' }, null)).toBeNull()
  })

  it('merges by id, the later set wins', () => {
    const merged = mergeCapabilities(caps({ skills: [skill('a', 'old'), skill('b')], dispatcher: { enabled: true, model: 'claude:haiku' } }),
      caps({ skills: [skill('a', 'new')] }))
    expect(merged.skills.map(item => item.id + ':' + item.text)).toEqual(['b:b', 'a:new'])
    expect(merged.dispatcher).toEqual({ enabled: true, model: 'claude:haiku' })
    expect(mergeCapabilities(caps({}), undefined)).toEqual(caps({}))
  })

  it('the set stored in the system operator mode is the whole operator set', () => {
    const stored = { ...mode(caps({ skills: [skill('only')] })), id: SISLEXA_OPERATOR_MODE_ID } as SharedMode
    const result = turnMode({ id: 'c1', assistantMode: 'operator' }, stored)
    expect(result?.capabilities?.skills.map(item => item.id)).toEqual(['only'])
    expect(result?.capabilities?.scenarios).toEqual([])
    expect(result?.replacesOperatorText).toBe(true)
    // An empty system mode and other operator modes still start from the built-in set.
    const empty = { ...mode(), id: SISLEXA_OPERATOR_MODE_ID } as SharedMode
    expect(turnMode({ id: 'c1', assistantMode: 'operator' }, empty)?.capabilities?.scenarios.length).toBeGreaterThan(5)
    const other = { ...mode(caps({ skills: [skill('extra')] })), id: 'shared:other' } as SharedMode
    const merged = turnMode({ id: 'c1', assistantMode: 'operator' }, other)?.capabilities
    expect(merged?.skills.some(item => item.id === 'extra')).toBe(true)
    expect(merged?.scenarios.length).toBeGreaterThan(5)
  })
})

it('inherits the original capabilities for an order-only draft', () => {
  const saved = mode(caps({ skills: [skill('one')] }))
  const conversation = { id: 'order-test', assistantMode: 'chat' as const }
  setCapabilityDraft(conversation.id, { ...EMPTY_CAPABILITIES, blockOrder: DEFAULT_BLOCK_ORDER })
  try {
    expect(turnMode(conversation, saved)).toMatchObject({ blockOrder: DEFAULT_BLOCK_ORDER, capabilities: saved.capabilities })
  } finally { setCapabilityDraft(conversation.id, null) }
})
