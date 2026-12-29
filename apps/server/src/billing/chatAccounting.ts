import { exhaustedPeriod } from './periodLimits.js'
import type { BillingPublicTransport } from '../billingBridge.js'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { LlmBillingSession, LlmAccountingContext, LlmClient, LlmStreamHandlers } from '@voicechat/shared'
import type { BillingReservation } from '@sislexa/sdk'
import { RemoteLlmClient } from '../llm/remoteClient.js'
import { AccountingStore, type AccountingJob } from './accountingStore.js'
import { BillingSessions } from './sessions.js'
import { estimatePrices, receiptSettlement } from './usage.js'

interface Transport { url: string; fetchImpl: typeof fetch }
export interface ChatAccountingOptions {
  periodBilling?: BillingPublicTransport | undefined
  store: AccountingStore
  sessions: BillingSessions
  billing: Transport
  environmentId: string
  /** Public chat Stop hides output while the dispatched executor finishes its paid work. */
  finishStoppedChatInBackground?: boolean
  resolveRunner(target: AccountingJob['target']): Promise<RemoteLlmClient | undefined>
  /** The user has no unsettled operation left (a held public chat queue may continue). */
  onUserSettled?: (userId: string) => void
  now?: () => number
  logAdmissionFailure?: (entry: { reason: string; status: number }) => void
}
export interface AccountingTurn {
  modelApi?: boolean
  /** Public run id of a model API call; lets the caller ask for the run's actual cost later. */
  modelApiRunId?: string
  onOperation?: (operationId: string) => void
  onDispatch?: (operationId: string) => void
  onAdmissionError?: (status: number, reason: string) => void
  application?: import('@voicechat/shared').ChatApplicationAttribution
  authorize?: () => Promise<void>
  delegatedAuthorization?: () => Promise<{ authorization: string; principal: { userId: string; tenantId: string; delegationId: string } }>
  login: string
  session?: LlmBillingSession
  originModuleId: string
  engineId?: string
}
class AdmissionError extends Error {
  constructor(readonly status: number, readonly reason: string) { super(reason) }
}
export const ACCOUNTING_PENDING_MESSAGE = 'Дождитесь завершения текущего ответа и учёта его стоимости, прежде чем отправлять новый запрос.'
const messages: Record<string, string> = {
  execution_cost_not_bounded: 'Для этого тарифа нужен исполнитель с жёстким ограничением стоимости. Текущий CLI его не поддерживает.',
  request_limit_reached: 'Достигнут лимит запросов вашего тарифа.',
  concurrency_limit_reached: 'Достигнут лимит одновременно выполняемых запросов. Дождитесь завершения текущих.',
  budget_exhausted: 'Бюджет на этот месяц исчерпан.',
  weekly_user_budget_exhausted: 'Недельный лимит исчерпан. Следующий период начнётся в понедельник.',
  monthly_user_budget_exhausted: 'Месячный лимит исчерпан. Следующий период начнётся первого числа.',
  daily_user_budget_exhausted: 'Дневной лимит расходов исчерпан. Новые запросы будут доступны после начала следующих суток.',
  daily_user_operation_active: ACCOUNTING_PENDING_MESSAGE
}

