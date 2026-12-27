import { describe, expect, it, vi } from 'vitest'
import { parseModeCapabilities, type LlmClient, type LlmRequest, type LlmStreamHandlers, type ModeCapabilities } from '@voicechat/shared'
import { dispatchCapabilities, dispatcherApplies, dispatcherModel, dispatcherNotice } from './dispatcher.js'

const capabilities = (parseModeCapabilities({
  instructions: [{ id: 'numbers', title: 'Числа', text: 'Называй числа.' }],
  skills: [{ id: 'prod', title: 'Прод', when: 'состояние прода', text: 'prod_status' }],
  scenarios: [{ id: 'ship', title: 'Выпуск', when: 'довести dev до прода', steps: ['release_ship'], done: 'done', models: ['codex:sol'] }],
  dispatcher: { enabled: true, model: '' }
}) as { value: ModeCapabilities }).value

const client = (answer: (handlers: LlmStreamHandlers, req: LlmRequest) => void, cancel = vi.fn()): LlmClient & { cancel: typeof cancel } => ({
  cancel, send: (req, handlers) => { queueMicrotask(() => answer(handlers, req)); return { cancel } }
})

describe('capability dispatcher', () => {
  it('runs only for an enabled dispatcher, a real request and something to choose', () => {
    expect(dispatcherApplies(capabilities, 'выложи dev на прод')).toBe(true)
    expect(dispatcherApplies(capabilities, 'да')).toBe(false)
    expect(dispatcherApplies({ ...capabilities, dispatcher: { enabled: false, model: '' } }, 'выложи dev на прод')).toBe(false)
    expect(dispatcherApplies(undefined, 'выложи dev на прод')).toBe(false)
  })

  it('uses the model of the mode, then Luna, then Haiku', () => {
    expect(dispatcherModel('claude:sonnet', () => true)).toBe('claude:sonnet')
    expect(dispatcherModel('', () => true)).toBe('codex:gpt-6-luna')
    expect(dispatcherModel('codex:closed', model => model !== 'codex:closed')).toBe('codex:gpt-6-luna')
    expect(dispatcherModel('', model => model.startsWith('claude:'))).toBe('claude:haiku')
    expect(dispatcherModel('', () => false)).toBeUndefined()
  })

  it('asks a tool-free model and returns its checked choice', async () => {
    const seen: LlmRequest[] = []
    const selection = await dispatchCapabilities(client((handlers, req) => {
      seen.push(req)
      handlers.onDone('{"scenario":"ship","skills":["prod"],"instructionsOff":["numbers"]}')
    }), 'haiku', capabilities, 'выложи dev на прод', 'u1', model => model === 'codex:sol')
    expect(selection).toEqual({ scenarioId: 'ship', skillIds: ['prod'], instructionsOff: ['numbers'], model: 'codex:sol' })
    expect(seen[0]).toMatchObject({ model: 'haiku', sessionId: null, executionDisabled: true, permissionMode: 'plan', userId: 'u1', reasoningEffort: 'low' })
    expect(dispatcherNotice(capabilities, selection!)).toBe('🧭 Диспетчер: сценарий «Выпуск»; навыки: Прод; отключено инструкций: 1; модель codex:sol.')
  })

  it('keeps the full set when the model fails, answers nonsense or is silent', async () => {
    expect(await dispatchCapabilities(client(handlers => handlers.onError('boom')), 'haiku', capabilities, 'выложи dev на прод', 'u1', () => true)).toBeNull()
    expect(await dispatchCapabilities(client(handlers => handlers.onDone('готово')), 'haiku', capabilities, 'выложи dev на прод', 'u1', () => true)).toBeNull()
    const silent = client(() => {})
    expect(await dispatchCapabilities(silent, 'haiku', capabilities, 'выложи dev на прод', 'u1', () => true, 5)).toBeNull()
    expect(silent.cancel).toHaveBeenCalled()
  })
})
