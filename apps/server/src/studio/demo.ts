/** Native minimal stand fixtures. No listener, live model calls or production entry point. */
import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import { accountContext } from '@sislexa/identity/server/users/productPolicy'
import { builtinOperatorMode, EMPTY_CAPABILITIES, type SharedMode, type TurnStage } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { checkActionClaims } from '../actionClaims.js'
import { demoExperiment, demoExperimentKey, demoReadStage, demoReadTask } from '../lab/demoSource.js'
import { createLab } from '../lab/runner.js'
import { registerLabRoutes } from '../routes/lab.js'
import { registerStudioItems } from '../routes/studioItems.js'
import { buildStageSnapshot } from '../turnStageSnapshots.js'
import { snapshotItems } from '../turnSnapshots.js'
import { StudioFreshnessService } from './freshness.js'
import { itemId } from './items.js'

import { registerStudioSkills } from '../routes/studioSkills.js'
import { seedKnowledge } from './demoKnowledge.js'

// studio_skills.owner still references Core users even with a separate Identity store.
// Authentication remains in Identity. Never copy login credentials into Core.
export async function prepareDemoOwners(db: VoiceChatDb) {
  for (const name of ['admin', 'user', 'demo-outsider', 'demo-moderator']) {
    if (!await db.identity.getUser(name)) await db.identity.createUser(name, randomUUID(), 'developer')
  }
}

const owner = 'admin'
const reviewers = ['demo-review-1', 'demo-review-2', 'demo-review-3', 'demo-review-4']
const teamName = '[Demo] Studio'
const modeId = 'shared:demo-review'
const dependencyId = 'shared:demo-source'
export const trustUrl = '/api/studio/items/' + encodeURIComponent(itemId('skill', 'mode', modeId, 'review')) + '/trust'

async function team(db: VoiceChatDb) {
  const identity = db.identity
  const existing = (await identity.listTenantMemberships(owner)).find(m =>
    m.role === 'owner' && m.tenant.kind === 'team' && m.tenant.name === teamName)
  const { tenant } = existing ?? await identity.createTeamTenant(owner, teamName)
  for (const user of reviewers) {
    if (await identity.getUser(user)) {
      if ((await identity.listTenantMemberships(user)).some(m => m.tenant.id === tenant.id)) continue
      throw Error('Demo reviewer name already in use: ' + user)
    }
    await identity.createUser(user, randomUUID(), 'developer')
    const token = randomUUID()
    await identity.inviteTeamTenantMember(owner, tenant.id, user, 'member', token, 60000)
    await identity.acceptTeamTenantInvitation(user, token)
  }
  return tenant.id
}

async function mode(db: VoiceChatDb, id: string, name: string, creator = owner) {
  const saved = await db.settings.getSharedMode(id)
  if (saved) {
    if (saved.createdBy !== creator || saved.name !== name) throw Error('Demo mode ID conflict')
    return saved
  }
  const value: SharedMode = { ...builtinOperatorMode(Date.now()), builtin: false, id, name,

    description: '[Demo] Studio acceptance', createdBy: creator, assistantMode: 'workspace',
    options: { confirmations: true, requireMachine: false },
    grants: reviewers.map(userId => ({ kind: 'user', userId })),
    capabilities: { ...EMPTY_CAPABILITIES, skills: id === modeId ? [{
      id: 'review', title: '[Demo] Review', text: 'Read the source file.', when: 'On request', tools: []
    }] : [] } }
  if (id === 'shared:demo-moderator') {
    value.grants = []
    value.capabilities = { ...EMPTY_CAPABILITIES, skills: [
      { id: 'private', title: 'ModeratorOnly', text: 'ModeratorOnly', when: 'On request', tools: [] }
    ] }
  }
  if (id === 'shared:demo-library') {
    value.grants = []
    value.createdAt = value.updatedAt = Date.now() - 60 * 86400000
    value.capabilities = { ...EMPTY_CAPABILITIES,
      skills: ['first', 'second', 'free'].map(id => ({
        id, title: '[Library] ' + id, text: 'LibraryReplica', when: 'On request', tools: []
      })),
      scenarios: [{ id: 'uses', title: 'Library dependency', when: 'On request', inputs: [],
        steps: ['Review'], done: 'Reviewed', skills: ['second'], tools: [], models: [] }] }
  }
  if (id === 'shared:demo-cart') {
    value.instructions = 'Use the demo preview only. Never call tools or place an order.'
    value.capabilities = {
      ...EMPTY_CAPABILITIES, dispatcher: { enabled: true, fastRouting: true, model: '' },
      scenarios: [{
        id: 'demo-add', title: '[Demo] Add to preview cart', when: 'Add to preview cart',
        inputs: [{ name: 'product', description: 'book or pen', required: true }],
        steps: ['Read the product. Return ADD <product> PREVIEW on one line unless a skill specifies a different answer.'],
        done: 'Return only the requested line.', tools: [], skills: [], models: []
      }]
    }
  }
  if (!await db.settings.saveSharedMode(value, null)) throw Error('Cannot create ' + id)
  return value
}

