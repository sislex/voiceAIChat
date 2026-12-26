import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerAuth } from '@sislexa/identity/server/users/auth'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { builtinOperatorMode, EMPTY_CAPABILITIES, STUDIO_CART_PATH, type LlmRequest,
  type StudioCartDecision } from '@voicechat/shared'
import { dispatchCapabilities } from '../prompt/dispatcher.js'
import type { CartProvider } from '../studio/cartExecution.js'
import { setupRestHarness } from './restHarness.js'
import { registerStudioSearch } from './studioSearch.js'
import { registerStudioCart } from './studioCart.js'

const h = setupRestHarness()
const url = STUDIO_CART_PATH
const selection = { productId: 'tea' }
function cart() {
  let count = 2
  return {
    quantity: vi.fn(async (id: string) => id === 'tea' ? count : null),
    addOne: vi.fn(async (_id: string) => { count++ }),
    checkout: vi.fn()
  }
}
let app: ReturnType<typeof Fastify>
let store: ReturnType<typeof cart>, sandbox: ReturnType<typeof cart>
const edit = vi.fn(async () => sandbox)
const post = (body: object, token = h.token) => app.inject({ method: 'POST', url,
  headers: { authorization: 'Bearer ' + token }, payload: { operationId: randomUUID(), ...body } })

beforeEach(async () => {
  app = Fastify()
  await registerAuth(app, h.db, h.SECRET)
  store = cart()
  sandbox = cart()
  edit.mockClear()
  const results = new Map<string, Promise<StudioCartDecision | null>>()
  const studioCart: CartProvider = {
    once(scope, _plan, run) {
      const key = scope.userId + scope.operationId
      if (!results.has(key)) results.set(key, run())
      return results.get(key)!
    },
    store: async () => store, sandbox: async () => sandbox,
    project: async () => ({ hasProduct: async id => id === 'tea', editAndOpenSandbox: edit })
  }
  registerStudioCart(app, h.db, { studioCart })
})
afterEach(async () => { vi.unstubAllEnvs(); await app.close() })

const search = { query: 'add cart', tabId: 'tab-a' }
const preview = { page: 'preview', selection, search, operationId: undefined }
async function searchMode(empty = false) {
  const scenario = (id: string, tools: string[]) => ({ id, title: id, when: 'add cart',
    skills: ['check'], inputs: [], steps: ['step'], tools, models: [], done: 'done' })
  const created = await h.inj({ method: 'POST', url: '/api/shared-modes', payload: {
    name: 'Choices', assistantMode: 'workspace', instructions: 'Check the cart',
    grants: empty ? [] : [{ kind: 'user', userId: 'reader' }],
    capabilities: { ...EMPTY_CAPABILITIES,
      skills: [{ id: 'check', when: 'check', title: 'Check', text: 'Selected skill', tools: [] }],
      scenarios: empty ? [] : [scenario('live', []), scenario('first', ['preview_click']), scenario('second', ['preview_read'])] }
  } })
  expect(created.statusCode, created.body).toBe(201)
  return created.json().mode.id as string
}

it('13.12 binds a versioned stage to the current tab, project, product and account before writing', async () => {
  const { id: projectId } = await h.db.projects.createProject(h.U, { name: 'shop' })
  const { search: stage } = (await post(preview)).json()
  expect(stage.contextBytes).toBe(Buffer.byteLength(JSON.stringify(stage.components)))
  expect(stage.components).toContainEqual(expect.objectContaining({ id: 'scenario:builtin:cart', version: expect.any(String) }))
  const run = { ...preview, operationId: randomUUID(), search: { ...search, selectionId: stage.selectionId } }
  for (const change of [{ projectId }, { search: { ...run.search, tabId: 'tab-b' } }, { page: 'store' }]) {
    const response = await post({ ...run, ...change })
    expect(response.statusCode).toBe(409)
    expect(response.json().error).toBe('stale_selection')
  }
  await h.db.identity.createUser('reader', 'password', 'developer')
  expect((await post(run, signToken({ name: 'reader', role: 'developer' }, h.SECRET))).statusCode).toBe(409)
  expect((await post({ ...run, selection: { productId: 'unknown' } })).json().missing).toBe('product')
  expect(sandbox.addOne).not.toHaveBeenCalled()
  expect(store.addOne).not.toHaveBeenCalled()
  expect((await post(run)).json().status).toBe('verified')
  expect(sandbox.addOne).toHaveBeenCalledOnce()
})

