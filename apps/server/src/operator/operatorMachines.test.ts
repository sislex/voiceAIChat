import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { registerAuth } from '@sislexa/identity/server/users/auth'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { VoiceChatDb } from '../db/database.js'
import { OperatorConfirmations, type OperatorDeps } from './operatorMcp.js'
import { registerOperatorApi } from './operatorApi.js'

describe('operator machine tools over the REST transport', () => {
  let db: VoiceChatDb, app: FastifyInstance, secret: string, projectId: string, conversationId: string
  let own: string, prod: string, foreign: string
  const exec = vi.fn(async (_agent: string, command: string) => ({ exitCode: command === 'false' ? 1 : 0, output: 'out:' + command + ' ghp_' + 'a'.repeat(30), timedOut: false }))
  const headers = (user: string, role: 'admin' | 'developer' = 'admin') => ({ authorization: 'Bearer ' + signToken({ name: user, role }, secret) })
  const call = async (name: string, args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}, user = 'root') =>
    app.inject({ method: 'POST', url: `/api/projects/${projectId}/operator/tools/${name}`, headers: headers(user, user === 'root' ? 'admin' : 'developer'), payload: { arguments: args, ...extra } })

  beforeEach(async () => {
    secret = randomUUID()
    db = new VoiceChatDb(':memory:')
    await db.ready
    await db.identity.createUser('root', '', 'admin')
    await db.identity.createUser('bob', '', 'developer')
    projectId = (await db.projects.createProject('root', { name: 'Sislexa' })).id
    own = (await db.machines.createAgent('root', 'm6')).id
    prod = (await db.machines.createAgent('root', 'prod')).id
    foreign = (await db.machines.createAgent('bob', 'bob-mac')).id
    conversationId = (await db.chat.createConversation('root', 'Оператор', null, projectId)).id
    await db.chat.setConversationAssistantMode('root', conversationId, 'operator')
    exec.mockClear()
    app = Fastify()
    await registerAuth(app, db, secret)
    registerOperatorApi(app, {
      db, confirmations: new OperatorConfirmations(), health: async () => ({ ok: true }), applications: async () => ({}), prodAgentId: prod,
      machines: { exec, canUse: async () => true, isOnline: agentId => agentId !== foreign }
    } satisfies OperatorDeps)
  })
  afterEach(async () => { await app.close(); db.close() })

  it('lists tools to the administrator who owns the project only', async () => {
    const listed = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/operator/tools`, headers: headers('root') })
    expect(listed.json().tools.find((tool: { name: string }) => tool.name === 'operator_machine_exec')).toMatchObject({ level: 'act', arguments: ['command', 'agentId', 'timeoutSeconds'] })
    expect((await call('operator_machines', {}, {}, 'bob')).statusCode).toBe(403)
    expect((await call('nope')).statusCode).toBe(404)
    expect((await call('operator_machine_exec', { command: '' })).statusCode).toBe(400)
  })

  it('lists the user machines, switches the conversation machine and runs commands', async () => {
    const machines = (await call('operator_machines', {}, { conversationId })).json().result
    expect(machines.conversationMachine).toBeNull()
    expect(machines.machines.map((machine: { name: string; production: boolean; online: boolean }) => [machine.name, machine.production, machine.online]))
      .toEqual([['m6', false, true], ['prod', true, true]])

    // Without a conversation machine a command goes to production.
    expect((await call('operator_machine_exec', { command: 'uptime' }, { conversationId })).json()).toMatchObject({ ok: true, result: { agentId: prod, exitCode: 0 } })
    expect((await call('operator_machine_select', { agentId: foreign }, { conversationId })).json()).toMatchObject({ ok: false, result: { error: 'machine_not_available' } })
    expect((await call('operator_machine_select', { agentId: own }, { conversationId })).json()).toMatchObject({ ok: true, result: { previous: null, current: own } })
    expect((await db.chat.getConversation('root', conversationId))!.execTarget).toBe(own)
    const ran = (await call('operator_machine_exec', { command: 'git status' }, { conversationId })).json()
    expect(ran.result).toMatchObject({ agentId: own, output: 'out:git status <hidden>' })
    expect((await call('operator_machine_exec', { command: 'false', agentId: prod })).json()).toMatchObject({ ok: false, result: { agentId: prod, exitCode: 1 } })
    expect((await call('operator_machine_exec', { command: 'id', agentId: foreign })).json().result).toMatchObject({ error: 'machine_not_available' })
    expect(exec.mock.calls.map(args => [args[0], args[1]])).toEqual([[prod, 'uptime'], [own, 'git status'], [prod, 'false']])
    const journal = await db.settings.listOperatorJournal(projectId)
    expect(journal.map(entry => entry.tool).sort()).toEqual(['operator_machine_exec', 'operator_machine_exec', 'operator_machine_exec', 'operator_machine_exec', 'operator_machine_select', 'operator_machine_select'])
    // The name a model sees in the list works as well as the id; a foreign name does not resolve.
    expect((await call('operator_machine_exec', { command: 'uptime', agentId: 'M6' })).json()).toMatchObject({ ok: true, result: { agentId: own } })
    expect(exec.mock.calls.at(-1)!.slice(0, 2)).toEqual([own, 'uptime'])
    expect((await call('operator_machine_exec', { command: 'id', agentId: 'bob-mac' })).json().result).toMatchObject({ error: 'machine_not_available' })
  })
})
