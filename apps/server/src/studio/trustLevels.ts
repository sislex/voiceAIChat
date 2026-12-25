import type { StudioTrustLevel, StudioTrustThreshold } from '@voicechat/shared'

export const minimumGroupSize = 3
export const thresholds: readonly StudioTrustThreshold[] = [
  { level: 'personal', minUsers: 1, minSuccessRate: 0.6, maxAgeDays: 90 },
  { level: 'project', minUsers: minimumGroupSize, minSuccessRate: 0.75, maxAgeDays: 60 },
  { level: 'verified', minUsers: 5, minSuccessRate: 0.85, maxAgeDays: 30 },
  { level: 'recommended', minUsers: 10, minSuccessRate: 0.95, maxAgeDays: 14 }
]

// Each author must independently meet the freshness requirement.
export function trustLevel(latest: ReadonlyMap<string, number>, rate: number, now: number): StudioTrustLevel {
  let level: StudioTrustLevel = 'experimental'
  for (const rule of thresholds) {
    const cutoff = now - rule.maxAgeDays * 86400000
    let fresh = 0
    for (const at of latest.values()) if (at >= cutoff && at <= now) fresh++
    if (fresh < rule.minUsers || rate < rule.minSuccessRate) break
    level = rule.level
  }
  return level
}
