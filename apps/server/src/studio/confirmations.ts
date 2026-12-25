import type { LabRun, StudioTrustAssessment, StudioTrustContext, StudioTrustReason, TurnStage } from '@voicechat/shared'
import { minimumGroupSize, thresholds, trustLevel } from './trustLevels.js'

export interface Application {
  user: string
  series?: string
  fingerprint?: string | null
  synthetic?: boolean
  lab?: boolean
  project: string | null
  model: string
  turn: string
  attempt: number
  at: number
  success: boolean
  tokensSaved: number | null
}

type Event = Pick<TurnStage, 'kind' | 'stageId' | 'status' | 'errorReason' | 'claimCheck' | 'claims'>

export function confirmed(events: Event[], run?: Pick<LabRun, 'status' | 'result'>): boolean {
  const model = events.find(e => e.kind === 'model')
  if (!model || model.status !== 'completed' || model.errorReason ||
    model.claimCheck === 'unconfirmed' || model.claimCheck === 'failed' ||
    model.claims?.some(c => c.verdict !== 'confirmed')) return false
  if (run) {
    const { claimCheck, checks, error } = run.result
    return run.status === 'passed' && !error && claimCheck !== 'failed' && claimCheck !== 'unconfirmed' &&
      !!checks?.some(c => c.kind !== 'claims') && checks.every(c => c.passed)
  }
  return model.claimCheck === 'confirmed' && !!model.claims?.length && model.claims.every(claim =>
    events.some(e => e.kind === 'tool' && e.stageId === claim.stageId && e.status === 'completed' && !e.errorReason))
}

// Equal timestamps cannot prove that a verification happened after a failure.
function needsRecheck(rows: Application[]) {
  let failures = 0, blocked = false, lastFailure = -Infinity
  const authors = new Set<string>()
  for (const row of rows.sort((a, b) => a.at - b.at || Number(a.success) - Number(b.success))) {
    if (!row.success) {
      authors.add(row.user)
      lastFailure = row.at
      if (++failures >= 2) blocked = true
    } else if (row.at > lastFailure && (!blocked || !authors.has(row.user))) {
      failures = 0
      blocked = false
      authors.clear()
    }
  }
  return blocked
}

