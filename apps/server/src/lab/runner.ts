import {
  estimateCostUsd, normalizeClaudeModel, isContextToggleable, labLane, sharedModeAvailable,
  type LabExperiment, type LabExperimentSpec, type LabQueue, type LabWaitReason, type LabLane, type LabRun, type LabRunResult, type LabMcpServer, type LabVariant,
  type StageReplaySource, type LlmBillingSession
} from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { setTimeout as sleep } from 'node:timers/promises'
import { runTechnical } from './technical.js'
import { collectChecks } from './behavioral.js'
import { checkCatalog } from './checkCatalog.js'
import { LabEffects, labEffects } from './effects.js'
import { redact } from '../util/redact.js'
import { finishLabCalls, watchLabCalls } from './rehearsal.js'
import { confirmLabSources } from '../studio/labFreshness.js'
import { modeSnapshot } from '../studio/modeCompatibility.js'
import { modeEnvironment } from '../studio/modeEnvironment.js'
import { sharedModeViewer } from '../sharedModes/access.js'
import type { AttemptFiles } from './attemptFiles.js'
import { setCapabilityDraft } from '../prompt/capabilitySource.js'
import { bindReplay, clearReplay, replayInput } from './stageReplay.js'
import { errorReason } from '../turnRecovery.js'
import type { TurnManager } from '../turns.js'
import { Hardware, LabBudget, retryRun, type LabLimits } from './admission.js'

export interface LabDeps {
  limits?: LabLimits
  db: VoiceChatDb
  probeMcp?: (server: LabMcpServer) => Promise<boolean>
  turns: Pick<TurnManager, 'start' | 'cancel' | 'labRolesEnabled'>
  /** Machine of operator variants that name none (`VC_OPERATOR_PROD_AGENT_ID`). */
  prodAgentId?: string
  /** Copies of project files for the attempts of an answer. */
  files?: AttemptFiles
  isOnline?: (agentId: string) => boolean
  cooldownMs?: number
  sandboxRetentionMs?: number
  pollMs?: number
  now?: () => number
}

export interface TrialReservation {
  key: string
  previous: string
  next: (id: string) => string
  demoSource?: boolean
}

export const rolesUnavailable = 'Для режима «С ролями» включите VC_ROLES_MODE и VC_ROLES_EXECUTE'

export interface Lab {
  readonly rolesEnabled?: boolean
  readonly files?: AttemptFiles
  /** `billingSession` is the starter's sign-in session; accounted deployments charge the runs to it. */
  start(userId: string, spec: LabExperimentSpec, billingSession?: LlmBillingSession, source?: StageReplaySource, reservation?: TrialReservation): Promise<LabExperiment>
  queue(userId: string): LabQueue
  cancel(userId: string, experimentId: string): Promise<boolean>
  /** A turn of a run ended with a runner error instead of a reply. */
  turnFailed(conversationId: string, message: string): void
  /** Closes experiments a previous process left running. */
  recover(): Promise<void>
  /** Resolves when no run is active; for tests and shutdown. */
  idle(): Promise<void>
}

function accountLimit(message: string): boolean {
  return errorReason(message) === 'limit_reached' ||
    /\b429\b|insufficient[_ ]quota|quota.*(?:exceeded|exhausted)|(?:hit|reached|exceeded).*limit|out of credits|исчерпан.*лимит/i.test(message)
}

const DEFAULT_TIMEOUT_SECONDS = 300
const ANSWER_LIMIT = 20_000

/**
 * Runs experiments on the server: every run is an ordinary conversation turn, so the log of a run
 * is the conversation itself. Lanes limit concurrent runs per model family across all experiments;
 * runs of a writing task never overlap on one machine.
 */
