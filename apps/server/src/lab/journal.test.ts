import Fastify from 'fastify'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { labLane, type LabExperimentSpec, type LabRunPage } from '@voicechat/shared'
import { VoiceChatDb } from '../db/database.js'
import { checkLabSpec, labExperimentView, registerLabRoutes } from '../routes/lab.js'
import { labEffects } from './effects.js'
import { createLab } from './runner.js'
import { estimateLab } from './estimate.js'

vi.mock('@sislexa/identity/server/users/auth', async original => ({
  ...await original<typeof import('@sislexa/identity/server/users/auth')>(), uid: () => 'ann'
}))

let db: VoiceChatDb
beforeEach(async () => {
  db = new VoiceChatDb(':memory:')
  await db.identity.createUser('ann', '', 'developer')
  vi.spyOn(db.machines, 'canUseAgent').mockResolvedValue(true)
})
afterEach(async () => { vi.restoreAllMocks(); await db.close() })

const matrix: LabExperimentSpec = {
  name: 'matrix', projectId: null, repeats: 3, localFirst: false,
  tasks: Array.from({ length: 10 }, (_, n) => ({ id: 't' + n, title: 'task', prompt: 'test', checks: [] })),
  variants: ['claude-sonnet-5-5', 'claude-haiku-5-5', 'gpt-6-luna', 'gemma-4-31b'].flatMap((model, i) => [0, 1].map(version => ({
    id: model + version, model, provider: i < 2 ? 'claude' as const : 'codex' as const,
    assistantMode: 'chat' as const, extraInstructions: 'version ' + version, execTarget: 'm' + version
  })))
}

it('admits 240 isolated runs, enforces both caps and pages the owner journal after restart', async () => {
  const checked = await checkLabSpec(db, 'ann', matrix, 'validate')
  if ('error' in checked) throw Error(JSON.stringify(checked.error))
  expect(checked.estimate.runs).toEqual({ claude: 120, codex: 60, gemma: 60 })
  const roots = new Set<string>()
  const conversations = new Set<string>()
  const active = new Map<string, number>()
  const peak = new Map<string, number>()
  const lab = createLab({ db, pollMs: 1, limits: { lanes: { claude: 2 }, machine: 2 }, turns: {
    async start({ conversationId, userId, execTarget }) {
      const model = (await db.chat.getConversation(userId, conversationId))!.llmModel!
      const keys = [execTarget!, labLane(matrix.variants.find(v => v.model === model)!)]
      for (const key of keys) {
        const count = (active.get(key) ?? 0) + 1
        active.set(key, count)
        peak.set(key, Math.max(peak.get(key) ?? 0, count))
      }
      conversations.add(conversationId)
      roots.add(labEffects(conversationId)!.files.root)
      await new Promise(resolve => setTimeout(resolve, 3))
      await db.chat.addMessage(userId, conversationId, 'ai', 'ok', '00:00', undefined, { durationMs: 3, costUsd: 0.01 })
      for (const key of keys) active.set(key, active.get(key)! - 1)
    },
    async cancel() {}
  } })
  const exp = await lab.start('ann', checked.spec)
  await lab.idle()
  expect(roots.size).toBe(240)
  expect(conversations.size).toBe(240)
  expect(peak.get('claude')).toBe(2)
  expect(peak.get('codex')).toBeLessThanOrEqual(3)
  expect(peak.get('gemma')).toBe(1)
  for (const key of ['m0', 'm1']) expect(peak.get(key)).toBeLessThanOrEqual(2)
  const runs = await db.chat.listLabRuns(exp.id)
  expect(runs).toHaveLength(240)
  expect(new Set(runs.map(run => run.conversationId))).toEqual(conversations)
  expect(runs.every(run => run.outcome === 'solved')).toBe(true)
  const restarted = createLab({ db, turns: { async start() {}, async cancel() {} } })
  await restarted.recover()
  const app = Fastify()
  registerLabRoutes(app, db, restarted)
  try {
    const url = '/api/lab/runs?experimentId=' + exp.id + '&status=passed&lane=gemma&from=' + exp.createdAt +
      '&to=' + exp.createdAt + '&pageSize=11&page='
    const page = (await app.inject(url + 2)).json<LabRunPage>()
    expect(page).toMatchObject({ page: 2, total: 60, pageSize: 11 })
    expect(page.runs).toHaveLength(11)
    expect(page.runs[0]).toMatchObject({ lane: 'gemma', durationMs: 3, costUsd: 0.01, outcome: 'solved' })
    const first = (await app.inject(url + 1)).json<LabRunPage>()
    expect(new Set([...page.runs, ...first.runs].map(row => row.id)).size).toBe(22)
    expect((await app.inject(url + 0)).statusCode).toBe(400)
    expect((await db.chat.labRunPage('other', { page: 1, pageSize: 10 })).total).toBe(0)
  } finally { await app.close() }
}, 30000)

it('cancels queued and pending starts without dispatching more runs', async () => {
  const started = new Set<string>()
  const stopped = new Set<string>()
  const lab = createLab({ db, pollMs: 1, turns: {
    async start({ conversationId, userId }) {
      started.add(conversationId)
      if (started.size > 120) await new Promise<void>(() => {})
      else await db.chat.addMessage(userId, conversationId, 'ai', 'ok', '00:00', undefined, { durationMs: 1 })
    },
    async cancel(id) { if (id) stopped.add(id) }
  } })
  const exp = await lab.start('ann', matrix)
  await vi.waitFor(() => expect(started.size).toBe(122), { timeout: 10000 })
  await lab.cancel('ann', exp.id)
  await lab.idle()
  expect(started.size).toBe(122)
  expect(stopped).toEqual(new Set([...started].slice(120)))
  const runs = await db.chat.listLabRuns(exp.id)
  expect(runs).toHaveLength(240)
  expect(runs.filter(run => run.outcome === 'cancelled')).toHaveLength(120)
  expect(runs.filter(run => run.outcome === 'solved')).toHaveLength(120)
}, 15000)

it('counts infrastructure separately and retries once subject to remaining budget', async () => {
  const spec = { ...matrix, tasks: matrix.tasks.slice(0, 1), variants: matrix.variants.slice(0, 1), repeats: 1 }
  const budgetUsd = estimateLab(spec).costUsd
  let calls = 0
  const lab = createLab({ db, pollMs: 1, turns: {
    async start({ conversationId, userId }) {
      calls++
      if (calls === 2) await db.chat.addMessage(userId, conversationId, 'ai', 'ok', '00:00', undefined, { durationMs: 1 })
      else if (calls === 3) await db.chat.addMessage(userId, conversationId, 'ai', '', '00:00', undefined,
        { durationMs: 1, interrupted: true, costUsd: budgetUsd })
      else throw Error('runner offline')
    },
    async cancel() {}
  } })
  const run = async () => {
    const exp = await lab.start('ann', { ...spec, budgetUsd })
    await lab.idle()
    return (await labExperimentView(db, 'ann', exp.id))!
  }
  const view = await run()
  expect(view.quality).toMatchObject({ evaluated: 1, solvedRate: 1, infrastructure: 1 })
  expect(view.summary[0]).toMatchObject({ evaluated: 1, solvedRate: 1, infrastructure: 1 })
  expect(view.runs.find(r => r.outcome === 'solved')?.result.retryOf).toBe(view.runs.find(r => r.status === 'error')?.id)
  expect((await run()).runs).toHaveLength(1)
  expect((await run()).quality).toMatchObject({ infrastructure: 2, evaluated: 0, solvedRate: null })
  expect(calls).toBe(5)
})
