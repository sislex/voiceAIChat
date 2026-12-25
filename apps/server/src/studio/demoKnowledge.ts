import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { builtinOperatorMode, EMPTY_CAPABILITIES, parseApplications, type CreateMemoryFact } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { effectiveCapabilities } from '../deploymentApplications.js'
import { cartRights, firstCart } from './firstCart.js'
import { autonomyState } from './autonomy.js'
import { demoSkills, moderator } from './demoSkills.js'
import { StudioFreshnessService } from './freshness.js'
import { itemId } from './items.js'

export const demoKey = 'studio.demo.knowledge'
export const repaired = '[Demo] Unit: EUR'
export const chain = ['shared:demo-input', 'shared:demo-middle', 'shared:demo-output']

async function members(db: VoiceChatDb, tenant: string, password: string) {
  const identity = db.identity
  for (const name of ['user', 'demo-outsider', moderator]) {
    const role = name === moderator ? 'admin' : 'developer'
    const existing = await identity.getUser(name)
    if (existing && name !== 'user') {
      if (existing.role !== role || !(await identity.listTenantMemberships(name)).some(m => m.tenant.id === tenant))
        throw Error('Demo name conflict: ' + name)
    }
    if (!existing) await identity.createUser(name, password, role)
    if (name !== 'user') {
      await identity.setUserPassword(name, password)
      await identity.setUserBlocked(name, false)
      await identity.resetLoginFailures(name)
    }
    if ((await identity.listTenantMemberships(name)).some(m => m.tenant.id === tenant)) continue
    const token = randomUUID()
    await identity.inviteTeamTenantMember('admin', tenant, name, 'member', token, 60000)
    await identity.acceptTeamTenantInvitation(name, token)
  }
}

async function setup(db: VoiceChatDb, tenant: string) {
  const project = async (name: string) => {
    const existing = (await db.projects.listProjects('admin', tenant, 'team')).find(p => p.name === name)
    const result = existing ?? await db.projects.createProject('admin', { name, tenantId: tenant, tenantKind: 'team' })
    await db.projects.addStudioDemoMember('admin', result.id, 'user')
    return result.id
  }
  const projectId = await project('[Demo] Alpha')
  const second = await project('[Demo] Beta')
  const board = await db.tasks.getBoard('admin', projectId)
  const done = board?.columns.find(c => c.semanticType === 'done')
  if (!board || !done) throw Error('Missing demo board')
  const task = await db.tasks.createTask('admin', projectId, { title: '[Demo] Invoice',
    columnId: board.columns[0]!.id, idempotencyKey: demoKey })
  if (!task) throw Error('Missing demo task')
  async function create(text: string, extra: Partial<CreateMemoryFact> = {}) {
    const fact = await db.memory.create('admin', { scope: 'user', category: 'format', text: '[Demo] ' + text, ...extra })
    if (!fact) throw Error('Cannot create demo memory: ' + text)
    return fact.id
  }
  const preference = await create('Prefer short tables')
  const taskId = task.id
  const taskFact = await create('Invoice number 42', { scope: 'task', projectId, taskId })
  if (!(await db.tasks.moveTask('admin', projectId, taskId, { columnId: done.id }))?.doneAt)
    throw Error('Cannot finish demo task')
  const parent = await create('Unit: unknown')
  const archived = await create('Display totals in EUR', { source: { kind: 'derived' }, derivedFromId: parent })
  await db.memory.hold('admin', archived, 1, 'archived')
  await db.kb.appendStudioKnowledge({ id: 'demo-alpha', scope: 'project', projectId,
    version: 1, owner: 'admin', author: 'admin', createdAt: Date.now(), key: '[Demo] Alpha', goal: 'Invoice',
    text: '[Demo] Check totals', source: '[Demo] Invoice', evidence: [], enabled: true, conditions: [] })

  const service = new StudioFreshnessService(db)
  for (const [index, id] of chain.entries()) {
    const previous = chain[index - 1]
    if (!await db.settings.saveSharedMode({ ...builtinOperatorMode(Date.now()), builtin: false, id,
      name: '[Demo] ' + id.split('-').at(-1), createdBy: 'admin', assistantMode: 'workspace', grants: [],
      capabilities: index !== 1 ? EMPTY_CAPABILITIES : { ...EMPTY_CAPABILITIES,
        instructions: [{ id: 'invoice-rule', title: '[Demo] Invoice totals', text: 'Verify the invoice total.',
          required: false, condition: { variable: 'mode', operator: 'eq', value: 'workspace', action: 'include' } }],
        skills: [{ id: 'sum', stageTemplate: true, title: '[Demo] Sum', text: 'Sum totals', when: 'On request', tools: [] }],
        scenarios: [{ id: 'invoice', title: '[Demo] Invoice', when: 'Check invoice',
          inputs: [], steps: ['Sum'], done: 'Complete', skills: ['sum'], models: [], tools: [] }] }
    }, null)) throw Error('Demo mode conflict: ' + id)
    await service.confirm({ itemId: id, revision: '1',
      dependencies: previous ? [{ kind: 'item', id: previous, hash: '1' }] : [] }, 0)
    if (previous) await db.freshness.enqueue(id, '1', 'schedule')
  }
  return { tenant, projectId, second, taskId, taskFact, preference, parent, archived,
    skill: itemId('skill', 'mode', chain[1]!, 'sum'), scenario: itemId('scenario', 'mode', chain[1]!, 'invoice') }
}