it('13.14 separates missing evidence, access denial and a deduplicated applicable gap', async () => {
  const mode = await searchMode(true)
  const request = { ...preview, mode }
  const write = vi.spyOn(h.db.settings, 'compareStudioConfig')
  expect((await post({ ...request, selection: undefined })).json().missing).toBe('product')
  expect((await post({ ...request, goal: { target: 'edit' }, projectId: 'private' })).statusCode).toBe(403)
  expect((await post({ ...preview, mode: 'chat' })).statusCode).toBe(403)
  expect(write).not.toHaveBeenCalled()
  const gap = (await post(request)).json()
  expect(gap.status).toBe('catalog_gap')
  expect((await post(request)).json().gapId).toBe(gap.gapId)
  expect(await h.db.settings.getAppConfig('studio.cart.gap.' + gap.gapId)).toBeTruthy()
  expect(sandbox.addOne).not.toHaveBeenCalled()
  write.mockRestore()
})

it('serves a catalog gap only to its creator through the cart registration', async () => {
  const mode = await searchMode(true)
  const { gapId } = (await post({ ...preview, mode })).json()
  const lookup = (token: string) => app.inject({ method: 'GET', url: url + '/gaps/' + gapId,
    headers: { authorization: 'Bearer ' + token } })
  const response = await lookup(h.token)
  expect(response.statusCode).toBe(200)
  expect(response.headers['cache-control']).toBe('private, no-store')
  expect(response.json()).toMatchObject({ gapId })
  await h.db.identity.createUser('reader', 'password', 'developer')
  const other = await lookup(signToken({ name: 'reader', role: 'developer' }, h.SECRET))
  expect(other.statusCode).toBe(404)
  expect(other.json()).toEqual({ error: 'gap_not_found' })
})

it('13.15 validates paired labels, isolates corrections, loads dependencies and rolls back', async () => {
  await h.db.identity.createUser('reader', 'password', 'developer')
  const mode = await searchMode()
  const request = { ...preview, mode }
  const feedback = (value: object) => post({ ...request, search: { ...search, feedback: value } })
  expect((await feedback({ version: 0, labels: { store: 'first', preview: 'second' } })).statusCode).toBe(422)
  const labels = { store: 'live', preview: 'second' }
  const updated = (await feedback({ version: 0, labels })).json().search
  expect(updated.comparison).toMatchObject([
    { environment: 'store', before: 'live', after: 'live' },
    { environment: 'preview', before: 'first', after: 'second' }
  ])
  expect(updated.components.map((c: { text: string }) => c.text)).toContain('Selected skill')
  expect(JSON.stringify(updated.components)).not.toContain('scenario:mode:' + encodeURIComponent(mode) + ':first')
  expect((await feedback({ version: 0, labels })).statusCode).toBe(409)
  expect((await post(request)).json().search.correction).toBe('second')
  const { id: projectId } = await h.db.projects.createProject(h.U, { name: 'other' })
  expect((await post({ ...request, projectId })).json().search.version).toBe(0)
  const reader = signToken({ name: 'reader', role: 'developer' }, h.SECRET)
  expect((await post(request, reader)).json().search.version).toBe(0)
  expect((await feedback({ version: 1, rollback: true })).json().search).toMatchObject({ version: 2, correction: null })
})

it('adds exactly one selected product, including on retry, and never checks out', async () => {
  const request = { page: 'store', selection, operationId: randomUUID() }
  for (const response of await Promise.all([post(request), post(request)])) {
    expect(response.json()).toMatchObject({ status: 'verified', target: 'store', productId: 'tea', before: 2, after: 3 })
  }
  expect(store.addOne.mock.calls).toEqual([['tea']])
  expect(store.checkout).not.toHaveBeenCalled()
  expect(sandbox.addOne).not.toHaveBeenCalled()
})

