import { expect, it } from 'vitest'
import Fastify from 'fastify'
import { accountContext } from '@sislexa/identity/server/users/productPolicy'
import { VoiceChatDb } from '../db/database.js'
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
