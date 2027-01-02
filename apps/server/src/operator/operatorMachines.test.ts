import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { registerAuth } from '@sislexa/identity/server/users/auth'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { DEFAULT_AGENT_POLICY } from '@voicechat/shared'
import { servedAgent } from '../agents/agentScript.js'
import { applyAgentPolicy, updateOwnedAgent } from '../routes/agents.js'
import { createCiRun, updateCiRun } from '../test/seed.js'
import { VoiceChatDb } from '../db/database.js'
import { OperatorConfirmations, type OperatorDeps } from './operatorMcp.js'
import { registerOperatorApi } from './operatorApi.js'

describe('operator machine tools over the REST transport', () => {
  let db: VoiceChatDb, app: FastifyInstance, secret: string, projectId: string, conversationId: string
  let own: string, prod: string, foreign: string
  const exec = vi.fn(async (_agent: string, command: string) => ({ exitCode: command === 'false' ? 1 : 0, output: 'out:' + command + ' ghp_' + 'a'.repeat(30), timedOut: false }))
  const requestUpdate = vi.fn((_id: string, targetVersion: string, _hash: string) => ({
    status: 'updating' as const, targetVersion, at: Date.now(), phases: [], message: ''
  }))
  const registry = {
    updatePolicy: vi.fn(), requestUpdate, exec, isOnline: vi.fn(() => true), versionOf: vi.fn(() => '0.30.0'),
    policyOf: vi.fn(() => DEFAULT_AGENT_POLICY), telemetryOf: () => undefined
  }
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
    vi.clearAllMocks()
    app = Fastify()
    await registerAuth(app, db, secret)
    registerOperatorApi(app, {
      db, confirmations: new OperatorConfirmations(), health: async () => ({ ok: true }), applications: async () => ({}), prodAgentId: prod,
      machines: {
        exec, canUse: async () => true, isOnline: agentId => agentId !== foreign,
        setMedia: (userId, id, remoteMedia) => applyAgentPolicy(db, registry, userId, id, { remoteMedia }),
        update: (userId, id) => updateOwnedAgent(db, registry, userId, id, { operatorPublicUrl: '' })
      }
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

  it('requires the project owner to approve the storage target in an operator conversation over REST', async () => {
    const tool = 'prod_storage_switch'
    const args = { target: 'm6' }
    const change = async (extra = {}) => (await call(tool, { ...args, ...extra }, { conversationId })).json().result
    const say = (text: string) => db.chat.addMessage('root', conversationId, 'u1', text, '10:00')
    expect((await call(tool, args, { conversationId }, 'bob')).statusCode).toBe(403)
    expect((await call(tool, args)).json().result.error).toBe('operator_conversation_required')
    expect((await call(tool, { target: 'other' }, { conversationId })).statusCode).toBe(400)
    await say('Переключи хранилище на m6')
    const { summary, confirmationCode } = await change()
    expect(confirmationCode).toBeTruthy()
    await say('нет')
    expect(await change({ confirmationCode })).toMatchObject({ awaiting_user: true })
    await say('Подтверждаю: ' + summary)
    expect(await change()).toMatchObject({ confirmationCode, awaiting_user: false })
    expect(exec).not.toHaveBeenCalled()
    exec.mockResolvedValueOnce({ exitCode: 0, timedOut: false, output: '{"verified":true,"target":"m6"}' })
    expect(await change({ confirmationCode })).toMatchObject({ verified: true, target: 'm6' })
    expect(await change({ confirmationCode })).toMatchObject({ confirmation_required: true })
    expect(exec).toHaveBeenCalledTimes(1)
  })

  it('requires operator access, a conversation, a complete policy and personal ownership', async () => {
    const tool = 'operator_machine_media'
    const args = { agentId: own, camera: true, microphone: false, speaker: false }
    expect((await call(tool, args, {}, 'bob')).statusCode).toBe(403)
    expect((await call(tool, args)).json().result.error).toBe('operator_conversation_required')
    expect((await call(tool, { ...args, speaker: undefined }, { conversationId })).statusCode).toBe(400)
    for (const agentId of [foreign, 'missing']) {
      expect((await call(tool, { ...args, agentId }, { conversationId })).json()).toEqual({
        ok: false, result: { error: 'machine_not_available' }
      })
    }
    expect(registry.updatePolicy).not.toHaveBeenCalled()
  })

  it('binds media consent to a new explicit owner reply, machine and grants even over REST', async () => {
    const flags = { camera: true, microphone: false, speaker: true }
    const change = async (extra = {}) => (await call('operator_machine_media',
      { agentId: own, ...flags, ...extra }, { conversationId })).json().result
    const say = (text: string) => db.chat.addMessage('root', conversationId, 'u1', text, '10:00')
    await say('включи камеру и динамики')
    const { summary, confirmationCode } = await change()
    expect(confirmationCode).toBeTruthy()
    expect(await change({ confirmationCode })).toMatchObject({ awaiting_user: true })
    await say('нет')
    expect(await change({ confirmationCode })).toMatchObject({ awaiting_user: true })
    await say('Подтверждаю: ' + summary)
    expect(await change({ confirmationCode, microphone: true })).toMatchObject({ confirmation_required: true })
    expect(await change({ confirmationCode, agentId: prod })).toMatchObject({ confirmation_required: true })
    expect(registry.updatePolicy).not.toHaveBeenCalled()
    expect(await change({ confirmationCode })).toEqual({ agentId: own, remoteMedia: flags })
    expect(await change({ confirmationCode })).toMatchObject({ confirmation_required: true })
    expect(registry.updatePolicy).toHaveBeenCalledTimes(1)
    expect(registry.updatePolicy).toHaveBeenCalledWith(own, expect.objectContaining({ remoteMedia: flags }))
    expect((await call('operator_machines')).json().result.machines).toContainEqual(
      expect.objectContaining({ id: own, remoteMedia: flags }))
    const journal = await db.settings.listOperatorJournal(projectId)
    expect(journal.map(row => row.outcome).sort()).toEqual(['confirmation_required', 'ok'])
    expect(JSON.stringify(journal)).not.toContain(confirmationCode)
    expect(exec).not.toHaveBeenCalled()
  })

  it('requests the served bundle through the owner update path and journals the versions', async () => {
    const target = servedAgent()
    const response = await call('operator_machine_update', { agentId: own }, { conversationId })
    expect(response.json()).toMatchObject({ ok: true, result: {
      agentId: own, previousVersion: '0.30.0', newVersion: target.version, result: 'started',
      updateStatus: { status: 'updating', targetVersion: target.version }
    } })
    expect(requestUpdate).toHaveBeenCalledWith(own, target.version, target.sha256)
    const journal = await db.settings.listOperatorJournal(projectId)
    expect(journal).toMatchObject([{ tool: 'operator_machine_update', level: 'act', userId: 'root',
      conversationId, args: { agentId: own }, outcome: 'ok' }])
    expect(JSON.parse(journal[0]!.result)).toMatchObject({ previousVersion: '0.30.0', newVersion: target.version })
  })

  it('does not downgrade or claim a new installation when already current', async () => {
    registry.versionOf.mockReturnValueOnce('999.0.0')
    expect((await call('operator_machine_update', { agentId: own })).json().result).toMatchObject({
      result: 'already_current', previousVersion: '999.0.0', newVersion: '999.0.0'
    })
    expect(requestUpdate).not.toHaveBeenCalled()
  })

  it('requires operator access and ownership before querying any machine state', async () => {
    expect((await call('operator_machine_update', { agentId: foreign }, {}, 'bob')).statusCode).toBe(403)
    for (const agentId of [foreign, 'missing']) {
      expect((await call('operator_machine_update', { agentId })).json()).toMatchObject({
        ok: false, result: { error: 'machine_not_available' }
      })
    }
    expect(registry.isOnline).not.toHaveBeenCalled()
    expect(requestUpdate).not.toHaveBeenCalled()
    expect(exec).not.toHaveBeenCalled()
  })

  it('refuses offline and policy-blocked machines and journals failures', async () => {
    registry.isOnline.mockReturnValueOnce(false)
    expect((await call('operator_machine_update', { agentId: own })).json()).toMatchObject({
      ok: false, result: { error: 'machine_offline', hint: expect.stringContaining('не в сети') }
    })
    registry.policyOf.mockReturnValueOnce({ ...DEFAULT_AGENT_POLICY, allowWrite: false })
    expect((await call('operator_machine_update', { agentId: own })).json()).toMatchObject({
      ok: false, result: { hint: expect.stringContaining('политикой') }
    })
    expect((await db.settings.listOperatorJournal(projectId)).map(row => row.outcome)).toEqual(['error', 'error'])
    expect(requestUpdate).not.toHaveBeenCalled()
  })

  it('refuses an active run even in a different project', async () => {
    const other = await db.projects.createProject('root', { name: 'Other' })
    const run = await createCiRun(db, { projectId: other.id, taskId: randomUUID(), agentId: own,
      triggeredBy: 'root', prevColumnId: null, slotProgress: { done: 0, total: 1, phase: 'CI' } })
    await updateCiRun(db, run.id, { status: 'running' })
    expect((await call('operator_machine_update', { agentId: own })).json()).toMatchObject({
      ok: false, result: { error: 'machine_busy', hint: expect.stringContaining('занята') }
    })
    expect(requestUpdate).not.toHaveBeenCalled()
    expect(exec).not.toHaveBeenCalled()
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
