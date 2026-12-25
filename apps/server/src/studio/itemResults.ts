import { instructionContextId, type StudioItemResults } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { Catalog } from './items.js'
import { sourceOf } from './itemVersions.js'
import { stability } from './itemStability.js'
import type { EvidenceQuery } from './itemEvidence.js'

export function evidenceQuery(catalog: Catalog, id: string, user: string, tenant: string | undefined,
  from: number, to: number, revision?: string, hash?: string): EvidenceQuery {
  const { mode, group, builtin } = sourceOf(catalog, id)
  const key = group === 'modeText' ? instructionContextId('shared-mode') : catalog.body(id)?.usageId
  return { user, tenant, key, mode: mode?.id, group, revision, from, to, hash: builtin ? hash : undefined }
}

export async function itemResults(db: VoiceChatDb, id: string, query: EvidenceQuery & { revision: string }, page: number): Promise<StudioItemResults> {
  const runs = await db.chat.studioItemEvidence(query)
  const pageSize = 25
  return { id, revision: query.revision, page, pageSize, total: runs.length,
    stability: stability(runs), items: runs.slice((page - 1) * pageSize, page * pageSize) }
}
