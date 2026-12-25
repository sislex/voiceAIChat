import Fastify from 'fastify'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LabExperimentSpec, StudioExperimentView, TurnStage } from '@voicechat/shared'
import { VoiceChatDb } from '../db/database.js'
import { createLab, type Lab } from '../lab/runner.js'
import { pendingReplay } from '../lab/stageReplay.js'
import { buildStageSnapshot } from '../turnStageSnapshots.js'
import { registerLabRoutes } from './lab.js'

vi.mock('@sislexa/identity/server/users/auth', async original => ({
  ...await original<typeof import('@sislexa/identity/server/users/auth')>(),
  uid: (req: { headers: Record<string, string> }) => req.headers.user ?? 'ann'
}))

const root = '/api/studio/experiments'
const spec: LabExperimentSpec = {
  name: 'Search', projectId: null, repeats: 2, rehearsal: true,
  tasks: ['one', 'two'].map(id => ({ id, title: id, prompt: 'Question ' + id,
    history: [{ role: 'user', text: 'Example' }], checks: [{ kind: 'contains', values: ['correct'] }] })),
  variants: [{ id: 'base', provider: 'claude', model: 'sonnet', assistantMode: 'chat' }]
}
const variant = { ...spec.variants[0], id: 'candidate', model: 'haiku' }
let db: VoiceChatDb, app: ReturnType<typeof Fastify>, lab: Lab, baselineId: string
let unavailable = false
let replayed: string[], dependency: 'completed' | 'error' | 'missing'

beforeEach(async () => {
  db = new VoiceChatDb(':memory:')
  await db.identity.createUser('ann', '', 'developer')
  await db.identity.createUser('bob', '', 'developer')
  unavailable = false
  replayed = []
  dependency = 'completed'
  let calls = 0
  lab = createLab({ db, pollMs: 5, turns: {
    async cancel() {},
    async start(req) {
      const { userId, conversationId } = req
      if (unavailable) throw Error('Turn preparation failed')
      const model = (await db.chat.getConversation(userId, conversationId))!.llmModel!
      const answer = calls++ === 0 ? 'wrong' : 'correct'
      const input = pendingReplay(conversationId, req.messageId)
      if (input) replayed.push(input.prompt)
      req.onClaimCheck?.('none')
      const stage: TurnStage = { conversationId, turnId: req.messageId!, stageId: 'model', attempt: 1,
        ordinal: 1, kind: 'model', startedAt: Date.now(), durationMs: 20, provider: 'claude', model,
        status: 'completed', errorReason: null, inputTokens: 10, outputTokens: 4, inputBytes: 9,
        outputBytes: 7, toolName: null }
      await db.chat.recordTurnStage(stage, stage.startedAt)
      await db.chat.recordStageSnapshot(buildStageSnapshot(stage, {
        system: 'system', input: 'saved prompt', output: answer, tools: [], blocks: []
      })!, 1024 * 1024)
      if (dependency !== 'missing') await db.chat.recordTurnStage({ ...stage, ordinal: 2, kind: 'tool', stageId: 'tool-2',
        toolName: 'lookup', status: dependency }, stage.startedAt)
      await db.chat.addMessage(userId, conversationId, 'ai', answer, '00:00', 'claude',
        { durationMs: model === 'sonnet' ? 20 : 10, costUsd: 0.1, inputTokens: 8, outputTokens: 3, model })
    }
  } })
  app = Fastify()
  registerLabRoutes(app, db, lab)
  baselineId = (await lab.start('ann', spec)).id
  await lab.idle()
})
afterEach(async () => {
  await lab.idle()
  await app.close()
  await db.close()
})

const freeze = (budgetUsd = 100, maxAttempts = 3, user = 'ann') => app.inject({
  method: 'POST', url: root, headers: { user },
  payload: { baselineId, goal: 'durationMs', minQuality: 1, maxAttempts, budgetUsd }
})
const trial = (payload: object, user = 'ann') => app.inject({ method: 'POST',
  url: root + '/' + baselineId + '/trials', headers: { user }, payload: { confirmedBudgetUsd: 100, ...payload } })
