import type { StudioItemType } from './studioItems'

export type StudioDependencyStatus = 'ok' | 'missing' | 'no_access' | 'disabled' | 'version_mismatch'
export interface StudioDependency {
  from: string
  type: StudioItemType
  name: string
  reason?: 'not_installed'
  id: string | null
  required: boolean
  status: StudioDependencyStatus
  expectedRevision?: string
}
export interface StudioConflict {
  kind: 'duplicate_instruction' | 'forbidden_tool' | 'ambiguous_tool'
  from: string
  key: string
}
export interface StudioBlockPreview {
  text: string | null
  hash: string | null
  bytes: number | null
  comparison: 'same' | 'changed' | 'not_recorded'
}
export interface StudioItemComposition {
  id: string
  dependencies: StudioDependency[]
  cycles: string[][]
  conflicts: StudioConflict[]
  preview: StudioBlockPreview
}
export interface StudioItemVersion {
  revision: string
  author: string | null
  createdAt: number | null
  text: string
  hash: string
  comment?: string
}
export interface StudioItemDraft {
  baseRevision: string
  text: string
  comment: string
  updatedAt: number
}
export interface StudioItemVersions {
  id: string
  editable: boolean
  reason?: string
  currentRevision: string
  versions: StudioItemVersion[]
  draft: StudioItemDraft | null
}
export interface StudioVersionDiff {
  from: StudioItemVersion
  to: StudioItemVersion
  changed: boolean
  startLine: number
  removed: string[]
  added: string[]
}
