import { describe, expect, it, vi } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { builtinOperatorMode, STUDIO_FRESHNESS, STUDIO_FRESHNESS_REPORTS } from '@voicechat/shared'
import { setupRestHarness } from '../routes/restHarness.js'
import { sourceRevision } from '../llm/catalogSize.js'
import { confirmLabSources } from './labFreshness.js'
import { schemaDependencies, StudioFreshnessService } from './freshness.js'

const schema = (type: string) => schemaDependencies([{ name: 'lookup', inputSchema: { type } }])
const target = { itemId: 'mode', revision: '1', dependencies: schema('string') }
const passed = { result: 'passed' as const, costUsd: 1 }

describe('Studio freshness', () => {
  const h = setupRestHarness()

  async function seed(service: StudioFreshnessService) {
    await h.db.freshness.observeSchemas(target.dependencies)
    await service.confirm(target, 0)
  }

  it('marks every linked revision and deduplicates events and concurrent drains', async () => {
    const execute = vi.fn(async () => passed)
    const service = new StudioFreshnessService(h.db, { execute, dailyBudgetUsd: 2 })
    await seed(service)
    await service.confirm({ ...target, revision: '2' }, 0)
    await service.confirm({ ...target, itemId: 'other', dependencies: [] }, 0)
    await h.db.freshness.observeSchemas(schema('number'))
    await h.db.freshness.observeSchemas(schema('boolean'))
    const status = await service.status('mode')
    expect(status.versions).toHaveLength(2)
    for (const version of status.versions) expect(version).toMatchObject({
      state: 'needs_recheck', recommended: false, changed: [{ id: 'lookup' }], pending: { trigger: 'change' }
    })
    expect((await service.status('other')).state).toBe('fresh')
    await Promise.all([service.run(), service.run()])
    expect(execute).toHaveBeenCalledTimes(2)
    for (const version of (await service.status('mode')).versions)
      expect(version).toMatchObject({ state: 'fresh', recommended: true, changed: [] })
  })

  it('keeps failures out of recommendations until a successful recheck', async () => {
    const execute = vi.fn(async () => ({ ...passed, result: 'passed' as 'passed' | 'failed' })).mockResolvedValueOnce({ result: 'failed', costUsd: 1 })
    const service = new StudioFreshnessService(h.db, { execute, dailyBudgetUsd: 2 })
    await seed(service)
    await h.db.freshness.observeSchemas(schema('number'))
    await service.run()
    await service.run()
    expect(execute).toHaveBeenCalledTimes(1)
    expect(await service.status('mode')).toMatchObject({ state: 'failed', recommended: false })
    const response = await h.inj({ method: 'GET', url: STUDIO_FRESHNESS_REPORTS + '?itemId=mode&revision=1' })
    expect(response.json().reports).toContainEqual(expect.objectContaining({
      trigger: 'change', result: 'failed', costUsd: 1, checkedAt: expect.any(Number)
    }))
    await h.db.freshness.observeSchemas(schema('boolean'))
    await service.run()
    expect(await service.status('mode')).toMatchObject({ state: 'fresh', recommended: true })
  })

  it('persists daily spend and resumes budget waiters the next UTC day', async () => {
    let now = 100
    const execute = vi.fn(async () => passed)
    const options = { execute, now: () => now, dailyBudgetUsd: 1 }
    const service = new StudioFreshnessService(h.db, options)
    await seed(service)
    await h.db.freshness.observeSchemas(schema('number'))
    await service.run()
    await h.db.freshness.observeSchemas(schema('boolean'))
    await new StudioFreshnessService(h.db, options).run()
    expect(await service.status('mode')).toMatchObject({ pending: { reason: 'budget_exhausted' } })
    expect(execute).toHaveBeenCalledTimes(1)
    now += 86_400_000
    await service.run()
    expect(execute).toHaveBeenCalledTimes(2)
    expect((await service.status('mode')).pending).toBeUndefined()
  })

  it('defaults to no schedule and only schedules once per day when enabled', async () => {
    let now = 100
    const execute = vi.fn(async () => passed)
    const options = { execute, now: () => now, dailyBudgetUsd: 3 }
    const service = new StudioFreshnessService(h.db, options)
    await seed(service)
    now += 86_400_000
    await service.run()
    expect(execute).not.toHaveBeenCalled()
    const scheduled = new StudioFreshnessService(h.db, { ...options, daily: true })
    await scheduled.run()
    await scheduled.run()
    expect(execute).toHaveBeenCalledTimes(1)
    expect(await h.db.freshness.reports('mode', '1')).toContainEqual(expect.objectContaining({ trigger: 'schedule' }))
  })

  it('compares document bodies, dependent revisions and catalog entries', async () => {
    const service = new StudioFreshnessService(h.db)
    const doc = { scope: 'user' as const, ownerId: h.U, title: 'Guide', body: 'first' }
    const { id } = await h.db.kb.saveKbDocument(doc)
    const mode = { ...builtinOperatorMode(1), id: 'source', builtin: false, createdBy: h.U }
    await h.db.settings.saveSharedMode(mode, null)
    await service.confirm({ ...target, dependencies: [
      { kind: 'document', id, hash: sourceRevision(doc.body) },
      { kind: 'item', id: mode.id, hash: '1' },
      { kind: 'model', id: 'claude:opus', hash: 'previous' }
    ] }, 0)
    expect((await service.status('mode')).changed.map(dep => dep.kind)).toEqual(['model'])
    await h.db.kb.saveKbDocument({ ...doc, id, body: 'second' })
    await h.db.settings.saveSharedMode({ ...mode, version: 2 }, 1)
    expect((await service.status('mode')).changed.map(dep => dep.kind)).toEqual(['document', 'item', 'model'])
  })

  it('captures a checked mode from the lab snapshot and retains events during execution', async () => {
    const mode = { ...builtinOperatorMode(1), id: 'mode', builtin: false, createdBy: h.U }
    const tools = [{ name: 'lookup', inputSchema: { type: 'string' } }]
    vi.spyOn(h.db.chat, 'latestSnapshotBefore').mockResolvedValue({
      provider: 'claude', model: 'opus', parameters: { catalogComplete: true }, tools,
      coreVersion: '1', items: [], attachedItemIds: [], orderRevision: '1', blocks: [],
      history: { count: 0, lastMessageId: null, hash: '' }, files: [], redacted: false, truncated: false
    })
    await h.db.freshness.observeSchemas(schemaDependencies(tools))
    await confirmLabSources(h.db, h.U, 'conversation', mode, 0.3)
    const service = new StudioFreshnessService(h.db, { dailyBudgetUsd: 2, execute: async () => {
      await h.db.freshness.observeSchemas(schema('boolean'))
      return passed
    } })
    expect((await service.status('mode')).state).toBe('fresh')
    await h.db.freshness.observeSchemas(schema('number'))
    await service.run()
    expect(await service.status('mode')).toMatchObject({ state: 'needs_recheck', pending: { trigger: 'change' } })
  })

  it('restricts both endpoints to the owner or an administrator', async () => {
    await h.db.settings.saveSharedMode({ ...builtinOperatorMode(1), id: 'mode', createdBy: 'owner', builtin: false }, null)
    for (const name of ['owner', 'other']) await h.db.identity.createUser(name, '', 'developer')
    for (const path of [STUDIO_FRESHNESS, STUDIO_FRESHNESS_REPORTS]) {
      const url = path + '?itemId=mode&revision=1'
      const get = (name: string) => h.inj({ method: 'GET', url,
        headers: { authorization: 'Bearer ' + signToken({ name, role: 'developer' }, h.SECRET) } })
      expect((await get('other')).statusCode).toBe(403)
      expect((await get('owner')).statusCode).toBe(200)
      expect((await h.inj({ method: 'GET', url })).statusCode).toBe(200)
    }
    expect((await h.inj({ method: 'GET', url: STUDIO_FRESHNESS + '?itemId=mode' })).json().state).toBe('unknown')
  })
})
