import type { UsageScope } from './studioUsage'

export type StudioTrustLevel = 'experimental' | 'personal' | 'project' | 'verified' | 'recommended'
export interface StudioTrustThreshold {
  level: Exclude<StudioTrustLevel, 'experimental'>
  minUsers: number
  minSuccessRate: number
  maxAgeDays: number
}

export interface StudioTrustContext {
  task: string
  provider: string
  model: string
  coreVersion: string
}

export type StudioTrustReason = 'insufficient_data' | 'select_context' | 'dependency_changed' |
  'failed_recheck' | 'recent_errors' | 'low_success_rate' | 'expired_confirmations'

export interface StudioTrustAssessment extends StudioConfirmations {
  reasons: StudioTrustReason[]
  recommended: boolean
  nextAction: 'select_context' | 'independent_check' | null
}

export interface StudioTrustReport {
  context: StudioTrustContext
  personal: StudioTrustAssessment
  community: StudioTrustAssessment | null
}

export interface StudioTrustQuery extends Partial<StudioTrustContext> {
  mode?: string
  environment?: UsageScope
}

export interface StudioTrustConsent {
  version: string
  enabled: boolean
}

export interface StudioConfirmations {
  /** Raw lab measurements remain available, but cannot confer trust. */
  excluded?: { repeats: number; synthetic: number; related: number }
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
  /** Only contexts visible to the caller, after community suppression. */
  reports: StudioTrustReport[]
  context: StudioTrustContext | null
  personal: StudioTrustAssessment
  /** Suppressed groups and absent data look identical. */
  community: StudioTrustAssessment | null
}

export interface StudioSafetyVersion {
  itemId: string
  version: string
}

/** GET/POST /api/studio/items/:id/safety. Evidence is resolved by Core. */
export type StudioSafetyAction =
  | { action: 'quarantine'; version: string; failure?: import('./studioLearning').StudioAttempt }
  | { action: 'verify'; version: string; evidence: import('./studioLearning').StudioAttempt }
  | { action: 'approve'; version: string }

export interface StudioSafetyIncident extends StudioSafetyVersion {
  reason: 'moderator' | 'error_threshold'
  responsible: string
  openedAt: number
  regression: { expected: 'confirmed'; actions: import('./turnStages').ActionClass[]; failure: 'unsupported_claim' | 'incomplete' | 'failed_check' | 'moderator' }
  protocol: Array<{ action: 'verify' | 'approve'; version: string; by: string; at: number
    passed: boolean; dependenciesPassed: boolean }>
  replacement?: StudioSafetyVersion
}

export interface StudioSafetyReport extends StudioSafetyVersion {
  blocked: boolean
  affected: StudioSafetyVersion[]
  scenarios: StudioSafetyVersion[]
  incidents: StudioSafetyIncident[]
}