it('22.4 pins cart planning to the restored revision and never replays an operation', async () => {
  const mode = { ...builtinOperatorMode(100), version: 1, builtin: false, id: 'release',
    assistantMode: 'workspace' as const, createdBy: h.U, grants: [], disabled: [] }
  await h.db.settings.saveSharedMode(mode, null)
  await h.db.settings.saveSharedMode({ ...mode, version: 2, disabled: ['instructions'] }, 1)
  const release = (path: string, payload: object) => app.inject({ method: 'POST',
    url: '/api/studio/releases/release' + path, headers: { authorization: 'Bearer ' + h.token }, payload })
  expect((await release('', { version: 2, previousVersion: 1, audience: [h.U], control: ['control'],
    internalCount: 1, pilotCount: 1, minSample: 1, disable: 'rollback',
    limits: { durationMs: 1, costUsd: 1, errorRate: 0 } })).statusCode).toBe(201)
  const request = { mode: mode.id, page: 'store', selection, operationId: randomUUID() }
  const first = (await post(request)).json()
  expect(first.releaseVersion).toBe(2)
  expect(first.stages[0].itemIds).not.toContain('contextBlock:instructions')
  expect((await release('/actions', { action: 'rollback' })).json().status).toBe('restored')
  expect((await post(request)).statusCode).toBe(409)
  expect(store.addOne).toHaveBeenCalledTimes(1)
  const next = (await post({ ...request, operationId: randomUUID() })).json()
  expect(next.releaseVersion).toBe(1)
  expect(next.stages[0].itemIds).toContain('contextBlock:instructions')
  expect(store.addOne).toHaveBeenCalledTimes(2)
  expect(store.checkout).not.toHaveBeenCalled()
})

it('uses only the sandbox for preview and reports an incorrect delta without retry', async () => {
  sandbox.addOne.mockResolvedValue(undefined)
  const result = await post({ page: 'make', task: { target: 'preview' }, dialogue: selection })
  expect(result.json()).toMatchObject({ status: 'verificationFailed', target: 'preview', before: 2, after: 2 })
  expect(sandbox.addOne).toHaveBeenCalledOnce()
  expect(store.quantity).not.toHaveBeenCalled()
  expect(edit).not.toHaveBeenCalled()
})

it('does not retry a write when the final quantity is unavailable', async () => {
  store.quantity.mockResolvedValueOnce(2).mockResolvedValueOnce(null)
  const result = await post({ goal: { target: 'store' }, selection })
  expect(result.json()).toMatchObject({ status: 'verificationFailed', before: 2, after: null })
  expect(store.addOne).toHaveBeenCalledOnce()
})

it('requires explicit development intent and checks the edited project in preview', async () => {
  const { id: projectId } = await h.db.projects.createProject(h.U, { name: 'shop' })
  const request = { projectId, selection, goal: { target: 'edit' }, page: 'make' }
  expect((await post({ ...request, selection: { productId: 'unknown' } })).json().missing).toBe('product')
  const result = await post(request)
  expect(result.json()).toMatchObject({ status: 'verified', projectId, before: 2, after: 3 })
  expect(edit).toHaveBeenCalledOnce()
  expect(sandbox.addOne).toHaveBeenCalledWith('tea')
  expect(store.quantity).not.toHaveBeenCalled()
  await h.db.identity.createUser('outsider', 'password', 'developer')
  const other = signToken({ name: 'outsider', role: 'developer' }, h.SECRET)
  expect((await post(request, other)).json()).toEqual({ error: 'cart_project_unavailable' })
  expect(edit).toHaveBeenCalledOnce()
})

it('asks before any mutation on conflicting, missing or unknown evidence', async () => {
  for (const request of [
    { mode: 'make', page: 'make', selection }, { task: { target: 'edit' }, selection },
    { goal: { target: 'preview' }, dialogue: { target: 'store' }, selection },
    { page: 'store', task: { productId: 'coffee' }, selection },
    { goal: { target: 'edit' }, selection }, { page: 'store' },
    { page: 'store', selection: { productId: 'unknown' } }
  ]) expect((await post(request)).json()).toMatchObject({ status: 'clarify', stages: [] })
  expect(store.addOne).not.toHaveBeenCalled()
  expect(sandbox.addOne).not.toHaveBeenCalled()
  expect(edit).not.toHaveBeenCalled()
})

