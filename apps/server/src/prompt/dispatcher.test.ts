import { describe, expect, it, vi } from 'vitest'
import { parseModeCapabilities, type LlmClient, type LlmRequest, type LlmStreamHandlers, type ModeCapabilities } from '@voicechat/shared'
import { TurnStages } from '../turnStages.js'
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
    expect(selection).toEqual({ scenarioId: 'ship', skillIds: ['prod'], instructionsOff: ['numbers'] })
    expect(seen[0]).toMatchObject({ model: 'haiku', sessionId: null, executionDisabled: true, permissionMode: 'plan', userId: 'u1', reasoningEffort: 'low',
      textOnly: true, systemPromptMode: 'replace', prompt: 'Просьба пользователя:\nвыложи dev на прод' })
    // The catalog and the answer format travel as instructions, not as a message of the user.
    expect(seen[0].systemPrompt).toContain('- prod — Прод: состояние прода')
    expect(seen[0].systemPrompt).toMatch(/^Ты диспетчер[\s\S]+Верни только JSON[^\n]+$/)
    expect(dispatcherNotice(capabilities, selection!)).toBe('🧭 Диспетчер: сценарий «Выпуск»; навыки: Прод; отключено инструкций: 1.')
  })

  it('counts cached input of a Codex call once', async () => {
    const stage = new TurnStages('c', 't', async () => {}, () => {}).begin('dispatcher')
    stage.row.model = 'gpt-6-luna'
    const thread = { inputTokens: 9723, outputTokens: 35, cacheReadTokens: 3968, cacheCreationTokens: 0 }
    await dispatchCapabilities(client(handlers => {
      handlers.onUsage?.({ ...thread, codexThreadUsage: thread } as never)
      handlers.onDone('{"scenario":null,"skills":[],"instructionsOff":[]}', { ...thread, codexThreadUsage: thread })
    }), 'gpt-6-luna', capabilities, 'выложи dev на прод', 'u1', () => true, 1000, stage)
    expect(stage.row).toMatchObject({ inputTokens: 5755, cacheReadTokens: 3968, outputTokens: 35 })
  })

  it('keeps the full set when the model fails, answers nonsense or is silent', async () => {
    expect(await dispatchCapabilities(client(handlers => handlers.onError('boom')), 'haiku', capabilities, 'выложи dev на прод', 'u1', () => true)).toBeNull()
    expect(await dispatchCapabilities(client(handlers => handlers.onDone('готово')), 'haiku', capabilities, 'выложи dev на прод', 'u1', () => true)).toBeNull()
    const silent = client(() => {})
    expect(await dispatchCapabilities(silent, 'haiku', capabilities, 'выложи dev на прод', 'u1', () => true, 5)).toBeNull()
    expect(silent.cancel).toHaveBeenCalled()
  })
})
