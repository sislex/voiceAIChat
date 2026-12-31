// LlmClient поверх HTTP: вместо spawn открывает POST /v1/run у контейнера-исполнителя,
// разбирает NDJSON-конверты и кормит их содержимым те же парсеры stream-json/JSONL,
// что и локальный CLI (llm/sinks.ts). Поэтому turns.ts, CI-раннер и парсеры shared
// не отличают удалённый ход от локального.
//
// Отмена уходит на DELETE /v1/run/:id (id генерирует сервер ещё до запроса — иначе
// отмену до первого байта было бы некуда адресовать) и дополнительно рвёт поток.
// Ошибки транспорта переводятся в человеческий текст — аналог describeSpawnError:
// пользователь должен прочитать «исполнитель недоступен», а не сетевой стектрейс.

import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { LLM_RECEIPTS_PATH, applicationVersionMatches, type LlmAccountingContext, type LlmExecutionReceipt } from '@voicechat/shared'
import type { LlmClient, LlmHandle, LlmRequest, LlmStreamHandlers } from '../claude/types.js'
import { createSink, type LlmStreamSink } from './sinks.js'
import {
  parseRunnerLine,
  runnerCancelUrl,
  runnerRunUrl,
  runnerBase,
  type RunnerKind,
  type RunnerRunBody
} from './protocol.js'

export interface RemoteLlmClientOptions {
  /** Какой CLI просим у исполнителя: от этого зависят парсер и тексты ошибок. */
  kind: RunnerKind
  /** База URL исполнителя, напр. http://runner-work:8080. */
  baseUrl: string
  /** Bearer-токен исполнителя (пусто — без авторизации, только закрытая сеть). */
  token?: string
  /** Сколько ждать ЗАГОЛОВКОВ ответа /v1/run; сам ход не ограничен. */
  connectTimeoutMs?: number
  /** Инъекция fetch (для тестов). */
  fetchImpl?: typeof fetch
  /** Largest request body the executor accepts; a larger run is refused before it is sent. */
  maxBodyBytes?: number
  /** Core's authenticated model API forwards the original wire frames. */
  onFrame?: (frame: import('./protocol.js').RunnerStreamEvent) => void
  /**
   * Model API stand: declares this deployment's MCP endpoints to the provider's tool transit and
   * returns the request to put on the wire (toolTransitClient.ts). Null — send the request as is.
   */
  transit?: {
    prepare(req: LlmRequest): { req: LlmRequest; release(): void } | null
    /** The provider does not know the declared transit connection: reconnect before the retry. */
    refused?(): void
    /** `refused()` plus the wait for the new connection; true — tools may be declared again. */
    reconnected?(timeoutMs?: number): Promise<boolean>
  }
}

const DEFAULT_CONNECT_TIMEOUT_MS = 20_000
/** The runner accepts bodies up to 32 MiB (llm-runner `bodyLimit`); the margin covers headers and re-encoding. */
export const DEFAULT_RUN_BODY_LIMIT_BYTES = 30 * 1024 * 1024
/** Core's model API run route keeps Fastify's default 1 MiB body limit. */
export const MODEL_API_RUN_BODY_LIMIT_BYTES = 1024 * 1024 - 16 * 1024

function megabytes(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0).replace('.', ',')
}

/** One wording for a refused oversize run: before dispatch (limit known) and for an executor 413. */
export function runTooLargeMessage(bodyBytes: number, hasAttachments: boolean, limitBytes?: number): string {
  const subject = hasAttachments ? 'Вложения слишком велики для этого режима' : 'Запрос слишком велик для этого режима'
  const advice = hasAttachments ? 'Уберите или уменьшите вложения и отправьте сообщение снова.' : 'Сократите сообщение или начните новый тред.'
  return `${subject}: ${megabytes(bodyBytes)} МБ${limitBytes ? ` при лимите ${megabytes(limitBytes)} МБ` : ''}. ${advice}`
}

function label(kind: RunnerKind): string {
  return kind === 'codex' ? 'Codex' : 'Claude'
}

