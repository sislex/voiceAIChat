import { modelDecision, skippedDispatch } from './dispatchRanking.js'
import { redact } from '../operator/operatorMcp.js'
import { errorReason } from '../turnRecovery.js'
import { runUsage } from '../llm/runUsage.js'
import type { TurnErrorReason } from '@voicechat/shared'
// The dispatcher of a shared mode: one tool-free model call before the turn that chooses the
// scenario, the skills and the optional instructions to leave out.
// Like the prompt suggester it keeps no session and never touches the conversation history.

import { dispatchRequest, dispatcherPrompt, parseDispatcherAnswer, type CapabilitySelection, type LlmClient, type ModeCapabilities } from '@voicechat/shared'

export const DISPATCHER_DEFAULT_MODEL = 'codex:gpt-6-luna'
/** Used when neither the model of the mode nor the default is available to the user. */
export const DISPATCHER_FALLBACK_MODEL = 'claude:haiku'

/** Model of the dispatcher call: the mode's own choice, then the default, then the fallback. */
export function dispatcherModel(configured: string, usable: (model: string) => boolean): string | undefined {
  return [configured, DISPATCHER_DEFAULT_MODEL, DISPATCHER_FALLBACK_MODEL].find(value => value && usable(value))
}
/** Requests shorter than this carry nothing to choose from («да», «продолжай»). */
export const DISPATCHER_MIN_REQUEST = 12
const TIMEOUT_MS = 25_000

/** Whether the dispatcher runs for this request at all. */
export function dispatcherApplies(capabilities: ModeCapabilities | null | undefined, request: string): capabilities is ModeCapabilities {
  return !!capabilities?.dispatcher.enabled && request.trim().length >= DISPATCHER_MIN_REQUEST
    && capabilities.skills.length + capabilities.scenarios.length + capabilities.instructions.filter(item => !item.required).length > 0
}

/** Classify a skipped stage without changing dispatch eligibility. */
export function dispatchSkipDecision(mode: ModeCapabilities | null | undefined, request: string,
  context: { lab: boolean; followUp: boolean; hasConversation: boolean }) {
  return skippedDispatch(request.length,
    context.lab ? 'lab_run'
      : context.followUp ? 'follow_up'
      : !context.hasConversation ? 'error'
      : !mode?.dispatcher.enabled ? 'disabled_in_mode'
      : request.trim().length < DISPATCHER_MIN_REQUEST ? 'follow_up'
      : !dispatcherApplies(mode, request) ? 'no_scenarios' : 'error')
}

/**
 * Asks the dispatcher model. Null on a timeout, an error or an unreadable answer: the turn then
 * runs with every instruction and the whole catalog, so a broken dispatcher never blocks a turn.
 */
export function dispatchCapabilities(client: LlmClient, model: string, capabilities: ModeCapabilities, request: string,
  userId: string, allowed: (model: string) => boolean, timeoutMs = TIMEOUT_MS,
  observation?: ReturnType<import('../turnStages.js').TurnStages['begin']>, signal?: AbortSignal,
  diagnostics?: import('@voicechat/shared').DispatchRecheckRequest, builtin?: (id: string) => string): Promise<CapabilitySelection | null> {
  return new Promise((resolve) => {
    let text = ''
    let settled = false
    const finish = (value: CapabilitySelection | null, failure: TurnErrorReason = 'unknown') => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', abort)
      clearTimeout(timer)
      if (observation) {
        observation.snapshot.output = JSON.stringify(value)
        try {
          observation.row.decision = modelDecision(capabilities, request, value, diagnostics)
        } catch { /* Diagnostics cannot prevent the turn from settling. */ }
      }
      observation?.finish(value ? 'completed' : failure === 'cancelled' ? 'cancelled' : 'error', value ? undefined : failure)
      resolve(value)
    }
    const timer = setTimeout(() => {
      finish(null, 'timeout')
      try { handle?.cancel() } catch { /* The call already ended. */ }
    }, timeoutMs)
    timer.unref?.()
    let handle: ReturnType<LlmClient['send']> | undefined
    const abort = () => {
      finish(null, 'cancelled')
      try { handle?.cancel() } catch { /* Already closed. */ }
    }
    if (signal?.aborted) return abort()
    signal?.addEventListener('abort', abort, { once: true })
    try {
      const prompt = dispatcherPrompt(capabilities, request, builtin?.('builtin.dispatch.rules'))
      // The catalog and the answer format are instructions; only the request belongs to the user.
      const question = 'Просьба пользователя:\n' + dispatchRequest(capabilities, request)
      const system = prompt.slice(0, -question.length).trimEnd()
      if (observation) {
        Object.assign(observation.snapshot, { system, input: question })
        observation.row.request = { history: false, userMessage: true, answerFormat: true, ...(capabilities.dispatcher.outline && { outline: false }) }
        observation.row.inputBytes = Buffer.byteLength(prompt)
      }
      handle = client.send(
        { prompt: question, systemPrompt: system, systemPromptMode: 'replace', textOnly: true, sessionId: null, model, reasoningEffort: 'low', permissionMode: 'plan', executionDisabled: true, userId },
        {
          onSession: async () => {},
          onDelta: async (delta) => { text += delta },
          onUsage: data => observation?.usage(runUsage(data)),
          onCalls: calls => { if (observation) observation.row.calls = calls },
          onDone: async (final, meta) => {
            if (observation) {
              observation.usage(runUsage(meta))
              observation.row.outputBytes = Buffer.byteLength(final || text)
            }
            const selection = parseDispatcherAnswer(capabilities, final || text, allowed, request)
            if (observation?.row.request && selection?.outline) observation.row.request.outline = true
            finish(selection)
          },
          onError: async message => {
            if (!settled && observation) observation.row.errorMessage = redact(message).slice(0, 2048)
            finish(null, errorReason(message))
          }
        })
    } catch (error) {
      if (observation) observation.row.errorMessage = redact(String(error)).slice(0, 2048)
      finish(null, 'runner_unavailable')
    }
  })
}

/** One line for the reader of the conversation: what the dispatcher chose. */
export function dispatcherNotice(capabilities: ModeCapabilities, selection: CapabilitySelection): string {
  const scenario = capabilities.scenarios.find(item => item.id === selection.scenarioId)
  const skills = capabilities.skills.filter(item => selection.skillIds.includes(item.id)).map(item => item.title)
  const off = capabilities.instructions.filter(item => selection.instructionsOff.includes(item.id)).map(item => item.title)
  const parts = [
    scenario ? `сценарий «${scenario.title}»` : 'без сценария',
    ...(skills.length ? [`навыки: ${skills.join(', ')}`] : []),
    ...(off.length ? [`отключено инструкций: ${off.length}`] : [])
  ]
  return `🧭 Диспетчер: ${parts.join('; ')}.`
}