/** A single durable outbox bridges Core, Billing and executor receipts without sharing their databases. */
export class ChatAccounting {
  private active = new Set<string>()
  private reconciling = new Map<string, Promise<void>>()
  private admissions = new Set<Promise<void>>()
  private executions = new Set<Promise<void>>()
  private stopping = false
  private now: () => number
  constructor(private opts: ChatAccountingOptions) { this.now = opts.now ?? Date.now }
  stopsInBackground(originModuleId: string, delegated: boolean): boolean {
    return this.opts.finishStoppedChatInBackground === true && originModuleId === 'chat' && !delegated
  }
  hasPendingUser(userId: string): boolean {
    return this.opts.store.pending().some(job => job.session.userId === userId)
  }
  private async call<T>(path: string, body?: unknown, authorization?: string, delegated = false): Promise<T> {
    const response = await this.opts.billing.fetchImpl(this.opts.billing.url+'/v1/billing/'+path, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(authorization ? { 'x-sislexa-user-authorization': authorization } : {}),
        ...(delegated ? { 'x-sislexa-delegated-billing': '1' } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const result = await response.json() as T & { error?: string }
    if (!response.ok) throw new AdmissionError(response.status, result.error ?? 'billing_unavailable')
    return result
  }
  private context(job: AccountingJob): LlmAccountingContext {
    const r = job.reservation!
    return { operationId: job.id, reservationId: r.id, userId: job.session.userId,
      tenantId: job.session.tenantId, environmentId: this.opts.environmentId, originModuleId: job.originModuleId,
      // The runner accepts application attribution only from a managed service token of Core. The model API
      // must also work over a master runner token, and its token attribution already lives in the Billing
      // reservation and the Core outbox, so the runner context of a model API run stays unattributed.
      ...(job.application && !job.modelApi ? { application: job.application } : {}) }
  }
  private assertReservation(job: AccountingJob, r: BillingReservation): void {
    if (r.operationId !== job.id || r.userId !== job.session.userId || r.tenantId !== job.session.tenantId ||
      r.environmentId !== this.opts.environmentId || r.actorClientId !== 'core' || r.originModuleId !== job.originModuleId ||
      r.executionBound !== 'unbounded' || !r.id ||
      !isDeepStrictEqual((r as BillingReservation & { application?: AccountingJob['application'] }).application, job.application)) {
      throw Error('billing_principal_mismatch')
    }
  }
  wrap(client: LlmClient, turn: AccountingTurn): LlmClient {
    return { send: (request, handlers) => {
      let cancelled = false, inner: ReturnType<LlmClient['send']> | undefined, job: AccountingJob | undefined
      // A model API run is always text-only, so it is safe to let it finish after its caller left. Killing the
      // CLI instead leaves a receipt without final usage: the reservation turns `uncertain` and the unsettled
      // job occupies the token's concurrency slot forever.
      const backgroundStop = turn.modelApi === true || this.stopsInBackground(turn.originModuleId, !!turn.application || !!turn.delegatedAuthorization)
      let terminal = false
      let finishExecution: (() => void) | undefined
      let execution: Promise<void> | undefined
      const error = (message: string) => { if (!cancelled) handlers.onError(message) }
      const complete = async (fn: () => void) => {
        if (terminal) return
        terminal = true
        try {
          if (job) {
            this.active.delete(job.id)
            try { await this.reconcile(job.id) } catch { /* The durable outbox retries independently. */ }
          }
          if (!cancelled) fn()
        } finally {
          finishExecution?.()
          if (execution) this.executions.delete(execution)
        }
      }
      const admission = (async () => {
        try {
          if (this.stopping) throw Error('accounting_stopping')
          if (!(client instanceof RemoteLlmClient) || !await client.accountingReady()) {
            throw Error('accounting_runner_required')
          }
          const delegated = await turn.delegatedAuthorization?.()
          const authorization = delegated?.authorization ?? this.opts.sessions.authorization(turn.login, turn.session)
          const principal = delegated?.principal ?? turn.session
          if (delegated && (!turn.application || turn.application.delegationId !== delegated.principal.delegationId)) {
            throw Error('billing_principal_mismatch')
          }
          if (!authorization || !principal) {
            this.opts.logAdmissionFailure?.({ reason: 'user_session_required', status: 401 })
            turn.onAdmissionError?.(401, 'user_session_required')
            error('Для запуска очереди нужно восстановить исходную сессию входа. Откройте чат в ней или отправьте запрос заново.'); return
          }
          if (cancelled) return
          await turn.authorize?.()
          const id = randomUUID()
          job = { id, modelApi: turn.modelApi, ...(turn.modelApiRunId ? { modelApiRunId: turn.modelApiRunId } : {}), createdAt: this.now(), application: turn.application, login: turn.login, session: { ...principal }, originModuleId: turn.originModuleId,
            input: { operationId: id, maxMicroUsd: 0, executionBound: 'unbounded', expiresAt: this.now()+60_000 },
            target: { ...client.accountingTarget, ...(turn.engineId ? { engineId: turn.engineId } : {}) },
            model: request.model, prices: estimatePrices(request.model), state: 'admitting' }
          this.active.add(id); this.opts.store.save(job)
          turn.onOperation?.(id)
          const admitted = await this.call<BillingReservation>('reservations', { ...job.input, application: job.application, originModuleId: turn.originModuleId }, authorization, !!delegated)
          this.assertReservation(job, admitted)
          job.reservation = admitted; job.state = 'reserved'; this.opts.store.save(job)
          if (cancelled) return
          if (!delegated && this.opts.periodBilling) {
            const reason = await exhaustedPeriod(this.opts.periodBilling, authorization, principal.tenantId)
            if (reason) throw new AdmissionError(402, reason)
          }
          if (cancelled) return
          job.state = 'claiming'; this.opts.store.save(job)
          await turn.authorize?.()
          const refreshed = await turn.delegatedAuthorization?.()
          if (delegated && (!refreshed || !isDeepStrictEqual(refreshed.principal, principal))) throw Error('billing_principal_mismatch')
          const started = await this.call<BillingReservation & { transitioned: boolean }>('reservations/'+admitted.id+'/start', {}, refreshed?.authorization ?? authorization, !!delegated)
          this.assertReservation(job, started)
          if (!started.transitioned || started.state !== 'running') throw Error('billing_claim_not_acquired')
          if (cancelled) return
          // This durable boundary distinguishes a never-dispatched start from possibly incurred work.
          await turn.authorize?.()
          const dispatchAuthority = await turn.delegatedAuthorization?.()
          if (delegated && (!dispatchAuthority || !isDeepStrictEqual(dispatchAuthority.principal, principal))) throw Error('billing_principal_mismatch')
          if (cancelled) return
          job.state = 'dispatching'; this.opts.store.save(job)
          if (backgroundStop) {
            execution = new Promise(resolve => { finishExecution = resolve })
            this.executions.add(execution)
          }
          const forwarded: LlmStreamHandlers = {
            onDelta: text => { if (!cancelled) handlers.onDelta(text) },
            onSession: id => { if (!cancelled) handlers.onSession(id) },
            onInit: info => { if (!cancelled) handlers.onInit?.(info) },
            onActivity: entry => { if (!cancelled) handlers.onActivity?.(entry) },
            onUsage: usage => { if (!cancelled) handlers.onUsage?.(usage) },
            onCalls: calls => { if (!cancelled) handlers.onCalls?.(calls) },
            onDone: (text, meta) => { void complete(() => handlers.onDone(text, meta)) },
            onError: message => { void complete(() => handlers.onError(message)) } }
          turn.onDispatch?.(job.id)
          inner = client.send({ ...request, accounting: this.context(job) }, forwarded)
        } catch (failure) {
          // Never log arbitrary error messages, request bodies, credentials or URLs.
          const candidate = failure instanceof Error ? failure.message : ''
          const knownReasons = ['accounting_runner_required', 'accounting_stopping', 'billing_principal_mismatch', 'billing_claim_not_acquired',
            'billing_unavailable', 'user_session_required', 'delegation_denied', 'component_access_denied', ...Object.keys(messages)]
          const reason = knownReasons.includes(candidate) ? candidate : 'accounting_unavailable'
          this.opts.logAdmissionFailure?.({ reason, status: failure instanceof AdmissionError ? failure.status : 503 })
          turn.onAdmissionError?.(failure instanceof AdmissionError ? failure.status : 503,
            failure instanceof AdmissionError ? failure.reason : 'accounting_unavailable')
          if (job && job.state === 'admitting' && failure instanceof AdmissionError && failure.status >= 400 && failure.status < 500) {
            job.state = 'done'; this.opts.store.save(job)
          }
          error(failure instanceof AdmissionError ? messages[failure.reason] ?? 'Сервис учёта отклонил запуск. Проверьте доступ или повторите позже.' :
            'Не удалось подтвердить учёт расхода. Запрос не будет запущен повторно автоматически.')
        } finally {
          if (job && (!inner || (cancelled && !backgroundStop))) {
            this.active.delete(job.id)
            try { await this.reconcile(job.id) } catch { /* Restart retries the durable outbox. */ }
          }
          if (!inner) {
            finishExecution?.()
            if (execution) this.executions.delete(execution)
          }
        }
      })()
      this.admissions.add(admission)
      void admission.finally(() => { this.admissions.delete(admission) }).catch(() => {})
      return { cancel: () => {
        if (cancelled) return
        cancelled = true
        if (terminal) return
        if (backgroundStop && inner) return
        inner?.cancel()
        if (job && inner) { this.active.delete(job.id); void this.reconcile(job.id).catch(() => {}) }
      } }
    } }
  }
  /** Raw provider calls share Billing admission and the durable token spending outbox. */
  async provider(turn: AccountingTurn, target: AccountingJob['target']) {
    const authorization = this.opts.sessions.authorization(turn.login, turn.session)
    if (this.stopping || !authorization || !turn.session) throw new AdmissionError(503, 'accounting_unavailable')
    const id = randomUUID()
    const job: AccountingJob = { id, providerProxy: true, modelApi: true, createdAt: this.now(),
      login: turn.login, session: { ...turn.session }, originModuleId: turn.originModuleId,
      application: turn.application, target, model: '', state: 'admitting',
      input: { operationId: id, maxMicroUsd: 0, executionBound: 'unbounded', expiresAt: this.now() + 60_000 } }
    this.active.add(id)
    this.opts.store.save(job)
    try {
      const admitted = await this.call<BillingReservation>('reservations', { ...job.input,
        application: job.application, originModuleId: job.originModuleId }, authorization)
      this.assertReservation(job, admitted)
      job.reservation = admitted; job.state = 'reserved'; this.opts.store.save(job)
      if (this.opts.periodBilling) {
        const reason = await exhaustedPeriod(this.opts.periodBilling, authorization, turn.session.tenantId)
        if (reason) throw new AdmissionError(402, reason)
      }
      job.state = 'claiming'; this.opts.store.save(job)
      const started = await this.call<BillingReservation & { transitioned: boolean }>('reservations/' + admitted.id + '/start', {}, authorization)
      this.assertReservation(job, started)
      if (!started.transitioned || started.state !== 'running') throw Error('billing_claim_not_acquired')
      job.state = 'dispatching'; this.opts.store.save(job)
    } catch (error) {
      this.active.delete(id)
      if (job.state === 'admitting' && error instanceof AdmissionError && error.status < 500) {
        job.state = 'done'; this.opts.store.save(job)
      } else await this.reconcile(id).catch(() => {})
      throw error
    }
    let finished = false
    return async (settlement?: Omit<NonNullable<AccountingJob['settlement']>, 'eventId'>) => {
      if (finished) return
      finished = true
      job.settlement = { eventId: 'provider:' + id, actualMicroUsd: 0, ...settlement }
      job.state = 'settling'; this.opts.store.save(job)
      this.active.delete(id)
      await this.reconcile(id).catch(() => {})
    }
  }
  async reconcileAll(): Promise<void> {
    for (const job of this.opts.store.pending()) {
      if (this.stopping) return
      try { await this.reconcile(job.id) } catch { /* A failed dependency retains the durable hold for the next pass. */ }
    }
  }
  async shutdown(): Promise<void> {
    this.stopping = true
    await Promise.allSettled([...this.admissions])
    // Do not close the outbox while a stopped public turn still needs its final receipt.
    await Promise.allSettled([...this.executions])
    await Promise.allSettled([...this.reconciling.values()])
    for (const job of this.opts.store.pending()) {
      try { await this.reconcile(job.id) } catch { /* Restart continues from this outbox. */ }
    }
    await Promise.allSettled([...this.reconciling.values()])
  }
  reconcile(id: string): Promise<void> {
    if (this.active.has(id)) return Promise.resolve()
    const pending = this.reconciling.get(id)
    if (pending) return pending
    const work = this.reconcileInside(id).finally(() => { this.reconciling.delete(id) }).then(() => {
      const job = this.opts.store.get(id)
      if (job?.state === 'done' && !this.hasPendingUser(job.session.userId)) this.opts.onUserSettled?.(job.session.userId)
    })
    this.reconciling.set(id, work)
    return work
  }
  private async reconcileInside(id: string): Promise<void> {
    const job = this.opts.store.get(id)
    if (!job || job.state === 'done') return
    if (!job.reservation) {
      // Admission may have reached Billing, but Core never attempted /start in this state.
      if (job.input.expiresAt <= this.now()) { job.state = 'done'; this.opts.store.save(job) }
      return
    }
    const path = 'reservations/'+job.reservation.id
    const current = await this.call<BillingReservation>(path)
    this.assertReservation(job, current)
    if (current.state === 'settled' || current.state === 'released') {
      job.state = 'done'; this.opts.store.save(job); return
    }
    if (job.state === 'reserved' || job.state === 'claiming') {
      if (current.state === 'reserved') await this.call(path+'/release', {})
      else await this.call(path+'/settle', { eventId: 'no-spawn:'+job.id, actualMicroUsd: 0 })
      job.state = 'done'; this.opts.store.save(job); return
    }
    if (!job.settlement && this.opts.store.predatesSettlement(job)) {
      job.settlement = { eventId: 'unsettled-before-accounting:'+job.id, actualMicroUsd: 0 }
      job.state = 'settling'; this.opts.store.save(job)
    }
    if (!job.settlement) {
      // Interrupted raw streams have no executor receipt; retain an uncertain hold for reconciliation.
      if (job.providerProxy) return
      const runner = await this.opts.resolveRunner(job.target)
      if (!runner || runner.accountingTarget.baseUrl !== job.target.baseUrl || runner.accountingTarget.kind !== job.target.kind) return
      const context = this.context(job), receipt = await runner.executionReceipt(context)
      if (receipt.version !== 1 || receipt.runId !== job.id || receipt.kind !== job.target.kind ||
        // The runner returns a receipt only to the credential that started the run and rebinds
        // `originModuleId` to that credential (`master`, or the application of a managed service token such as
        // `core` or `chat-production`). Its value therefore names Core's own credential, not the product module.
        !receipt.context?.originModuleId ||
        Object.entries(context).some(([key, value]) => key !== 'originModuleId' &&
          !isDeepStrictEqual(receipt.context?.[key as keyof LlmAccountingContext], value))) throw Error('execution_receipt_mismatch')
      if (receipt.state === 'not_started') job.settlement = { eventId: 'no-spawn:'+job.id, actualMicroUsd: 0 }
      else {
        const settlement = receiptSettlement(receipt, job.model, job.prices)
        if (settlement) job.settlement = { eventId: 'usage:'+job.id, ...settlement }
        // The executor process ended on its own and reported no final usage (a rejected model, a failed turn).
        // Nothing can ever price it, and an eternal hold blocks the user and the token slot; close it free.
        // A receipt that is `uncertain` (the runner restarted mid-run) still keeps its hold.
        else if (receipt.state === 'finished' && receipt.finalUsage === false) job.settlement = { eventId: 'no-usage:'+job.id, actualMicroUsd: 0 }
        else {
          if ((receipt.state === 'uncertain' || receipt.state === 'finished') && current.state === 'running') await this.call(path+'/uncertain', {})
          return
        }
      }
      job.state = 'settling'; this.opts.store.save(job)
    }
    await this.call(path+'/settle', job.settlement)
    job.state = 'done'; this.opts.store.save(job)
  }
}