export type DemoState = Awaited<ReturnType<typeof setup>>

async function seedSearchHistory(db: VoiceChatDb, { tenant, projectId, second }: DemoState) {
  const deployment = { coreId: 'demo', applications: parseApplications(process.env.VC_APPLICATIONS ?? 'chat,identity') }
  for (const user of ['user', 'admin']) {
    const access = await db.identity.getAccountAccess(user, tenant)
    if (!access) throw Error('Missing demo account: ' + user)
    const rights = cartRights(effectiveCapabilities(access.capabilities, deployment))
    // Stable operation IDs keep repeated demo preparation idempotent.
    for (const [project, count] of [[undefined, 1], [projectId, 2], [second, 3]] as const) {
      for (const target of ['store', 'preview'] as const) {
        for (let i = 0; i < count; i++) {
          const operationId = ['demo', project ?? 'personal', target, i].join('-')
          await firstCart(db, user, tenant, { projectId: project, operationId, firstTask: true },
            { status: 'verified', target, productId: 'book', expectedDelta: 1, stages: [], before: 0, after: 1 },
            true, Date.now() - 150, rights)
        }
      }
    }
  }
}

export async function seedKnowledge(app: FastifyInstance, db: VoiceChatDb, tenant: string, password: string, change: boolean) {
  await members(db, tenant, password)
  const { state: journal, save } = await autonomyState(db, { userId: moderator, tenantId: tenant })
  if (!journal.operations.length) {
    journal.operations.push({
      operationId: randomUUID(), completed: [], spentCents: 0, stopped: false, decisions: [],
      goal: { store: 'demo', productId: 'tea', quantity: 1, amountCents: 300, trigger: 'request',
        steps: ['search'], requestedAdd: false, expiresAt: Date.now() + 86400000, budgetCents: 300 }
    })
    if (!await save()) throw Error('Demo operation conflict')
  }
  const existing = await db.settings.getAppConfig(demoKey)
  const state: DemoState = existing ? JSON.parse(existing) : await setup(db, tenant)
  if (state.tenant !== tenant) throw Error('Demo team conflict')
  if (!existing) await db.settings.setAppConfig(demoKey, JSON.stringify(state))
  for (const [key, projectId] of [['alpha', state.projectId], ['beta', state.second], ['private', null]] as const) {
    const id = 'demo-review-' + key
    const createdBy = projectId ? 'admin' : 'demo-outsider'
    const name = '[Demo] Review ' + key
    const existingMode = await db.settings.getSharedMode(id)
    if (existingMode) {
      if (existingMode.createdBy !== createdBy || existingMode.name !== name) throw Error('Demo mode ID conflict')
      continue
    }
    if (!await db.settings.saveSharedMode({ ...builtinOperatorMode(Date.now()), builtin: false, id, name,
      createdBy, assistantMode: 'workspace', grants: projectId ? [{ kind: 'project', projectId }] : [],
      capabilities: { ...EMPTY_CAPABILITIES, skills: [{ id: 'check', title: 'Review',
        text: 'Inspect changes for ReviewMarker' + key, when: 'Before approval', tools: [] }] }
    }, null)) throw Error('Cannot create ' + id)
  }
  await seedSearchHistory(db, state)
  const skills = await demoSkills(app, db, tenant, change)
  return { ...state, ...skills }
}
