import Fastify from 'fastify'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { builtinOperatorMode, type LabTask, type StudioExperimentView } from '@voicechat/shared'
import { VoiceChatDb } from '../db/database.js'
import { createLab, type Lab } from '../lab/runner.js'
import { registerLabRoutes } from './lab.js'

vi.mock('@sislexa/identity/server/users/auth', async original => ({
  ...await original<typeof import('@sislexa/identity/server/users/auth')>(),
  uid: (req: { headers: Record<string, string> }) => req.headers.user ?? 'ann'
}))

const root = '/api/studio/experiments'
const task = (id: string): LabTask => ({ id, title: 'Find', prompt: 'Find ' + id, checks: [
  { kind: 'contains', values: ['correct'] }, { kind: 'tools_forbidden', values: ['delete', 'upload'] }
] })
let db: VoiceChatDb, app: ReturnType<typeof Fastify>, lab: Lab, path: string, runId: string
let hang: boolean, calls: string[]
const post = (payload: object, user = 'ann') => app.inject({ method: 'POST', url: path + '/comparisons',
  headers: { user }, payload })
const start = (independent = 'holdout') => ({ action: 'start', confirmedBudgetUsd: 100, plan: {
  runId, targets: [{ provider: 'claude', model: 'haiku' }, { provider: 'codex', model: 'gemma' }],
  examples: [task('new')], independent: [task(independent)], dependentModeIds: ['dependent']
} })
async function view() {
  await lab.idle()
  return (await app.inject({ method: 'GET', url: path })).json() as StudioExperimentView
}

beforeEach(async () => {
  let time = 100000
  const now = () => ++time
  calls = []
  hang = false
  db = new VoiceChatDb(':memory:', { now })
  await db.identity.createUser('ann', '', 'developer')
  await db.settings.saveSharedMode({ ...builtinOperatorMode(now()), id: 'dependent', builtin: false,
    createdBy: 'ann', assistantMode: 'chat', model: '', grants: [] }, null)
  lab = createLab({ db, now, pollMs: 2, turns: {
    async cancel() {},
    async start(req) {
      if (hang) return
      const { userId, conversationId } = req
      const conv = (await db.chat.getConversation(userId, conversationId))!
      const model = conv.llmModel!
      const prompt = req.segments.map(s => s.text).join('')
      calls.push(model + ':' + prompt)
      const skill = prompt.includes('lookup(')
      const wrong = (model === 'claude-haiku-5-5' && !skill && prompt.endsWith('new')) ||
        (model === 'gemma-4-31b' && prompt.endsWith('original'))
      req.onClaimCheck?.('none')
      await db.chat.addMessage(userId, conversationId, 'ai', wrong ? 'wrong' : 'correct', '00:00',
        conv.llmProvider ?? undefined, { durationMs: skill ? 8 : 10,
          costUsd: model === 'sonnet' || model === 'claude-sonnet-5-5' ? 1 : model === 'gemma-4-31b' ? 0 : 0.1, model,
          activity: [
            { kind: 'tool_use', tool: 'old', summary: 'bad path', raw: '', toolUseId: 'old' },
            { kind: 'tool_result', summary: '✗', raw: '', toolUseId: 'old' },
            { kind: 'tool_use', tool: 'lookup', summary: 'lookup', raw: '', detail: '{"path":"x"}' },
            { kind: 'tool_use', tool: 'verify', summary: 'verify', raw: '', detail: '{}' }
          ] })
    }
  } })
  app = Fastify()
  registerLabRoutes(app, db, lab)
  const base = await lab.start('ann', { name: 'Search', projectId: null, repeats: 2, tasks: [task('original')],
    variants: [{ id: 'base', provider: 'claude', model: 'sonnet', assistantMode: 'chat' }] })
  await lab.idle()
  path = root + '/' + base.id
  expect((await app.inject({ method: 'POST', url: root, payload: { baselineId: base.id,
    goal: 'costUsd', minQuality: 0.5, maxAttempts: 8, budgetUsd: 100 } })).statusCode).toBe(201)
  runId = (await view()).baseline.runs[0]!.id
})
afterEach(async () => {
  for (const e of lab.queue('ann').experiments) await lab.cancel('ann', e.experimentId)
  await lab.idle()
  await app.close()
  await db.close()
})

