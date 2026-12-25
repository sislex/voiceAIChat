import type { StudioItem, StudioItemExample, StudioItemType } from './studioItems'

export const STUDIO_SEARCH_PATH = '/api/studio/search'
export const STUDIO_SEARCH_TOOLS = ['search', 'describe', 'examples', 'dependencies', 'compatibility', 'access'] as const
export const STUDIO_SEARCH_ENVIRONMENTS = ['store', 'preview', 'development', 'workspace'] as const
export type StudioSearchEnvironment = typeof STUDIO_SEARCH_ENVIRONMENTS[number]
export interface StudioSearchScope {
  environment?: StudioSearchEnvironment
  mode?: string
  projectId?: string
  model?: string
}
export interface StudioSearchRequest extends StudioSearchScope {
  q: string
  productId?: string
  storeId?: string
  type?: StudioItemType
  minQuality?: number
  maxCostUsd?: number
  limit?: number
}
export interface StudioSearchLookup extends StudioSearchScope {
  id: string
  version?: string
}
export interface StudioSearchStats {
  preference?: import('./studioCart').StudioCartGuidance['preference']
  attempts: number
  verified: number
  lastUsedAt: number | null
  latencyMs: number | null
  costUsd: number | null
}
export interface StudioSearchCard extends Pick<StudioItem, 'id' | 'version' | 'name' | 'source' | 'type'> {
  effect: string
  conditions: string[]
  reasons: string[]
  stats: StudioSearchStats
  quality: number | null
}
export interface StudioSearchResult {
  environment: StudioSearchEnvironment
  goal: string
  items: StudioSearchCard[]
  parameters?: { productId?: string; storeId?: string; quantity: 1 }
  question?: string
}
export interface StudioSearchDetails {
  id: string
  version: string
  accessible?: boolean
  compatible?: boolean
  conflicts?: string[]
  examples?: StudioItemExample[]
  dependencies?: StudioSearchLookup[]
  tools?: string[]
  inputs?: string[]
  effect?: string
  conditions?: string[]
}
