import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { registerAuth } from '@sislexa/identity/server/users/auth'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { SISLEXA_OPERATOR_MODE_ID } from '@voicechat/shared'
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