async function turn(db: VoiceChatDb, tenant: string, user: string, title: string, mode?: SharedMode, attempt = 1) {
  const prompt = title === demoExperiment ? demoReadStage
    : (mode ? 'Run the source check for ' : 'Read the demo source for ') + user
  const answer = mode ? 'Ran the source check' : 'Access denied'
  const { conversation, messages, created } = await db.chat.createConversationDraft(user,
    tenant + ':' + title + (title === demoExperiment ? ':v3' : ''), title, null, { role: 'u1', text: prompt, time: '12:00' }, tenant)
  const conversationId = conversation.id, turnId = messages[0]!.id
  const model: TurnStage = { conversationId, turnId, stageId: 'model', ordinal: 1, attempt,
    kind: 'model', startedAt: Date.now(), durationMs: 20, model: 'claude-sonnet-5-5', provider: 'claude',
    status: 'completed', errorReason: null, inputTokens: 10, outputTokens: 3,
    inputBytes: prompt.length, outputBytes: 4, toolName: null }
  const tool: TurnStage = { ...model, kind: 'tool', stageId: mode ? 'check' : 'read',
    toolName: mode ? 'bash' : 'read', ordinal: 2 }
  if (mode) Object.assign(model, checkActionClaims(answer, [tool]))
  else {
    tool.status = 'error'
    tool.errorReason = 'tool_failed'
    tool.errorMessage = 'EACCES'
  }
  const skill = mode ? [...snapshotItems([], mode.capabilities).values()][0] : undefined
  // The replay safety check needs the original turn even when it used no mode or builtins.
  if (mode || (created && title === demoExperiment)) {
    await db.chat.beginTurnSnapshot(conversationId, turnId, attempt, { before: {
      provider: 'claude', model: 'claude-sonnet-5-5', parameters: mode ? { sharedModeId: mode.id, sharedModeVersion: mode.version } : {},
      coreVersion: 'demo', items: skill ? [skill] : [], attachedItemIds: skill ? [skill.id] : [], tools: [], orderRevision: '1',
      blocks: skill ? [{ itemIds: [skill.id], field: 'prompt', title, offset: 0, bytes: prompt.length }] : [],
      files: [], history: { count: 0, lastMessageId: null, hash: '' }, redacted: false, truncated: false
    }, request: { prompt, system: mode ? '' : 'Demo', composite: false } })
    await db.chat.finishTurnSnapshot(conversationId, turnId, attempt, { response: answer, changes: [],
      workspaceComplete: true, calls: [], metrics: {}, resolvedModel: 'claude-sonnet-5-5', reportedTools: [],
      status: 'completed', reason: null, redacted: false, truncated: false, events: [model, tool] })
  }
  if (created) {
    for (const stage of [model, tool]) await db.chat.recordTurnStage(stage, model.startedAt)
    await db.chat.recordStageSnapshot(buildStageSnapshot(model, {
      system: 'Demo', input: prompt, output: answer, tools: [],
      blocks: skill ? [{ itemIds: [skill.id], field: 'prompt', title, offset: 0, bytes: prompt.length }] : []
    })!, 1024 * 1024)
    await db.chat.addMessage(user, conversationId, 'ai', answer, '12:01', 'claude')
  }
  return { conversationId, turnId }
}

async function parallelTurn(db: VoiceChatDb, tenant: string) {
  const title = '[Demo] Parallel checks'
  const { conversation, messages, created } = await db.chat.createConversationDraft(owner,
    tenant + ':' + title, title, null, { role: 'u1', text: 'Check both totals', time: '12:00' }, tenant)
  if (!created) return
  const startedAt = Date.now() - 100
  const first: TurnStage = { conversationId: conversation.id, turnId: messages[0]!.id,
    kind: 'model', stageId: 'total-a', attempt: 1, ordinal: 1, startedAt, durationMs: 40,
    model: 'claude-sonnet-5-5', provider: 'claude', status: 'completed', errorReason: null,
    inputTokens: 10, outputTokens: 2, inputBytes: 17, outputBytes: 2, toolName: null }
  const second: TurnStage = { ...first, stageId: 'total-b', ordinal: 2, durationMs: 60 }
  const retry: TurnStage = { ...second, attempt: 2, ordinal: 3, startedAt: startedAt + 60, durationMs: 30 }
  for (const stage of [first, second, retry]) await db.chat.recordTurnStage(stage, startedAt)
  await db.chat.addMessage(owner, conversation.id, 'ai', 'Both totals confirmed after rechecking B.', '12:01', 'claude')
}

