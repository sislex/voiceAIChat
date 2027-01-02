import { describe, expect, it } from 'vitest'
import { parseTrialSettings, summarizeTrials, type ModeTrial } from './modeTrials'

const side = (mode: 'normal' | 'dispatcher', costUsd: number | null, durationMs: number | null) => ({ mode, model: 'm', costUsd, durationMs, toolCalls: 0, files: 0 })
const trial = (extra: Partial<ModeTrial>): ModeTrial => ({ id: 'x', createdAt: 1, conversationId: 'c', turnId: 't', release: '0.1.900', place: 'make',
  status: 'compared', kind: 'question', complexity: 'simple', main: side('dispatcher', 1, 1000), other: side('normal', 3, 3000), winner: 'none', serviceCostUsd: 3, ...extra })

describe('mode trials', () => {
  it('fills missing settings and refuses invalid ones', () => {
    expect(parseTrialSettings({ enabled: true, defaultProcessing: 'dispatcher' })).toEqual({ enabled: true, defaultProcessing: 'dispatcher', compareWith: 'normal', sharePercent: 100, dailyBudgetUsd: 20, excludedConversations: [] })
    const id = 'e631469b-1f33-4fe7-92d4-98c41ac2a105'
    expect(parseTrialSettings({ excludedConversations: [id, id.toUpperCase()] })?.excludedConversations).toEqual([id])
    for (const excludedConversations of [null, id, [123], [id, 'invalid'], ['']]) expect(parseTrialSettings({ excludedConversations })).toBeNull()
    for (const bad of [null, { enabled: 1 }, { compareWith: 'fast' }, { sharePercent: 0 }, { sharePercent: 1.5 }, { dailyBudgetUsd: -1 }, { dailyBudgetUsd: NaN }]) expect(parseTrialSettings(bad)).toBeNull()
  })

  it('counts wins whichever mode the user saw and compares prices of the same requests', () => {
    const summary = summarizeTrials([
      trial({ winner: 'dispatcher' }), trial({ main: side('normal', 5, 5000), other: side('dispatcher', 2, 2000), winner: 'normal' }),
      trial({ other: side('normal', null, 7000) }),
      trial({ status: 'limited', reason: 'machine', winner: 'normal', other: side('normal', 99, 1) }), trial({ status: 'skipped', reason: 'budget', other: null, serviceCostUsd: 0 })
    ])
    expect(summary).toMatchObject({ requests: 5, compared: 3, statuses: { compared: 3, limited: 1, skipped: 1 }, serviceCostUsd: 12 })
    expect(summary.modes).toEqual([
      { mode: 'normal', runs: 3, better: 1, equal: 1, worse: 1, costUsd: 4, durationMs: 5000 },
      { mode: 'dispatcher', runs: 3, better: 1, equal: 1, worse: 1, costUsd: 1.5, durationMs: 4000 / 3 }
    ])
    expect(summary.reasons).toEqual([{ reason: 'machine', count: 1 }, { reason: 'budget', count: 1 }])
  })

  it('orders kinds and complexity as listed and releases from the newest', () => {
    const summary = summarizeTrials([trial({ kind: 'text', complexity: 'complex', release: '0.1.99' }), trial({ release: '0.1.100' })])
    expect(summary.byKind.map(item => item.key)).toEqual(['question', 'text'])
    expect(summary.byComplexity.map(item => item.key)).toEqual(['simple', 'complex'])
    expect(summary.byRelease.map(item => item.key)).toEqual(['0.1.100', '0.1.99'])
  })
})
