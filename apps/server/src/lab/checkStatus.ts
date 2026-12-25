import type { LabCheckOutcome, LabCheckStatus } from '@voicechat/shared'

export function checkStatus(last: LabCheckOutcome | undefined, current: ReadonlyMap<string, string>): LabCheckStatus {
  if (!last) return 'missing'
  if (!last.revisions || Object.entries(last.revisions).some(([id, revision]) => current.get(id) !== revision))
    return 'stale'
  return last.passed ? 'passed' : 'failed'
}

export function aggregateStatus(statuses: LabCheckStatus[]): LabCheckStatus {
  if (statuses.includes('failed')) return 'failed'
  if (statuses.includes('stale')) return 'stale'
  return statuses.length ? 'passed' : 'missing'
}
