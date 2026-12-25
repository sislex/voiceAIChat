export const STUDIO_RELEASES = '/api/studio/releases'

export interface StudioReleasePlan {
  version: number
  previousVersion: number
  disable: 'rollback' | 'close'
  /** Ordered candidate audience. Each stage opens a longer prefix to new users. */
  audience: string[]
  control: string[]
  internalCount: number
  pilotCount: number
  minSample: number
  /** Maximum increases over control means, in absolute units. */
  limits: { errorRate: number; durationMs: number; costUsd: number }
}
export type StudioReleaseStage = 'internal' | 'pilot' | 'general'
export interface StudioReleaseResult {
  error: boolean
  durationMs: number
  costUsd: number
  isolationViolation: boolean
}
export type StudioReleaseCommand =
  | { action: 'expand' | 'rollback' }
  | { action: 'result'; jobId: string; result: StudioReleaseResult }
  | { action: 'isolation'; jobId: string }
  | { action: 'resume'; experimentId: string; variantId: string; version: number }

export interface StudioReleaseJob {
  jobId: string
  userId: string
  version: number
  group: 'candidate' | 'control' | 'fallback'
  stage: StudioReleaseStage
  cycle: number
  result?: StudioReleaseResult
}
export interface StudioRelease {
  plan: StudioReleasePlan
  startedAt: number
  version: number
  stage: StudioReleaseStage
  cycle: number
  jobs: StudioReleaseJob[]
  stops: {
    signal: 'isolation' | 'manual' | keyof StudioReleasePlan['limits']
    at: number
    affectedJobIds: string[]
    triggerJobId?: string
  }[]
  status: 'active' | 'stopped' | 'restored' | 'closed'
  restoredVersion?: number
  incompatible: string[]
  checks: { experimentId: string; version: number; passed: boolean; runIds: string[] }[]
}
