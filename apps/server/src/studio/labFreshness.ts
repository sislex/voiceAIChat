import type { SharedMode, StudioFreshnessDependency } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { sourceRevision } from '../llm/catalogSize.js'
import { modelHash, schemaDependencies, StudioFreshnessService } from './freshness.js'

/** Only checked, non-draft runs can establish a baseline for published items. */
export async function confirmLabSources(db: VoiceChatDb, userId: string, conversationId: string,
  mode: SharedMode | null, costUsd: number) {
  const admin = (await db.identity.getUser(userId))?.role === 'admin'
  if (!admin && (!mode || mode.builtin || mode.createdBy !== userId)) return
  const before = await db.chat.latestSnapshotBefore(userId, conversationId)
  if (!before || before.truncated || before.parameters.catalogComplete === false) return
  const model = before.provider + ':' + before.model
  const dependencies: StudioFreshnessDependency[] = [
    { kind: 'model', id: model, hash: modelHash(model) },
    ...schemaDependencies(before.tools)
  ]
  const usage = await db.kb.kbUsageReport(userId, conversationId)
  for (const id of new Set(usage?.sections.map(section => section.documentId))) {
    const doc = await db.kb.kbDocumentById(id)
    if (doc) dependencies.push({ kind: 'document', id, hash: sourceRevision(doc.body) })
  }
  const builtins = before.items.filter(item => item.source === 'builtin')
  for (const item of builtins) dependencies.push({ kind: 'item', id: item.id, hash: item.revision })
  const service = new StudioFreshnessService(db)
  if (mode) await service.confirm({ itemId: mode.id, revision: String(mode.version), dependencies }, costUsd)
  if (admin) {
    for (const item of builtins) {
      await service.confirm({ itemId: item.id, revision: item.revision,
        dependencies: dependencies.filter(dep => dep.kind !== 'item' || dep.id !== item.id) }, costUsd)
    }
  }
}
