export const MEMORY_SCOPES = ['task', 'conversation', 'user', 'project', 'organization', 'method'] as const
export type MemoryScope = typeof MEMORY_SCOPES[number]
export const MEMORY_FACTS_PATH = '/api/memory/facts'

export interface MemoryFact {
  id: string
  scope: MemoryScope
  ownerId: string
  projectId?: string
  conversationId?: string
  taskId?: string
  category: string
  text: string
  source: {
    kind: 'user_stated' | 'derived' | 'imported'
    conversationId?: string
    messageId?: string
  }
  derivedFromId?: string
  createdAt: number
  updatedAt: number
  expiresAt?: number
  lastUsedAt?: number
  revision: number
  status: 'active' | 'superseded' | 'forgotten' | 'archived' | 'revoked'
}

export type CreateMemoryFact = Pick<MemoryFact, 'scope' | 'category' | 'text' | 'projectId' |
  'conversationId' | 'taskId' | 'expiresAt' | 'derivedFromId'> & { source?: MemoryFact['source'] }
export interface CorrectMemoryFact { text: string; expectedRevision: number }
export interface MemoryFactHistory extends MemoryFact { revisions: MemoryFact[] }
export interface ForgetMemoryResult { affected: Array<Pick<MemoryFact, 'id' | 'revision'>> }

export const MEMORY_SETTINGS_PATH = '/api/memory/settings'
export const MEMORY_RETENTION_PATH = '/api/admin/memory/retention'
export const MEMORY_CONSENTS_PATH = '/api/memory/consents'

export interface MemorySettings {
  useMemory: boolean
  recordMemory: boolean
  excludedCategories: string[]
  categoryRetentionMs: Record<string, number>
}

export interface MemoryRetentionPolicy {
  maxRetentionMs: number | null
}

export interface GrantMemoryConsent {
  factId: string
  revision: number
  recipientProjectId: string
  fields: Array<'category' | 'text'>
  expiresAt: number
}

export interface MemoryConsent extends GrantMemoryConsent {
  id: string
  revokedAt?: number
  status: 'pending' | 'cancelled' | 'published' | 'review_required'
  publishedFactId?: string
}
