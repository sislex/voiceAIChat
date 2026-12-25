import type { SharedMode } from './sharedModes'

export const STUDIO_MODES = '/api/studio/modes'

export interface StudioModePin {
  id: string
  version: number
}

export interface StudioModeCard {
  scope: 'mine' | 'system'
  mode: SharedMode
  permissions: { copy: boolean; edit: boolean; archive: boolean }
}

export interface StudioModeCopy {
  version: number
  name: string
}

export interface StudioModeArchive {
  version: number
  archived: boolean
}

export interface StudioModeRule {
  enabled: boolean
  contains?: string
  requireMachine?: boolean
}

export interface StudioModeComparison {
  experimentId: string
  mainVariantId: string
  adaptationVariantId: string
}

export interface StudioModeConfirmation extends StudioModeComparison {
  revision: number
  restrictions: string[]
  rule: StudioModeRule
}

export interface StudioModeEvidence extends StudioModeComparison {
  main: StudioModePin
  adaptation: StudioModePin
  mainModel: string
  model: string
  resolvedMainModel: string
  resolvedModel: string
  comparisonHash: string
  runIds: string[]
  dependencies: Record<string, string>
  restrictions: string[]
  rule: StudioModeRule
}

export interface StudioModeCatalog {
  mine: StudioModeCard[]
  archived: StudioModeCard[]
  system: StudioModeCard[]
}

export interface StudioModeConfirmationResult {
  revision: number
  evidence: StudioModeEvidence
}

export interface StudioModeCompatibility {
  revision: number
  main: StudioModePin
  adaptations: Array<StudioModeEvidence & { status: 'verified' | 'stale' }>
}

export interface StudioModePreview {
  model: string
  text: string
  machine: boolean
}

export interface StudioModeSelection {
  selected: StudioModePin
  reason: 'main' | 'matched' | 'stale' | 'disabled' | 'conditions'
}