async function experiment(db: VoiceChatDb, tenant: string) {
  const name = demoExperiment
  const key = demoExperimentKey(tenant)
  const saved = await db.settings.getAppConfig(key)
  if (saved) return saved
  const { conversationId } = await turn(db, tenant, owner, name)
  const baseline = await db.chat.createLabExperiment(owner, { name, projectId: null, rehearsal: true,
    tasks: [demoReadTask],
    variants: [{ id: 'base', provider: 'claude', model: 'claude-sonnet-5-5', assistantMode: 'chat' }]
  }, [{ taskId: 'read', variantId: 'base', attempt: 1 }])
  const [run] = await db.chat.listLabRuns(baseline.id)
  await db.chat.updateLabRun(run!.id, { conversationId, status: 'failed', finishedAt: Date.now(),
    result: { answer: 'Access denied', durationMs: 20, checks: [{ kind: 'tool_result', passed: false, detail: name }] } })
  await db.chat.setLabExperimentStatus(baseline.id, 'finished')
  await db.settings.setAppConfig(key, baseline.id)
  return baseline.id
}

export async function repeatConfirmations(db: VoiceChatDb, tenant: string) {
  const target = await db.settings.getSharedMode(modeId)
  if (!target || target.version !== 1) throw Error('Missing demo review mode')
  for (let attempt = 2; attempt <= 101; attempt++) {
    await turn(db, tenant, reviewers[0]!, '[Demo] Review', target, attempt)
  }
  return { sent: 100 }
}

export async function seedStudioDemo(db: VoiceChatDb, change: boolean, password?: string) {
  const tenant = await team(db)
  const source = await mode(db, dependencyId, '[Demo] Source')
  await mode(db, 'shared:demo-cart', '[Demo] Cart')
  await mode(db, 'shared:demo-library', '[Demo] Library')
  const target = await mode(db, modeId, '[Demo] Review mode')
  const service = new StudioFreshnessService(db)
  if (!(await db.freshness.versions(target.id)).length) {
    await service.confirm({ itemId: target.id, revision: String(target.version),
      dependencies: [{ kind: 'item', id: source.id, hash: String(source.version) }] }, 0)
  }
  // Exercise the same consent and baseline validation as the browser.
  const app = Fastify()
  app.addHook('onRequest', async req => {
    const name = String(req.headers.user)
    const access = await db.identity.getAccountAccess(name, tenant)
    if (!access) throw Error('Missing demo membership')
    req.user = { name, role: access.systemRole, account: accountContext(access) }
  })
  registerStudioItems(app, db)
  registerStudioSkills(app, db)
  registerLabRoutes(app, db, createLab({ db, turns: {
    async start() { throw Error('Demo cannot execute turns') }, async cancel() {}
  } }))
  try {
    for (const user of [...reviewers, owner]) {
      await turn(db, tenant, user, '[Demo] Review', target)
      if (user === owner) continue
      const result = await app.inject({ method: 'PUT', url: trustUrl, headers: { user },
        payload: { version: String(target.version), enabled: true } })
      if (result.statusCode !== 200) throw Error(result.body)
    }
    await parallelTurn(db, tenant)
    const diagnosis = await turn(db, tenant, owner, '[Demo] Access denied')
    const baselineId = await experiment(db, tenant)
    const url = '/api/studio/experiments'
    const headers = { user: owner }
    const existing = await app.inject({ method: 'GET', url: url + '/' + baselineId, headers })
    if (existing.statusCode === 404) {
      const frozen = await app.inject({ method: 'POST', url, headers,
        payload: { baselineId, goal: 'durationMs', minQuality: 1, maxAttempts: 4, budgetUsd: 1 } })
      if (frozen.statusCode !== 201) throw Error(frozen.body)
    } else if (existing.statusCode !== 200) throw Error(existing.body)
    if (change && source.version === 1 && !await db.settings.saveSharedMode({
      ...source, instructions: 'Read the updated demo file.', version: 2, updatedAt: Date.now()
    }, 1)) throw Error('Demo dependency conflict')
    const freshness = await service.status(target.id)
    const trust = await app.inject({ method: 'GET', url: trustUrl, headers })
    if (trust.statusCode !== 200) throw Error(trust.body)
    const knowledge = password ? await seedKnowledge(app, db, tenant, password, change) : undefined
    if (knowledge) await mode(db, 'shared:demo-moderator', '[Demo] Moderator', 'demo-moderator')
    return { tenant, baselineId, diagnosis, freshness, knowledge, community: trust.json().community }
  } finally { await app.close() }
}
