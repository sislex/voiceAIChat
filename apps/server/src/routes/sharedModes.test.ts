import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { registerAuth } from '@sislexa/identity/server/users/auth'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { requestLayout } from '../prompt/requestOrder.js'
import { DEFAULT_BLOCK_ORDER, SISLEXA_OPERATOR_MODE_ID, type BlockOrder } from '@voicechat/shared'
import { VoiceChatDb } from '../db/database.js'
import { registerSharedModeRoutes } from './sharedModes.js'
import { conversationOperatorAllowed } from '../sharedModes/access.js'
import { operatorContext } from '../operator/operatorMcp.js'
import * as dbSeed from '../test/seed.js'

describe('shared mode routes', () => {
  let db: VoiceChatDb, app: FastifyInstance, dir: string, projectId: string, secret: string
  const headers = (user: string) => ({ authorization: 'Bearer ' + signToken({ name: user, role: user === 'root' ? 'admin' : 'developer' }, secret) })
  const list = async (user: string) => (await app.inject({ method: 'GET', url: '/api/shared-modes', headers: headers(user) })).json().modes as Array<Record<string, unknown>>
  beforeEach(async () => {
    secret = randomUUID()
    dir = mkdtempSync(join(tmpdir(), 'shared-modes-'))
    db = new VoiceChatDb(join(dir, 'db.sqlite'))
    await db.ready
    await db.identity.createUser('root', '', 'admin')
    for (const name of ['ann', 'bob', 'eve']) await db.identity.createUser(name, '', 'developer')
    projectId = (await db.projects.createProject('root', { name: 'Sislexa' })).id
    await dbSeed.addMember(db, 'root', projectId, 'bob')
    app = Fastify()
    await registerAuth(app, db, secret)
    registerSharedModeRoutes(app, db)
  })
  afterEach(async () => { await app?.close(); await db?.close(); rmSync(dir, { recursive: true, force: true }) })

  it('validates order, guards all routes, and restores previous settings without editing capabilities', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/shared-modes', headers: headers('ann'),
      payload: { name: 'Order', assistantMode: 'workspace', instructions: 'Keep', grants: [{ kind: 'user', userId: 'eve' }] } })
    const { mode } = created.json()
    const url = '/api/shared-modes/' + mode.id + '/block-order'
    for (const [method, suffix] of [['GET', ''], ['GET', '/history'], ['PUT', ''], ['POST', '/rollback']] as const) {
      expect((await app.inject({ method, url: url + suffix, headers: headers('eve') })).statusCode).toBe(404)
    }
    const save = (version: number, blockOrder: readonly string[]) =>
      app.inject({ method: 'PUT', url, headers: headers('ann'), payload: { version, blockOrder } })
    const rollback = (version: number, orderRevision?: string) =>
      app.inject({ method: 'POST', url: url + '/rollback', headers: headers('ann'), payload: { version, orderRevision } })
    const invalid = await save(1, [...DEFAULT_BLOCK_ORDER.slice(1), 'rules'])
    expect(invalid.statusCode).toBe(422)
    expect(invalid.json().issues[0]).toContain('rules')
    expect((await save(1, DEFAULT_BLOCK_ORDER.slice(1))).statusCode).toBe(422)
    const render = async () => {
      const current = await db.settings.getSharedMode(mode.id)
      const blockOrder: BlockOrder | undefined = current?.blockOrder
      const base = 'Ask\n\nKB'
      const prompt = base + '\n\nProject'
      const end = prompt.length
      return requestLayout({ prompt, conversation: 'Ask', marker: '', textOnly: false, history: '',
        compiled: { blocks: [{ itemIds: ['project-binding'], title: 'Project', text: 'Project', chars: 7, approxTokens: 2 }],
          offsets: [base.length + 2], text: prompt }, base, prefixEnd: 3, knowledgeStart: 3,
        fixed: new Set<string>(), webRule: '', afterFiles: end, afterMakeRules: end, beforePlan: end,
        afterPlan: end, afterPreflight: end, afterEnvironment: end, beforeTail: end, conversationEnd: 3,
        order: blockOrder }).prompt
    }
    const original = await render()
    const first = (await save(1, DEFAULT_BLOCK_ORDER)).json()
    const firstPrompt = await render()
    expect(first.version).toBe(2)
    expect((await save(1, DEFAULT_BLOCK_ORDER)).statusCode).toBe(409)
    const second = await save(2, ['rules', 'project', 'knowledge', ...DEFAULT_BLOCK_ORDER.slice(3)])
    expect(second.statusCode).toBe(200)
    expect(await render()).not.toBe(firstPrompt)
    const restored = (await rollback(3)).json()
    expect(await render()).toBe(firstPrompt)
    expect(restored.blockOrder).toEqual(first.blockOrder)
    expect(restored.orderRevision).not.toBe(first.orderRevision)
    const history = await app.inject({ method: 'GET', url: url + '/history', headers: headers('ann') })
    expect(history.json().history).toHaveLength(4)
    expect((await rollback(4, 'legacy')).json().blockOrder).toBeNull()
    const current = await db.settings.getSharedMode(mode.id)
    expect(current?.instructions).toBe('Keep')
    expect(current?.capabilities).toEqual(mode.capabilities)
    expect(current?.blockOrder).toBeUndefined()
    expect(await render()).toBe(original)
  })

  it('rejects invalid effort and preserves it when older editors only send known options', async () => {
    const url = '/api/shared-modes'
    const auth = headers('ann')
    const create = (reasoningEffort: string) => app.inject({ method: 'POST', url, headers: auth,
      payload: { name: 'Review', assistantMode: 'workspace', options: { reasoningEffort } } })
    expect((await create('invalid')).statusCode).toBe(400)
    const mode = (await create('high')).json().mode
    const saved = await app.inject({ method: 'PUT', url: url + '/' + mode.id, headers: auth,
      payload: { ...mode, options: { confirmations: true, requireMachine: false } } })
    expect(saved.statusCode).toBe(200)
    expect((await db.settings.getSharedMode(mode.id))?.options).toMatchObject({ confirmations: true, reasoningEffort: 'high' })
  })

  it('lets any user create a mode and share it with users and projects', async () => {
    const created = await app.inject({ method: 'POST', url: '/api/shared-modes', headers: headers('ann'), payload: {
      name: 'Ревью', assistantMode: 'workspace', instructions: 'Проверь дифф', grants: [{ kind: 'user', userId: 'eve' }]
    } })
    expect(created.statusCode).toBe(201)
    const mode = created.json().mode
    expect(mode).toMatchObject({ createdBy: 'ann', version: 1, options: { confirmations: false, requireMachine: false } })
    expect((await list('eve')).map(item => item.id)).toContain(mode.id)
    expect((await list('bob')).map(item => item.id)).not.toContain(mode.id)
    expect((await list('eve')).find(item => item.id === mode.id)).not.toHaveProperty('grants')

    const forbidden = await app.inject({ method: 'PUT', url: `/api/shared-modes/${mode.id}`, headers: headers('eve'), payload: { ...mode, name: 'Чужое' } })
    expect(forbidden.statusCode).toBe(403)
    const shared = await app.inject({ method: 'PUT', url: `/api/shared-modes/${mode.id}`, headers: headers('ann'), payload: {
      ...mode, grants: [{ kind: 'project', projectId }]
    } })
    expect(shared.json().mode.version).toBe(2)
    expect((await list('bob')).map(item => item.id)).toContain(mode.id)
    expect((await list('eve')).map(item => item.id)).not.toContain(mode.id)
    const stale = await app.inject({ method: 'PUT', url: `/api/shared-modes/${mode.id}`, headers: headers('ann'), payload: mode })
    expect(stale.statusCode).toBe(409)
    expect((await app.inject({ method: 'DELETE', url: `/api/shared-modes/${mode.id}`, headers: headers('bob') })).statusCode).toBe(403)
    expect((await app.inject({ method: 'DELETE', url: `/api/shared-modes/${mode.id}`, headers: headers('ann') })).statusCode).toBe(204)
    expect(await list('bob')).toEqual([])
  })

  it('has no operator mode on a public chat-only installation', async () => {
    await db.settings.disableOperatorModes()
    expect((await list('root')).map(item => item.assistantMode)).not.toContain('operator')
    expect(await db.settings.getSharedMode(SISLEXA_OPERATOR_MODE_ID)).toBeNull()
    expect(await conversationOperatorAllowed(db, 'root', null)).toBe(false)
  })

  it('keeps operator power with administrators and their shares', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/shared-modes', headers: headers('ann'), payload: { name: 'Op', assistantMode: 'operator' } })).statusCode).toBe(403)
    const builtin = (await list('root')).find(item => item.id === SISLEXA_OPERATOR_MODE_ID)!
    expect(builtin).toMatchObject({ name: 'Sislexa: оператор', assistantMode: 'operator', options: { confirmations: false, requireMachine: true } })
    expect((await list('bob')).map(item => item.id)).not.toContain(SISLEXA_OPERATOR_MODE_ID)

    const conversation = await db.chat.createConversation('bob', 'ops', null, projectId)
    await db.chat.setConversationAssistantMode('bob', conversation.id, 'operator', SISLEXA_OPERATOR_MODE_ID)
    expect(await conversationOperatorAllowed(db, 'bob', await db.chat.getConversation('bob', conversation.id))).toBe(false)

    const granted = await app.inject({ method: 'PUT', url: `/api/shared-modes/${SISLEXA_OPERATOR_MODE_ID}`, headers: headers('root'), payload: {
      ...builtin, grants: [{ kind: 'project', projectId }]
    } })
    expect(granted.statusCode).toBe(200)
    expect((await list('bob')).map(item => item.id)).toContain(SISLEXA_OPERATOR_MODE_ID)
    expect(await conversationOperatorAllowed(db, 'bob', await db.chat.getConversation('bob', conversation.id))).toBe(true)
    expect(await operatorContext(db, { userId: 'bob', conversationId: conversation.id, projectId, turnId: 't' }))
      .toEqual({ userId: 'bob', projectId, conversationId: conversation.id, confirmations: false })
    expect(await conversationOperatorAllowed(db, 'eve', { sharedModeId: SISLEXA_OPERATOR_MODE_ID })).toBe(false)
    expect((await app.inject({ method: 'DELETE', url: `/api/shared-modes/${SISLEXA_OPERATOR_MODE_ID}`, headers: headers('root') })).statusCode).toBe(400)
  })
})
