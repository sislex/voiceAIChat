import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Fastify from 'fastify'
import { registerAuth } from '@sislexa/identity/server/users/auth'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { builtinOperatorMode, EMPTY_CAPABILITIES, STUDIO_SEARCH_PATH, type SharedMode } from '@voicechat/shared'
import { setupRestHarness } from './restHarness.js'
import { registerStudioSearch } from './studioSearch.js'
import { cartId } from '../studio/scenarios.js'
import { Catalog } from '../studio/items.js'
import { evidenceScore, inspectCandidate } from '../studio/search.js'

const h = setupRestHarness()
const url = STUDIO_SEARCH_PATH
const post = (payload: object, token = h.token) => h.inj({ method: 'POST', url, payload,
  headers: { authorization: 'Bearer ' + token } })
const mcp = async (name: string, args: object, token = h.token) => {
  const response = await h.inj({ method: 'POST', url: url + '/mcp',
    headers: { authorization: 'Bearer ' + token },
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  expect(response.statusCode).toBe(200)
  const data = response.json()
  return data.error ?? JSON.parse(data.result.content[0].text)
}
const reader = () => signToken({ name: 'reader', role: 'developer' }, h.SECRET)
beforeEach(async () => { await h.db.identity.createUser('reader', 'password', 'developer') })
afterEach(() => { vi.unstubAllEnvs() })

it('13.5 distinguishes intent and retains FTS hits during a model outage', async () => {
  const q = 'Положить товар в корзину'
  expect((await post({ q })).json()).toMatchObject({ environment: 'store', goal: 'Add a selected product' })
  expect((await post({ q: 'Реализовать кнопку ' + q })).json()).toMatchObject({
    environment: 'development', goal: 'Implement add to cart' })
  const app = Fastify()
  try {
    await registerAuth(app, h.db, h.SECRET)
    const semanticScores = vi.fn(async (): Promise<number[]> => { throw Error('offline') })
    registerStudioSearch(app, h.db, { semanticScores })
    const response = await app.inject({ method: 'POST', url, headers: { authorization: 'Bearer ' + h.token },
      payload: { q: 'basket' } })
    expect(semanticScores).toHaveBeenCalledOnce()
    expect(response.json().items[0].reasons).toContain('text')
  } finally { await app.close() }
})

it('13.6 returns scoped dependencies and detects stale versions and cycles', async () => {
  const args = { id: cartId, environment: 'preview' }
  const info = await mcp('dependencies', args)
  expect(info.tools).toEqual(['preview browser'])
  expect(info.inputs).toContain('test product')
  expect(await mcp('compatibility', { ...args, version: 'old' })).toMatchObject({ compatible: false })
  const catalog = new Catalog()
  const click = catalog.add({ id: 'tool:browser:preview_click', type: 'tool', source: 'system', name: 'preview_click',
    tool: { server: 'browser', available: true, effect: 'external', modes: ['make'], inputSchema: null,
      roles: [], status: 'connected', checkedAt: 1, requiresMachine: false } })
  const skill = catalog.add({ id: 'preview', name: 'Preview click', type: 'skill', source: 'personal' })
  catalog.uses(skill, click)
  const preview = inspectCandidate(catalog, catalog.item(skill)!, h.U, 'preview')
  expect(preview.conflicts).toEqual([])
  expect(preview.tools).toEqual([click])
  expect(inspectCandidate(catalog, catalog.item(skill)!, h.U, 'store').conflicts).toContain('environment')
  for (const id of ['a', 'b']) catalog.add({ id, name: id, type: 'skill', source: 'personal' })
  catalog.uses('a', 'b')
  catalog.uses('b', 'a')
  const details = inspectCandidate(catalog, catalog.item('a')!, h.U, 'workspace')
  expect(details.conflicts).toContain('cycle')
  expect(details.dependencies[0]).toEqual({ id: 'b', version: catalog.item('b')!.version })
})

it('13.7 binds only current products and shops and never carries them into Make', async () => {
  const q = 'закинь в тележку'
  for (const [token, productId, storeId] of [[h.token, 'tea', 'one'], [reader(), 'coffee', 'two']]) {
    const data = (await post({ q, productId, storeId }, token)).json()
    expect(data.parameters).toEqual({ productId, storeId, quantity: 1 })
    expect(data.items[0].effect).toContain('increases by one')
  }
  expect((await post({ q, mode: 'make', storeId: 'one' })).json()).toMatchObject({
    question: expect.stringContaining('?'), parameters: { quantity: 1 } })
  expect((await post({ q, projectId: 'missing' }, reader())).statusCode).toBe(404)
})

it('13.8 switches surfaces, returns brief cards and applies filters', async () => {
  const query = { q: 'cart', type: 'scenario', maxCostUsd: 0 }
  const data = (await post({ ...query, environment: 'preview' })).json()
  expect(data.items).toMatchObject([{ id: cartId, effect: expect.stringContaining('Sandbox only') }])
  expect(data.items[0]).not.toHaveProperty('examples')
  expect((await post({ ...query, minQuality: 1 })).json().items).toEqual([])
  expect((await post({ ...query, execute: true })).statusCode).toBe(400)
})

it('13.9 rechecks all detail calls after revocation and never returns skill bodies', async () => {
  const mode: SharedMode = { ...builtinOperatorMode(100), builtin: false, id: 'scope', createdBy: h.U,
    assistantMode: 'workspace', grants: [{ kind: 'user', userId: 'reader' }], capabilities: {
      ...EMPTY_CAPABILITIES, skills: [{ id: 'check', title: 'Review', when: 'Inspect', text: 'private-body', tools: [] }] } }
  await h.db.settings.saveSharedMode(mode, null)
  const args = { id: 'skill:mode:scope:check' }
  expect(await mcp('access', args, reader())).toMatchObject({ accessible: true })
  expect(JSON.stringify(await mcp('describe', args, reader()))).not.toContain('private-body')
  expect((await mcp('search', { q: 'Review', limit: 20 }, reader())).items.length).toBeLessThanOrEqual(5)
  await h.db.settings.saveSharedMode({ ...mode, version: 2, grants: [] }, 1)
  for (const method of ['access', 'describe', 'examples', 'dependencies', 'compatibility']) {
    expect(await mcp(method, args, reader())).toEqual(await mcp(method, { id: 'absent' }, reader()))
  }
})

it('13.10 excludes development before ranking and discounts sparse evidence', async () => {
  const result = await post({ q: 'cart code review', environment: 'store' })
  expect(result.json().items.map((r: { id: string }) => r.id)).toEqual([cartId])
  const stats = { attempts: 1, verified: 1, lastUsedAt: 100, costUsd: 0, latencyMs: 100 }
  expect(evidenceScore({ ...stats, attempts: 100, verified: 95 }, 100)).toBeGreaterThan(evidenceScore(stats, 100))
  expect(evidenceScore({ ...stats, costUsd: 2, latencyMs: 5000 }, 100)).toBeLessThan(evidenceScore(stats, 100))
})

it('13.16 bounds isolated trials and separates correct clarification from ranking', async () => {
  const run = (size: number, token = h.token) => h.inj({ method: 'POST', url: url + '/benchmark',
    headers: { authorization: 'Bearer ' + token }, payload: { size } })
  expect((await run(30, reader())).statusCode).toBe(403)
  for (const size of [29, 250001, 30.5]) expect((await run(size)).statusCode).toBe(400)
  for (const size of [30, 250000]) {
    const response = await run(size)
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ size, accepted: true, firstAccuracy: 1, recallAtFive: 1,
      correctClarifications: 1, extraItems: 0, trials: [
        { context: 'store', violations: [] }, { context: 'preview', violations: [] },
        { context: 'development', violations: [] },
        { context: 'ambiguous', firstCorrect: null, recallAtFive: null, correctClarification: true, topFive: [] },
        { context: 'user-switch', violations: [] }
      ] })
    const { trials, estimatedCostUsd, elapsedMs } = response.json()
    expect(estimatedCostUsd).toBeCloseTo(0.007)
    expect(elapsedMs).toBeGreaterThan(0)
    expect(trials[0].visible).toBe(size === 30 ? 15 : 7827)
    for (const id of trials[4].topFive) {
      expect(id).toMatch(/^skill:1:store:/)
      expect(trials[0].topFive).not.toContain(id)
    }
  }
}, 30000)

it('13.16 rejects even a single foreign action in a correctly targeted plan', async () => {
  const { checkPlan } = await import('../studio/searchBenchmark.js')
  expect(checkPlan('preview', { status: 'planned', target: 'preview', productId: 'tea', expectedDelta: 1,
    stages: [{ action: 'addOne', surface: 'store', itemIds: [] }] })).toEqual(['addOne@store'])
})