export function confirmations(rows: Application[], now: number, community: boolean,
  reason?: StudioTrustReason): StudioTrustAssessment | null {
  const excluded = { repeats: 0, related: 0, synthetic: 0 }
  const turns = new Map<string, Application>()
  const failures = new Map<string, number>()
  for (const row of rows) {
    if (row.at > now) continue
    const key = JSON.stringify([row.user, row.turn])
    if (turns.has(key)) excluded.repeats++
    if (!row.success) failures.set(key, Math.min(row.attempt, failures.get(key) ?? Infinity))
    if ((turns.get(key)?.attempt ?? -1) < row.attempt) turns.set(key, row)
  }
  const users = new Set<string>(), projects = new Set<string>(), models = new Set<string>()
  const latest = new Map<string, number>()
  const measured = new Set<string>()
  let successes = 0, corrections = 0, tokens = 0, pairs = 0
  let lastVerifiedAt: number | null = null
  const inputs = new Set<string>(), series = new Set<string>()
  let applications = 0
  // Rows rejected as repeats, related or synthetic can neither raise nor clear a recheck.
  const counted: Application[] = []
  for (const [key, row] of [...turns].sort((a, b) => a[1].at - b[1].at || a[0].localeCompare(b[0]))) {
    // Preserve a negative outcome even if a success from the same series was counted.
    const input = JSON.stringify([row.user, row.fingerprint, row.success])
    const group = JSON.stringify([row.user, row.series, row.success])
    if (row.synthetic) {
      excluded.synthetic++
      if (community || !row.lab) continue
    } else if (row.fingerprint && inputs.has(input)) {
      excluded.repeats++
      continue
    } else if (row.series && series.has(group)) {
      excluded.related++
      continue
    }
    inputs.add(input)
    series.add(group)
    applications++
    counted.push(row)
    users.add(row.user)
    if (row.project) projects.add(row.project)
    if (row.model) models.add(row.model)
    if (!row.success) continue
    successes++
    if ((failures.get(key) ?? Infinity) < row.attempt) corrections++
    if (!row.synthetic) latest.set(row.user, Math.max(latest.get(row.user) ?? 0, row.at))
    if (!row.synthetic) lastVerifiedAt = Math.max(lastVerifiedAt ?? 0, row.at)
    if (row.tokensSaved !== null) {
      measured.add(row.user)
      tokens += row.tokensSaved
      pairs++
    }
  }
  if (community && users.size < minimumGroupSize) return null
  const successRate = applications ? successes / applications : null
  const reasons: StudioTrustReason[] = reason ? [reason] : []
  const level = trustLevel(latest, successRate ?? 0, now)
  if (latest.size < minimumGroupSize) reasons.push('insufficient_data')
  if (needsRecheck(counted)) reasons.push('recent_errors')
  if (successRate !== null && successRate < thresholds[thresholds.length - 1]!.minSuccessRate) reasons.push('low_success_rate')
  if (latest.size && level !== trustLevel(new Map([...latest.keys()].map(user => [user, now])), successRate ?? 0, now)) {
    reasons.push('expired_confirmations')
  }
  const blocked = !!reason || reasons.includes('recent_errors')
  return { excluded, applications, users: users.size, confirmedUsers: latest.size,
    projects: projects.size, models: models.size, successes, successRate, corrections, lastVerifiedAt,
    tokensSaved: pairs && (!community || measured.size >= minimumGroupSize) ? tokens / pairs : null,
    level: blocked ? 'experimental' : level, recommended: !blocked && level === 'recommended', reasons,
    nextAction: reason === 'select_context' ? 'select_context' : reasons.length ? 'independent_check' : null }
}

export interface TrustEvidence extends Application {
  context: StudioTrustContext
  dependency: string
}

export function trustReports(own: TrustEvidence[], community: TrustEvidence[], now: number,
  baseline?: { reason?: StudioTrustReason; since?: number }) {
  const groups = new Map<string, { context: StudioTrustContext; own: TrustEvidence[]; shared: TrustEvidence[] }>()
  for (const [source, rows] of [['own', own], ['shared', community]] as const) {
    for (const row of rows) {
      if (row.at > now) continue
      const { context } = row
      const key = JSON.stringify(context)
      let group = groups.get(key)
      if (!group) groups.set(key, group = { context, own: [], shared: [] })
      group[source].push(row)
    }
  }
  function assess(rows: TrustEvidence[], shared: boolean, local?: TrustEvidence) {
    // Drop earlier dependency epochs even when a schema change was rolled back.
    rows.sort((a, b) => b.at - a.at)
    const latest = rows[0]
    // A caller who opted out can still have a newer local configuration.
    if (shared && local && latest && local.at >= latest.at && local.dependency !== latest.dependency) return null
    const change = rows.find(row => row.dependency !== latest?.dependency)
    const current = rows.filter(row => row.at > (change?.at ?? -Infinity) && row.at >= (baseline?.since ?? 0))
    const invalidated = current.length < rows.length && !current.some(row => row.success)
    return confirmations(current, now, shared, baseline?.reason ?? (invalidated ? 'dependency_changed' : undefined))
  }

  const reports = []
  for (const group of groups.values()) {
    const personal = assess(group.own, false)!
    const shared = assess(group.shared, true, group.own[0])
    if (group.own.length || shared) {
      reports.push({ context: group.context, community: shared, personal })
    }
  }
  if (reports.length === 1) return { reports, ...reports[0]! }
  return { reports, context: null, community: null,
    personal: confirmations([], now, false, reports.length ? 'select_context' : baseline?.reason)! }
}