it('selects accessible scenarios and skills per stage and excludes code changes from preview', async () => {
  const scenario = (id: string, when: string, tool: string) => ({ id, title: id, when,
    skills: ['check'], inputs: [], steps: ['step'], tools: [tool], models: [], done: 'done' })
  await h.db.settings.saveSharedMode({ ...builtinOperatorMode(100), builtin: false, id: 'shop',
    assistantMode: 'workspace', createdBy: h.U, grants: [], disabled: [], capabilities: { ...EMPTY_CAPABILITIES,
      skills: [{ id: 'check', when: 'check', title: 'Check', text: 'Check', tools: [] }],
      scenarios: [scenario('edit', 'add cart preview', 'edit'), scenario('add', 'add', 'preview_click'),
        scenario('verify', 'verify', 'preview_read')] } }, null)
  const result = await post({ mode: 'shop', dialogue: { target: 'preview' }, selection })
  expect(result.json().stages[1].itemIds).toEqual(expect.arrayContaining([
    'contextBlock:history', 'scenario:mode:shop:add', 'skill:mode:shop:check'
  ]))
  expect(result.json().stages[2].itemIds).toContain('scenario:mode:shop:verify')
  expect(result.body).not.toContain('scenario:mode:shop:edit')
  expect((await post({ mode: 'missing' })).json()).toEqual({ error: 'cart_mode_unavailable' })
})

it('defaults to planning without a provider and leaves ordinary model requests byte-identical', async () => {
  const seen: string[] = []
  const dispatch = () => dispatchCapabilities({ send(req: LlmRequest, handlers) {
    seen.push(JSON.stringify(req))
    handlers.onDone('{}')
    return { cancel() {} }
  } }, 'haiku', EMPTY_CAPABILITIES, 'Добавь товар в корзину', h.U, () => true)
  await dispatch()
  const payload = { selection, page: 'store' }
  expect((await h.inj({ method: 'POST', url, payload })).json().status).toBe('planned')
  expect((await h.inj({ method: 'POST', url, payload: { ...payload, operationId: randomUUID() } })).statusCode).toBe(503)
  await dispatch()
  expect(seen).toHaveLength(2)
  expect(seen[1]).toBe(seen[0])
})

const first = { firstTask: true, selection }
const inspect = (body: object = {}, token = h.token) =>
  post({ ...first, operationId: undefined, ...body }, token)

it('13.7 counts only matching verified experience without replaying the operation', async () => {
  vi.stubEnv('VC_USER_MEMORY', '1')
  registerStudioSearch(app, h.db, {})
  const search = async (environment: string, token = h.token) => {
    const response = await app.inject({ method: 'POST', url: '/api/studio/search',
      headers: { authorization: 'Bearer ' + token },
      payload: { q: 'cart', environment, productId: 'coffee', type: 'scenario' } })
    expect(response.statusCode).toBe(200)
    expect(response.body).not.toContain('"tea"')
    return response.json().items[0].stats.verified
  }
  expect((await post({ ...first, page: 'store' })).json().status).toBe('verified')
  expect(await search('store')).toBe(1)
  expect(await search('preview')).toBe(0)
  await h.db.identity.createUser('buyer', 'password', 'developer')
  expect(await search('store', signToken({ name: 'buyer', role: 'developer' }, h.SECRET))).toBe(0)
  await h.db.settings.patchMemorySettings(h.U, { useMemory: false })
  expect(await search('store')).toBe(0)
  expect(store.addOne).toHaveBeenCalledOnce()
  expect(sandbox.addOne).not.toHaveBeenCalled()
})

