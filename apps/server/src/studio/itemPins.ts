import { instructionContextId, type SharedMode } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { Catalog, itemId } from './items.js'
import { sourceOf } from './itemVersions.js'
import { composition } from './itemComposition.js'
import { snapshotItems } from '../turnSnapshots.js'

type Pins = { createdAt: number; blocks?: Array<{ id: string; version: string }>; tools: Array<{ id: string; version: string }> }

// Local children live inside the immutable parent document. Only external targets need separate pins.
export function toolPins(catalog: Catalog, mode: SharedMode) {
  const set = mode.capabilities
  if (!set) return undefined
  const names = new Set([...set.skills, ...set.scenarios].flatMap(x => x.tools))
  const tools = catalog.tools().filter(t => names.has(t.id) || names.has(t.name) ||
    names.has('mcp__' + t.tool!.server + '__' + t.name)).map(({ id, version }) => ({ id, version }))
  const blocks = catalog.list({ type: 'contextBlock', pageSize: Number.MAX_SAFE_INTEGER }).items
    .filter(b => !b.id.startsWith('contextBlock:order:')).map(({ id, version }) => ({ id, version }))
  return JSON.stringify({ createdAt: mode.createdAt, tools, blocks })
}

export async function revisionCatalog(db: VoiceChatDb, live: Catalog, id: string, revision: string) {
  const { mode, group } = sourceOf(live, id)
  const row = live.item(id)!
  if (row.version === revision && (!mode || !['shared', 'mode'].includes(group))) return live
  if (!mode || !['shared','mode','modeText'].includes(group)) return null
  let stored = mode
  if (revision !== String(mode.version)) {
    if (!row.editable) return null
    const old = (await db.settings.studioModeHistory(mode.id)).find(({ content: v }) =>
      String(v.version) === revision && v.createdBy === mode.createdBy && v.createdAt === mode.createdAt &&
      v.version < mode.version)
    if (!old) return null
    stored = { ...old.content, grants: mode.grants }
  }
  const raw = await db.settings.studioPins(mode.id, stored.version)
  if (stored === mode && !raw) return live
  const pins: Pins | null = raw ? JSON.parse(raw) : null
  const c = new Catalog()
  const set = stored.capabilities
  c.modeSources.set(stored.id, { mode: stored, set })
  const root = itemId('mode', 'shared', stored.id)
  const meta = { owner: stored.createdBy, version: revision, source: row.source }
  c.add({ ...meta, id: root, name: stored.name, type: 'mode', text: stored.instructions })
  if (stored.instructions) c.uses(root, c.add({ ...meta, id: itemId('instruction','modeText', stored.id),
    type: 'instruction', name: stored.name, text: stored.instructions }))
  const key = (kind: string, child: string) => itemId(kind, 'mode', stored.id, child)
  if (pins && pins.createdAt === stored.createdAt) for (const pin of pins.tools) {
    const tool = live.item(pin.id)
    if (tool?.tool) c.add({ ...tool, version: pin.version })
  }
  if (pins && pins.createdAt === stored.createdAt) for (const pin of pins.blocks ?? []) {
    const block = live.item(pin.id)
    if (block) c.add({ ...block, version: pin.version })
  }
  if (set) {
    const snapshot = snapshotItems([], set)
    for (const [type, rows] of [['skill', set.skills], ['scenario', set.scenarios], ['instruction', set.instructions]] as const) {
      for (const entry of rows) {
        const child = key(type, entry.id)
        const usageId = instructionContextId('mode-' + type + '-' + entry.id)
        c.add({ ...meta, id: child, name: entry.title, type, usageId, text: snapshot.get(usageId)?.text,
          stageTemplate: 'stageTemplate' in entry && entry.stageTemplate === true })
        c.uses(root, child)
        if ('skills' in entry) for (const skill of entry.skills) c.uses(child, key('skill', skill))
        if ('tools' in entry) for (const tool of c.tools()) {
          if (entry.tools.some(name => name === tool.name || name === tool.id ||
            name === 'mcp__' + tool.tool!.server + '__' + tool.name)) c.uses(child, tool.id)
        }
      }
    }
  }
  return c.item(id) ? c : null
}

export function pinnedComposition(c: Catalog, id: string, user: string, revision: string) {
  const graph = composition(c, id, user)
  const missing = graph.dependencies.some(d => !d.revision)
  return { ...graph, revision, recording: missing ? 'not_recorded' : 'recorded' }
}
