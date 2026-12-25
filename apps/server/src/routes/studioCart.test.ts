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
afterEach(async () => { await app.close() })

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
