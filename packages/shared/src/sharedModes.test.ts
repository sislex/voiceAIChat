import { describe, expect, it } from 'vitest'
import { builtinOperatorMode, parseSharedModeInput, sharedModeAvailable, sharedModeEditable } from './sharedModes'

describe('shared modes', () => {
  it('validates editor input and drops duplicate shares', () => {
    expect(parseSharedModeInput({ name: ' ', assistantMode: 'workspace' })).toEqual({ ok: false, error: 'Укажите название мода' })
    expect(parseSharedModeInput({ name: 'A', assistantMode: 'admin' }).ok).toBe(false)
    expect(parseSharedModeInput({ name: 'A', assistantMode: 'chat', model: 'gpt' }).ok).toBe(false)
    expect(parseSharedModeInput({ name: 'A', assistantMode: 'chat', grants: [{ kind: 'role', role: 'owner' }] }).ok).toBe(false)
    const parsed = parseSharedModeInput({ name: 'A', assistantMode: 'chat', model: 'claude:sonnet', options: { confirmations: true, extra: 1 },
      grants: [{ kind: 'user', userId: 'u' }, { kind: 'user', userId: 'u' }, { kind: 'project', projectId: 'p' }] })
    expect(parsed).toEqual({ ok: true, value: { name: 'A', description: '', assistantMode: 'chat', disabled: [], model: 'claude:sonnet', instructions: '',
      options: { confirmations: true }, grants: [{ kind: 'user', userId: 'u' }, { kind: 'project', projectId: 'p' }] } })
  })

  it('makes a mode available to its owner, shared users and project members', () => {
    const mode = { createdBy: 'ann', grants: [{ kind: 'user' as const, userId: 'eve' }, { kind: 'project' as const, projectId: 'p1' }] }
    const viewer = (userId: string, projectIds: string[] = [], systemAdmin = false) => ({ userId, systemAdmin, projectIds: new Set(projectIds) })
    expect(sharedModeAvailable(mode, viewer('ann'))).toBe(true)
    expect(sharedModeAvailable(mode, viewer('eve'))).toBe(true)
    expect(sharedModeAvailable(mode, viewer('bob', ['p1']))).toBe(true)
    expect(sharedModeAvailable(mode, viewer('bob', ['p2'], true))).toBe(false)
    const builtin = builtinOperatorMode(0)
    expect(sharedModeAvailable(builtin, viewer('root', [], true))).toBe(true)
    expect(sharedModeAvailable(builtin, viewer('bob'))).toBe(false)
    expect(sharedModeEditable(builtin, viewer('bob'))).toBe(false)
    expect(sharedModeEditable(builtin, viewer('root', [], true))).toBe(true)
    expect(sharedModeEditable({ createdBy: 'ann' }, viewer('ann'))).toBe(true)
  })
})