it('23.1 provides a generic method even without tools or memory and checks project access', async () => {
  vi.stubEnv('VC_USER_MEMORY', '0')
  const response = await h.inj({ method: 'POST', url, payload: { firstTask: true } })
  expect(response.json()).toMatchObject({ status: 'clarify', missing: 'target',
    guidance: { execution: 'manual', method: expect.arrayContaining([expect.stringContaining('one unit')]) } })
  expect(response.body).not.toMatch(/https?:|preference|offer|quality/)
  expect((await inspect({ page: 'preview', projectId: 'private' })).statusCode).toBe(403)
  expect((await inspect({ page: 'store' })).json().guidance.execution).toBe('provider')
})

it('23.2 asks one target question before writing and accepts an explicit store', async () => {
  const request = { ...first, operationId: randomUUID() }
  const answer = (await post(request)).json()
  expect(answer).toMatchObject({ status: 'clarify', missing: 'target', stages: [] })
  expect(answer.question.match(/\?/g)).toHaveLength(1)
  expect(store.addOne).not.toHaveBeenCalled()
  expect(sandbox.addOne).not.toHaveBeenCalled()
  expect(edit).not.toHaveBeenCalled()
  const done = (await post({ ...request, page: 'store' })).json()
  expect(done.status).toBe('verified')
  expect(done.question).toBeUndefined()
  expect(store.addOne).toHaveBeenCalledOnce()
})

it('23.3 requires an owner decision on a verified result and respects retention and recording', async () => {
  vi.stubEnv('VC_USER_MEMORY', '1')
  await h.db.settings.patchMemorySettings(h.U, { categoryRetentionMs: { 'studio.cart.target': 60000 } })
  const request = { ...first, page: 'preview', operationId: randomUUID() }
  expect((await post({ ...request, remember: true })).statusCode).toBe(409)
  const { offer } = (await post(request)).json().guidance
  expect(offer.expiresAt).toBeLessThanOrEqual(Date.now() + 60000)
  expect((await inspect()).json().guidance.preference).toBeUndefined()
  expect((await post({ ...request, remember: false })).statusCode).toBe(200)
  expect((await post({ ...request, remember: true })).statusCode).toBe(409)
  expect((await inspect()).json().guidance.preference).toBeUndefined()
  request.operationId = randomUUID()
  await post(request)
  await h.db.settings.patchMemorySettings(h.U, { recordMemory: false })
  expect((await post({ ...request, remember: true })).statusCode).toBe(409)
  expect(await h.db.memory.list(h.U)).toEqual([])
  expect(sandbox.addOne).toHaveBeenCalledTimes(2)
})

it('23.4 compares matching outcomes once, isolates two newcomers and works with memory paused', async () => {
  vi.stubEnv('VC_USER_MEMORY', '1')
  const request = { ...first, page: 'store', operationId: randomUUID() }
  await post({ ...first, operationId: request.operationId })
  await post(request)
  expect((await post({ ...request, remember: true })).json().guidance.preference.target).toBe('store')
  expect((await inspect()).json()).toMatchObject({ missing: 'target', guidance: { preference: { target: 'store' } } })
  store.addOne.mockResolvedValue(undefined)
  const next = { ...request, operationId: randomUUID() }
  await post(next)
  const { quality } = (await post(next)).json().guidance
  expect(quality.before).toEqual({ count: 1, successRate: 1, avgClarifications: 1,
    avgDurationMs: expect.any(Number), avgModelCostUsd: 0 })
  expect(quality.after).toMatchObject({ count: 1, successRate: 0, avgClarifications: 0 })
  expect((await inspect({ page: 'preview' })).json().guidance.quality.before.count).toBe(0)
  for (const name of ['new-one', 'new-two']) {
    await h.db.identity.createUser(name, 'password', 'developer')
    const token = signToken({ name, role: 'developer' }, h.SECRET)
    const other = (await inspect({ page: 'store' }, token)).json().guidance
    expect(other.preference).toBeUndefined()
    expect(other.quality.before.count + other.quality.after.count).toBe(0)
    expect((await post({ ...request, remember: true }, token)).statusCode).toBe(409)
  }
  await h.db.settings.patchMemorySettings(h.U, { useMemory: false })
  const paused = (await inspect()).json().guidance
  expect(paused.method).toHaveLength(3)
  expect(paused.preference).toBeUndefined()
})
