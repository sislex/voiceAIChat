import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerAuth } from '@sislexa/identity/server/users/auth'
import { STUDIO_AUTONOMY_PATH as url, STUDIO_CART_PATH, type StudioOperation } from '@voicechat/shared'
import { setupRestHarness } from './restHarness.js'
import { registerStudioCart } from './studioCart.js'
import { registerDemoShop, shopPath } from '../studio/demoShop.js'
import type { CartProvider } from '../studio/cartExecution.js'

const h = setupRestHarness()
let app: ReturnType<typeof Fastify>
let commerce: NonNullable<CartProvider['commerce']>
let operationId: string
const headers = () => ({ authorization: 'Bearer ' + h.token, accept: 'application/json' })
const terms = { store: 'demo', productId: 'tea', quantity: 1, amountCents: 300 }
const post = (payload: object) => app.inject({ method: 'POST', url, headers: headers(), payload: { operationId, ...payload } })
async function policy(level: number, extra = {}, project = '') {
  const result = await app.inject({ method: 'PUT', url: url + project, headers: headers(), payload: { level, ...extra } })
  expect(result.statusCode).toBe(200)
}
async function start(steps: string[], extra = {}) {
  operationId = randomUUID()
  const response = await post({ action: 'start', goal: { ...terms, steps, trigger: steps.length > 1 ? 'chain' : 'request',
    expiresAt: Date.now() + 60000, budgetCents: 300, requestedAdd: true, ...extra } })
  expect(response.statusCode).toBe(200)
}
async function run(step: string, index = 0, action = 'step', amountCents = 300) {
  const response = await post({ action, index, step, terms: { ...terms, amountCents } })
  expect(response.statusCode).toBe(200)
  return response.json() as StudioOperation
}
beforeEach(async () => {
  app = Fastify()
  await registerAuth(app, h.db, h.SECRET)
  const studioCart = registerDemoShop(app, h.db, { host: '127.0.0.1', publicUrl: 'http://localhost:29273' })!
  commerce = studioCart.commerce!
  registerStudioCart(app, h.db, { studioCart })
})
afterEach(async () => { await app.close() })

it('18.1 intersects all levels and enforces project, scenario and operation restrictions', async () => {
  const execute = vi.spyOn(commerce, 'execute')
  for (const level of [0, 1, 2, 3, 4]) {
    await policy(level)
    for (const [step, threshold, trigger] of [['search', 0, 'request'], ['compare', 1, 'request'],
      ['add', 2, 'request'], ['add', 3, 'chain'], ['add', 4, 'schedule'], ['add', 4, 'event']] as const) {
      await start([step], { trigger })
      expect((await run(step)).completed).toEqual(level >= threshold ? [step] : [])
    }
  }
  execute.mockClear()
  const { id: projectId } = await h.db.projects.createProject(h.U, { name: 'shop' })
  await policy(4, { deny: ['add'] }, '?projectId=' + projectId)
  await start(['add'], { projectId })
  expect((await run('add')).decisions.at(-1)?.reason).toBe('forbidden')
  await policy(4, { scenarioLevel: 1 })
  await start(['add'])
  expect((await run('add')).completed).toEqual([])
  expect((await app.inject({ method: 'POST', url: STUDIO_CART_PATH, headers: headers(),
    payload: { page: 'store', selection: { productId: 'tea' }, operationId } })).statusCode).toBe(403)
  await policy(4)
  await start(['add'], { requestedAdd: false })
  expect((await run('add')).decisions.at(-1)?.reason).toBe('request_required')
  expect(execute).not.toHaveBeenCalled()
})

it('18.2 binds consent to terms, policy revision, operation and the individual step', async () => {
  await policy(3)
  await start(['order', 'pay'])
  const execute = vi.spyOn(commerce, 'execute')
  await run('order', 0, 'confirm')
  expect((await run('order', 0, 'step', 301)).decisions.at(-1)?.reason).toBe('goal_mismatch')
  expect((await run('order')).completed).toEqual([])
  await run('order', 0, 'confirm')
  await policy(3)
  expect((await run('order')).completed).toEqual([])
  expect(execute).not.toHaveBeenCalled()
  await run('order', 0, 'confirm')
  await run('order')
  expect((await run('pay', 1)).completed).toEqual(['order'])
  expect(execute).toHaveBeenCalledTimes(1)
  await run('pay', 1, 'confirm')
  expect((await run('pay', 1)).spentCents).toBe(300)
})

it('18.3 reconciles a lost response by receipt without replay, even across retries', async () => {
  const original = commerce.execute
  const execute = vi.spyOn(commerce, 'execute').mockImplementationOnce(async (...args) => {
    await original(...args)
    throw Error('card=secret')
  })
  vi.spyOn(commerce, 'verified').mockRejectedValueOnce(Error('secret'))
  await start(['add'])
  expect((await run('add')).pending).toBeTruthy()
  expect((await run('add')).decisions.at(-1)?.outcome).toBe('unknown')
  const result = await run('add')
  expect(result.completed).toEqual(['add'])
  expect(JSON.stringify(result)).not.toContain('secret')
  await run('add')
  expect(execute).toHaveBeenCalledOnce()
  const cart = await app.inject({ url: shopPath, headers: headers() })
  expect(cart.json().store.quantities.tea).toBe(1)
})

it('18.3 claims a step once and retains a stop racing with the executor', async () => {
  await policy(3)
  await start(['add', 'add'])
  const original = commerce.execute
  const execute = vi.spyOn(commerce, 'execute').mockImplementationOnce(async (...args) => {
    const retry = await run('add')
    expect(retry.pending).toBeTruthy()
    await post({ action: 'stop' })
    return original(...args)
  })
  expect(await run('add')).toMatchObject({ stopped: true, completed: ['add'] })
  expect((await run('add', 1)).completed).toEqual(['add'])
  expect(execute).toHaveBeenCalledOnce()
})

it('18.4 stops before the next call on revocation, expiry or exhausted budget', async () => {
  const execute = vi.spyOn(commerce, 'execute')
  await policy(3)
  await start(['add', 'add'])
  await run('add')
  await policy(0)
  expect((await run('add', 1)).completed).toEqual(['add'])
  await policy(3, { expiresAt: 1 })
  expect((await run('add', 1)).decisions.at(-1)?.reason).toBe('expired')
  await policy(3)
  await start(['order', 'pay', 'order'])
  await run('order', 0, 'confirm')
  await run('order')
  await run('pay', 1, 'confirm')
  await run('pay', 1)
  expect((await run('order', 2)).decisions.at(-1)?.reason).toBe('budget')
  expect(execute).toHaveBeenCalledTimes(3)
})

it('18.5 audits distinct outcomes without accepting payment credentials', async () => {
  expect((await app.inject(url)).statusCode).toBe(401)
  await policy(4)
  await start(['add', 'order'])
  await run('add')
  await run('order', 1)
  expect((await post({ action: 'stop', card: 'secret' })).statusCode).toBe(400)
  await post({ action: 'stop' })
  await run('order', 1, 'confirm')
  const history = await app.inject({ url, headers: headers() })
  expect(history.body).not.toContain('secret')
  const row: StudioOperation = history.json().operations[0]
  expect(row.operationId).toBe(operationId)
  expect(row.completed).toEqual(['add'])
  expect(row.decisions.map(d => d.outcome)).toEqual(['allowed', 'completed', 'denied', 'cancelled', 'cancelled'])
  expect(row.decisions.every(d => d.actor === h.U && d.policyVersion)).toBe(true)
})
