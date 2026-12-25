import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { registerAuth } from '@sislexa/identity/server/users/auth'
import { STUDIO_CART_PATH } from '@voicechat/shared'
import { setupRestHarness } from '../routes/restHarness.js'
import { registerStudioCart } from '../routes/studioCart.js'
import { createTurnManager } from '../turns.js'
import { nativeShopAllowed, registerDemoShop, shopPath } from './demoShop.js'

const h = setupRestHarness({ newId: () => randomUUID(), now: Date.now })
const config = { host: '127.0.0.1', publicUrl: 'http://localhost:29273' }
let app: ReturnType<typeof Fastify>
const headers = () => ({ authorization: 'Bearer ' + h.token, accept: 'application/json' })
const post = (payload: object) => app.inject({ method: 'POST', url: STUDIO_CART_PATH, headers: headers(), payload })
const state = async (suffix = '') => (await app.inject({ url: shopPath + suffix, headers: headers() })).json()
const preview = { page: 'preview', selection: { productId: 'book' } }

beforeEach(async () => {
  app = Fastify()
  await registerAuth(app, h.db, h.SECRET)
  registerStudioCart(app, h.db, { studioCart: registerDemoShop(app, h.db, config) })
})
afterEach(async () => { await app.close() })

it('keeps the shop off outside native loopback and behind authentication', async () => {
  expect(nativeShopAllowed(config.host, config.publicUrl, 'production', false)).toBe(false)
  expect(nativeShopAllowed(config.host, config.publicUrl, 'development', true)).toBe(false)
  expect(nativeShopAllowed('0.0.0.0', config.publicUrl)).toBe(false)
  expect(nativeShopAllowed(config.host, 'https://example.org')).toBe(false)
  expect((await app.inject(shopPath)).statusCode).toBe(401)
  const html = await app.inject({ url: shopPath, headers: { authorization: headers().authorization } })
  expect(html.body).toContain('[Demo] Studio shop')
})

it('plans, serializes independent adds, binds retries and isolates project edits and store', async () => {
  expect((await post(preview)).json().status).toBe('planned')
  const add = { ...preview, operationId: randomUUID() }
  const results = await Promise.all([post(add), post(add), post({ ...add, operationId: randomUUID() })])
  expect(results.map(r => r.json().after).sort()).toEqual([1, 1, 2])
  expect((await post({ ...add, page: 'store' })).json()).toEqual({ error: 'cart_context_unavailable' })
  const pen = { goal: { target: 'store', productId: 'pen' }, operationId: randomUUID() }
  expect((await post({ ...pen, mode: 'chat' })).json()).toEqual({ error: 'cart_text_only' })
  expect((await post({ ...pen, page: 'preview' })).json().status).toBe('clarify')
  expect((await post(pen)).json()).toMatchObject({ status: 'verified', before: 0, after: 1 })
  expect((await post({ ...preview, selection: { productId: 'unknown' }, operationId: randomUUID() })).json().missing).toBe('product')
  const { id: projectId } = await h.db.projects.createProject(h.U, { name: '[Demo] Shop' })
  const edit = { projectId, goal: { target: 'edit', productId: 'book' }, operationId: randomUUID() }
  expect((await post(edit)).json()).toMatchObject({ status: 'verified', before: 0, after: 1 })
  expect((await state('?projectId=' + projectId)).preview).toMatchObject({ totalCents: 1250, patchedProduct: 'book' })
  expect(await state()).toMatchObject({ preview: { quantities: { book: 2 }, totalCents: 2500 },
    store: { quantities: { pen: 1 }, totalCents: 175 } })
})

it('applies a completed chat snapshot once without rewriting model evidence', async () => {
  const { db, U } = h
  const tenant = (await state()).tenantId
  const { id } = await db.chat.createConversation(U, '[Demo] Cart', null, null, undefined, tenant)
  const text = 'Add a book in preview'
  const msg = await db.chat.addMessage(U, id, 'u0', text, '10:00')
  const turns = createTurnManager({ db, claude: { send(_req, handlers) {
    queueMicrotask(() => { void handlers.onDone('<chat-title>Cart</chat-title>\nChecking preview.\nADD book PREVIEW', { inputTokens: 10, outputTokens: 3, costUsd: 0.001 }) })
    return { cancel() {} }
  } } })
  await turns.start({ userId: U, conversationId: id, messageId: msg.id, segments: [{ speakerId: 1, text }] })
  await turns.idle()
  const input = await state('?conversationId=' + id)
  expect(input).toEqual({ operationId: (await db.chat.turnStages(U, id))!.stages[0]!.turnId, dialogue: { target: 'preview', productId: 'book' } })
  for (let i = 0; i < 2; i++) expect((await post(input)).json().status).toBe('verified')
  expect((await state()).preview.totalCents).toBe(1250)
  expect((await db.chat.turnSnapshot(U, id, input.operationId, 1))?.after?.metrics.costUsd).toBe(0.001)
})
