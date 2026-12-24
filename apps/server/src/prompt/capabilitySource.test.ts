import { afterEach, describe, expect, it } from 'vitest'
import { EMPTY_CAPABILITIES, type ModeCapabilities, type SharedMode } from '@voicechat/shared'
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
})
