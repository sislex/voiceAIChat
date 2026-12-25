import type { SharedMode, ModeCapabilities, StudioItemEditability } from '@voicechat/shared'
import type { StudioItem, StudioItemDetail, StudioItemLink, StudioItemsPage, StudioItemsQuery, UsageCounters } from '@voicechat/shared'
import { sourceRevision } from '../llm/catalogSize.js'

export const itemId = (...parts: string[]) => parts.map(encodeURIComponent).join(':')
type EditSource =
  | { builtin: StudioItemEditability }
  | { modeEditable: boolean; inheritedCapability?: boolean }

function itemEditability(source?: EditSource): StudioItemEditability {
  if (!source) return { editable: false, reason: 'no_version_store' }
  if ('builtin' in source) return source.builtin.editable
    ? { editable: true }
    : { editable: false, reason: source.builtin.reason ?? 'immutable' }
  if (source.inheritedCapability) return { editable: false, reason: 'inherited_capability' }
  return source.modeEditable ? { editable: true } : { editable: false, reason: 'read_only' }
}

type Input = Pick<StudioItem, 'id' | 'name' | 'type' | 'source'> & Partial<Omit<StudioItem, keyof StudioItemEditability>> & {
  editSource?: EditSource
  text?: string | null
  usageId?: string
  versionCount?: number
}
function link({ id, type, name }: StudioItem, mode?: string): StudioItemLink {
  return { id, type, name, href: '/api/studio/items/' + encodeURIComponent(id) + (mode ? '?mode=' + encodeURIComponent(mode) : '') }
}

// Each request owns a graph built exclusively from authorized sources.
export class Catalog {
  constructor(private readonly mode?: string) {}
  builtinText?: (id: string) => string
  readonly modeSources = new Map<string, { mode: SharedMode; set?: ModeCapabilities }>()
  item(id: string) { return this.rows.get(id) }
  body(id: string) { return this.bodies.get(id) }
  links(id: string) { return [...(this.edges.get(id) ?? [])] }

  private rows = new Map<string, StudioItem>()
  private bodies = new Map<string, { text: string | null; versionCount: number; usageId?: string }>()
  private counts = new Map<string, number>()
  private edges = new Map<string, Set<string>>()

  add({ text = null, versionCount = 1, usageId, editSource, ...input }: Input) {
    if (this.rows.has(input.id)) return input.id
    const access = itemEditability(editSource)
    const row: StudioItem = {
      description: '', owner: null, author: null, scope: input.source,
      createdAt: null, updatedAt: null, inherited: false,
      dynamic: false, immutable: !access.editable, version: sourceRevision([input.name, input.description, text]),
      ...input, ...access
    }
    this.rows.set(row.id, row)
    this.bodies.set(row.id, { text, versionCount, usageId })
    if (usageId) this.counts.set(usageId, (this.counts.get(usageId) ?? 0) + 1)
    return row.id
  }

  uses(from: string, to: string) {
    if (!this.edges.has(from)) this.edges.set(from, new Set())
    this.edges.get(from)!.add(to)
  }

  scenarios() {
    return [...this.rows.values()].filter(row => row.type === 'scenario')
  }

  uniqueUsageId(id: string) {
    const key = this.body(id)?.usageId
    return key && this.counts.get(key) === 1 ? key : undefined
  }

  tools() {
    return [...this.rows.values()].filter(row => row.type === 'tool')
  }

  list(query: StudioItemsQuery): StudioItemsPage {
    const { page = 1, pageSize = 50, sort = 'name', order = 'asc' } = query
    const q = query.q?.trim().toLowerCase()
    const rows = [...this.rows.values()].filter(row => {
      for (const key of ['type', 'source', 'owner', 'scope', 'editable'] as const) {
        if (query[key] !== undefined && query[key] !== row[key]) return false
      }
      if (query.scenarioView === 'favorites' && !row.scenario?.favorite) return false
      if (query.scenarioView === 'mine' && !row.scenario?.mine) return false
      return !q || [row.name, row.description, this.bodies.get(row.id)?.text].some(v => v?.toLowerCase().includes(q))
    })
    rows.sort((a, b) => {
      const x = a[sort] ?? 0, y = b[sort] ?? 0
      const cmp = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'ru')
      return (order === 'desc' ? -cmp : cmp) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    })
    return { items: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pageSize }
  }

  async detail(id: string, usage: (key: string) => Promise<UsageCounters | null>): Promise<StudioItemDetail | null> {
    const row = this.rows.get(id)
    if (!row) return null
    const { text, versionCount, usageId } = this.bodies.get(id)!
    const dependencies: StudioItemLink[] = [], usedBy: StudioItemLink[] = []
    for (const item of this.rows.values()) {
      if (this.edges.get(id)?.has(item.id)) dependencies.push(link(item, this.mode))
      if (this.edges.get(item.id)?.has(id)) usedBy.push(link(item, this.mode))
    }
    return { ...row, text, versionCount, dependencies, usedBy,
      usage30d: usageId && this.counts.get(usageId) === 1 ? await usage(usageId) : null }
  }
}
