import type { ConversationAssistantMode, StudioMcpServerInfo } from '@voicechat/shared'

export const channels = ['remote', 'kb', 'history', 'web', 'browser', 'console', 'make', 'images', 'kanban'] as const
export type Channel = typeof channels[number]
export const safeIdentifier = (name: string) => /^[a-zA-Z0-9_.-]{1,100}$/.test(name) &&
  !/^(?:gh[pousr]_|github_pat_|sk-|eyJ)/i.test(name)
const privateField = /token|secret|password|credential|headers?|authorization|api[_-]?key|cookie|^env(?:ironment)?$|__proto__|constructor|prototype/i
const field = (name: string) => safeIdentifier(name) && !privateField.test(name)

// Project only validation keywords. Never forward defaults, examples, URL
// references, opaque extensions, configuration or provider error messages.
export function publicSchema(value: unknown, depth = 0): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 12) return null
  const result: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    if (k === 'properties' && v && typeof v === 'object') {
      result.properties = Object.fromEntries(Object.entries(v).filter(([name]) => field(name))
        .map(([name, schema]) => [name, publicSchema(schema, depth + 1) ?? {}]))
    } else if (k === 'required' && Array.isArray(v)) result.required = v.filter(x => typeof x === 'string' && field(x))
    else if (k === 'type' && typeof v === 'string' && /^(object|array|string|integer|number|boolean|null)$/.test(v)) result.type = v
    else if (k === 'const' && (typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string' && field(v))) result.const = v
    else if (k === 'items') result.items = publicSchema(v, depth + 1)
    else if (['anyOf','allOf','oneOf'].includes(k) && Array.isArray(v)) result[k] = v.map(x => publicSchema(x, depth + 1)).filter(Boolean)
    else if (k === 'additionalProperties' && typeof v === 'boolean') result[k] = v
    else if (/^(minLength|maxLength|minimum|maximum|minItems|maxItems|exclusiveMinimum|exclusiveMaximum)$/.test(k) && typeof v === 'number') result[k] = v
    else if (k === 'enum' && Array.isArray(v) && v.every(x => typeof x === 'number' || typeof x === 'string' && field(x))) result.enum = v
  }
  return result
}

export interface DiscoveryContext {
  userId: string
  tenantId?: string
  mode: ConversationAssistantMode
  sharedModeId?: string | null
  projectId?: string | null
}
interface Observation {
  context: DiscoveryContext
  server: Channel
  status: StudioMcpServerInfo['status']
  checkedAt: number
  tools: Map<string, { schema: Record<string, unknown> | null; description: string }>
}
const recent = new Map<string, Observation>()

export function invalidateStudioCatalog(modeId?: string) {
  for (const [key, row] of recent) {
    if (!modeId || row.context.sharedModeId === modeId) recent.delete(key)
  }
}
export function observeCatalog(context: DiscoveryContext, server: Channel,
  definitions?: Array<{ name: string; inputSchema: unknown; description?: unknown }>) {
  const key = JSON.stringify([context.userId, context.tenantId, context.mode, context.sharedModeId, context.projectId, server])
  const tools: Observation['tools'] = new Map()
  if (definitions) {
    for (const item of definitions.slice(0, 500)) {
      if (!safeIdentifier(item.name) || typeof item.name !== 'string') continue
      tools.set(item.name, { schema: publicSchema(item.inputSchema),
        description: typeof item.description === 'string' ? cleanText(item.description) : '' })
    }
  }
  const previous = recent.get(key)
  recent.delete(key)
  const { userId, tenantId, mode, sharedModeId, projectId } = context
  recent.set(key, { context: { userId, tenantId, mode, sharedModeId, projectId }, server, status: definitions ? 'connected' : 'disconnected',
    checkedAt: Date.now(), tools: definitions ? tools : previous?.tools ?? tools })
  if (recent.size > 256) recent.delete(recent.keys().next().value!)
}

export function cleanText(value: string) {
  return value.replace(/(?:authorization|headers?|env(?:ironment)?|password|token|secret|api[_-]?key)\s*[:=][^\n]*/gi, '[hidden]').replace(/\b[\w+.-]+:\/\/\S+|(?:bearer|authorization|token|password|secret|api[_-]?key|headers?|env)\s*[:= ]\s*\S+|(?:gh[pousr]_|github_pat_|sk-|eyJ)\S+/gi, '[hidden]')
}

export function observations(context: DiscoveryContext, projects: Set<string>) {
  const result = new Map<Channel, Observation>()
  for (const row of recent.values()) {
    const c = row.context
    if (c.userId !== context.userId || (c.tenantId ?? '') !== (context.tenantId ?? '') ||
      c.mode !== context.mode || (c.sharedModeId ?? '') !== (context.sharedModeId ?? '') ||
      c.projectId && !projects.has(c.projectId)) continue
    result.set(row.server, Date.now() - row.checkedAt > 300000 ? { ...row, status: 'unknown' } : row)
  }
  return result
}
