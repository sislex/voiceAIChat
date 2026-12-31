import { ModelAvailability, type ModelAttempt } from '../llm/modelAvailability.js'
import { errorReason } from '../turnRecovery.js'
import { randomUUID } from 'node:crypto'
import { PassThrough } from 'node:stream'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { allowedModels, normalizeClaudeModel, type LlmClient, type LlmHandle, type LlmRequest } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { MODEL_API_PREFIX, type ModelToken } from '../auth/modelTokens.js'
import { deploymentModelAccess, type ChatModelPolicy } from '../chatModelPolicy.js'
import { CODEX_THREAD_IN_USE_MESSAGE, RemoteLlmClient } from '../llm/remoteClient.js'
import { MODEL_API_THREAD_BUSY, promptSizeFailure } from '../llm/sinks.js'
import { transitRequest, type ToolTransitHub } from '../llm/toolTransit.js'
import type { ChatAccounting } from '../billing/chatAccounting.js'
import type { AccountingStore } from '../billing/accountingStore.js'
import type { BillingSessions } from '../billing/sessions.js'

interface Options {
  webGrant?: import('../mcp/webMcp.js').WebGrantFactory
  db: VoiceChatDb
  token(req: FastifyRequest): ModelToken | undefined
  accounting?: ChatAccounting
  store?: AccountingStore
  sessions: BillingSessions
  claude: LlmClient
  codex?: LlmClient
  availability?: ModelAvailability
  chatModels?: ChatModelPolicy
  concurrency?: number
  requestsPerMinute?: number
  /** Tool transit of applications; absent — the model API stays text-only. */
  transit?: ToolTransitHub
  /** The separate right of a token to use the tool transit; absent — every model token may. */
  transitAllowed?(sid: string): Promise<boolean>
  /** Providers of the raw provider routes available now; absent — the routes are switched off. */
  providerProxy?(): Promise<string[]>
  speechProxy?(req: FastifyRequest): Promise<import('@voicechat/shared').SpeechProxyKind[]>
}
const positive = (value: number | undefined, fallback: number) =>
  Number.isSafeInteger(value) && value! > 0 ? value! : fallback

