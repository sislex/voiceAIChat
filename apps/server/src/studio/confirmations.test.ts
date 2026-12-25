import { expect, it } from 'vitest'
import { confirmed, confirmations, type Application } from './confirmations.js'
import { thresholds, trustLevel } from './trustLevels.js'

const now = 100 * 86400000
const row: Application = { user: 'one', turn: 't', attempt: 1, at: now, success: true,
  model: 'm', project: 'p', tokensSaved: 8 }

it('counts one independent user across a thousand turns and suppresses small groups', () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({ ...row, turn: String(i) }))
  expect(confirmations([...rows, ...rows], now, false)).toMatchObject({
    applications: 1000, users: 1, confirmedUsers: 1, level: 'personal', projects: 1, models: 1
  })
  rows.push({ ...row, user: 'two' })
  expect(confirmations(rows, now, true)).toBeNull()
  rows.push({ ...row, user: 'three', tokensSaved: null })
  expect(confirmations(rows, now, true)).toMatchObject({ users: 3, level: 'project', tokensSaved: null })
})

it('counts the final attempt only and records a successful correction once', () => {
  const failed = { ...row, success: false }
  expect(confirmations([{ ...row, attempt: 2 }, failed, failed], now, false)).toMatchObject({
    applications: 1, successes: 1, corrections: 1, lastVerifiedAt: now, tokensSaved: 8
  })
})

it('requires a logged result or independent checks and vetoes unconfirmed claims', () => {
  const model = { kind: 'model', stageId: 'm', status: 'completed', errorReason: null } as const
  const lab = { status: 'passed' as const, result: { checks: [{ kind: 'contains', passed: true, detail: '' }] } }
  expect(confirmed([model])).toBe(false)
  expect(confirmed([model], lab)).toBe(true)
  expect(confirmed([{ ...model, claimCheck: 'unconfirmed' }], lab)).toBe(false)
  expect(confirmed([{ ...model, claimCheck: 'failed' }], lab)).toBe(false)
  expect(confirmed([{ ...model, claimCheck: 'confirmed' }])).toBe(false)
})

for (const rule of thresholds) {
  it('checks independent users, quality and age at the boundary for ' + rule.level, () => {
    const cutoff = now - rule.maxAgeDays * 86400000
    const latest = new Map(Array.from({ length: rule.minUsers }, (_, i) => [String(i), cutoff] as const))
    const rate = rule.minSuccessRate
    expect(trustLevel(latest, rate, now)).toBe(rule.level)
    expect(trustLevel(latest, rate - 0.01, now)).not.toBe(rule.level)
    latest.set('0', cutoff - 1)
    expect(trustLevel(latest, rate, now)).not.toBe(rule.level)
    latest.delete('0')
    expect(trustLevel(latest, rate, now)).not.toBe(rule.level)
  })
}