export function createLab(deps: LabDeps): Lab {
  const now = deps.now ?? Date.now
  const pollMs = deps.pollMs ?? 2000
  const busy: Record<LabLane, number> = { claude: 0, codex: 0, gemma: 0 }
  const hardware = new Hardware(deps.limits)
  const writers = new Set<string>()
  // Repeating a model substitution or a stalled stage would spend the budget twice.
  const terminal = new WeakSet<LabRun>()
  const stopping = new WeakMap<LabEffects, Promise<void>>()
  function stop(effects: LabEffects) {
    const pending = stopping.get(effects)
    if (pending) return pending
    effects.stop()
    const cancellation = deps.turns.cancel(effects.id).catch(() => undefined)
    stopping.set(effects, cancellation)
    return cancellation
  }
  // Conversations of active runs, and the runner errors reported for them.
  const watched = new Map<string, () => void>()
  const failures = new Map<string, string>()
  type State = {
    experiment: LabExperiment
    queue: LabRun[]
    active: Map<string, string | null>
    localPending: Map<string, number>
    budget: LabBudget
    cancelled: boolean
    demoSource?: boolean
    billingSession?: LlmBillingSession
  }
  const experiments = new Map<string, State>()
  const cooldown = { claude: 0, codex: 0, gemma: 0 }
  const timers = new Map<LabLane, ReturnType<typeof setTimeout>>()
  let settled: Array<() => void> = []

  const machineOf = (variant: LabVariant): string =>
    variant.execTarget ?? (variant.assistantMode === 'operator' && deps.prodAgentId ? deps.prodAgentId : 'none')
  const laneOf = (spec: LabExperimentSpec, run: LabRun) => labLane(spec.variants.find(v => v.id === run.variantId)!)

  function pause(lane: LabLane): void {
    const ms = deps.cooldownMs ?? 900_000
    cooldown[lane] = now() + ms
    clearTimeout(timers.get(lane))
    const arm = (delay: number) => {
      const timer = setTimeout(wake, Math.min(delay, 2_147_483_647))
      timer.unref()
      timers.set(lane, timer)
    }
    function wake() {
      const remaining = cooldown[lane] - now()
      if (remaining > 0) {
        arm(remaining)
        return
      }
      timers.delete(lane)
      schedule()
    }
    arm(ms)
  }

  function blocked(state: State, run: LabRun, lane: LabLane): LabWaitReason | undefined {
    const spec = state.experiment.spec
    const budget = lane !== 'gemma' && state.budget.blocked(run)
    if (budget) return budget
    if (cooldown[lane] > now()) return 'account_limit'
    if (lane !== 'gemma' && spec.localFirst && state.localPending.has(run.taskId)) return 'local_first'
    if (busy[lane] >= hardware.lane(lane, spec)) return 'lane_busy'
    const machine = machineOf(spec.variants.find(v => v.id === run.variantId)!)
    if (hardware.busy(machine)) return 'machine_busy'
    if (spec.tasks.find(t => t.id === run.taskId)?.writes && writers.has(machine)) return 'lane_busy'
    return undefined
  }

  function queue(userId: string): LabQueue {
    const info = (lane: LabLane): LabQueue['lanes'][LabLane] => ({
      busy: busy[lane], limit: hardware.lane(lane), queued: [],
      cooldownUntil: cooldown[lane] > now() ? cooldown[lane] : null
    })
    const snapshot: LabQueue = { lanes: { claude: info('claude'), codex: info('codex'), gemma: info('gemma') }, experiments: [] }
    for (const state of experiments.values()) {
      if (state.experiment.userId !== userId || state.cancelled) continue
      const { spec, id } = state.experiment
      snapshot.experiments.push({ experimentId: id, spentUsd: state.budget.spent,
        remainingUsd: spec.budgetUsd == null ? null : Math.max(0, spec.budgetUsd - state.budget.spent - state.budget.reserved) })
      for (const run of state.queue) {
        const lane = laneOf(spec, run)
        snapshot.lanes[lane].queued.push({ experimentId: id, runId: run.id, taskId: run.taskId,
          variantId: run.variantId, reason: blocked(state, run, lane) ?? 'lane_busy' })
      }
    }
    return snapshot
  }

  function notifyIdle(): void {
    if (!experiments.size) { const waiting = settled; settled = []; waiting.forEach(resolve => resolve()) }
  }

  function schedule(): void {
    for (const state of experiments.values()) {
      if (state.cancelled) continue
      for (const run of [...state.queue]) {
        const { spec } = state.experiment
        const lane = laneOf(spec, run)
        const reason = blocked(state, run, lane)
        const skip = reason === 'budget_exhausted'
        if (reason && !skip) continue
        const task = spec.tasks.find(item => item.id === run.taskId)!
        const machine = machineOf(spec.variants.find(item => item.id === run.variantId)!)
        state.queue.splice(state.queue.indexOf(run), 1)
        if (!skip) {
          busy[lane]++
          hardware.change(machine, 1)
          if (lane !== 'gemma') state.budget.reserve(run)
          if (task.writes) writers.add(machine)
        }
        state.active.set(run.id, null)
        const work = skip
          ? finish(run, 'skipped', { reason: 'budget_exhausted', error: 'budget_exhausted' })
          : execute(state, run).catch(error => {
              const message = error instanceof Error ? error.message : String(error)
              const details = error as { code?: string; status?: number; reason?: string } | null
              if (accountLimit([message, details?.code, details?.status, details?.reason].join(' '))) markLimit(run, lane)
              return finish(run, 'error', { error: message })
            })
        void work.finally(async () => {
          // Last-resort cleanup if finalization itself failed.
          if (run.conversationId) await labEffects(run.conversationId)?.close(0, async () => {})
          if (!skip) {
            busy[lane]--
            hardware.change(machine, -1)
            if (task.writes) writers.delete(machine)
          }
          let retry = false
          if (!state.cancelled && run.status === 'error' && !terminal.has(run) && !run.result.retryOf &&
              (lane === 'gemma' || state.budget.blocked(run) !== 'budget_exhausted')) {
            const next = retryRun(run, now())
            // A failed insert must not strand the original run in the active set.
            next.id = await deps.db.chat.enqueueLabRun(run.experimentId, next).catch(() => '')
            if (next.id) {
              if (state.cancelled) await finish(next, 'cancelled', {})
              else { state.queue.push(next); retry = true }
            }
          }
          if (lane === 'gemma' && !retry) {
            const left = state.localPending.get(run.taskId)! - 1
            if (left) state.localPending.set(run.taskId, left)
            else state.localPending.delete(run.taskId)
          }
          if (run.conversationId) {
            watched.delete(run.conversationId)
            failures.delete(run.conversationId)
          }
          state.active.delete(run.id)
          if (!state.queue.length && !state.active.size) {
            if (!state.cancelled) await deps.db.chat.setLabExperimentStatus(state.experiment.id, 'finished').catch(() => undefined)
            experiments.delete(state.experiment.id)
          }
          schedule()
          notifyIdle()
        })
      }
    }
  }

  function markLimit(run: LabRun, lane: LabLane): void {
    if (run.result.reason === 'limit_reached') return
    run.result.reason = 'limit_reached'
    pause(lane)
  }

  /** Run id → its copy of the project files. */
  const copies = new Map<string, Awaited<ReturnType<AttemptFiles['open']>>>()
  /** Run id → conversation that holds a capabilities draft. */
  const drafts = new Map<string, string>()
  async function finish(run: LabRun, status: LabRun['status'], result: LabRunResult): Promise<void> {
    result.checks ??= run.result.checks
    const state = experiments.get(run.experimentId)
    const { machineId, queuedAt, retryOf } = run.result
    Object.assign(result, { machineId, queuedAt, retryOf })
    if (state?.cancelled) status = 'cancelled'
    const effects = run.conversationId && labEffects(run.conversationId)
    if (effects) {
      const immediate = status === 'cancelled' || status === 'error'
      if (immediate) await stop(effects)
      if (run.result.roles) {
        result.roles = run.result.roles
        result.costUsd ??= run.result.costUsd
      }
      result.isolation = await effects.close(immediate ? 0 : deps.sandboxRetentionMs ?? 0, async () => {
        await deps.db.chat.updateLabRun(run.id, { status, result: redact(result) })
      })
    }
    if (state && run.conversationId && (status === 'error' || status === 'cancelled')) {
      // A refused or interrupted turn may have usage but no completed reply.
      const history = await deps.db.chat.turnStages(state.experiment.userId, run.conversationId).catch(() => null)
      if (history?.limits?.stopReason === 'limit_reached' ||
          history?.stages.some(stage => stage.errorReason === 'limit_reached')) {
        markLimit(run, laneOf(state.experiment.spec, run))
      }
      const spend = history?.limits?.used.costUsd
      if (result.costUsd == null && spend != null && spend > 0) result.costUsd = spend
    }
    if (run.result.reason === 'limit_reached') {
      result.reason = 'limit_reached'
      result.error ??= 'limit_reached'
      if (status !== 'cancelled') status = 'error'
    }
    // TurnManager has already converted cumulative Claude usage to a per-turn delta.
    state?.budget.settle(run, result.costUsd)
    if (state?.cancelled) status = 'cancelled'
    run.status = status
    if (run.result.historyMessages !== undefined) {
      result.historyMessages = run.result.historyMessages
      result.historyTruncated = run.result.historyTruncated
    }
    if (run.conversationId && run.source) clearReplay(run.conversationId)
    if (run.conversationId && !result.toolCalls) {
      const calls = finishLabCalls(run.conversationId, [])
      if (calls.length) result.toolCalls = calls
    }
    const copy = copies.get(run.id)
    copies.delete(run.id)
    const files = await copy?.close()
    if (files) result.files = files
    // The draft of the variant lived for this run only.
    const drafted = drafts.get(run.id)
    if (drafted) { setCapabilityDraft(drafted, null); drafts.delete(run.id) }
    result.isolation ??= { sandbox: true, blockedEffects: [], cleaned: !run.conversationId }
    await deps.db.chat.updateLabRun(run.id, { status, finishedAt: now(), result: redact(result) }).catch(() => undefined)
  }

  async function execute(state: State, run: LabRun): Promise<void> {
    const { experiment } = state
    const { spec, userId } = experiment
    const variant = spec.variants.find(item => item.id === run.variantId)!
    const task = spec.tasks.find(item => item.id === run.taskId)!
    const recordHistory = (count: number) => {
      if (run.source) return
      run.result.historyMessages = count
      run.result.historyTruncated = Boolean(task.truncated || count < (task.history?.length ?? 0))
    }
    recordHistory(0)
    let machine = machineOf(variant)
    if (variant.assistantMode === 'operator' && (await deps.db.identity.getUser(userId))?.role !== 'admin')
      return finish(run, 'error', { error: 'Режим оператора доступен администратору' })
    if (machine !== 'none') {
      const allowed = await deps.db.machines.canUseAgent(userId, machine, spec.projectId)
      if (!allowed || (deps.isOnline && !deps.isOnline(machine))) {
        if (!spec.trial || !spec.rehearsal)
          return finish(run, 'error', { error: (allowed ? 'Машина не в сети: ' : 'Машина недоступна пользователю: ') + machine })
        // Access may have changed while the repeat waited in the queue.
        machine = 'none'
        run.result.machineId = machine
      }
    }
    // Check ownership, retention and eviction again after waiting for a lane.
    const replay = run.source ? replayInput(await deps.db.chat.replaySnapshot(userId, run.source), variant.capabilities) : undefined
    if (typeof replay === 'string') return finish(run, 'error', { error: replay })
    if (state.cancelled) return finish(run, 'cancelled', {})
    const source = spec.answer?.files, workshop = spec.answer?.workshop
    const title = `Лаборатория · ${spec.name} · ${task.title} · ${variant.title ?? variant.id}`.slice(0, 120)
    const conversation = await deps.db.chat.createConversation(userId, title, source || workshop ? 'make' : null, spec.projectId, undefined, state.billingSession?.tenantId)
    run.conversationId = conversation.id
    state.active.set(run.id, conversation.id)
    const sandbox = await LabEffects.create(conversation.id, !!spec.rehearsal, !!replay, machine === 'none' ? undefined : variant.execTarget, state.demoSource,
      machine === 'none' ? undefined : await deps.db.machines.agentName(machine) ?? undefined)
    if (source) {
      try { copies.set(run.id, await deps.files!.open(userId, conversation.id, source, spec.answer!.turnId)) }
      catch (error) { return finish(run, 'error', { error: error instanceof Error ? error.message : String(error) }) }
      sandbox.copy = { number: source.number }
    }
    if (workshop) {
      try { copies.set(run.id, await deps.files!.openWorkshop(spec.answer!.conversationId, conversation.id, workshop.snapshotId)) }
      catch (error) { return finish(run, 'error', { error: 'Копия файлов не создана: ' + (error instanceof Error ? error.message : String(error)) }) }
      sandbox.workshop = true
    }
    sandbox.liveReads = !!spec.trial
    // The repeat is not a conversation of the user: it never shows up among the open ones.
    if (spec.trial) await deps.db.chat.archiveLabConversation(userId, conversation.id)
    if (state.cancelled) return finish(run, 'cancelled', {})
    const startedAt = now()
    const taskSeconds = task.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS
    const stage = replay ? 'model' : state.demoSource ? 'read demo.txt' : undefined
    const deadline = startedAt + Math.min(taskSeconds, stage ? 60 : taskSeconds) * 1000
    const timedOut = () => {
      if (stage || variant.processing === 'roles') terminal.add(run)
      return finish(run, 'error', { durationMs: now() - startedAt,
        error: stage ? `Истекло время ожидания этапа ${stage}` : 'Истекло время ожидания модели' })
    }
    await deps.db.chat.updateLabRun(run.id, { status: 'running', conversationId: conversation.id, startedAt })
    // New conversations may start in another mode by default; a variant always names its own.
    if ((conversation.processing ?? 'normal') !== (variant.processing ?? 'normal')) await deps.db.chat.setConversationProcessing(userId, conversation.id, variant.processing ?? 'normal')
    await deps.db.chat.setConversationExecTarget(userId, conversation.id, machine, machine === 'none' ? undefined : spec.trial?.workdir ?? undefined, undefined, variant.provider, variant.model)
    // The mode is read again: it may have been changed or withdrawn since the experiment was created.
    const sharedMode = variant.sharedModeId ? await deps.db.settings.getSharedMode(variant.sharedModeId) : null
    if (variant.sharedModeId && (!sharedMode || !sharedModeAvailable(sharedMode, await sharedModeViewer(deps.db, userId))))
      return finish(run, 'error', { error: 'Общий мод недоступен: ' + variant.sharedModeId })
    await deps.db.chat.setConversationAssistantMode(userId, conversation.id, workshop ? 'make' : variant.assistantMode, sharedMode?.id ?? null)
    const disabled = [...new Set([...(sharedMode?.disabled ?? []), ...(variant.disabledContext ?? [])])].filter(isContextToggleable)
    if (disabled.length) await deps.db.chat.replaceConversationDisabledContext(userId, conversation.id, disabled, userId)
    if (!replay && variant.capabilities) { setCapabilityDraft(conversation.id, variant.capabilities); drafts.set(run.id, conversation.id) }
    const prompt = redact(variant.extraInstructions ? `${variant.extraInstructions.trim()}\n\n${task.prompt}` : task.prompt)
    // The turn reads its prompt from the stored message, as with a message typed in the chat.
    const clock = new Date(startedAt)
    const time = `${String(clock.getHours()).padStart(2, '0')}:${String(clock.getMinutes()).padStart(2, '0')}`
    for (const { role, text } of task.history ?? []) {
      await deps.db.chat.addMessage(userId, conversation.id, role === 'user' ? 'u0' : 'ai', redact(text), time)
    }
    const message = await deps.db.chat.addMessage(userId, conversation.id, 'u0', prompt, time, undefined, undefined, machine)
    // An unanswered form in the copied history would hold the turn: in the source the request came after it.
    const form = await deps.db.chat.pendingUserInput(userId, conversation.id)
    if (form) await deps.db.chat.answerPendingUserInput(userId, conversation.id, form.id, message.id, true)
    if (replay) bindReplay(conversation.id, message.id, { ...replay, source: run.source })
    if (state.cancelled) return finish(run, 'cancelled', {})
    const catalog = task.checks.length ? await checkCatalog(deps.db, userId) : new Map()
    if (state.cancelled) return finish(run, 'cancelled', {})
    watchLabCalls(conversation.id)
    const onLimitReached = () => markLimit(run, labLane(variant))
    watched.set(conversation.id, onLimitReached)
    let claimCheck: LabRunResult['claimCheck']
    const snapshot = sharedMode && sharedMode.createdBy === userId && !sharedMode.archived
      ? modeSnapshot(sharedMode, await modeEnvironment(deps.db, userId)) : undefined
    const startTurn = deps.turns.start({ labRun: true, ...(spec.trial ? { servicePaid: true } : {}),
      ...(spec.trial?.attachments?.length && spec.answer ? { attachments: spec.trial.attachments, attachmentSource: spec.answer.conversationId } : {}), ...(source && variant.id.startsWith('direct.') ? { labDirect: true } : {}),
      onLabRoles(roles, costUsd) { Object.assign(run.result, { roles, costUsd }) },
      skipProjectSync: true, onLimitReached, onHistorySent: recordHistory, onClaimCheck: value => { claimCheck = value }, userId, conversationId: conversation.id, messageId: message.id, segments: [{ speakerId: 0, text: prompt }], execTarget: machine,
      ...(state.billingSession ? { billingSession: state.billingSession } : {}) })

    // Cancellation must also release a lane while runner admission is pending.
    const signal = sandbox.abort.signal
    let wake!: () => void
    const cancelled = new Promise<void>(resolve => { wake = resolve })
    const timeout = new AbortController()
    signal.addEventListener('abort', wake, { once: true })
    try {
      if (signal.aborted) wake()
      const admission = await Promise.race([startTurn.then(() => 'started'), cancelled,
        sleep(Math.max(0, deadline - now()), 'timeout', { signal: timeout.signal }).catch(() => undefined)])
      if (admission === 'timeout') return timedOut()
    } finally {
      timeout.abort()
      signal.removeEventListener('abort', wake)
    }
    for (;;) {
      await sleep(pollMs, undefined, { signal: sandbox.abort.signal }).catch(() => undefined)
      if (state.cancelled) {
        return finish(run, 'cancelled', { durationMs: now() - startedAt, error: 'Опыт остановлен' })
      }
      // A turn the runner refused saves no reply: report its error instead of waiting for the deadline.
      const failure = failures.get(conversation.id)
      if (failure !== undefined) {
        await finish(run, 'error', { durationMs: now() - startedAt, error: `Модель не запустилась: ${failure}`.slice(0, 500) })
        break
      }
      const messages = await deps.db.chat.listMessages(userId, conversation.id)
      const reply = messages.at(-1)
      // The turn saves the reply with its duration once it has ended, however it ended.
      if (reply && reply.role === 'ai' && (reply.meta?.durationMs != null || reply.meta?.interrupted || reply.meta?.stopped)) {
        // Tool activity is stored beside the message, not in its history row.
        if (variant.processing === 'roles' && reply.meta?.plan?.stages.some(stage => stage.access === 'write')) {
          terminal.add(run)
          await finish(run, 'error', { durationMs: now() - startedAt, error: reply.text, costUsd: reply.meta.costUsd })
          break
        }
        const service = await deps.db.chat.messageServiceData(userId, conversation.id, reply.id)
        // The deployment answers with another model when the requested one is not allowed there; such a
        // reply says nothing about the variant, so it is an error, not a result.
        const fallback = /^⚠️ Модель «[^»]+» недоступна; выбрана «([^»]+)»/.exec(reply.text)
        const checks = await collectChecks(deps.db, userId, run, task.checks, sharedMode, catalog,
          reply.text, service?.activity ?? reply.meta?.activity ?? [], claimCheck)
        const { toolCalls } = checks
        const model = reply.meta?.resolvedModel || fallback?.[1] || reply.meta?.model
        // The CLI reports a 1M-context model without its `[1m]` suffix.
        const bare = (id: string) => id.replace(/\[1m\]$/, '')
        const mismatch = run.result.roles?.answeredBy !== 'dispatcher' && model && bare(model) !== bare(variant.model) && !(variant.provider === 'claude' &&
          (variant.model === 'default' || variant.model === normalizeClaudeModel(model)))
        // Codex turns carry tokens but no price: estimate it from the price list when the model is known.
        const estimated = reply.meta?.costUsd == null && reply.meta?.claudeSessionCostUsd == null &&
          (reply.meta?.inputTokens != null || reply.meta?.outputTokens != null || reply.meta?.cacheReadTokens != null ||
            reply.meta?.cacheCreationTokens != null) ? estimateCostUsd(model ?? variant.model, {
          inputTokens: reply.meta?.inputTokens, outputTokens: reply.meta?.outputTokens,
          cacheReadTokens: reply.meta?.cacheReadTokens, cacheCreationTokens: reply.meta?.cacheCreationTokens }) : undefined
        const result: LabRunResult = {
          ...(snapshot ? { modeSnapshot: snapshot } : {}),
          durationMs: reply.meta?.durationMs ?? now() - startedAt,
          costUsd: reply.meta?.costUsd ?? estimated,
          ...(estimated != null ? { costEstimated: true } : {}),
          inputTokens: reply.meta?.inputTokens, outputTokens: reply.meta?.outputTokens, cacheReadTokens: reply.meta?.cacheReadTokens,
          model, answer: reply.text.slice(0, ANSWER_LIMIT), toolCalls, checks: checks.results, ...(claimCheck ? { claimCheck } : {}),
          ...(reply.meta?.interrupted || reply.meta?.stopped ? { error: 'Ход прерван' } : {})
        }
        if (fallback || mismatch) {
          terminal.add(run)
          result.error = `Модель ${variant.model} здесь недоступна; ответила ${model}`
        }
        await finish(run, result.error ? 'error' : checks.passed ? 'passed' : 'failed', result)
        if (!result.error && !state.cancelled && !run.source && !variant.capabilities && checks.passed && checks.results.length) {
          await confirmLabSources(deps.db, userId, conversation.id, sharedMode, result.costUsd ?? 0).catch(() => undefined)
        }
        break
      }
      if (now() > deadline) {
        await timedOut()
        break
      }
    }
    watched.delete(conversation.id)
    failures.delete(conversation.id)
    if (spec.keepConversations === false) await deps.db.chat.deleteConversation(userId, conversation.id).catch(() => undefined)
    else await deps.db.chat.archiveLabConversation(userId, conversation.id).catch(() => undefined)
  }

  return {
    rolesEnabled: deps.turns.labRolesEnabled,
    files: deps.files,
    queue,
    async start(userId, spec, billingSession, source, reservation) {
      if (spec.variants.some(v => v.processing && v.processing !== 'normal') && !deps.turns.labRolesEnabled) throw Error(rolesUnavailable)
      if (source && (!spec.rehearsal || spec.projectId || spec.variants.some(v =>
        v.assistantMode !== 'chat' || v.sharedModeId || machineOf(v) !== 'none'))) throw Error('invalid_replay')
      const planned: Array<Pick<LabRun, 'taskId' | 'variantId' | 'attempt' | 'source' | 'result'>> = []
      for (let attempt = 1; attempt <= (spec.repeats ?? 1); attempt++)
        for (const task of spec.tasks) for (const variant of spec.variants) planned.push({ ...(source ? { source } : {}), taskId: task.id, variantId: variant.id, attempt, result: { machineId: machineOf(variant) } })
      const budget = new LabBudget(spec, spec.budgetUsd == null ? [] : await deps.db.chat.recentLabCosts(userId))
      const experiment = reservation
        ? await deps.db.chat.createStudioTrial(userId, redact(spec), planned, reservation)
        : await deps.db.chat.createLabExperiment(userId, redact(spec), planned)
      const pending = await runTechnical(deps, experiment, await deps.db.chat.listLabRuns(experiment.id), now)
      if (!pending.length) {
        await deps.db.chat.setLabExperimentStatus(experiment.id, 'finished')
        return { ...experiment, status: 'finished', finishedAt: now() }
      }
      const localPending = new Map<string, number>()
      for (const run of pending) {
        if (laneOf(spec, run) === 'gemma') localPending.set(run.taskId, (localPending.get(run.taskId) ?? 0) + 1)
      }
      experiments.set(experiment.id, { experiment, demoSource: reservation?.demoSource,
        queue: pending, localPending, budget, active: new Map(), cancelled: false, ...(billingSession ? { billingSession } : {}) })
      schedule()
      return experiment
    },
    async cancel(userId, experimentId) {
      const experiment = await deps.db.chat.getLabExperiment(userId, experimentId)
      if (!experiment) return false
      const state = experiments.get(experimentId)
      if (state) {
        state.cancelled = true
        state.queue.length = 0
        await Promise.all([...state.active.values()].map(async id => {
          if (!id) return
          const effects = labEffects(id)
          if (effects) await stop(effects)
          else await deps.turns.cancel(id).catch(() => undefined)
        }))
      }
      await deps.db.chat.setLabExperimentStatus(experimentId, 'cancelled')
      if (!state?.active.size) {
        experiments.delete(experimentId)
        await deps.db.chat.closeOpenLabRuns(experimentId, 'cancelled', 'Опыт остановлен')
        notifyIdle()
      } else {
        // Active runs notice the flag on their next poll; queued ones are closed here.
        const active = new Set(state.active.keys())
        for (const run of await deps.db.chat.listLabRuns(experimentId))
          if (run.status === 'queued' && !active.has(run.id)) await deps.db.chat.updateLabRun(run.id, { status: 'cancelled', finishedAt: now(), result: { ...run.result, error: 'Опыт остановлен', isolation: { sandbox: true, blockedEffects: [], cleaned: true } } })
      }
      return true
    },
    turnFailed(conversationId, message) {
      const onLimit = watched.get(conversationId)
      if (!onLimit) return
      if (accountLimit(message)) onLimit()
      failures.set(conversationId, message)
    },
    async recover() {
      for (const experiment of await deps.db.chat.listRunningLabExperiments()) {
        if (experiments.has(experiment.id)) continue
        await deps.db.chat.closeOpenLabRuns(experiment.id, 'error', 'Сервер перезапущен во время опыта')
        await deps.db.chat.setLabExperimentStatus(experiment.id, 'cancelled')
      }
    },
    idle() {
      return experiments.size ? new Promise(resolve => { settled.push(resolve) }) : Promise.resolve()
    }
  }
}
