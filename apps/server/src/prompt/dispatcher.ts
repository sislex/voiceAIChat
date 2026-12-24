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
  userId: string, allowed: (model: string) => boolean, timeoutMs = TIMEOUT_MS): Promise<CapabilitySelection | null> {
  return new Promise((resolve) => {
    let text = ''
    let settled = false
    const finish = (value: CapabilitySelection | null) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value) } }
    const timer = setTimeout(() => { try { handle?.cancel() } catch { /* the call is already over */ } finish(null) }, timeoutMs)
    timer.unref?.()
    let handle: ReturnType<LlmClient['send']> | undefined
    try {
      handle = client.send(
        { prompt: dispatcherPrompt(capabilities, request), sessionId: null, model, permissionMode: 'plan', executionDisabled: true, userId },
        {
          onSession: async () => {},
          onDelta: async (delta) => { text += delta },
          onDone: async (final) => finish(parseDispatcherAnswer(capabilities, final || text, allowed)),
          onError: async () => finish(null)
        })
    } catch { finish(null) }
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