/** Первый code в цепочке причин: node fetch прячет ECONNREFUSED в err.cause. */
function errorCode(err: unknown): string | undefined {
  const seen = new Set<unknown>()
  let cur: unknown = err
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur)
    const code = (cur as { code?: unknown }).code
    if (typeof code === 'string') return code
    cur = (cur as { cause?: unknown }).cause
  }
  return undefined
}

function message(err: unknown): string {
  const cause = (err as { cause?: unknown })?.cause
  if (cause instanceof Error && cause.message) return cause.message
  return err instanceof Error ? err.message : String(err)
}

const BROKEN = 'оборвалось до конца ответа'
/** The answer was lost on the way: a call without side effects can be repeated. */
export const brokenConnection = (message: string) => message.includes(BROKEN)

/** Обрыв потока в середине хода — самая частая беда и самая непонятная без текста. */
function describeBrokenStream(kind: RunnerKind, detail = ''): string {
  return (
    `Соединение с исполнителем ${label(kind)} ${BROKEN}` +
    `${detail ? ` (${detail})` : ''} — ход остановлен. Повторите запрос.`
  )
}

// Обрыв соединения undici сообщает по-разному (ECONNRESET, UND_ERR_SOCKET,
// «terminated»), и разбирать это пользователю незачем.
const SOCKET_CODES = ['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'ERR_STREAM_PREMATURE_CLOSE']

/**
 * Падение УЖЕ открытого потока: что бы ни сказал транспорт, для пользователя это
 * обрыв хода. Незнакомую причину добавляем в скобках — иначе нечего чинить.
 */
function describeStreamFailure(kind: RunnerKind, err: unknown): string {
  const code = errorCode(err)
  return describeBrokenStream(kind, code && SOCKET_CODES.includes(code) ? '' : message(err))
}

/** Аналог describeSpawnError для HTTP-транспорта. */
function describeTransportError(kind: RunnerKind, url: string, err: unknown): string {
  const code = errorCode(err)
  switch (code) {
    case 'ECONNREFUSED':
      return (
        `Исполнитель ${label(kind)} недоступен: соединение с ${url} отклонено. ` +
        `Проверьте, что контейнер-исполнитель запущен.`
      )
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Адрес исполнителя ${label(kind)} не разрешается (${url}). Проверьте VC_LLM_RUNNER_URL.`
    case 'ECONNRESET':
    case 'EPIPE':
    case 'UND_ERR_SOCKET':
      return describeBrokenStream(kind)
    default:
      return `Не удалось связаться с исполнителем ${label(kind)} (${url}): ${message(err)}`
  }
}

/** The provider lost this deployment's tool transit between the declaration and the run. */
export const TOOL_TRANSIT_UNAVAILABLE_MESSAGE =
  'Канал инструментов к поставщику моделей недоступен: ход не запущен. Повторите запрос через несколько секунд.'

/** The provider's administrator has not granted this token the tool transit right. */
export const TOOL_TRANSIT_DENIED_MESSAGE =
  'У токена моделей нет права на инструменты у поставщика: ход не запущен. Попросите администратора поставщика выдать право или отключите инструменты.'

export const CODEX_THREAD_IN_USE_MESSAGE =
  'Этот Codex thread уже выполняется. Дождитесь завершения или остановите текущий ход либо сбросьте сессию.'

function isCodexThreadInUse(status: number, body: string): boolean {
  if (status !== 409) return false
  try {
    const value: unknown = JSON.parse(body)
    return (
      typeof value === 'object' &&
      value !== null &&
      'error' in value &&
      (value as { error?: unknown }).error === 'codex_thread_in_use'
    )
  } catch {
    return false
  }
}

/** Ненулевой HTTP-статус: чаще всего это токен или адрес, а не модель. */
/** The model API of another Core limits concurrent runs per token; the turn is safe to repeat. */
export const MODEL_API_BUSY_MESSAGE = 'Слишком много одновременных ходов через API моделей для этого токена. Повторите ход чуть позже.'

function describeHttpError(kind: RunnerKind, url: string, status: number, body: string): string {
  if (kind === 'codex' && isCodexThreadInUse(status, body)) return CODEX_THREAD_IN_USE_MESSAGE
  if (status === 503 && body.includes('"model_unavailable"')) return 'model_unavailable'
  if (status === 409 && body.includes('tool_transit_unavailable')) return TOOL_TRANSIT_UNAVAILABLE_MESSAGE
  if (status === 403 && body.includes('tool_transit_denied')) return TOOL_TRANSIT_DENIED_MESSAGE
  if (status === 429 && body.includes('concurrency_limit_exceeded')) return MODEL_API_BUSY_MESSAGE
  const snippet = body.trim().slice(0, 300)
  if (status === 401 || status === 403) {
    return (
      `Исполнитель ${label(kind)} отклонил запрос (${status}): проверьте токен ` +
      `VC_LLM_RUNNER_TOKEN.`
    )
  }
  if (status === 404) {
    return `Исполнитель ${label(kind)} не отвечает на POST ${url} (404). Проверьте адрес исполнителя.`
  }
  return `Исполнитель ${label(kind)} вернул ошибку ${status}${snippet ? `: ${snippet}` : ''}`
}

export class RemoteLlmClient implements LlmClient {
  constructor(private readonly opts: RemoteLlmClientOptions) {}

  observingFrames(onFrame: NonNullable<RemoteLlmClientOptions['onFrame']>): RemoteLlmClient {
    return new RemoteLlmClient({ ...this.opts, onFrame })
  }

  get accountingTarget(): { kind: RunnerKind; baseUrl: string } {
    return { kind: this.opts.kind, baseUrl: this.opts.baseUrl }
  }
  private async accountingFetch(path: string, body?: unknown): Promise<Response> {
    return (this.opts.fetchImpl ?? fetch)(runnerBase(this.opts.baseUrl) + path, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { ...(this.opts.token ? { authorization: 'Bearer '+this.opts.token } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  }
  async supportsInputImages(userId: string): Promise<boolean> {
    try {
      const response = await (this.opts.fetchImpl ?? fetch)(runnerBase(this.opts.baseUrl) + '/v1/health?userId=' + encodeURIComponent(userId), {
        headers: this.opts.token ? { authorization: 'Bearer ' + this.opts.token } : {},
        signal: AbortSignal.timeout(3000)
      })
      if (!response.ok) return false
      const health = await response.json() as import('@voicechat/shared').LlmRunnerHealth
      return health.capabilities?.inputImages?.includes(this.opts.kind) === true
    } catch { return false }
  }

  async chatModels(): Promise<import('@voicechat/shared').ChatModel[]> {
    const response = await (this.opts.fetchImpl ?? fetch)(runnerBase(this.opts.baseUrl) + '/v1/models', {
      headers: this.headers(), redirect: 'error', signal: AbortSignal.timeout(3000)
    })
    if (!response.ok) throw Error('catalog_unavailable')
    return (await response.json() as import('@voicechat/shared').ChatModelsResponse).models
  }

  async health(userId: string): Promise<import('@voicechat/shared').LlmRunnerHealth> {
    const response = await this.accountingFetch('/v1/health?userId=' + encodeURIComponent(userId))
    if (!response.ok) throw Error('runner_unavailable')
    return response.json() as Promise<import('@voicechat/shared').LlmRunnerHealth>
  }
  async accountingReady(): Promise<boolean> {
    const response = await this.accountingFetch('/v1/health')
    if (!response.ok) return false
    const health = await response.json() as { accountingVersion?: unknown; application?: { version?: unknown } }
    return health.accountingVersion === 1 && typeof health.application?.version === 'string' &&
      applicationVersionMatches(health.application.version, '0.2.1', '1.0.0')
  }
  async executionReceipt(context: LlmAccountingContext): Promise<LlmExecutionReceipt> {
    const path = LLM_RECEIPTS_PATH+'/'+encodeURIComponent(context.operationId)
    let response = await this.accountingFetch(path)
    if (response.status === 404) response = await this.accountingFetch(path+'/fence', { context, kind: this.opts.kind })
    if (!response.ok) throw Error('execution_receipt_unavailable')
    return response.json() as Promise<LlmExecutionReceipt>
  }

  /** Status of a model API run, `undefined` when the provider does not know it (or is not a model API). */
  async runOutcome(runId: string): Promise<import('@voicechat/shared').ModelApiRunStatus | undefined> {
    const response = await this.accountingFetch('/v1/run/' + encodeURIComponent(runId))
    if (response.status === 404) return undefined
    if (!response.ok) throw Error('run_status_unavailable')
    const body = await response.json() as { state?: unknown; costUsd?: unknown }
    if (body.state !== 'running' && body.state !== 'settling' && body.state !== 'done') return undefined
    return { state: body.state, ...(typeof body.costUsd === 'number' && Number.isFinite(body.costUsd) ? { costUsd: body.costUsd } : {}) }
  }

  send(req: LlmRequest, handlers: LlmStreamHandlers): LlmHandle {
    const runId = req.accounting?.operationId ?? randomUUID()
    let terminal: (() => void) | undefined
    // Raw-frame consumers must see the exit frame even when a provider emits its
    // semantic result before process exit. Ordinary chat retains its early result.
    const web = { cost: 0 }
    const sink = createSink(this.opts.kind, this.opts.onFrame ? {
      ...handlers,
      onDone: (text, meta) => { terminal = () => handlers.onDone(text, meta) },
      onError: message => { terminal = () => handlers.onError(message) }
    } : req.webConversationId ? {
      ...handlers,
      onDone: (text, meta) => handlers.onDone(text, web.cost ? { ...meta, costUsd: (meta?.costUsd ?? 0) + web.cost } : meta)
    } : handlers)
    const abort = new AbortController()
    let cancelled = false

    const transit = this.opts.transit
    let declared = transit?.prepare(req) ?? null
    const run = async (): Promise<void> => {
      // Transit can disconnect between tool selection and send. Never forward a
      // private MCP grant to the model API or silently run without the tool.
      if (transit && req.toolOnly && req.remote && !declared) {
        sink.fail(TOOL_TRANSIT_UNAVAILABLE_MESSAGE)
        return
      }
      const first = await this.pump(runId, declared?.req ?? req, sink, abort, web, Boolean(declared && transit?.reconnected))
      if (first !== 'transit_refused') return
      // The provider refused the run before starting it (it no longer knows this connection), so
      // nothing ran and nothing was charged: reconnect, declare the tools again, send it once more.
      declared?.release()
      declared = null
      const live = await transit!.reconnected!()
      if (cancelled) return
      declared = live ? transit!.prepare(req) : null
      if (!declared) { sink.fail(TOOL_TRANSIT_UNAVAILABLE_MESSAGE); return }
      await this.pump(runId, declared.req, sink, abort, web, false)
    }
    void run().finally(() => { declared?.release(); if (!cancelled) terminal?.() })

    return {
      outcome: () => this.runOutcome(runId),
      cancel: () => {
        if (cancelled) return
        cancelled = true
        // Приёмник глушим сразу: события после отмены хода никому не нужны.
        sink.detach()
        declared?.release()
        // Сначала явная отмена у исполнителя (он убивает CLI), затем разрыв потока.
        void this.requestCancel(runId)
        abort.abort()
      }
    }
  }

  /** Читает NDJSON-поток хода до конверта exit; любой другой финал — ошибка. */
  private async pump(
    runId: string,
    req: LlmRequest,
    sink: LlmStreamSink,
    abort: AbortController,
    web: { cost: number },
    retryTransit = false
  ): Promise<'transit_refused' | void> {
    const fetchImpl = this.opts.fetchImpl ?? globalThis.fetch
    const url = runnerRunUrl(this.opts.baseUrl)
    // Поля запроса уходят ПЛОСКО: исполнитель валидирует `prompt`/`model`/`kind`
    // на верхнем уровне тела (apps/llm-runner/src/server.ts) и на конверт
    // `{ id, request }` отвечает `400 prompt обязателен`.
    const { systemPromptMode, ...request } = req
    const body: RunnerRunBody = { ...request, kind: this.opts.kind, runId }
    if (req.systemPrompt) {
      // Negotiate before dispatch: older runners/Core silently ignore unknown fields.
      // Never retry a run, which could duplicate model work and accounting.
      let supported = false
      try {
        const response = await fetchImpl(runnerBase(this.opts.baseUrl) + '/v1/health', {
          headers: this.headers(), signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5_000)])
        })
        if (response.ok) {
          const health = await response.json() as import('@voicechat/shared').LlmRunnerHealth
          if (systemPromptMode === 'replace' && body.textOnly === true
            && req.systemPrompt.trim() && health.capabilities?.systemPromptReplace === true) {
            body.systemPromptMode = 'replace'
          }
          supported = health.capabilities?.systemPrompt === true || body.systemPromptMode === 'replace'
        }
      } catch { /* Legacy combined prompt remains usable when discovery fails. */ }
      if (abort.signal.aborted) return
      if (!supported) {
        body.prompt = req.prompt + (req.systemPrompt.startsWith('\n') ? '' : '\n\n') + req.systemPrompt
        delete body.systemPrompt
      }
    }
    const payload = JSON.stringify(body)
    const payloadBytes = Buffer.byteLength(payload)
    const hasAttachments = (req.attachments?.length ?? 0) > 0
    const maxBodyBytes = this.opts.maxBodyBytes ?? DEFAULT_RUN_BODY_LIMIT_BYTES
    if (payloadBytes > maxBodyBytes) {
      // The executor would answer 413 after the whole body was uploaded; say why before sending.
      sink.fail(runTooLargeMessage(payloadBytes, hasAttachments, maxBodyBytes))
      return
    }
    const connectTimeoutMs = this.opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      abort.abort()
    }, connectTimeoutMs)

    let res: Response
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: this.headers({ 'content-type': 'application/json', accept: 'application/x-ndjson' }),
        body: payload,
        signal: abort.signal
      })
    } catch (err) {
      sink.fail(
        timedOut
          ? `Исполнитель ${label(this.opts.kind)} (${url}) не ответил за ` +
            `${Math.round(connectTimeoutMs / 1000)} с — ход остановлен.`
          : describeTransportError(this.opts.kind, url, err)
      )
      return
    } finally {
      clearTimeout(timer)
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '')
      if (res.status === 409 && text.includes('tool_transit_unavailable')) {
        if (retryTransit) return 'transit_refused'
        this.opts.transit?.refused?.()
      }
      sink.fail(res.status === 413
        ? runTooLargeMessage(payloadBytes, hasAttachments)
        : describeHttpError(this.opts.kind, url, res.status, text))
      return
    }
    if (!res.body) {
      sink.fail(describeBrokenStream(this.opts.kind))
      return
    }

    let sawExit = false
    try {
      const stream = Readable.fromWeb(res.body as never)
      for await (const line of createInterface({ input: stream })) {
        const ev = parseRunnerLine(line)
        if (!ev) continue
        if (ev.t === 'webCost') {
          if (req.webConversationId) web.cost += ev.usd
          continue
        }
        this.opts.onFrame?.(ev)
        if (ev.t === 'out') sink.line(ev.s)
        else if (ev.t === 'err') sink.stderrChunk(ev.s)
        else {
          sawExit = true
          sink.exit(ev.code)
        }
      }
    } catch (err) {
      // Отменённый ход сюда тоже попадает (AbortError), но приёмник уже отключён.
      sink.fail(describeStreamFailure(this.opts.kind, err))
      return
    }
    // Поток закончился без exit: исполнитель упал или сеть порвалась — иначе ход
    // остался бы висеть до перезапуска сервера.
    if (!sawExit) sink.fail(describeBrokenStream(this.opts.kind))
  }

  /** DELETE /v1/run/:id — исполнитель гасит свой CLI. Ошибки отмены не важны. */
  private async requestCancel(runId: string): Promise<void> {
    const fetchImpl = this.opts.fetchImpl ?? globalThis.fetch
    // Отмена не должна висеть на мёртвом исполнителе: свой короткий дедлайн.
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), 5_000)
    try {
      await fetchImpl(runnerCancelUrl(this.opts.baseUrl, runId), {
        method: 'DELETE',
        headers: this.headers(),
        signal: abort.signal
      })
    } catch {
      /* исполнитель сам убьёт осиротевший ран по таймауту чтения потока */
    } finally {
      clearTimeout(timer)
    }
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return this.opts.token ? { ...extra, authorization: `Bearer ${this.opts.token}` } : extra
  }
}
