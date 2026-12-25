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
    const conversation = name.endsWith(' table') ? await db.chat.createConversation(user, name) : null
    if (conversation) {
      await db.chat.recordTurnStage({ conversationId: conversation.id, turnId: run.id, stageId: 'model',
        attempt: 1, ordinal: 1, kind: 'model', startedAt: Date.now(), durationMs: 1,
        provider: 'claude', model: run.variantId, status: 'completed', errorReason: null,
        inputTokens: null, outputTokens: null, inputBytes: 8, outputBytes: 2, toolName: null }, Date.now())
    }
    await db.chat.updateLabRun(run.id, { status: 'passed', conversationId: conversation?.id, finishedAt: Date.now(),
      result: { checks: checks.results, answer: '42', claimCheck: 'none', model: run.variantId, costUsd: 0 } })
  }
  await db.chat.setLabExperimentStatus(lab.id, 'finished')
  return lab.id
}

export async function demoSkills(app: FastifyInstance, db: VoiceChatDb, tenant: string, change: boolean) {
  demoSkillPolicy(tenant)
  async function post(path: string, payload: object, user = 'admin') {
    const res = await app.inject({ method: 'POST', url: '/api/studio/skills' + path, headers: { user }, payload })
    if (res.statusCode !== 200) throw Error(path + ' ' + res.body)
    return res.json()
  }
  const ids: string[] = []
  for (const input of ['cart', 'order', 'table'] as const) {
    const method: StudioSkillMethod = { goal: 'verify', input, output: 'total',
      algorithm: ['read', 'sum', 'compare'], tools: ['calculator'], conditions: ['offline'] }
    const text = instructions(method)
    const name = '[Demo] ' + input
    const knowledgeId = 'demo-' + input
    if (!(await db.kb.studioKnowledge('admin', null, knowledgeId))?.length) {
      await db.kb.appendStudioKnowledge({ id: knowledgeId, scope: 'personal', projectId: null,
        version: 1, owner: 'admin', author: 'admin', createdAt: Date.now(), key: name, goal: name,
        text: name + ' total', source: name, evidence: [], enabled: true, conditions: [] })
    }
    const own = (await db.kb.studioSkills('private', [tenant], 'admin')).find(s => s.text === text)
      ?? await post('', { knowledgeId, version: 1, method, experimentId: await controls(db, 'admin', text, name) })
    if (input === 'table') {
      const independent = '[Demo] Independent table'
      if (!(await db.chat.listLabExperiments(moderator)).some(e => e.spec.name === independent)) {
        await controls(db, moderator, text, independent)
      }
      continue
    }
    const row = (await db.kb.studioSkills('review', [tenant], 'admin')).find(s => s.origin?.id === own.id)
      ?? await post('/' + own.id + '/submit', { text, expectedVersion: 1, audience: 'everyone',
        materialRights: true, consent: true, aggregates: true })
    ids.push(row.id)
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
