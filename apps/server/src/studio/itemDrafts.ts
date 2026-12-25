import { randomUUID } from 'node:crypto'
import { blockOrderIssues, parseSharedModeInput, type BlockOrder, type SharedMode, type StudioItemDraft } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { builtinHash, invalidText } from '../prompt/builtinItems.js'
import { modeContent, orderHistory, type sourceOf } from './itemVersions.js'

type Source = ReturnType<typeof sourceOf>
export const draftKey = (user: string, tenant: string | undefined, id: string) =>
  'studio.draft.v1.' + builtinHash(JSON.stringify([user, tenant, id]))

export function readDraft(raw: string | null): StudioItemDraft | null {
  return raw ? JSON.parse(raw) as StudioItemDraft : null
}

function updatedMode(mode: SharedMode, source: Source, text: string): SharedMode | null {
  const now = Date.now()
  const next = { ...mode, updatedAt: now, version: mode.version + 1 }
  if (source.group === 'order') {
    const value: unknown = JSON.parse(text)
    if (value !== null && blockOrderIssues(value).length) return null
    const entry = { orderRevision: randomUUID(), at: now, blockOrder: value as BlockOrder | null }
    return { ...next, blockOrder: entry.blockOrder ?? undefined, orderRevision: entry.orderRevision,
      orderHistory: [...orderHistory(mode), entry] }
  }

  if (source.group === 'modeText') next.instructions = text
  else if (source.group === 'shared') {
    if (text.trimStart().startsWith('{')) {
      const content = JSON.parse(text)
      if (!content || typeof content.instructions !== 'string' ||
          Object.keys(content).some(key => !Object.hasOwn(modeContent(mode), key))) return null
      Object.assign(next, content)
      if (content.capabilities === null) delete next.capabilities
    } else next.instructions = text
  } else {
    const set = structuredClone(mode.capabilities)
    if (!set) return null
    if (source.type === 'scenario') {
      const index = set.scenarios.findIndex(x => x.id === source.child)
      const scenario = JSON.parse(text)
      if (index < 0 || scenario?.id !== source.child) return null
      set.scenarios[index] = scenario
    } else {
      const item = (source.type === 'skill' ? set.skills : set.instructions).find(x => x.id === source.child)
      if (!item || text.length > 8000) return null
      item.text = text
    }
    next.capabilities = set
  }
  if (next.instructions.length > 20000) return null
  const parsed = parseSharedModeInput(next)
  if (!parsed.ok) return null
  if (source.group === 'modeText') return { ...next, instructions: parsed.value.instructions ?? '' }
  if (source.group === 'mode') return { ...next, capabilities: parsed.value.capabilities }
  return { ...next, ...modeContent({ ...next, ...parsed.value, options: mode.options }) }
}

// Validation runs at draft time and again against the current source on publish.
export function prepareChange(source: Source, text: string): { text: string; mode?: SharedMode } | null {
  if (source.builtin) return invalidText(source.builtin.id, text) ? null : { text }
  if (!source.mode) return null
  try {
    const mode = updatedMode(source.mode, source, text)
    return mode ? { text, mode } : null
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

export async function commitChange(db: VoiceChatDb, source: Source, current: string,
  change: { text: string; mode?: SharedMode }, author: string, comment: string, pins?: string) {
  if (source.builtin) {
    const revision = Number(current) + 1
    const saved = await db.chat.appendBuiltinRevision({ id: source.builtin.id, revision,
      author, comment, createdAt: Date.now(), text: change.text, hash: builtinHash(change.text) })
    return saved ? String(revision) : null
  }
  if (!change.mode || !source.mode) return null
  if (!await db.settings.saveSharedMode(change.mode, source.mode.version, author, pins)) return null
  return source.group === 'order' ? change.mode.orderRevision! : String(change.mode.version)
}