/** The only public runner operations; no wildcard forwarding to the private service. */
export function registerModelRunner(app: FastifyInstance, opts: Options): void {
  const availability = opts.availability ?? new ModelAvailability()
  const active = new Map<string, { sid: string; operationId?: string; cancel(): void }>()
  const windows = new Map<string, { start: number; count: number }>()
  const concurrency = positive(opts.concurrency, 4)
  const rate = positive(opts.requestsPerMinute, 60)
  const catalog = async (req: FastifyRequest) => {
    const access = deploymentModelAccess(await opts.db.identity.getUserLlmAccess(req.user!.name), opts.chatModels)
    return { claude: allowedModels(access, 'claude'), codex: allowedModels(access, 'codex') }
  }
  app.get(MODEL_API_PREFIX + 'health', async req => {
    const health = async (kind: 'claude' | 'codex') => {
      const engine = (await opts.db.llm.resolveLlmEngine(undefined, kind, req.user!.role)).engine
      const client = engine ? new RemoteLlmClient({ kind, baseUrl: engine.baseUrl, token: engine.token })
        : kind === 'claude' ? opts.claude : opts.codex
      try { return client instanceof RemoteLlmClient ? await client.health(req.user!.name) : undefined } catch { return undefined }
    }
    const [claude, codex] = await Promise.all([health('claude'), health('codex')])
    const sid = opts.token(req)?.sid
    // Announced only to a token that holds the right: others keep the text-only behaviour.
    const toolTransit = !!opts.transit && !!sid && (await opts.transitAllowed?.(sid).catch(() => false) ?? true)
    // The raw provider routes: named per provider, so a client connects only a CLI that will work.
    const providerProxy = opts.providerProxy ? await opts.providerProxy().catch(() => []) : []
    const speechProxy = await opts.speechProxy?.(req).catch(() => []) ?? []
    const inputImages = (['claude', 'codex'] as const).filter(kind => (kind === 'claude' ? claude : codex)?.capabilities?.inputImages?.includes(kind))
    return { capabilities: { ...(inputImages.length ? { inputImages } : {}), ...(speechProxy.length ? { speechProxy } : {}), systemPrompt: true,
      ...(claude?.capabilities?.systemPromptReplace === true ? { systemPromptReplace: true } : {}),
      ...(toolTransit ? { toolTransit: true } : {}), ...(providerProxy.length ? { providerProxy } : {}) }, ok: !!opts.accounting && !!(claude?.ok || codex?.ok),
      bins: { claude: claude?.bins?.claude ?? { present: false, version: null }, codex: codex?.bins?.codex ?? { present: false, version: null } },
      login: { claude: claude?.login?.claude ?? { loggedIn: false }, codex: codex?.login?.codex ?? { loggedIn: false } },
      runs: [...active.values()].filter(run => run.sid === opts.token(req)?.sid).length }
  })
  app.get(MODEL_API_PREFIX + 'models', async req => {
    if (!req.user?.account?.capabilities.includes('chat.use') || req.user.role === 'observer') return { models: [], engines: [] }
    const models = await catalog(req)
    const engines = await opts.db.llm.listLlmEnginesForRole(req.user.role)
    for (const kind of ['claude', 'codex'] as const) {
      if (!engines.some(engine => engine.kind === kind) && (kind === 'claude' ? opts.claude : opts.codex) instanceof RemoteLlmClient) {
        engines.push({ id: 'default:' + kind, name: kind, kind, isDefault: true })
      }
    }
    const { engine } = await opts.db.llm.resolveLlmEngine(undefined, 'claude', req.user.role)
    const items = (['claude', 'codex'] as const).flatMap(kind => models[kind].map(model => ({ ...model, kind })))
    return { models: await availability.catalog(items, engine?.baseUrl),
      engines: engines.filter(engine => models[engine.kind].length > 0) }
  })
  app.delete<{ Params: { id: string } }>(MODEL_API_PREFIX + 'run/:id', async (req, reply) => {
    const run = active.get(req.params.id), token = opts.token(req)
    if (!run || run.sid !== token?.sid) return reply.code(404).send({ error: 'run_not_found' })
    run.cancel()
    return { stopped: true }
  })
  // A stopped run keeps finishing in the background; its caller asks here for the actual cost.
  app.get<{ Params: { id: string } }>(MODEL_API_PREFIX + 'run/:id', async (req, reply) => {
    const token = opts.token(req)
    if (!token) return reply.code(403).send({ error: 'token_scope_denied' })
    const run = active.get(req.params.id)
    if (run) return run.sid === token.sid ? { state: 'running' } : reply.code(404).send({ error: 'run_not_found' })
    const job = opts.store?.modelRun(req.params.id)
    if (!job || !('sid' in job.session) || job.session.sid !== token.sid) return reply.code(404).send({ error: 'run_not_found' })
    if (job.state !== 'done' || !job.settlement) return { state: 'settling' }
    return { state: 'done', costUsd: job.settlement.actualMicroUsd / 1_000_000 }
  })
  app.post<{ Body: Record<string, unknown> }>(MODEL_API_PREFIX + 'run', async (req, reply) => {
    const token = opts.token(req), user = req.user, body = req.body
    if (!token || !user) return reply.code(403).send({ error: 'token_scope_denied' })
    if (!user.account?.capabilities.includes('chat.use') || user.role === 'observer') return reply.code(403).send({ error: 'tariff_denied' })
    if (!body || (body.kind !== 'claude' && body.kind !== 'codex') || typeof body.prompt !== 'string' || !body.prompt.trim()
      || (body.systemPrompt !== undefined && (typeof body.systemPrompt !== 'string' || (body.kind !== 'claude' && body.systemPrompt.length > 100_000)))
      || (body.systemPromptMode !== undefined && (body.systemPromptMode !== 'replace'
        || body.textOnly !== true || typeof body.systemPrompt !== 'string' || !body.systemPrompt.trim()
        || body.transit !== undefined || body.webConversationId !== undefined))
      || typeof body.model !== 'string' || (body.sessionId != null && typeof body.sessionId !== 'string')
      || (body.runId !== undefined && (typeof body.runId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(body.runId)))) {
      return reply.code(400).send({ error: 'invalid_request' })
    }
    const now = Date.now()
    for (const [sid, window] of windows) if (now - window.start >= 60_000) windows.delete(sid)
    const window = windows.get(token.sid) ?? { start: now, count: 0 }
    windows.set(token.sid, window)
    if (++window.count > rate) return reply.code(429).send({ error: 'rate_limit_exceeded' })
    const running = [...active.values()].filter(run => run.sid === token.sid).length
    const pending = opts.store?.pending().filter(job => job.modelApi && 'sid' in job.session && job.session.sid === token.sid
      && ![...active.values()].some(run => run.operationId === job.id)).length ?? 0
    if (running + pending >= concurrency) return reply.code(429).send({ error: 'concurrency_limit_exceeded' })
    const runId = body.runId as string | undefined ?? randomUUID()
    if (active.has(runId)) return reply.code(409).send({ error: 'run_already_exists' })
    // The application declared its own tools: every address must be a placeholder of its live
    // transit. Without one the run is refused rather than silently started without tools.
    const declared = body.transit === undefined ? undefined : transitRequest(body)
    const transitId = (body.transit as { id?: unknown } | undefined)?.id
    if (body.transit !== undefined && (!declared || typeof transitId !== 'string')) return reply.code(400).send({ error: 'invalid_request' })
    if (declared && opts.transit && opts.transitAllowed && !await opts.transitAllowed(token.sid).catch(() => false)) {
      return reply.code(403).send({ error: 'tool_transit_denied' })
    }
    const transit = declared ? opts.transit?.open(token.sid, transitId as string, declared.slots) ?? null : undefined
    if (transit === null) return reply.code(409).send({ error: 'tool_transit_unavailable' })
    // Reserve the token slot before any asynchronous policy or Billing work.
    let handle: LlmHandle | undefined, cancelled = false
    const stream = new PassThrough()
    let closeWeb: (() => void) | undefined
    let modelAttempt: ModelAttempt | undefined
    let transitClosed = false
    const release = () => {
      closeWeb?.()
      closeWeb = undefined
      if (active.get(runId) === entry) active.delete(runId)
      if (transit && !transitClosed) {
        transitClosed = true
        // Audit without content: how many tool calls the run relayed.
        console.info('[model-api] tool transit', JSON.stringify({ runId, sid: token.sid, slots: declared!.slots.length, ...transit.close() }))
      }
    }
    const cancel = () => {
      if (cancelled) return
      modelAttempt?.('unknown')
      cancelled = true; handle?.cancel(); release()
      if (!stream.writableEnded) stream.end(dispatched && !exit ? JSON.stringify({ t: 'exit', code: null }) + '\n' : undefined)
      if (!dispatched && !failed && !reply.sent && !reply.raw.headersSent && !reply.raw.destroyed) {
        failed = true
        reply.code(409).send({ error: 'run_cancelled' })
      }
    }
    const entry = { sid: token.sid, operationId: undefined as string | undefined, cancel }
    active.set(runId, entry)
    reply.raw.on('close', () => { if (!reply.raw.writableFinished) cancel() })
    let dispatched = false, exit = false, failed = false
    const fail = (status: number, reason: string) => {
      if (failed) return
      failed = true
      modelAttempt?.('unknown')
      release()
      if (dispatched) { if (!stream.destroyed) stream.end(JSON.stringify({ t: 'exit', code: 1 }) + '\n'); return }
      if (!reply.sent) reply.code(status).send({ error: reason })
    }
    try {
      const models = await catalog(req)
      const model = body.model ? (body.kind === 'claude' ? normalizeClaudeModel(body.model) : body.model) : models[body.kind][0]?.id
      if (!models[body.kind].some(item => item.id === model)) return fail(403, 'model_not_allowed')
      const account = await opts.db.identity.getUser(user.name)
      if (!account || account.blocked) return fail(403, 'account_unavailable')
      if (account.llmLimitUsd !== null && account.llmLimitUsd >= 0) return fail(402, 'insufficient_balance')
      if (!opts.accounting) return fail(503, 'accounting_unavailable')
      const resolved = await opts.db.llm.resolveLlmEngine(undefined, body.kind, user.role)
      const base = resolved.engine ? new RemoteLlmClient({ kind: body.kind, baseUrl: resolved.engine.baseUrl, token: resolved.engine.token })
        : body.kind === 'codex' ? opts.codex : opts.claude
      if (!(base instanceof RemoteLlmClient)) return fail(503, 'runner_unavailable')
      const session = opts.sessions.register(user, token.sid, req.headers.authorization!.slice(7))
      if (!session) return fail(403, 'token_scope_denied')
      const client = base.observingFrames(frame => {
        if (cancelled || stream.destroyed || stream.writableEnded) return
        if (frame.t === 'exit') exit = true
        // A disconnected or slow reader must not stall authoritative accounting.
        if (stream.writableLength > 1024 * 1024) { cancel(); return }
        stream.write(JSON.stringify(frame) + '\n')
      })
      let inputImages: LlmRequest['attachments']
      if (!transit && body.attachments !== undefined) {
        if (!Array.isArray(body.attachments) || body.attachments.length > 4) return fail(400, 'invalid_images')
        inputImages = []
        for (const value of body.attachments) {
          if (!value || typeof value !== 'object') return fail(400, 'invalid_images')
          const image = value as Record<string, unknown>
          if (typeof image.dataBase64 !== 'string' || image.dataBase64.length > 175_000 ||
              !/^[A-Za-z0-9+/]+={0,2}$/.test(image.dataBase64) ||
              !image.dataBase64.startsWith('/9j/')) return fail(400, 'invalid_images')
          const name = 'input-' + inputImages.length + '.jpg'
          inputImages.push({ serverPath: name, runnerName: name, dataBase64: image.dataBase64, preserveServerPath: true })
        }
        if (!await base.supportsInputImages(user.name)) return fail(400, 'input_images_unsupported')
      }
      // Only accept a conversation identifier. The token owner and provider configuration
      // determine the principal, runner and MCP address, even without tool transit.
      if (cancelled) return
      const web = opts.webGrant && typeof body.webConversationId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(body.webConversationId)
        ? opts.webGrant({
          userId: user.name, conversationId: body.webConversationId, model: model!,
          client: opts.accounting.wrap(opts.claude, {
            login: user.name, session, originModuleId: 'chat', modelApi: true,
            application: { version: 1, originApplicationId: 'core', executorApplicationId: 'core', tokenId: token.sid, delegationId: null }
          }),
          onCost(usd) {
            if (!cancelled && !stream.destroyed && !stream.writableEnded) stream.write(JSON.stringify({ t: 'webCost', usd }) + '\n')
          }
        }) : undefined
      closeWeb = web?.close
      const request: LlmRequest = {
        userId: user.name, prompt: body.prompt, model: body.model || model!, sessionId: body.sessionId as string | null ?? null,
        ...(transit ? declared!.build(transit.url) : web ? { toolOnly: true, executionDisabled: true } : { textOnly: true, executionDisabled: true }),
        ...(web ? { webMcpUrl: web.webMcpUrl, nativeWebSearch: web.nativeWebSearch } : {}),
        ...(inputImages?.length ? { attachments: inputImages } : {}),
        ...(typeof body.systemPrompt === 'string' ? { systemPrompt: body.systemPrompt } : {}),
        ...(body.systemPromptMode === 'replace' ? { systemPromptMode: 'replace' } : {}),
        // Only a run without tools drops its session, and only Claude does.
        ...(body.kind === 'claude' && body.keepSession === true && !transit && !web ? { keepSession: true } : {}),
        ...(typeof body.deepThinking === 'boolean' ? { deepThinking: body.deepThinking } : {}),
        ...(['low', 'medium', 'high', 'xhigh', 'max'].includes(String(body.reasoningEffort))
          ? { reasoningEffort: body.reasoningEffort as LlmRequest['reasoningEffort'] } : {})
      }
      if (cancelled) return
      const attempt = availability.begin(body.kind, model!, resolved.engine?.baseUrl)
      if (attempt === false) return fail(503, 'model_unavailable')
      modelAttempt = attempt
      handle = opts.accounting.wrap(client, {
        login: user.name, session, originModuleId: 'chat', modelApi: true, modelApiRunId: runId, engineId: resolved.engine?.id,
        application: { version: 1, originApplicationId: 'core', executorApplicationId: 'core', tokenId: token.sid, delegationId: null },
        onOperation(operationId) {
          entry.operationId = operationId
        },
        onDispatch() {
          dispatched = true
          reply.header('x-run-id', runId).header('cache-control', 'no-store').type('application/x-ndjson').send(stream)
          // Node keeps the headers until the first body byte. A slow model would exceed the 20-second
          // start limit of the calling Core; clients skip the blank line.
          if (!stream.writableEnded) stream.write('\n')
        },
        onAdmissionError(status, reason) {
          const balance = ['insufficient_balance', 'budget_exhausted', 'daily_user_budget_exhausted', 'execution_cost_not_bounded'].includes(reason)
          fail(balance ? 402 : status, balance ? 'insufficient_balance' : reason)
        }
      }).send(request, {
        onDelta() {}, onSession() {},
        onDone(text, meta) {
          modelAttempt?.('success')
          if (!exit) console.warn('[model-api] run finished without an exit frame', JSON.stringify({ runId, kind: body.kind, text: String(text ?? '').slice(0, 300), meta }))
          release()
          if (!exit && !stream.writableEnded) stream.write(JSON.stringify({ t: 'exit', code: 1 }) + '\n')
          stream.end()
        },
        onError(message) {
          const offline = errorReason(message) === 'model_unavailable'
          modelAttempt?.(offline ? 'model_unavailable' : 'unknown')
          if (offline && !dispatched) return fail(503, 'model_unavailable')
          if (offline && !exit) stream.write(JSON.stringify({ t: 'err', s: 'model_unavailable' }) + '\n')
          // HTTP failures before the first runner frame need a safe stream marker.
          console.warn('[model-api] run failed', JSON.stringify({ runId, kind: body.kind, dispatched, message: String(message).slice(0, 500) }))
          if (!dispatched) { fail(503, 'runner_unavailable'); return }
          release()
          // Only relay known errors. Transport details can contain internal addresses.
          const sizeFailure = promptSizeFailure(message)
          if (!exit && sizeFailure) stream.write(JSON.stringify({ t: 'err', s: sizeFailure }) + '\n')
          if (!exit && message === CODEX_THREAD_IN_USE_MESSAGE) stream.write(JSON.stringify({ t: 'err', s: MODEL_API_THREAD_BUSY }) + '\n')
          if (!exit) stream.write(JSON.stringify({ t: 'exit', code: 1 }) + '\n')
          stream.end()
        }
      })
      // Fastify must keep the reply pending while asynchronous admission runs.
      return reply
    } catch { fail(503, 'model_runner_unavailable') }
  })
  app.addHook('onClose', async () => { for (const run of active.values()) run.cancel() })
}
