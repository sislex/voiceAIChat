import {
  LAB_PARALLEL, estimateCostUsd, isContextToggleable, labLane, runLabChecks, sharedModeAvailable,
  type LabExperiment, type LabExperimentSpec, type LabLane, type LabRun, type LabRunResult, type LabToolCall, type LabVariant,
  type StageReplaySource, type LlmBillingSession
} from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { finishLabCalls, watchLabCalls } from './rehearsal.js'
import { sharedModeViewer } from '../sharedModes/access.js'
import { setCapabilityDraft } from '../prompt/capabilitySource.js'
import { bindReplay, clearReplay, replayInput } from './stageReplay.js'
import type { TurnManager } from '../turns.js'

export interface LabDeps {
  db: VoiceChatDb
  turns: Pick<TurnManager, 'start' | 'cancel'>
  /** Machine of operator variants that name none (`VC_OPERATOR_PROD_AGENT_ID`). */
  prodAgentId?: string
  isOnline?: (agentId: string) => boolean
  pollMs?: number
  now?: () => number
}

export interface Lab {
  /** `billingSession` is the starter's sign-in session; accounted deployments charge the runs to it. */
  start(userId: string, spec: LabExperimentSpec, billingSession?: LlmBillingSession, source?: StageReplaySource): Promise<LabExperiment>
  cancel(userId: string, experimentId: string): Promise<boolean>
  /** A turn of a run ended with a runner error instead of a reply. */
  turnFailed(conversationId: string, message: string): void
  /** Closes experiments a previous process left running. */
  recover(): Promise<void>
  /** Resolves when no run is active; for tests and shutdown. */
  idle(): Promise<void>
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
  const writers = new Set<string>()
  // Conversations of active runs, and the runner errors reported for them.
  const watched = new Set<string>()
  const failures = new Map<string, string>()
  const experiments = new Map<string, { experiment: LabExperiment; queue: LabRun[]; active: Map<string, string | null>; cancelled: boolean; billingSession?: LlmBillingSession }>()
  let settled: Array<() => void> = []

  const machineOf = (variant: LabVariant): string =>
    variant.execTarget ?? (variant.assistantMode === 'operator' && deps.prodAgentId ? deps.prodAgentId : 'none')

  function schedule(): void {
    for (const state of experiments.values()) {
      if (state.cancelled) continue
      for (const run of [...state.queue]) {
        const variant = state.experiment.spec.variants.find(item => item.id === run.variantId)!
        const task = state.experiment.spec.tasks.find(item => item.id === run.taskId)!
        const lane = labLane(variant)
        const machine = machineOf(variant)
        // Local models share one machine; an experiment that measures parallel load raises their limit itself.
        const limit = lane === 'gemma' ? state.experiment.spec.localParallel ?? LAB_PARALLEL.gemma : LAB_PARALLEL[lane]
        if (busy[lane] >= limit) continue
        if (task.writes && writers.has(machine)) continue
        state.queue.splice(state.queue.indexOf(run), 1)
        busy[lane]++
        if (task.writes) writers.add(machine)
        state.active.set(run.id, null)
        void execute(state, run).catch(error => finish(run, 'error', { error: error instanceof Error ? error.message : String(error) }))
          .finally(async () => {
            busy[lane]--
            if (task.writes) writers.delete(machine)
            state.active.delete(run.id)
            if (!state.queue.length && !state.active.size) {
              experiments.delete(state.experiment.id)
              if (!state.cancelled) await deps.db.chat.setLabExperimentStatus(state.experiment.id, 'finished').catch(() => undefined)
            }
            schedule()
            if (!experiments.size) { const waiting = settled; settled = []; waiting.forEach(resolve => resolve()) }
          })
      }
    }
  }

  /** Run id → conversation that holds a capabilities draft. */
  const drafts = new Map<string, string>()
  async function finish(run: LabRun, status: LabRun['status'], result: LabRunResult): Promise<void> {
    if (run.result.historyMessages !== undefined) {
      result.historyMessages = run.result.historyMessages
      result.historyTruncated = run.result.historyTruncated
    }
    if (run.source && run.conversationId) clearReplay(run.conversationId)
    if (run.conversationId && !result.toolCalls) {
      const calls = finishLabCalls(run.conversationId, [])
      if (calls.length) result.toolCalls = calls
    }
    // The draft of the variant lived for this run only.
    const drafted = drafts.get(run.id)
    if (drafted) { setCapabilityDraft(drafted, null); drafts.delete(run.id) }
    await deps.db.chat.updateLabRun(run.id, { status, finishedAt: now(), result }).catch(() => undefined)
  }

