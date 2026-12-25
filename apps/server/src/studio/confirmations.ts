import type { LabRun, StudioConfirmations, TurnStage } from '@voicechat/shared'
import { minimumGroupSize, trustLevel } from './trustLevels.js'

export interface Application {
  user: string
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

export function confirmations(rows: Application[], now: number, community: boolean): StudioConfirmations | null {
  const turns = new Map<string, Application>()
  const failures = new Map<string, number>()
  for (const row of rows) {
    if (row.at > now) continue
    const key = JSON.stringify([row.user, row.turn])
    if (!row.success) failures.set(key, Math.min(row.attempt, failures.get(key) ?? Infinity))
    if ((turns.get(key)?.attempt ?? -1) < row.attempt) turns.set(key, row)
  }
  const users = new Set<string>(), projects = new Set<string>(), models = new Set<string>()
  const latest = new Map<string, number>()
  const measured = new Set<string>()
  let successes = 0, corrections = 0, tokens = 0, pairs = 0
  let lastVerifiedAt: number | null = null
  for (const [key, row] of turns) {
    users.add(row.user)
    if (row.project) projects.add(row.project)
    if (row.model) models.add(row.model)
    if (!row.success) continue
    successes++
    if ((failures.get(key) ?? Infinity) < row.attempt) corrections++
    latest.set(row.user, Math.max(latest.get(row.user) ?? 0, row.at))
    lastVerifiedAt = Math.max(lastVerifiedAt ?? 0, row.at)
    if (row.tokensSaved !== null) {
      measured.add(row.user)
      tokens += row.tokensSaved
      pairs++
    }
  }
  if (community && users.size < minimumGroupSize) return null
  const successRate = turns.size ? successes / turns.size : null
  return { applications: turns.size, users: users.size, confirmedUsers: latest.size,
    projects: projects.size, models: models.size, successes, successRate, corrections, lastVerifiedAt,
    tokensSaved: pairs && (!community || measured.size >= minimumGroupSize) ? tokens / pairs : null,
    level: trustLevel(latest, successRate ?? 0, now) }
}
