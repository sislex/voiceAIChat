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
  stageTemplate?: boolean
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
export interface StudioItemDetail extends StudioItem {
  text: string | null
  dependencies: StudioItemLink[]
  usedBy: StudioItemLink[]
  versionCount: number
  usage30d: UsageCounters | null
}