async function view() {
  await lab.idle()
  return (await app.inject({ method: 'GET', url: root + '/' + baselineId })).json() as StudioExperimentView
}

it('keeps both editions and compares the same examples, checks and repeats', async () => {
  expect((await freeze(100, 1)).statusCode).toBe(201)
  const before = await view()
  expect((await freeze()).statusCode).toBe(409)
  const request = { phase: 'manual', variant }
  expect((await trial({ ...request, tasks: [] })).statusCode).toBe(400)
  const responses = await Promise.all([trial(request), trial(request)])
  expect(responses.map(r => r.statusCode).sort()).toEqual([201, 409])
  const after = await view()
  expect(after.baseline).toEqual(before.baseline)
  expect(after.baseline.meetsQuality).toBe(false)
  expect(after.trials).toHaveLength(1)
  expect(after.trials[0]?.experiment.spec).toMatchObject({ tasks: spec.tasks, variants: [{ ...variant, model: 'claude-haiku-5-5' }], repeats: 2 })
  expect(after.trials[0]).toMatchObject({ meetsQuality: true, delta: { durationMs: -40, quality: 0.25 } })
  expect(after.remainingUsd).toBeCloseTo(99.6)
  expect((await trial(request)).json().error).toBe('attempt_limit')
  expect(await db.chat.listLabExperiments('ann')).toHaveLength(2)
})

it('keeps infrastructure failures in the journal without consuming the last attempt', async () => {
  await freeze(100, 1)
  const { runId, source } = (await view()).diagnoses[0]!
  const request = { phase: 'stage', runId, source, variant }
  unavailable = true
  for (let i = 0; i < 2; i++) {
    expect((await trial(request)).statusCode).toBe(201)
    const current = await view()
    expect(current.trials[i]?.runs[0]?.status).toBe('error')
    expect(current.remainingAttempts).toBe(1)
  }
  unavailable = false
  expect((await trial(request)).statusCode).toBe(201)
  expect((await view()).remainingAttempts).toBe(0)
})

it('rejects foreign baselines and trials and enforces the search budget before launch', async () => {
  expect((await freeze(0, 3, 'bob')).statusCode).toBe(404)
  await freeze(0)
  expect((await trial({ phase: 'manual', variant }, 'bob')).statusCode).toBe(404)
  expect((await app.inject({ method: 'GET', url: root, headers: { user: 'bob' } })).json()).toEqual({ baselineIds: [] })
  expect((await trial({ phase: 'manual', variant })).json().error).toBe('budget_exhausted')
  expect((await view()).trials).toEqual([])
})

it.each(['completed', 'error', 'missing'] as const)('verifies downstream stages before the suite (%s)', async status => {
  const fail = status !== 'completed'
  await freeze()
  const diagnosis = (await view()).diagnoses.find(d => d.hypothesis.includes('contains'))!
  expect(diagnosis.passingRunId).toBeTruthy()
  const { runId, source } = diagnosis
  const request = { phase: 'stage', runId, source, variant }
  expect((await trial({ ...request, variant: { ...variant, extraInstructions: 'second edit' } })).statusCode).toBe(409)
  const first = await trial(request)
  expect(first.statusCode).toBe(201)
  const stage = (await view()).trials[0]!
  expect(replayed).toEqual(['saved prompt'])
  expect(stage.delta.tokens).toBe(-3)
  expect((await trial({ phase: 'full', previousId: stage.experimentId })).statusCode).toBe(409)
  dependency = status
  expect((await trial({ phase: 'dependents', previousId: stage.experimentId })).statusCode).toBe(201)
  const dependent = (await view()).trials[1]!
  expect(dependent.runs).toHaveLength(1)
  expect(dependent.runs[0]?.status, JSON.stringify(dependent.runs)).toBe('passed')
  expect(dependent.dependencies).toEqual([{ stageId: 'tool-2', status }])
  const full = await trial({ phase: 'full', previousId: dependent.experimentId })
  expect(full.statusCode).toBe(fail ? 409 : 201)
  if (fail) expect(full.json()).toEqual({ error: 'verification_required' })
  if (!fail) expect((await view()).trials[2]?.runs).toHaveLength(4)
})