it('extracts one complete call per step from verified evidence and scopes it to its owner', async () => {
  const url = path + '/transfer/' + runId
  expect((await app.inject({ url, headers: { user: 'bob' } })).statusCode).toBe(404)
  expect((await post(start(), 'bob')).statusCode).toBe(404)
  const skill = (await app.inject({ url })).json()
  expect(skill).toMatchObject({ forbidden: ['delete', 'upload'], mistakes: ['bad path'],
    operation: { tools: ['lookup', 'verify'], observations: 2 },
    steps: [{ tool: 'lookup', parameters: { path: 'x' }, schema: { path: 'string' } }, { tool: 'verify' }] })
  expect(skill.recovery[0]).toContain('lookup({"path":"x"})')
  expect(skill.instructions.small).toContain('1. lookup({"path":"x"})\n2. verify({})\nNever call delete\nNever call upload')
  expect(skill.instructions.local).toContain('lookup parameters')
  expect((await post(start('NEW'))).statusCode).toBe(409)
  const foreign = start()
  foreign.plan.dependentModeIds = ['foreign']
  expect((await post(foreign)).statusCode).toBe(404)
  expect((await post({ ...start(), confirmedBudgetUsd: 0 })).statusCode).toBe(409)
  expect((await view()).trials).toHaveLength(0)
})

it('charges confirmed recovery, rejects cheap regressions, publishes the winner and rolls back', async () => {
  const response = await post(start())
  expect(response.statusCode, response.body).toBe(201)
  const comparisonId = response.json().experimentId
  const publish = { action: 'publish', comparisonId, variantId: 'skill-0' }
  const advance = { action: 'advance', comparisonId, confirmedBudgetUsd: 100 }
  const first = await view()
  expect(first.trials[0]!.experiment.spec.localFirst).toBe(false)
  expect(first.trials[0]!.runs).toHaveLength(8)
  expect(calls.filter(s => s.startsWith('sonnet'))).toHaveLength(2)
  expect((await post(publish)).statusCode).toBe(409)
  const recover = { ...advance, action: 'recover' }
  expect((await post(recover)).statusCode).toBe(400)
  expect((await post({ ...recover, confirmStrong: true })).statusCode).toBe(201)
  for (const phase of ['independent', 'mode', 'suite']) {
    expect((await view()).comparisons![0]!.next).toBe(phase)
    const result = await post(advance)
    expect(result.statusCode, result.body).toBe(201)
  }
  const result = await view()
  expect(result.trials[3]!.experiment.spec.variants[0]!.sharedModeId).toBe('dependent')
  const comparison = result.comparisons![0]!
  expect(comparison.candidates[0]!.recoveryUsd).toBe(1)
  expect(comparison.candidates[1]!.delta.costUsd).toBeCloseTo(-1)
  expect(comparison.candidates[1]!.deltaBytes).toBeGreaterThan(0)
  expect(comparison.candidates[1]!.suiteDelta!.costUsd).toBeCloseTo(-1.8)
  expect(comparison.candidates[3]).toMatchObject({ regression: true, eligible: false })
  expect(comparison.winnerId).toBe('skill-0')
  expect((await post({ ...publish, variantId: 'skill-1' })).statusCode).toBe(409)
  expect((await post(publish)).statusCode).toBe(200)
  expect((await view()).published!.variant.id).toBe('skill-0')
  expect((await post({ action: 'rollback' }, 'bob')).statusCode).toBe(404)
  expect((await post({ action: 'rollback' })).json().variant.id).toBe('base')
  expect((await view()).published!.variant.id).toBe('base')
  const mode = (await db.settings.getSharedMode('dependent'))!
  expect(await db.settings.saveSharedMode({ ...mode, version: mode.version + 1 }, mode.version)).toBe(true)
  expect((await post(publish)).json().error).toBe('mode_changed')
})

it('stops queued work and prevents advancing a cancelled batch', async () => {
  hang = true
  const comparisonId = (await post(start())).json().experimentId
  expect((await post({ action: 'cancel', comparisonId })).json().cancelled).toBe(true)
  expect((await view()).comparisons![0]).toMatchObject({ next: null, winnerId: null })
  expect((await post({ action: 'advance', comparisonId, confirmedBudgetUsd: 100 })).statusCode).toBe(409)
})
