import type { FastifyInstance } from 'fastify'
import { runLabChecks, type LabTask, type StudioSkillMethod } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { instructions } from './skills.js'

export const moderator = 'demo-moderator'

export function demoSkillPolicy(tenant: string) {
  process.env.VC_STUDIO_SKILL_TENANTS = tenant
  process.env.VC_STUDIO_WEAK_MODELS = 'demo-small'
}

async function controls(db: VoiceChatDb, user: string, text: string, name: string) {
  const prompts = name === '[Demo] Independent table' ? ['Sum 10, 12 and 20', 'Total two rows of 21'] : ['20 + 22', '11 + 31']
  const tasks: LabTask[] = prompts.map((sum, i) => ({
    id: String(i), title: name, prompt: name + ' ' + sum, checks: [{ kind: 'contains', values: ['42'] }]
  }))
  const variants = ['demo-small', 'demo-large'].map(model => ({ id: model, model,
    provider: 'claude' as const, assistantMode: 'chat' as const, extraInstructions: text }))
  const lab = await db.chat.createLabExperiment(user, { name, projectId: null, tasks, variants },
    tasks.flatMap(task => variants.map(v => ({ taskId: task.id, variantId: v.id, attempt: 1 }))))
  for (const run of await db.chat.listLabRuns(lab.id)) {
    const checks = runLabChecks(tasks[0]!.checks, '42', [], 'none')
    await db.chat.updateLabRun(run.id, { status: 'passed', finishedAt: Date.now(),
      result: { checks: checks.results, answer: '42', claimCheck: 'none', model: run.variantId, costUsd: 0 } })
  }
  await db.chat.setLabExperimentStatus(lab.id, 'finished')
  return lab.id
}

async function linkTableRuns(db: VoiceChatDb, tenant: string, user: string, experimentId: string, name: string) {
  const lab = await db.chat.getLabExperiment(user, experimentId)
  if (lab?.spec.name !== name) return
  for (const run of await db.chat.listLabRuns(experimentId)) {
    if (run.conversationId && await db.chat.getConversation(user, run.conversationId, { scope: 'chat', tenantId: tenant })) continue
    const task = lab.spec.tasks.find(t => t.id === run.taskId)!
    const { conversation } = await db.chat.createConversationDraft(user, tenant + ':' + user + ':demo-table:' + run.id,
      lab.spec.name, null, { role: 'u1', text: task.prompt, time: '12:00' }, tenant)
    await db.chat.recordTurnStage({ conversationId: conversation.id, turnId: run.id, stageId: 'model',
      attempt: 1, ordinal: 1, kind: 'model', startedAt: Date.now(), durationMs: 1,
      provider: 'claude', model: run.variantId, status: 'completed', errorReason: null,
      inputTokens: null, outputTokens: null, inputBytes: 8, outputBytes: 2, toolName: null }, Date.now())
    await db.chat.updateLabRun(run.id, { status: run.status, conversationId: conversation.id })
  }
}

export async function demoSkills(app: FastifyInstance, db: VoiceChatDb, tenant: string, change: boolean) {
  demoSkillPolicy(tenant)
  async function post(path: string, payload: object, user = 'admin') {
    const res = await app.inject({ method: 'POST', url: '/api/studio/skills' + path, headers: { user }, payload })
    if (res.statusCode !== 200) throw Error(path + ' ' + res.body)
    return res.json()
  }
  const ids: string[] = []
  for (const [input, owner] of [
    ['cart', 'admin'], ['order', 'admin'], ['order', 'user'], ['table', 'admin']
  ] as const) {
    const method: StudioSkillMethod = { goal: 'verify', input, output: 'total',
      algorithm: ['read', 'sum', 'compare'], tools: ['calculator'], conditions: ['offline'] }
    const text = instructions(method)
    const name = '[Demo] ' + input
    const knowledgeId = 'demo-' + input + (owner === 'admin' ? '' : '-' + owner)
    if (!(await db.kb.studioKnowledge(owner, null, knowledgeId))?.length) {
      await db.kb.appendStudioKnowledge({ id: knowledgeId, scope: 'personal', projectId: null,
        version: 1, owner, author: owner, createdAt: Date.now(), key: name, goal: name,
        text: name + ' total', source: name, evidence: [], enabled: true, conditions: [] })
    }
    const saved = (await db.kb.studioSkills('private', [tenant], owner)).find(s => s.text === text)
    const experimentId = saved ? saved.trials[0]?.experiment : await controls(db, owner, text, name)
    const own = saved ?? await post('', { knowledgeId, version: 1, method, experimentId }, owner)
    if (input === 'table') {
      if (experimentId) await linkTableRuns(db, tenant, owner, experimentId, name)
      const independent = '[Demo] Independent table'
      let independentLab = (await db.chat.listLabExperiments(moderator)).find(e => e.spec.name === independent)
      if (!independentLab) {
        const independentId = await controls(db, moderator, text, independent)
        independentLab = await db.chat.getLabExperiment(moderator, independentId) ?? undefined
      }
      if (independentLab) await linkTableRuns(db, tenant, moderator, independentLab.id, independent)
      continue
    }
    const row = (await db.kb.studioSkills('review', [tenant], owner)).find(s => s.origin?.id === own.id)
      ?? await post('/' + own.id + '/submit', { text, expectedVersion: 1, audience: 'everyone',
        materialRights: true, consent: true, aggregates: true }, owner)
    if (owner === 'admin') ids.push(row.id)
    if (input !== 'cart') continue
    const decide = (expectedVersion: number, decision: object) => post('/admin/' + row.id,
      { expectedVersion, reason: name, ...decision }, moderator)
    if (row.version === 1) await decide(1, { action: 'verify',
      experimentId: await controls(db, moderator, text, '[Demo] Independent cart') })
    if (row.version <= 2 && row.state !== 'rejected') await decide(2, { action: 'publish' })
    if (change && row.version <= 3 && row.state !== 'rejected') await decide(3, { action: 'dependency', dependency: '2' })
  }
  return { published: ids[0], pending: ids[1] }
}
