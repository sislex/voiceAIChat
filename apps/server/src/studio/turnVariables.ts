import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { VoiceChatDb } from '../db/database.js'
import { decryptStudioSecret, StudioVariables, type Resolved } from './variables.js'

function strings<T>(data: T, transform: (text: string) => string): T {
  if (typeof data === 'string') return transform(data) as T
  if (Array.isArray(data)) return data.map(value => strings(value, transform)) as T
  if (data && typeof data === 'object' && Object.getPrototypeOf(data) === Object.prototype)
    return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, strings(v, transform)])) as T
  return data
}

export async function conversationVariables(db: VoiceChatDb, userId: string, conversationId: string) {
  const conversation = await db.chat.getConversation(userId, conversationId)
  return conversation ? new TurnVariables(await new StudioVariables(db).resolveStudioVariables(userId, conversation))
    : new TurnVariables()
}

const reference = /\{\{(secret|var):([^{}\s]+)\}\}/g

export class TurnVariables {
  readonly missing = new Set<string>()
  readonly #secrets = new Map<string, string>()
  readonly #forms = new Map<string, string>()
  readonly #pattern?: RegExp
  readonly #rows: Map<string, Resolved>

  constructor(rows = new Map<string, Resolved>()) {
    this.#rows = rows
    for (const [name, row] of rows) {
      if (row.kind !== 'secret') continue
      let value: string
      try { value = decryptStudioSecret(row, row.ciphertext) } catch { continue }
      if (!value) continue
      this.#secrets.set(name, value)
      const encoded = encodeURIComponent(value)
      const base64 = Buffer.from(value).toString('base64')
      for (const form of [value, encoded, encoded.replace(/%[0-9A-F]{2}/g, part => part.toLowerCase()),
        new URLSearchParams({ v: value }).toString().slice(2), base64, base64.replace(/=+$/, ''),
        Buffer.from(value).toString('base64url'), Buffer.from('x-access-token:' + value).toString('base64'),
        JSON.stringify(value).slice(1, -1)]) this.#forms.set(form, '<secret:' + name + '>')
    }
    if (this.#forms.size) this.#pattern = new RegExp([...this.#forms.keys()].sort((a, b) => b.length - a.length)
      .map(value => value.replace(/[.*+?^$()|[\]{}\\]/g, char => '\\' + char)).join('|'), 'g')
  }

  get sensitive() { return !!this.#pattern }

  mask<T>(data: T): T {
    const pattern = this.#pattern
    return pattern ? strings(data, text => text.replace(pattern, match => this.#forms.get(match)!)) : data
  }

  // Withhold only the suffix that might complete a secret in the next delta.
  stream() {
    let pending = ''
    return (delta: string, final = false) => {
      if (!this.sensitive) return delta
      if (final) return this.mask(pending + delta)
      const text = this.mask(pending + delta)
      let cut = text.length
      for (const form of this.#forms.keys()) {
        let start = text.indexOf(form[0]!, Math.max(0, text.length - form.length + 1))
        while (start >= 0 && start < cut) {
          if (form.startsWith(text.slice(start))) { cut = start; break }
          start = text.indexOf(form[0]!, start + 1)
        }
      }
      pending = text.slice(cut)
      return text.slice(0, cut)
    }
  }

  list() {
    return this.mask([...this.#rows.values()].map(row => ({
      name: row.name, kind: row.kind, scope: row.scope, description: row.description,
      ...(row.kind === 'variable' ? { value: row.value } : {})
    })))
  }

  prompt() {
    if (!this.#rows.size) return ''
    return '\n\n## Переменные и секреты\nДля секретов значение недоступно; в аргументах инструментов пиши {{secret:ИМЯ}}.\n' +
      this.list().map(item => JSON.stringify(item)).join('\n')
  }

  template<T>(data: T): T {
    return strings(data, text => this.mask(text.replace(reference, (token, kind, name) => {
      const row = this.#rows.get(name)
      if (kind === 'var' && row?.kind === 'variable') return row.value
      if (kind === 'var' || row?.kind !== 'secret') this.missing.add(name)
      return token
    })))
  }

  arguments<T>(data: T): T {
    return strings(data, text => text.replace(reference, (token, kind, name) => {
      const row = this.#rows.get(name)
      if (kind === 'var') return row?.kind === 'variable' ? row.value : token
      const value = this.#secrets.get(name)
      if (!value) throw Error('секрет ' + name + ' недоступен')
      return value
    }))
  }
}

export function secureTools(server: McpServer, variables: TurnVariables, expand = true) {
  const register = server.registerTool.bind(server)
  server.registerTool = (name, config, handler) => {
    const invoke = async (...params: unknown[]) => {
      try {
        // The SDK passes (args, extra) for schemas and just (extra) otherwise.
        if (expand && params.length > 1) params[0] = variables.arguments(params[0])
        return variables.mask(await Reflect.apply(handler, undefined, params))
      } catch (error) {
        const text = variables.mask(error instanceof Error ? error.message : String(error))
        return { isError: true, content: [{ type: 'text', text }] }
      }
    }
    return register(name, config, invoke as typeof handler)
  }
}