  async function execute(state: { experiment: LabExperiment; active: Map<string, string | null>; cancelled: boolean; billingSession?: LlmBillingSession }, run: LabRun): Promise<void> {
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
    const machine = machineOf(variant)
    if (variant.assistantMode === 'operator' && (await deps.db.identity.getUser(userId))?.role !== 'admin')
      return finish(run, 'error', { error: 'Режим оператора доступен администратору' })
    if (machine !== 'none') {
      if (!await deps.db.machines.canUseAgent(userId, machine, spec.projectId)) return finish(run, 'error', { error: 'Машина недоступна пользователю: ' + machine })
      if (deps.isOnline && !deps.isOnline(machine)) return finish(run, 'error', { error: 'Машина не в сети: ' + machine })
    }
    // Check ownership, retention and eviction again after waiting for a lane.
    const replay = run.source ? replayInput(await deps.db.chat.replaySnapshot(userId, run.source), variant.capabilities) : undefined
    if (typeof replay === 'string') return finish(run, 'error', { error: replay })
    if (state.cancelled) return finish(run, 'cancelled', {})
    const title = `Лаборатория · ${spec.name} · ${task.title} · ${variant.title ?? variant.id}`.slice(0, 120)
    const conversation = await deps.db.chat.createConversation(userId, title, null, spec.projectId)
    run.conversationId = conversation.id
    state.active.set(run.id, conversation.id)
    const startedAt = now()
    await deps.db.chat.updateLabRun(run.id, { status: 'running', conversationId: conversation.id, startedAt })
    await deps.db.chat.setConversationExecTarget(userId, conversation.id, machine, undefined, undefined, variant.provider, variant.model)
    // The mode is read again: it may have been changed or withdrawn since the experiment was created.
    const sharedMode = variant.sharedModeId ? await deps.db.settings.getSharedMode(variant.sharedModeId) : null
    if (variant.sharedModeId && (!sharedMode || !sharedModeAvailable(sharedMode, await sharedModeViewer(deps.db, userId))))
      return finish(run, 'error', { error: 'Общий мод недоступен: ' + variant.sharedModeId })
    await deps.db.chat.setConversationAssistantMode(userId, conversation.id, variant.assistantMode, sharedMode?.id ?? null)
    const disabled = [...new Set([...(sharedMode?.disabled ?? []), ...(variant.disabledContext ?? [])])].filter(isContextToggleable)
    if (disabled.length) await deps.db.chat.replaceConversationDisabledContext(userId, conversation.id, disabled, userId)
    if (!replay && variant.capabilities) { setCapabilityDraft(conversation.id, variant.capabilities); drafts.set(run.id, conversation.id) }
    const prompt = variant.extraInstructions ? `${variant.extraInstructions.trim()}\n\n${task.prompt}` : task.prompt
    // The turn reads its prompt from the stored message, as with a message typed in the chat.
    const clock = new Date(startedAt)
    const time = `${String(clock.getHours()).padStart(2, '0')}:${String(clock.getMinutes()).padStart(2, '0')}`
    for (const { role, text } of task.history ?? []) {
      await deps.db.chat.addMessage(userId, conversation.id, role === 'user' ? 'u0' : 'ai', text, time)
    }
    const message = await deps.db.chat.addMessage(userId, conversation.id, 'u0', prompt, time, undefined, undefined, machine)
    if (replay) bindReplay(conversation.id, message.id, replay)
    if (spec.rehearsal) watchLabCalls(conversation.id)
    watched.add(conversation.id)
    let claimCheck: LabRunResult['claimCheck']
    await deps.turns.start({ onHistorySent: recordHistory, onClaimCheck: value => { claimCheck = value }, userId, conversationId: conversation.id, messageId: message.id, segments: [{ speakerId: 0, text: prompt }], execTarget: machine,
      ...(state.billingSession ? { billingSession: state.billingSession } : {}) })

    const deadline = startedAt + (task.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, pollMs))
      if (state.cancelled) {
        await deps.turns.cancel(conversation.id).catch(() => undefined)
        return finish(run, 'cancelled', { error: 'Опыт остановлен' })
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
        const service = await deps.db.chat.messageServiceData(userId, conversation.id, reply.id)
        const activity: LabToolCall[] = (service?.activity ?? reply.meta?.activity ?? []).filter(entry => entry.kind === 'tool_use')
          .map(entry => ({ tool: entry.tool || entry.summary.slice(0, 80), summary: entry.summary.slice(0, 300) }))
        // The deployment answers with another model when the requested one is not allowed there; such a
        // reply says nothing about the variant, so it is an error, not a result.
        const fallback = /^⚠️ Модель «[^»]+» недоступна; выбрана «([^»]+)»/.exec(reply.text)
        const toolCalls = finishLabCalls(conversation.id, activity)
        const checks = runLabChecks(task.checks, reply.text, toolCalls, claimCheck, !!run.source)
        const model = fallback?.[1] || reply.meta?.resolvedModel || reply.meta?.model
        // Codex turns carry tokens but no price: estimate it from the price list when the model is known.
        const estimated = reply.meta?.costUsd == null ? estimateCostUsd(model, {
          inputTokens: reply.meta?.inputTokens, outputTokens: reply.meta?.outputTokens,
          cacheReadTokens: reply.meta?.cacheReadTokens, cacheCreationTokens: reply.meta?.cacheCreationTokens }) : undefined
        const result: LabRunResult = {
          durationMs: reply.meta?.durationMs ?? now() - startedAt, costUsd: reply.meta?.costUsd ?? estimated,
          ...(estimated != null ? { costEstimated: true } : {}),
          inputTokens: reply.meta?.inputTokens, outputTokens: reply.meta?.outputTokens, cacheReadTokens: reply.meta?.cacheReadTokens,
          model, answer: reply.text.slice(0, ANSWER_LIMIT), toolCalls, checks: checks.results, ...(claimCheck ? { claimCheck } : {}),
          ...(reply.meta?.interrupted || reply.meta?.stopped ? { error: 'Ход прерван' } : {})
        }
        if (fallback) result.error = `Модель ${variant.model} здесь недоступна; ответила ${fallback[1]}`
        await finish(run, result.error ? 'error' : checks.passed ? 'passed' : 'failed', result)
        break
      }
      if (now() > deadline) {
        await deps.turns.cancel(conversation.id).catch(() => undefined)
        await finish(run, 'error', { durationMs: now() - startedAt, error: 'Истекло время ожидания модели' })
        break
      }
    }
    watched.delete(conversation.id)
    failures.delete(conversation.id)
    if (spec.keepConversations === false) await deps.db.chat.deleteConversation(userId, conversation.id).catch(() => undefined)
    else await deps.db.chat.archiveLabConversation(userId, conversation.id).catch(() => undefined)
  }

  return {
    async start(userId, spec, billingSession, source) {
      if (source && (!spec.rehearsal || spec.projectId || spec.variants.some(v =>
        v.assistantMode !== 'chat' || v.sharedModeId || machineOf(v) !== 'none'))) throw Error('invalid_replay')
      const planned: Array<Pick<LabRun, 'taskId' | 'variantId' | 'attempt' | 'source'>> = []
      for (let attempt = 1; attempt <= (spec.repeats ?? 1); attempt++)
        for (const task of spec.tasks) for (const variant of spec.variants) planned.push({ ...(source ? { source } : {}), taskId: task.id, variantId: variant.id, attempt })
      const experiment = await deps.db.chat.createLabExperiment(userId, spec, planned)
      experiments.set(experiment.id, { experiment, queue: await deps.db.chat.listLabRuns(experiment.id), active: new Map(), cancelled: false, ...(billingSession ? { billingSession } : {}) })
      schedule()
      return experiment
    },
    async cancel(userId, experimentId) {
      const experiment = await deps.db.chat.getLabExperiment(userId, experimentId)
      if (!experiment) return false
      const state = experiments.get(experimentId)
      if (state) { state.cancelled = true; state.queue.length = 0 }
      await deps.db.chat.setLabExperimentStatus(experimentId, 'cancelled')
      if (!state?.active.size) {
        experiments.delete(experimentId)
        await deps.db.chat.closeOpenLabRuns(experimentId, 'cancelled', 'Опыт остановлен')
      } else {
        // Active runs notice the flag on their next poll; queued ones are closed here.
        const active = new Set(state.active.keys())
        for (const run of await deps.db.chat.listLabRuns(experimentId))
          if (run.status === 'queued' && !active.has(run.id)) await deps.db.chat.updateLabRun(run.id, { status: 'cancelled', finishedAt: now(), result: { error: 'Опыт остановлен' } })
      }
      return true
    },
    turnFailed(conversationId, message) {
      if (watched.has(conversationId)) failures.set(conversationId, message)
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
