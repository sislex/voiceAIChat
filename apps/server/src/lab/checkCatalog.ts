import { sharedModeAvailable, type LabCoverageScope, type LabStudioCheck, type SharedMode, type TurnSnapshotBefore } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { sharedModeViewer } from '../sharedModes/access.js'
import { Builtins } from '../prompt/builtinItems.js'
import { registry } from '../prompt/builtinRegistry.js'
import { snapshotItems } from '../turnSnapshots.js'

export interface CatalogEntry {
  scope: LabCoverageScope
  revision: string
  text?: string
  updatedAt?: number
}
export type Catalog = Map<string, CatalogEntry>

const scoped = (modeId: string, id: string) => modeId + ':' + id

export async function checkCatalog(db: VoiceChatDb, userId: string): Promise<Catalog> {
  const [rows, modes, viewer] = await Promise.all([
    db.chat.builtinRevisions(), db.settings.listSharedModes(), sharedModeViewer(db, userId)
  ])
  const catalog: Catalog = new Map()
  const builtins = new Builtins(rows)
  const updated = new Map(rows.map(row => [row.id, row.createdAt]))
  for (const id of registry.keys()) {
    const { revision, text } = builtins.item(id)
    catalog.set(id, { scope: id.startsWith('builtin.scenario.') ? 'scenario' : 'item',
      revision, text, updatedAt: updated.get(id) })
  }
  for (const mode of modes) {
    if (!sharedModeAvailable(mode, viewer)) continue
    catalog.set(mode.id, { scope: 'mode', revision: String(mode.version), text: mode.instructions, updatedAt: mode.updatedAt })
    for (const item of snapshotItems([], mode.capabilities).values()) {
      catalog.set(scoped(mode.id, item.id), { scope: item.source === 'scenario' ? 'scenario' : 'item',
        revision: item.revision, text: item.text, updatedAt: mode.updatedAt })
    }
  }
  for (const stage of ['dispatcher', 'assembly', 'model', 'tool', 'summary'])
    catalog.set('stage:' + stage, { scope: 'stage', revision: '1' })
  return catalog
}

export function revisionsFor(check: LabStudioCheck, catalog: Catalog, mode?: SharedMode | null, before?: TurnSnapshotBefore) {
  const actual = new Map<string, string>()
  if (mode) actual.set(mode.id, String(mode.version))
  for (const item of before?.items ?? []) {
    const id = item.source === 'builtin' || !mode ? item.id : scoped(mode.id, item.id)
    if (catalog.has(id)) actual.set(id, item.revision)
  }
  // An explicit dependency list narrows a check to the relevant part of a mixed turn.
  const ids = new Set([check.itemId, ...(check.dependencies ?? actual.keys())])
  return Object.fromEntries([...ids].map(id => [id, actual.get(id) ?? catalog.get(id)?.revision ?? 'unavailable']))
}
