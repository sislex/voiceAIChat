import { expect, it } from 'vitest'
import { confirmed, confirmations, trustReports, type Application } from './confirmations.js'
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

it('excludes a hundred resubmissions, related turns and synthetic checks without exposing identities', () => {
  const original = { ...row, fingerprint: 'private', series: 'conversation' }
  const retries = Array.from({ length: 100 }, (_, i) => ({ ...original, turn: String(i), at: now + i + 1 }))
  const result = confirmations([original, ...retries,
    { ...original, turn: 'followup', fingerprint: 'another', at: now + 101 },
    { ...row, turn: 'test', synthetic: true }], now + 102, false)
  expect(result).toMatchObject({ applications: 1, lastVerifiedAt: now, successes: 1,
    excluded: { repeats: 100, related: 1, synthetic: 1 } })
  expect(JSON.stringify(result)).not.toContain('private')
  expect(confirmations([{ ...row, lab: true, synthetic: true }], now, false)?.level).toBe('experimental')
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

it('suspends a recommendation despite high historical success until another user verifies it', () => {
  const history = Array.from({ length: 100 }, (_, i) => ({
    ...row, user: String(i % 10), turn: String(i), at: now - 10
  }))
  const report = () => confirmations([...history].reverse(), now, true)
  expect(report()).toMatchObject({ recommended: true, level: 'recommended' })
  for (const i of [1, 2]) {
    history.push({ ...row, turn: 'error' + i, at: now - 5 + i, success: false })
  }
  expect(report()).toMatchObject({ recommended: false, level: 'experimental',
    reasons: ['recent_errors'], nextAction: 'independent_check' })
  history.push({ ...row, turn: 'retry', at: now - 2 })
  expect(report()?.recommended).toBe(false)
  history.push({ ...row, user: '2', turn: 'independent', at: now - 1 })
  expect(report()).toMatchObject({ recommended: true, reasons: [], nextAction: null })
})

it('isolates model and version groups, suppressing rare contexts and invalidating changed dependencies', () => {
  const context = { task: 'make-order', provider: 'p', model: 'm', coreVersion: '1' }
  const history = Array.from({ length: 10 }, (_, i) => ({
    ...row, context, dependency: 'a', user: String(i), at: now - 1
  }))
  const reports = () => trustReports([], history, now)
  history.push({ ...row, dependency: 'a', context: { ...context, model: 'other' } },
    { ...row, dependency: 'a', context: { ...context, coreVersion: '2' } })
  expect(reports().reports).toHaveLength(1)
  expect(reports().community).toMatchObject({ recommended: true, applications: 10 })
  history.push({ ...row, context, dependency: 'b' })
  expect(reports().community).toBeNull()
  expect(reports().reports).toEqual([])
  history.push(...['a', 'b'].map(user => ({ ...row, context, dependency: 'b', user })))
  expect(reports().community).toMatchObject({ recommended: false, applications: 3 })
})
