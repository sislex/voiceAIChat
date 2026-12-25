import { createHash, randomUUID } from 'node:crypto'
import type { BuiltinRevision, ModeCapabilities, SnapshotItem } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { registry } from './builtinRegistry.js'

export const builtinHash = (text: string) => createHash('sha256').update(text).digest('hex')

export function invalidText(id: string, text: string) {
  const def = registry.get(id)
  if (!def) return 'unknown_item'
  if (!def.editable) return def.reason ?? 'immutable'
  if (!text.trim() || text.includes('\0') || /[\uD800-\uDFFF]/u.test(text)) return 'empty_or_invalid_text'
  if (Buffer.byteLength(text) > (def.toolName ? 8192 : 65536)) return 'too_large'
  if (def.markers.some(marker => !text.includes(marker))) return 'missing_marker'
  if (def.toolName && (text.match(/\{\{\w+\}\}/g) ?? []).some(key => !def.markers.includes(key))) return 'unknown_marker'
  return undefined
}

export async function loadBuiltins(db: VoiceChatDb) {
  return new Builtins(await db.chat.builtinRevisions?.() ?? [])
}

export class Builtins {
  readonly applied = new Map<string, SnapshotItem>()
  private readonly rows = new Map<string, BuiltinRevision>()

  constructor(rows: BuiltinRevision[] = []) {
    for (const row of rows) {
      if (row.text !== null && invalidText(row.id, row.text)) continue
      this.rows.set(row.id, row)
    }
  }

  has(id: string) { return registry.has(id) }

  item(id: string): SnapshotItem {
    const row = this.rows.get(id)
    const text = row?.text ?? registry.get(id)!.defaultText
    return { id, text, source: 'builtin', revision: String(row?.revision ?? 0), hash: builtinHash(text) }
  }

  text = (id: string): string => {
    const item = this.item(id)
    this.applied.set(id, item)
    return item.text
  }

  private readonly origin = new WeakMap<object, string>()

  recordOperator(capabilities: ModeCapabilities | undefined, sent: ReadonlySet<string>) {
    if (!capabilities) return
    const nested = new Set(capabilities.scenarios
      .filter(scenario => sent.has('instruction-mode-scenario-' + scenario.id))
      .flatMap(scenario => scenario.skills))
    for (const entry of [...capabilities.instructions, ...capabilities.skills, ...capabilities.scenarios]) {
      const id = this.origin.get(entry)
      if (!id) continue
      const kind = id.startsWith('builtin.operator.') ? 'instruction' : id.startsWith('builtin.skill.') ? 'skill' : 'scenario'
      if (sent.has('instruction-mode-' + kind + '-' + entry.id) || (kind === 'skill' && nested.has(entry.id))) this.text(id)
    }
  }

  // Apply only to the fallback set, before merging stored entries.
  operator(base: ModeCapabilities): ModeCapabilities {
    const value = (id: string) => this.rows.get(id)?.text
    const result = { ...base,
      instructions: base.instructions.map(x => ({ ...x, text: value('builtin.operator.' + x.id) ?? x.text })),
      skills: base.skills.map(x => ({ ...x, text: value('builtin.skill.' + x.id) ?? x.text })),
      scenarios: base.scenarios.map(x => ({ ...x, steps: value('builtin.scenario.' + x.id)?.split('\n') ?? x.steps }))
    }
    for (const x of result.instructions) this.origin.set(x, 'builtin.operator.' + x.id)
    for (const x of result.skills) this.origin.set(x, 'builtin.skill.' + x.id)
    for (const x of result.scenarios) this.origin.set(x, 'builtin.scenario.' + x.id)
    return result
  }

  get hasOperatorContent() {
    return [...this.rows.keys()].some(id => id.startsWith('builtin.skill.') || id.startsWith('builtin.scenario.'))
  }

  get hasTools() {
    return [...this.rows.values()].some(row => registry.get(row.id)?.toolName)
  }
}

// A per-attempt opaque handle travels only to Core endpoints. It grants no permissions.
const attempts = new Map<string, Builtins>()
const servers = new WeakMap<object, Builtins>()

export function pinBuiltinTools(set: Builtins, request: {
  remote?: { mcpUrl: string }; kbMcpUrl?: string; historyMcpUrl?: string; consoleMcpUrl?: string; webMcpUrl?: string
}) {
  if (!set.hasTools && !(set.hasOperatorContent && request.kbMcpUrl)) return
  if (!(request.remote || request.kbMcpUrl || request.historyMcpUrl || request.consoleMcpUrl || request.webMcpUrl)) return
  const key = randomUUID()
  attempts.set(key, set)
  const tag = (url: string) => url + (url.includes('?') ? '&' : '?') + 'builtinSet=' + key
  if (set.hasTools && request.remote) request.remote = { ...request.remote, mcpUrl: tag(request.remote.mcpUrl) }
  for (const field of ['kbMcpUrl','historyMcpUrl','consoleMcpUrl','webMcpUrl'] as const) {
    const url = request[field]
    if (url && (set.hasTools || field === 'kbMcpUrl')) request[field] = tag(url)
  }
  return () => { attempts.delete(key) }
}

export function bindBuiltinTools(server: object, query: unknown) {
  const key = (query as { builtinSet?: unknown })?.builtinSet
  const set = typeof key === 'string' && attempts.get(key)
  if (!set) return undefined
  servers.set(server, set)
  return set
}

export function descriptionFor(server: object, id: string, original: string, values: Record<string, string | number> = {}) {
  const set = servers.get(server)
  if (!set || !registry.get(id)?.toolName) return original
  const item = set.item(id)
  if (item.revision === '0') return original
  return set.text(id).replace(/\{\{(\w+)\}\}/g, (token, key: string) => String(values[key] ?? token))
}
