import type { LabRun, StudioExample, StudioExperienceReport, TurnStage } from '@voicechat/shared'

export type Observation = Pick<TurnStage, 'turnId' | 'stageId' | 'attempt' | 'status' | 'kind' | 'recovery' | 'claimCheck'>
export type Verification = Pick<LabRun, 'status' | 'result'>

function classify(rows: Observation[], check?: Verification): Pick<StudioExample, 'outcome' | 'evidence'> {
  const claims = [...rows.map(row => row.claimCheck), check?.result.claimCheck]
  const checks = check?.result.checks ?? []
  if (rows.some(row => row.status === 'error') || claims.includes('failed') ||
      checks.some(c => !c.passed) || check?.status === 'failed' || check?.status === 'error') {
    return { outcome: 'failure', evidence: null }
  }
  if (rows.some(row => row.status === 'cancelled') || check?.status === 'cancelled') {
    return { outcome: 'cancelled', evidence: null }
  }
  if (!claims.includes('unconfirmed') && rows.some(row => row.kind === 'model' && row.status === 'completed')) {
    if (rows.some(row => row.kind === 'model' && row.status === 'completed' && row.claimCheck === 'confirmed') &&
        rows.some(row => row.kind === 'tool' && row.status === 'completed')) {
      return { outcome: 'success', evidence: 'journal' }
    }
    if (check?.status === 'passed' && checks.some(c => c.kind !== 'claims' && c.passed)) {
      return { outcome: 'success', evidence: 'check' }
    }
  }
  return { outcome: 'unverified', evidence: null }
}

// Project the idempotent stage journal in turn/attempt order, without retaining prompt bodies.
export function experience(conversationId: string, rows: Observation[], corrections: {
  turnId: string; attempt: number; messageId: string
}[], budget: number, check?: Verification): StudioExperienceReport {
  const turns = new Map<string, Map<number, Map<string, Observation>>>()
  for (const row of rows) {
    const attempts = turns.get(row.turnId) ?? new Map<number, Map<string, Observation>>()
    const stages = attempts.get(row.attempt) ?? new Map<string, Observation>()
    stages.set(row.stageId, row)
    attempts.set(row.attempt, stages)
    turns.set(row.turnId, attempts)
  }
  const counts = { success: 0, failure: 0, cancelled: 0, unverified: 0 }
  const examples: StudioExample[] = []
  for (const [turnId, attempts] of turns) {
    let previousAttempt: number | null = null
    const ordered = [...attempts.keys()].sort((a,b) => a - b)
    for (const attempt of ordered) {
      const stages = [...attempts.get(attempt)!.values()]
      if (!stages.some(s => s.kind === 'model' || s.status === 'error' || s.status === 'cancelled')) continue
      // A Lab verdict covers only its final attempt, never an earlier retry or another turn.
      const result = classify(stages, turns.size === 1 && attempt === ordered.at(-1) ? check : undefined)
      const correctionIds = corrections.filter(c => c.turnId === turnId && c.attempt === attempt).map(c => c.messageId)
      counts[result.outcome]++
      examples.push({ conversationId, turnId, attempt, ...result, previousAttempt, correctionIds,
        recovery: stages.find(s => s.recovery)?.recovery ?? null, stageIds: stages.map(s => s.stageId),
        contribution: result.outcome === 'failure' || correctionIds.length ? 'regression-test'
          : result.outcome === 'success' ? 'verified-example' : 'review' })
      previousAttempt = attempt
    }
  }
  const analysis = examples.filter(e => e.contribution !== 'review')
    .sort((a,b) => Number(!!b.correctionIds.length) - Number(!!a.correctionIds.length) ||
      Number(b.outcome === 'failure') - Number(a.outcome === 'failure'))
    .slice(0, Number.isSafeInteger(budget) && budget > 0 ? Math.min(budget, 100) : 0)
    .map(({ turnId, attempt }) => ({ turnId, attempt }))
  return { counts, examples, analysis }
}
