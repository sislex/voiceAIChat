import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Message, WebRequest } from '@voicechat/shared'
import { formatQuestionsBlock } from '@voicechat/shared/questions'

const input = z.union([
  z.strictObject({
    method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
    url: z.string().max(8192).regex(/^https?:\/\/[^\s\\]+$/i),
    headers: z.record(z.string().regex(/^[a-zA-Z0-9-]+$/), z.string().max(8192).regex(/^[\x20-\x7e]*$/)).optional(),
    body: z.string().max(32768).optional()
  }),
  z.strictObject({
    responseId: z.string().trim().min(1).max(1024),
    offset: z.int().nonnegative().optional(), limit: z.int().positive().optional()
  })
])

const confirm = 'Отправить этот запрос один раз'
const invalid = 'Проверьте параметры web_request. Для дочитывания передавайте только responseId, offset и limit.'
const missing = 'Ключи и учётные данные разрешены только из сообщения пользователя.'
const sensitive = /authorization|(^|[-_])auth($|[-_])|cookie|token|key|secret|password|passwd|signature|session|credential|^sig$|^x-auth|^bearer$|^access[-_]?code$/i
const forbidden = /^(host|connection|transfer-encoding|content-length|upgrade|proxy-.*|.*method[-_]override|x-http-method|x-method)$/i
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

/** Match a complete credential, not an arbitrary fragment of a word in the prompt. */
function supplied(text: string, value: string) {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return value.length > 0 && new RegExp('(?<![\\w-])' + escaped + '(?![\\w-])').test(text)
}

function previewFor(text: string, address: string, headers: Record<string, string>, body?: string) {
  const mask = (name: string, value: string) => {
    const scheme = /^\s*(Bearer|Basic|Token)\s+/i
    if (!sensitive.test(name) && !scheme.test(value)) return value
    const secret = value.replace(scheme, '').trim()
    if (!supplied(text, secret)) throw Error('Missing credential')
    return '***'
  }
  const masked = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, mask(name, value)]))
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
          if (sensitive.test(field) && raw[index + token.length] !== '"') throw Error('Invalid credential')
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
  return { url, headers: masked, body: body ?? null }
}

type Approval = { request: string; preview: string; expires: number }

/** Only Core-generated forms can grant permission. Retain hashes, never raw credentials. */
export class WebApprovals {
  private pending = new Map<string, Approval>()

  turn(user: string, chat: string, source?: Message | null, question?: Message) {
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
      check(raw: unknown): WebRequest | string {
        const parsed = input.safeParse(raw)
        if (!parsed.success) return invalid
        const args = parsed.data
        if ('responseId' in args) return args
        const { method, url, headers = {}, body } = args
        const address = URL.parse(url)
        if (!address || address.username || address.password || address.hash) return invalid
        const names = Object.keys(headers)
        if (names.some(name => forbidden.test(name)) || new Set(names.map(n => n.toLowerCase())).size !== names.length ||
            JSON.stringify(headers).length > 16384) return invalid
        const read = method === 'GET' || method === 'HEAD'
        if (read && body !== undefined) return invalid
        const entries = names.sort().map(name => [name, headers[name]])
        const request = digest(JSON.stringify([method, url, entries, body]))
        if (!read && approved?.request === request && approved.expires > Date.now()) {
          approved = undefined
          return args
        }
        let fields
        try { fields = previewFor(text, url, headers, body) } catch { return missing }
        if (read) return args
        if (saved || proposal) return 'Нет согласия на этот запрос. Не повторяйте отправку.'
        let preview = JSON.stringify({ method, ...fields }, null, 2)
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
