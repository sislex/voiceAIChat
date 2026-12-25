import type { UsageCounters } from './studioUsage'
import type { ConversationAssistantMode } from './types'
import type { LabToolEffect } from './lab'

export const STUDIO_ITEM_TYPES = ['instruction', 'skill', 'scenario', 'tool', 'mcpServer', 'contextBlock', 'builtinText', 'mode'] as const
export const STUDIO_ITEM_SOURCES = ['builtin', 'system', 'shared', 'personal', 'project'] as const
export type StudioItemType = typeof STUDIO_ITEM_TYPES[number]
export type StudioItemSource = typeof STUDIO_ITEM_SOURCES[number]
export interface StudioItemsQuery {
  scenarioView?: 'favorites' | 'mine'
  q?: string
  type?: StudioItemType
  source?: StudioItemSource
  scope?: string
  owner?: string
  editable?: boolean
  /** Assistant mode or the original ID of an accessible shared mode. */
  mode?: string
  sort?: 'name' | 'type' | 'createdAt' | 'updatedAt' | 'source'
  order?: 'asc' | 'desc'
  page?: number
  pageSize?: number
}
export interface StudioMcpServerInfo {
  server: string
  status: 'connected' | 'disconnected' | 'unknown'
  checkedAt: number | null
  available: boolean
  reason?: string
  modes: ConversationAssistantMode[]
  roles: string[]
  requiresMachine: boolean
}
export interface StudioToolInfo extends StudioMcpServerInfo {
  effect: LabToolEffect
  inputSchema: Record<string, unknown> | null
}
export interface StudioItemEditability {
  editable: boolean
  reason?: string
}
export interface StudioItemExample {
  phrase: string
  goal: string
  environment: string
  object: string
  allowedActions: string[]
  tools: string[]
  contraindications: string[]
  requiredInputs: string[]
  expectedResult: string
}

export interface StudioItemInventory {
  total: number
  sourceRows: number
  duplicates: number
  otherVersions: number
  byType: Record<StudioItemType, number>
  byScope: Record<string, number>
  bySource: Record<StudioItemSource, number>
  configurations: number
  executors: number
  snapshot: { total: number; delta: number }
}

export interface StudioItem extends StudioItemEditability {
  projectIds?: string[]
  tags?: string[]
  synonyms?: string[]
  examples?: StudioItemExample[]
  /** Original matching words for plain-text highlighting. */
  matchedTerms?: string[]
  id: string
  type: StudioItemType
  source: StudioItemSource
  name: string
  description: string
  owner: string | null
  author: string | null
  scope: string
  version: string
  createdAt: number | null
  updatedAt: number | null
  inherited: boolean
  dynamic: boolean
  immutable: boolean
  /** True for skills that can be used as stage templates. */
  stageTemplate?: boolean
  condition?: import('./capabilities').ItemCondition
  scenario?: import('./studioScenarios').ScenarioSummary
  tool?: StudioToolInfo
  mcpServer?: StudioMcpServerInfo
}
export interface StudioItemsPage {
  items: StudioItem[]
  page: number
  pageSize: number
  total: number
}
export type StudioItemLink = Pick<StudioItem, 'id' | 'type' | 'name'> & { href: string }
export interface StudioLibraryRef { id: string; version: string }
export interface StudioLibraryLink {
  from: string
  target: StudioLibraryRef
  type: StudioItemType
}
export interface StudioLibraryIssue {
  kind: 'missing' | 'cycle' | 'incompatible' | 'in_use'
  from: string
  to: string
  /** Why the current revision cannot replace an incompatible reference. */
  reason?: 'type_mismatch' | 'self_reference' | 'pending_removal'
  replacements?: StudioLibraryRef[]
}
export interface StudioArchiveReview extends StudioLibraryRef {
  critical: boolean
  pinned: boolean
  idleDays: number | null
  dependencies: string[]
  eligible: boolean
  archived: boolean
}
export interface StudioIndexStatus {
  active: number
  total: number
  building: number | null
  copied: number
  lag: number
}
export interface StudioStorageJob {
  scope: string
  cursor: string | null
  bytes: number
  chargedUnits: number
  quota: number
  done: boolean
}
export type StudioLibraryAction =
  | { action: 'preview' | 'merge'; source: StudioLibraryRef; target: StudioLibraryRef }
  | { action: 'protect'; id: string; critical: boolean; pinned: boolean }
  | { action: 'archive' | 'restore'; item: StudioLibraryRef }
  | { action: 'links'; id: string; links: Omit<StudioLibraryLink, 'from'>[] }
  | { action: 'replace'; id: string; previous: string; target: StudioLibraryRef }
  | { action: 'check'; remove?: string }
  | { action: 'start' | 'step' | 'cancel'; limit?: number }
  | { action: 'measure'; scope: string; cursor: string | null; quota: number }

export interface StudioItemDetail extends StudioItem {
  origins?: StudioLibraryRef[]
  text: string | null
  dependencies: StudioItemLink[]
  usedBy: StudioItemLink[]
  versionCount: number
  usage30d: UsageCounters | null
}
