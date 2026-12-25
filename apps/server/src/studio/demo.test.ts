import { expect, it } from 'vitest'
import Fastify from 'fastify'
import { registerLabMcp } from '../lab/effects.js'
import { createTurnManager } from '../turns.js'
import { accountContext } from '@sislexa/identity/server/users/productPolicy'
import { VoiceChatDb } from '../db/database.js'
import { modelAttemptMetrics } from '../lab/stageReplay.js'
import { createLab } from '../lab/runner.js'
import { registerLabRoutes } from '../routes/lab.js'
import { registerTurnDiagnosis } from '../routes/turnDiagnosis.js'
import { registerStudioItems } from '../routes/studioItems.js'
import { studioDispatch } from './routing.js'
import { seedStudioDemo, trustUrl } from './demo.js'

it('crosses verified by consent and queues one dependency change across restarts', async () => {
  const identity = new VoiceChatDb(':memory:')
  const db = new VoiceChatDb(':memory:', { ports: { identity: () => identity.identity } })
  const app = Fastify()
  try {
    await db.identity.ensureAdmin('test')
    const demo = await seedStudioDemo(db, false)
    expect(demo.community).toMatchObject({ level: 'project', confirmedUsers: 4, applications: 4 })
    expect(demo.freshness.state).toBe('fresh')
    const cart = await db.settings.getSharedMode('shared:demo-cart')
    expect(cart?.capabilities?.dispatcher.fastRouting).toBe(true)
    const route = (text: string) => studioDispatch(db, 'admin', { id: cart!.id, name: cart!.name }, cart!.capabilities!, text)
    expect((await route('Add to preview cart')).routing).toMatchObject({ next: 'clarify', missingInputs: ['product'] })
    expect((await route('Add to preview cart product=book')).routing).toMatchObject({
      next: 'scenario', scenario: { id: 'demo-add' }, missingInputs: []
    })
    const access = await db.identity.getAccountAccess('admin', demo.tenant)
    app.addHook('onRequest', async req => {
      req.user = { name: 'admin', role: 'admin', account: accountContext(access!) }
    })
    registerStudioItems(app, db)
    registerTurnDiagnosis(app, db)
    registerLabRoutes(app, db, createLab({ db, turns: {
      async start() { throw Error('Unexpected turn') }, async cancel() {}
    } }))
    const view = await app.inject('/api/studio/experiments/' + demo.baselineId)
    expect(view.json().diagnoses).toMatchObject([{ source: { stageId: 'model' }, dependents: ['read'] }])
    const { conversationId, turnId } = demo.diagnosis
    const response = await app.inject('/api/conversations/' + conversationId + '/turns/' + turnId + '/diagnosis')
    expect(response.json()).toMatchObject([{ stageId: 'read', code: 'permission_denied', recommendation: expect.any(String) }])
    const accepted = await app.inject({ method: 'PUT', url: trustUrl, payload: { version: '1', enabled: true } })
    expect(accepted.json().community).toMatchObject({ level: 'verified', confirmedUsers: 5 })
    const changed = await seedStudioDemo(db, true)
    expect(changed.community).toMatchObject({ level: 'experimental', reasons: ['dependency_changed'] })
    expect(changed.freshness).toMatchObject({ state: 'needs_recheck', pending: { trigger: 'change' },
      changed: [{ id: 'shared:demo-source', hash: '1', currentHash: '2' }] })
    expect(await seedStudioDemo(db, true)).toEqual(changed)
    expect(await db.chat.listLabExperiments('admin')).toHaveLength(1)
    expect(await db.freshness.reports('shared:demo-review', '1')).toHaveLength(1)
  } finally { await app.close(); await db.close(); await identity.close() }
}, 20000)

it('excludes a provider outage from the demo stage ranking over HTTP', async () => {
  const identity = new VoiceChatDb(':memory:')
  const db = new VoiceChatDb(':memory:', { ports: { identity: () => identity.identity } })
  const app = Fastify()
  try {
    await db.identity.ensureAdmin('test')
    const { tenant } = await seedStudioDemo(db, false)
    const access = await db.identity.getAccountAccess('admin', tenant)
    app.addHook('onRequest', async req => {
      req.user = { name: 'admin', role: 'admin', account: accountContext(access!) }
    })
    const turns = createTurnManager({ db,
      onTurnError: (_, id, message) => lab.turnFailed(id, message),
      claude: { send(_, handlers) {
        queueMicrotask(() => handlers.onError('Provider unavailable'))
        return { cancel() {} }
      } }
    })
    const lab = createLab({ db, turns, pollMs: 5 })
    registerLabRoutes(app, db, lab, () => ({ sid: 'test', userId: 'admin', tenantId: tenant }))
    const origin = await app.listen({ host: '127.0.0.1', port: 0 })
    const conversations = await db.chat.listConversations('admin', { tenantId: tenant })
    const parallel = conversations.find(c => c.title === '[Demo] Parallel checks')!
    const { stages } = (await db.chat.turnStages('admin', parallel.id))!
    expect(stages.map(s => [s.stageId, s.attempt])).toEqual([['total-a', 1], ['total-b', 1], ['total-b', 2]])
    expect(stages[0]!.startedAt).toBe(stages[1]!.startedAt)
    expect(modelAttemptMetrics(stages, [])).toMatchObject({
      firstAttempt: { calls: 2, durationMs: 100 }, repeats: { calls: 1, durationMs: 30 },
      total: { calls: 3, durationMs: 130 }
    })
    const { id } = conversations.find(c => c.title === '[Demo] Review')!
    const { turnId } = (await db.chat.turnStages('admin', id))!
    const url = origin + '/api/conversations/' + id + '/turns/' + turnId + '/stages/model/'
    const response = await fetch(url + 'replay', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'haiku' }) })
    expect(response.status, await response.text()).toBe(201)
    await lab.idle()
    await turns.idle()
    const comparison = await fetch(url + 'comparison')
    expect(await comparison.json()).toMatchObject({
      original: { passed: true }, ranking: [],
      replays: Array(2).fill({ status: 'error', outcome: 'unavailable', regression: false, rank: null }),
      metrics: { firstAttempt: { calls: 1, durationMs: 20 }, repeats: { calls: 2 }, total: { calls: 3 } }
    })
  } finally { await app.close(); await db.close(); await identity.close() }
}, 20000)

