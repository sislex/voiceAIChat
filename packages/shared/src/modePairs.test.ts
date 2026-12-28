import { describe, expect, it } from 'vitest'
import { choosePair, summarizePairs, type ModePair, type PairVariant } from './modePairs'

const variant = (mode: 'normal' | 'roles', patch: Partial<PairVariant> = {}): PairVariant => ({ mode, stand: mode === 'normal' ? 'a' : 'b', model: 'm',
  costUsd: 1, durationMs: 100, files: 2, newErrors: 0, stages: [], ...patch })
const pick = (normal: Partial<PairVariant>, roles: Partial<PairVariant>, judge?: { winner: 'normal' | 'roles' | 'none'; reason: string }) =>
  choosePair({ variants: [variant('normal', normal), variant('roles', roles)], judge }, 5)
const equal = { winner: 'none' as const, reason: '' }

describe('choice of a pair', () => {
  it('drops a broken variant before quality and price', () => {
    expect(pick({ newErrors: 2, costUsd: 0.1 }, {}, { winner: 'normal', reason: '' })).toMatchObject({ winner: 'roles', by: 'rule' })
    expect(pick({ error: 'timeout' }, { files: 0 })).toMatchObject({ winner: 'none' })
  })
  it('prefers quality, then price, then time', () => {
    expect(pick({ costUsd: 0.1 }, {}, { winner: 'roles', reason: 'полнее' })).toEqual({ winner: 'roles', by: 'judge', reason: 'полнее', at: 5 })
    expect(pick({}, { costUsd: 0.8 }, equal)).toMatchObject({ winner: 'roles', by: 'rule' })
    expect(pick({ durationMs: 50 }, { costUsd: 0.97 }, equal)).toMatchObject({ winner: 'normal' })
  })
  it('leaves an unchecked or unjudged pair to a person', () => {
    expect(pick({ newErrors: null }, {}, equal)).toBeNull()
    expect(pick({}, {})).toBeNull()
  })
})

it('averages modes and stages and counts agreement with the person', () => {
  const pair = (id: string, patch: Partial<ModePair>): ModePair => ({ id, createdAt: 0, task: 't', auto: null, person: null, variants: [variant('normal'), variant('roles')], ...patch })
  const verdict = (winner: 'normal' | 'roles', by: 'rule' | 'person') => ({ winner, by, reason: '', at: 0 })
  const search = { purpose: 'search' as const, source: 'log' as const, durationMs: 10, calls: 4 }
  const summary = summarizePairs([
    pair('1', { auto: verdict('normal', 'rule'), person: verdict('roles', 'person'), variants: [variant('normal', { newErrors: 1, stages: [search] }), variant('roles', { costUsd: 3 })] }),
    pair('2', { auto: verdict('normal', 'rule'), variants: [variant('normal', { stages: [{ ...search, durationMs: 30, model: 'm' }] }), variant('roles')] })
  ])
  expect(summary.modes.normal).toEqual({ runs: 2, wins: 1, passed: 1, costUsd: 1, durationMs: 100, costPerPassedUsd: 2 })
  expect(summary.modes.roles).toMatchObject({ wins: 1, costUsd: 2 })
  expect(summary.stages).toEqual([{ mode: 'normal', purpose: 'search', model: 'm', runs: 2, durationMs: 20, calls: 4, costUsd: null }])
  expect(summary.agreement).toEqual({ agreed: 0, compared: 1 })
})
