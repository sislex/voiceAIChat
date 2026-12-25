import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import type { BuiltinItemDetail, BuiltinRevision } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { registry, type Definition } from '../prompt/builtinRegistry.js'
import { builtinHash, invalidText } from '../prompt/builtinItems.js'

const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1)
const change = z.object({ text: z.string(), comment: z.string().max(1000).optional(), expectedRevision: revision }).strict()
const rollback = z.object({ revision: revision.optional() }).strict()

function detail(def: Definition, history: BuiltinRevision[]): BuiltinItemDetail {
  const head = history[0]
  const text = head?.text ?? def.defaultText
  return { ...def, text, history, revision: head?.revision ?? 0, overridden: head?.text != null, hash: builtinHash(text) }
}

export function registerBuiltinItems(app: FastifyInstance, db: VoiceChatDb) {
  const root = '/api/studio/builtin-items'
  async function preHandler(req: FastifyRequest, reply: FastifyReply) {
    if (!req.user || req.user.mustChangePassword) return reply.code(401).send()
    reply.header('Cache-Control', 'private, no-store')
    if (req.user.role !== 'admin') return reply.code(403).send({ error: 'forbidden' })
  }
  app.get(root, { preHandler }, async () => {
    const current = new Map((await db.chat.builtinRevisions()).map(row => [row.id, row]))
    return { items: [...registry.values()].map(def => {
      const row = current.get(def.id)
      const { defaultText, history, text, ...summary } = detail(def, row ? [row] : [])
      return summary
    }) }
  })
  for (const method of ['GET', 'PUT', 'POST', 'DELETE'] as const) {
    app.route<{ Params: { id: string } }>({
      method, url: root + '/:id' + (method === 'POST' ? '/rollback' : ''), preHandler,
      async handler(req, reply) {
        const { id } = req.params
        const def = registry.get(id)
        const reject = (reason: string) => reply.code(422).send({ error: 'validation', reason })
        if (!def) return reply.code(404).send({ error: 'builtin_not_found' })
        if (method !== 'GET' && !def.editable) return reject(def.reason ?? 'immutable')
        const history = await db.chat.builtinRevisions(id)
        const current = detail(def, history)
        if (method === 'GET') return current
        const conflict = () => reply.code(409).send({ error: 'revision_conflict' })
        let text: string | null = null
        let comment = 'Reset to default'
        if (method === 'PUT') {
          const parsed = change.safeParse(req.body)
          if (!parsed.success) return reject('invalid_change')
          if (parsed.data.expectedRevision !== current.revision) return conflict()
          text = parsed.data.text
          comment = parsed.data.comment ?? ''
        } else if (method === 'POST') {
          const parsed = rollback.safeParse(req.body === undefined ? {} : req.body)
          if (!parsed.success) return reject('invalid_rollback')
          const target = parsed.data.revision ?? current.revision - 1
          const row = history.find(entry => entry.revision === target)
          if (!row && target !== 0) return reject('unknown_revision')
          text = row?.text ?? null
          comment = 'Rollback to revision ' + target
        } else if (req.body !== undefined) return reject('unexpected_body')
        const reason = text === null ? undefined : invalidText(id, text)
        if (reason) return reject(reason)
        const row = { id, revision: current.revision + 1, text, comment, author: uid(req),
          createdAt: Date.now(), hash: builtinHash(text ?? def.defaultText) }
        if (!await db.chat.appendBuiltinRevision(row)) return conflict()
        return detail(def, [row, ...history])
      }
    })
  }
}
