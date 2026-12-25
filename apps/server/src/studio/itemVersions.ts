import type { SharedMode, StudioItemVersion, StudioItemVersions, StudioVersionDiff } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { builtinHash } from '../prompt/builtinItems.js'
import { registry } from '../prompt/builtinRegistry.js'
import type { Catalog } from './items.js'

export function sourceOf(catalog: Catalog, id: string) {
  const [type, group, key, child] = id.split(':').map(decodeURIComponent)
  const source = ['shared', 'order', 'modeText', 'mode'].includes(group) ? catalog.modeSources.get(key) : undefined
  return { type, group, child, builtin: type === 'builtinText' ? registry.get(group) : undefined, ...source }
}

export function orderHistory(mode: SharedMode) {
  return mode.orderHistory?.length ? mode.orderHistory : [{ blockOrder: mode.blockOrder ?? null,
    orderRevision: mode.orderRevision ?? 'legacy', at: mode.updatedAt }]
}

type Stored = Omit<SharedMode, 'grants' | 'orderHistory'>
export function modeContent(mode: Stored) {
  const { name, description, instructions, disabled, model, capabilities } = mode
  return { name, description, instructions, disabled, model, capabilities }
}

function extract(mode: Stored, source: ReturnType<typeof sourceOf>): string | undefined {
  if (source.group === 'shared') return JSON.stringify({ ...modeContent(mode), capabilities: mode.capabilities ?? null }, null, 2)
  if (source.group === 'modeText') return mode.instructions
  const set = mode.capabilities
  if (!set) return undefined
  const rows = source.type === 'skill' ? set.skills : source.type === 'scenario' ? set.scenarios : set.instructions
  const item = rows.find(x => x.id === source.child)
  if (item) return 'steps' in item ? JSON.stringify(item, null, 2) : item.text
  return undefined
}

function version(revision: string | number, text: string, author: string | null, createdAt: number | null,
  comment?: string): StudioItemVersion {
  return { revision: String(revision), text, hash: builtinHash(text), author, createdAt, comment }
}

export async function itemVersions(db: VoiceChatDb, catalog: Catalog, id: string): Promise<StudioItemVersions> {
  const row = catalog.item(id)!
  const source = sourceOf(catalog, id)
  const { mode, builtin, group } = source
  const versions: StudioItemVersion[] = []
  let reason: string | undefined
  if (builtin) {
    for (const r of await db.chat.builtinRevisions(builtin.id)) {
      versions.push(version(r.revision, r.text ?? builtin.defaultText, r.author, r.createdAt, r.comment))
    }
    versions.push(version(0, builtin.defaultText, null, null))
    if (!builtin.editable) reason = builtin.reason ?? 'immutable'
  } else if (mode && row.editable) {
    if (group === 'order') {
      for (const entry of [...orderHistory(mode)].reverse()) {
        versions.push(version(entry.orderRevision, JSON.stringify(entry.blockOrder), mode.createdBy, entry.at))
      }
    } else {
      const current = extract(mode, source)
      if (current !== undefined) {
        const author = await db.settings.studioModeAuthor(mode.id)
        versions.push(version(mode.version, current, author ?? (mode.version === 1 ? mode.createdBy : null), mode.updatedAt))
        const past = await db.settings.studioModeHistory(mode.id)
        for (const { content, author } of past.sort((a, b) => b.content.version - a.content.version)) {
          if (content.version >= mode.version || content.createdBy !== mode.createdBy || content.createdAt !== mode.createdAt) continue
          const text = extract(content, source)
          if (text !== undefined) versions.push(version(content.version, text, author, content.updatedAt))
        }
      } else reason = 'inherited_capability'
    }
  }
  if (!versions.length) {
    reason ??= mode ? 'read_only' : 'no_version_store'
    versions.push(version(row.version, catalog.body(id)?.text ?? JSON.stringify(row.tool?.inputSchema ?? row.description),
      row.author, row.updatedAt))
  }
  return { id, editable: !reason && row.editable, reason, currentRevision: versions[0]!.revision, versions, draft: null }
}

// One contiguous line range bounds both memory and runtime for large edits.
export function versionDiff(from: StudioItemVersion, to: StudioItemVersion): StudioVersionDiff {
  const a = from.text.split('\n'), b = to.text.split('\n')
  let start = 0, end = 0
  const limit = Math.min(a.length, b.length)
  while (start < limit && a[start] === b[start]) start++
  while (end < limit - start && a[a.length - end - 1] === b[b.length - end - 1]) end++
  return { from, to, changed: from.hash !== to.hash, startLine: start + 1,
    removed: a.slice(start, a.length - end), added: b.slice(start, b.length - end) }
}
