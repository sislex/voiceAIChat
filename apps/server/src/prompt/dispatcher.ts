import { redact } from '../operator/operatorMcp.js'
import { errorReason } from '../turnRecovery.js'
import type { TurnErrorReason } from '@voicechat/shared'
// The dispatcher of a shared mode: one tool-free model call before the turn that chooses the
// scenario, the skills, the optional instructions to leave out and (through the scenario) the model.
// Like the prompt suggester it keeps no session and never touches the conversation history.

import { dispatcherPrompt, parseDispatcherAnswer, type CapabilitySelection, type LlmClient, type ModeCapabilities } from '@voicechat/shared'

export const DISPATCHER_DEFAULT_MODEL = 'claude:haiku'
/** Requests shorter than this carry nothing to choose from («да», «продолжай»). */
export const DISPATCHER_MIN_REQUEST = 12
const TIMEOUT_MS = 25_000

/** Whether the dispatcher runs for this request at all. */
export function dispatcherApplies(capabilities: ModeCapabilities | null | undefined, request: string): capabilities is ModeCapabilities {
  return !!capabilities?.dispatcher.enabled && request.trim().length >= DISPATCHER_MIN_REQUEST
    && capabilities.skills.length + capabilities.scenarios.length + capabilities.instructions.filter(item => !item.required).length > 0
}

/**
 * Asks the dispatcher model. Null on a timeout, an error or an unreadable answer: the turn then
 * runs with every instruction and the whole catalog, so a broken dispatcher never blocks a turn.
 */
export function dispatchCapabilities(client: LlmClient, model: string, capabilities: ModeCapabilities, request: string,
  userId: string, allowed: (model: string) => boolean, timeoutMs = TIMEOUT_MS,
  observation?: ReturnType<import('../turnStages.js').TurnStages['begin']>, signal?: AbortSignal): Promise<CapabilitySelection | null> {
  return new Promise((resolve) => {
    let text = ''
    let settled = false
    const finish = (value: CapabilitySelection | null, failure: TurnErrorReason = 'unknown') => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', abort)
      clearTimeout(timer)
      if (observation) observation.snapshot.output = JSON.stringify(value)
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
      const prompt = dispatcherPrompt(capabilities, request)
      if (observation) {
        observation.snapshot.input = prompt
        observation.row.inputBytes = Buffer.byteLength(prompt)
      }
      handle = client.send(
        { prompt, sessionId: null, model, permissionMode: 'plan', executionDisabled: true, userId },
        {
          onSession: async () => {},
          onDelta: async (delta) => { text += delta },
          onUsage: observation?.usage,
          onDone: async (final, meta) => {
            if (observation) {
              observation.usage(meta)
              observation.row.outputBytes = Buffer.byteLength(final || text)
            }
            finish(parseDispatcherAnswer(capabilities, final || text, allowed))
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
    ...(off.length ? [`отключено инструкций: ${off.length}`] : []),
    ...(selection.model ? [`модель ${selection.model}`] : [])
  ]
  return `🧭 Диспетчер: ${parts.join('; ')}.`
}