it('runs the seeded stage, its isolated read and the full task with Haiku', async () => {
  const identity = new VoiceChatDb(':memory:')
  const db = new VoiceChatDb(':memory:', { ports: { identity: () => identity.identity } })
  const app = Fastify()
  try {
    await db.identity.ensureAdmin('test')
    const demo = await seedStudioDemo(db, false)
    const access = await db.identity.getAccountAccess('admin', demo.tenant)
    app.addHook('onRequest', async req => {
      req.user = { name: 'admin', role: 'admin', account: accountContext(access!) }
    })
    registerLabMcp(app)
    // Another item has been quarantined during knowledge acceptance.
    await db.settings.setAppConfig('studio.safety.v1', JSON.stringify({
      failures: {}, incidents: [{ modeId: 'unrelated', version: '1' }]
    }))
    const grants: string[] = []
    const turns = createTurnManager({ db, chatModelApi: true, chatTextOnly: false, modelApiTools: () => true,
      chatModels: [{ provider: 'claude', model: 'sonnet' }, { provider: 'claude', model: 'haiku' }],
      mcpBaseUrl: 'http://localhost/mcp/remote-bash',
      onTurnError: (_, id, message) => lab.turnFailed(id, message),
      claude: { send(request, handlers) {
        void (async () => {
          expect(request.model).toBe('claude-haiku-5-5')
          if (request.textOnly) {
            expect(request.remote).toBeUndefined()
            expect(request.executionDisabled).toBe(true)
            expect(request.prompt).toContain('single word Read')
            return handlers.onDone('Read')
          }
          expect(request).toMatchObject({ toolOnly: true, executionDisabled: true, permissionMode: 'default' })
          expect(request.prompt).toContain('demo.txt')
          const url = request.remote!.mcpUrl
          grants.push(url)
          const rpc = async (method: string, params = {}) => (await app.inject({ method: 'POST', url,
            payload: { jsonrpc: '2.0', id: 1, method, params } })).json().result
          expect((await rpc('initialize')).capabilities).toEqual({ tools: {} })
          expect((await rpc('tools/list')).tools.map((t: { name: string }) => t.name)).toEqual(['read'])
          expect((await rpc('tools/call', { name: 'read', arguments: { path: '../other' } })).isError).toBe(true)
          const args = { path: 'demo.txt' }
          handlers.onActivity?.({ kind: 'tool_use', tool: 'mcp__remote__read', toolUseId: 'r',
            raw: JSON.stringify(args), summary: 'read' })
          const result = await rpc('tools/call', { name: 'read', arguments: args })
          const detail = result.content[0].text
          handlers.onActivity?.({ kind: 'tool_result', toolUseId: 'r', raw: JSON.stringify(result), summary: '', detail })
          return handlers.onDone(detail)
        })().catch(error => handlers.onError(String(error)))
        return { cancel() {} }
      } }
    })
    const lab = createLab({ db, turns, pollMs: 5 })
    registerLabRoutes(app, db, lab, () => ({ sid: 'test', userId: 'admin', tenantId: demo.tenant }))
    const url = '/api/studio/experiments/' + demo.baselineId
    const view = async () => (await app.inject(url)).json()
    const { runId, source } = (await view()).diagnoses[0]
    const trial = async (input: object) => {
      const response = await app.inject({ method: 'POST', url: url + '/trials',
        payload: { confirmedBudgetUsd: 1, ...input } })
      expect(response.statusCode, response.body).toBe(201)
      await lab.idle()
      await turns.idle()
      const current = (await view()).trials.at(-1)
      expect(current.meetsQuality, JSON.stringify(current)).toBe(true)
      expect(current.runs[0].result.model).toBe('claude-haiku-5-5')
      expect((await db.chat.getConversation('admin', current.runs[0].conversationId))?.tenantId).toBe(demo.tenant)
      return current
    }
    const variant = { id: 'cheap', model: 'haiku', provider: 'claude', assistantMode: 'chat' }
    await trial({ phase: 'manual', variant })
    const stage = await trial({ phase: 'stage', runId, source, variant })
    const dependent = await trial({ phase: 'dependents', previousId: stage.experimentId })
    expect(dependent.dependencies).toEqual([{ stageId: 'read', status: 'completed' }])
    const full = await trial({ phase: 'full', previousId: dependent.experimentId })
    expect(full.runs[0].result.answer).toBe('Read sample 742')
    expect(new Set(grants).size).toBe(3)
    expect((await view()).remainingAttempts).toBe(0)
    for (const grant of grants) expect((await app.inject({ method: 'POST', url: grant })).statusCode).toBe(403)
  } finally { await app.close(); await db.close(); await identity.close() }
}, 20000)
