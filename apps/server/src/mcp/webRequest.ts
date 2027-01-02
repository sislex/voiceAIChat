import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Message, WebRequest } from '@voicechat/shared'
import { formatQuestionsBlock } from '@voicechat/shared/questions'

const paging = { offset: z.int().nonnegative().optional(), maxChars: z.int().positive().optional() }
const fields = z.record(z.string(), z.string()).optional()
export const webRequestInput = z.union([
  z.strictObject({
    method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
    url: z.string().max(8192).regex(/^https?:\/\/[^\s\\]+$/i),
    headers: z.record(z.string().regex(/^[a-zA-Z0-9_-]+$/), z.string().max(8192).regex(/^[\x20-\x7e]*$/)).optional(),
    query: fields,
    json: z.json().optional(),
    form: fields,
    text: z.string().max(32768).optional(),
    timeoutMs: z.int().positive().optional(),
    ...paging
  }),
  z.strictObject({ responseId: z.string().trim().min(1).max(1024), ...paging })
])

const confirm = 'Отправить этот запрос один раз'
const invalid = 'Проверьте параметры web_request. Для дочитывания передавайте только responseId, offset и maxChars.'
const missing = 'Ключи и учётные данные разрешены только из сообщения пользователя.'
function sensitive(name: string) {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
  return /(?:^|[^a-z0-9])(?:authorization|auth|cookie|token|key|secret|password|passwd|signature|session|credential|sig|bearer|access[^a-z0-9]?code|apikey|accesstoken)(?:$|[^a-z0-9])/i.test(words)
}
const forbidden = /^(host|connection|transfer-encoding|content-length|upgrade|keep-alive|te|trailer|expect|sec-.*|proxy-.*|.*method[-_]override|x-http-method|x-method)$/i
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

/** Match a complete credential, not an arbitrary fragment of a word in the prompt. */
function supplied(text: string, value: string) {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return value.length > 0 && new RegExp('(?<![\\w-])' + escaped + '(?![\\w-])').test(text)
}

type RequestArgs = Extract<z.output<typeof webRequestInput>, { url: string }>

function previewFor(args: RequestArgs, credentials: Set<string>) {
  const { url: address, headers = {}, query, form, json, text } = args
  let body = json === undefined ? text : JSON.stringify(json)
  const mask = (name: string, value: string) => {
    const scheme = /^\s*(Bearer|Basic|Token)\s+/i
    if (!sensitive(name) && !scheme.test(value)) return value
    const secret = value.replace(scheme, '').trim()
    credentials.add(secret)
    return '***'
  }
  const redact = (values: Record<string, string>) =>
    Object.fromEntries(Object.entries(values).map(([name, value]) => [name, mask(name, value)]))
  // Preserve the exact encoding and ordering of non-secret fields.
  const redactParams = (raw: string) => raw.split('&').map(pair => {
    const [field] = new URLSearchParams(pair)
    if (!field || mask(...field) === field[1]) return pair
    return pair.split('=')[0] + '=***'
  }).join('&')
  const url = address.replace(/\?(.+)$/, (_, query) => '?' + redactParams(query))
  if (body) {
    try {
      const raw = body
      JSON.parse(raw)
      // Scan string tokens only after validation. Re-serializing parsed objects would
      // hide duplicate fields and round large numbers in the consent preview.
      let field = ''
      body = body.replace(/"(?:[^"\\]|\\.)*"(\s*:\s*)?/g, (token, colon, index) => {
        if (colon) {
          field = JSON.parse(token.slice(0, -colon.length))
          if (sensitive(field) && raw[index + token.length] !== '"') throw Error('Invalid credential')
          return token
        }
        const value: string = JSON.parse(token)
        const masked = mask(field, value)
        field = ''
        return masked === value ? token : '"***"'
      })
    } catch (error) {
      if (!(error instanceof SyntaxError) || /^\s*[\[{]/.test(body)) throw error
      body = mask('', body) === body ? redactParams(body) : '***'
    }
  }
  return {
    ...args, url, headers: redact(headers), query: query && redact(query), form: form && redact(form),
    json: json === undefined ? undefined : JSON.parse(body!), text: json === undefined ? body : undefined
  }
}

type Approval = { request: string; preview: string; expires: number }

/** Only Core-generated forms can grant permission. Retain hashes, never raw credentials. */
export class WebApprovals {
  private pending = new Map<string, Approval>()

  turn(user: string, chat: string, source?: Message | null, question?: Message, history?: () => Promise<string[]>) {
    const key = (id: string) => JSON.stringify([user, chat, id])
    const text = source && source.role !== 'ai' && source.conversationId === chat ? source.text.trim() : ''
    const saved = question && this.pending.get(key(question.id))
    if (question) this.pending.delete(key(question.id))
    let approved = saved && question && text === confirm && saved.preview === digest(question.text)
      ? saved : undefined
    let proposal: { request: string; form: string } | undefined
    return {
      form: () => proposal?.form,
      published: (message: Message) => {
        if (!proposal || message.text !== proposal.form) return
        const id = key(message.id)
        const ttl = 15 * 60_000
        this.pending.set(id, { request: proposal.request, preview: digest(message.text), expires: Date.now() + ttl })
        setTimeout(() => this.pending.delete(id), ttl).unref()
      },
      async check(raw: unknown): Promise<WebRequest | string> {
        const parsed = webRequestInput.safeParse(raw)
        if (!parsed.success) return invalid
        const args = parsed.data
        if ('responseId' in args) return args
        const { method, url, headers = {} } = args
        const address = URL.parse(url)
        if (!address || address.username || address.password || address.hash) return invalid
        const names = Object.keys(headers)
        if (names.some(name => forbidden.test(name)) || new Set(names.map(n => n.toLowerCase())).size !== names.length ||
            JSON.stringify(headers).length > 16384) return invalid
        const read = method === 'GET' || method === 'HEAD'
        const bodies = [args.json, args.form, args.text].filter(value => value !== undefined)
        if (bodies.length > (read ? 0 : 1) || (!read && args.offset !== undefined) ||
            JSON.stringify([args.query, ...bodies]).length > 65536) return invalid
        // Hash every validated field before masking, including the body format and response options.
        const request = digest(JSON.stringify(args))
        const checked = args as WebRequest
        if (!read && approved?.request === request && approved.expires > Date.now()) {
          approved = undefined
          return checked
        }
        const credentials = new Set<string>()
        let fields
        try { fields = previewFor(args, credentials) } catch { return missing }
        const absent = [...credentials].filter(value => !supplied(text, value))
        if (absent.length) {
          const messages = await history?.()
          if (!messages || absent.some(value => !messages.some(line => supplied(line, value)))) return missing
        }
        if (read) return checked
        if (proposal || (saved && !approved)) return 'Нет согласия на этот запрос. Не повторяйте отправку.'
        approved = undefined
        let preview = JSON.stringify(fields, null, 2)
        // Keep arbitrary page text inside the code block, including nested form fences.
        preview = preview.replace(/[`\u202a-\u202e\u2066-\u2069]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
        const form = ['Запрос ещё не отправлен.', '```json', preview, '```',
          formatQuestionsBlock([{ q: 'Разрешить отправку этого запроса?', options: ['Не отправлять', confirm] }])].join('\n')
        proposal = { request, form }
        return 'Запрос не отправлен. Завершите ход. Сервер покажет форму согласия пользователю.'
      }
    }
  }
}
