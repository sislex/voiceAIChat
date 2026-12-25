import type { FastifyInstance } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import {
  CLAUDE_MODELS, CODEX_MODELS, STUDIO_GRAPH_RUN, isProviderAllowed,
  type LlmClient, type StudioGraphRequest
} from '@voicechat/shared'
import { deploymentModel, deploymentModelAccess, type ChatModelPolicy } from '../chatModelPolicy.js'
import type { VoiceChatDb } from '../db/database.js'
import { graphRequest, planError, runGraph } from '../studio/graph.js'
import { collectItems, type CatalogOptions } from '../studio/itemSources.js'
import { blocked, safetyState } from '../studio/safety.js'

interface Options extends CatalogOptions {
  chatModels?: ChatModelPolicy
  claude: LlmClient
  codex: LlmClient
}

export function registerStudioGraph(app: FastifyInstance, db: VoiceChatDb, opts: Options) {
  app.post<{ Body: StudioGraphRequest }>(STUDIO_GRAPH_RUN, {
    bodyLimit: 256 * 1024,
    async preHandler(req, reply) {
      reply.header('Cache-Control', 'private, no-store')
      if (!req.user || req.user.mustChangePassword) return reply.code(401).send()
      const parsed = graphRequest.safeParse(req.body)
      if (!parsed.success) return reply.code(422).send({ error: 'invalid_graph', path: parsed.error.issues[0]?.path })
      const error = planError(parsed.data)
      if (error) return reply.code(422).send({ error })
      req.body = parsed.data
      const user = uid(req)
      const pins = req.body.nodes.flatMap(n => n.items ?? [])
      if (pins.length) {
        const catalog = await collectItems(db, user, req.user.account?.tenantId, undefined, opts)
        const { state } = await safetyState(db)
        for (const pin of pins) {
          if (!catalog || catalog.item(pin.id)?.version !== pin.version)
            return reply.code(409).send({ error: 'item_unavailable' })
          if (blocked(catalog, pin.id, state.incidents))
            return reply.code(409).send({ error: 'studio_quarantined' })
        }
      }
      const access = deploymentModelAccess(await db.identity.getUserLlmAccess(user), opts.chatModels)
      for (const { executor } of req.body.nodes) {
        if (executor.kind !== 'model') continue
        const { provider, model } = executor
        // Auxiliary calls are unavailable on deployments requiring billed chat turns.
        if (opts.chatTextOnly || !isProviderAllowed(access, provider) ||
            !(provider === 'claude' ? CLAUDE_MODELS : CODEX_MODELS).some(m => m.id === model) ||
            deploymentModel(access, provider, model, opts.chatModels) !== model)
          return reply.code(403).send({ error: 'model_unavailable' })
      }
    }
  }, async req => runGraph(req.body, async (n, input, signal) => {
    const executor = n.executor
    if (executor.kind !== 'model') throw Error('invalid_executor')
    const prompt = 'Return only a JSON object matching outputSchema.\n' + JSON.stringify({
      goal: n.goal, done: n.done, input, outputSchema: n.outputSchema
    })
    let cancel: () => void
    const abort = () => cancel()
    const text = await new Promise<string>((resolve, reject) => {
      const handle = opts[executor.provider].send({
        userId: uid(req), sessionId: null, model: executor.model, systemPrompt: n.systemMessage,
        prompt, textOnly: true, executionDisabled: true
      }, {
        onDelta() {}, onSession() {}, onDone: resolve, onError: reject
      })
      cancel = () => { reject(signal.reason); handle.cancel() }
      signal.addEventListener('abort', abort, { once: true })
    }).finally(() => signal.removeEventListener('abort', abort))
    if (Buffer.byteLength(text) > n.budget.maxBytes) throw Error('oversize')
    return JSON.parse(text)
  }))
}
