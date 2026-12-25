import type { UsageScope } from './studioUsage'

export type StudioTrustLevel = 'experimental' | 'personal' | 'project' | 'verified' | 'recommended'
export interface StudioTrustThreshold {
  level: Exclude<StudioTrustLevel, 'experimental'>
  minUsers: number
  minSuccessRate: number
  maxAgeDays: number
}

export interface StudioTrustQuery {
  mode?: string
  environment?: UsageScope
}

export interface StudioTrustConsent {
  version: string
  enabled: boolean
}

export interface StudioConfirmations {
  applications: number
  users: number
  confirmedUsers: number
  projects: number
  models: number
  successes: number
  successRate: number | null
  corrections: number
  /** Average input tokens saved per matched laboratory pair. */
  tokensSaved: number | null
  lastVerifiedAt: number | null
  level: StudioTrustLevel
}

/** GET /api/studio/items/:id/trust. PUT changes only the caller's consent. */
export interface StudioItemTrust {
  itemId: string
  version: string
  environment: UsageScope
  accessScope: string
  supported: boolean
  sharingEnabled: boolean
  minimumGroupSize: number
  thresholds: readonly StudioTrustThreshold[]
  personal: StudioConfirmations
  /** Suppressed groups and absent data look identical. */
  community: StudioConfirmations | null
}
