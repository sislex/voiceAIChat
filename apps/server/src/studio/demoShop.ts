import { splitChatTitle } from '../chatTitle.js'
import { existsSync } from 'node:fs'
import Fastify, { type FastifyInstance } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import type { StudioCartDecision, StudioCartState } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { executeCart, type CartProvider } from './cartExecution.js'
import { shopPage } from './demoShopPage.js'

export const shopPath = '/api/studio/demo/shop'
const products = new Map([['book', 1250], ['pen', 175], ['tea', 300], ['coffee', 450]])
type Account = { userId: string; tenantId?: string }
const key = ({ userId, tenantId }: Account, surface: string, projectId?: string) =>
  JSON.stringify([userId, tenantId, surface, projectId])

export function nativeShopAllowed(host: string, publicUrl: string | null, environment = process.env.NODE_ENV,
  container = existsSync('/.dockerenv') || existsSync('/run/.containerenv')) {
  return environment !== 'production' && !container && host === '127.0.0.1' && !!publicUrl
    && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(publicUrl).hostname)
}

// Exercise HTTP serialization and reloads in process. There is no network listener
// for the write API and neither the model nor the caller supplies a URL.
function shopService() {
  const http = Fastify()
  const carts = new Map<string, Map<string, number>>()
  const patches = new Map<string, string>()
  http.route<{ Body: { key: string; product?: string; patch?: string } }>({
    method: 'POST', url: '/cart',
    async handler({ body }) {
      const lines = carts.get(body.key) ?? new Map<string, number>()
      if (body.patch) patches.set(body.key, body.patch)
      if (body.product && products.has(body.product)) {
        lines.set(body.product, (lines.get(body.product) ?? 0) + 1)
        carts.set(body.key, lines)
      }
      let totalCents = 0
      for (const [id, quantity] of lines) totalCents += products.get(id)! * quantity
      return { quantities: Object.fromEntries(lines), totalCents, patchedProduct: patches.get(body.key) }
    }
  })
  async function request(key: string, product?: string, patch?: string) {
    const response = await http.inject({ method: 'POST', url: '/cart', payload: { key, product, patch } })
    if (response.statusCode !== 200) throw Error('Demo cart unavailable')
    return response.json<StudioCartState>()
  }
  return { request, close: () => http.close() }
}

export function registerDemoShop(app: FastifyInstance, db: VoiceChatDb,
  config: { host: string; publicUrl: string | null }, demoProjects?: CartProvider['demoProjects']): CartProvider | undefined {
  if (!nativeShopAllowed(config.host, config.publicUrl)) return
  const shop = shopService()
  app.addHook('onClose', () => shop.close())
  app.get<{ Querystring: { projectId?: string; conversationId?: string } }>(shopPath, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    if (!req.user || req.user.mustChangePassword) return reply.code(401).send()
    if (!req.headers.accept?.includes('application/json')) return reply.type('text/html').send(shopPage)
    const userId = uid(req)
    const tenantId = req.user.account?.tenantId
    const scope = { userId, tenantId }
    const { projectId, conversationId } = req.query
    if (conversationId) {
      const chat = await db.chat.getConversation(userId, conversationId)
      if (!chat || chat.tenantId !== tenantId) return reply.code(404).send()
      const history = await db.chat.turnStages(userId, conversationId)
      const model = history?.stages.filter(s => s.kind === 'model' && s.status === 'completed').at(-1)
      if (!model) return reply.code(409).send({ error: 'missing_model_turn' })
      const snapshot = await db.chat.turnSnapshot(userId, conversationId, model.turnId, model.attempt)
      const body = splitChatTitle(snapshot?.after?.response ?? '').body.trim()
      // Ignore announcements, but never choose between multiple cart commands.
      const lines = body.split(/\r?\n/)
      const match = lines.filter(line => /^ADD\b/.test(line.trim())).length === 1
        && lines.at(-1)?.trim().match(/^ADD (book|pen) PREVIEW$/)
      if (!match || snapshot?.after?.truncated) return reply.code(409).send({ error: 'invalid_model_answer' })
      return { operationId: model.turnId, dialogue: { target: 'preview', productId: match[1] } }
    }
    if (projectId && ((demoProjects?.ids.includes(projectId) && tenantId !== demoProjects.tenant)
      || !await db.projects.isProjectMember(userId, projectId))) {
      return reply.code(403).send({ error: 'cart_project_unavailable' })
    }
    return { tenantId, products: Object.fromEntries(products),
      store: await shop.request(key(scope, 'store')), preview: await shop.request(key(scope, 'preview', projectId)) }
  })

  function cart(id: string) {
    let expectedTotal: number | undefined
    return {
      async quantity(product: string) {
        if (!products.has(product)) return null
        const state = await shop.request(id)
        if (expectedTotal !== undefined && state.totalCents !== expectedTotal) return null
        expectedTotal = state.totalCents + products.get(product)!
        return state.quantities[product] ?? 0
      },
      async addOne(product: string) { await shop.request(id, product) }
    }
  }

  type Result = Promise<StudioCartDecision | null>
  const results = new Map<string, { plan: string; result: Result }>()
  const queues = new Map<string, Promise<void>>()
  // Receipts belong to the simulated executor. Core cannot infer success from
  // a cart quantity that another operation could have changed.
  const receipts = new Set<string>()
  const provider: CartProvider = {
    demoProjects,
    commerce: {
      accepts(goal) {
        return goal.store === 'demo' && products.has(goal.productId)
      },
      async execute(scope, goal, step) {
        const receipt = key(scope, scope.operationId)
        if (receipts.has(receipt)) return true
        const price = products.get(goal.productId)
        if (!price || price * goal.quantity !== goal.amountCents) return false
        if (step === 'add') {
          const result = await executeCart(provider, scope, {
            status: 'planned', target: 'store', productId: goal.productId, expectedDelta: 1, stages: []
          })
          if (result?.status !== 'verified') return false
        }
        // A simulated order or payment consists solely of its receipt.
        receipts.add(receipt)
        return true
      },
      async verified(scope) { return receipts.has(key(scope, scope.operationId)) }
    },
    once(scope, plan, run) {
      const operation = key(scope, scope.operationId)
      const signature = JSON.stringify([plan.target, plan.projectId, plan.productId])
      const previous = results.get(operation)
      if (previous) return previous.plan === signature ? previous.result : Promise.resolve(null)
      // Serialize the entire read/write/read sequence, including distinct IDs.
      const surface = key(scope, plan.target === 'store' ? 'store' : 'preview', plan.projectId)
      const result = (queues.get(surface) ?? Promise.resolve()).then(run)
      queues.set(surface, result.then(() => {}, () => {}))
      results.set(operation, { plan: signature, result })
      return result
    },
    async store(scope) { return cart(key(scope, 'store')) },
    async sandbox(scope, projectId) { return cart(key(scope, 'preview', projectId)) },
    async project(scope, projectId) {
      const id = key(scope, 'preview', projectId)
      return {
        async hasProduct(product) { return products.has(product) },
        async editAndOpenSandbox(product) {
          await shop.request(id, undefined, product)
          return cart(id)
        }
      }
    }
  }
  return provider
}
