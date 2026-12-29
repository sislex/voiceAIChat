import { describe, expect, it } from 'vitest'
import type { ModelCall, TurnMeta } from '@voicechat/shared'
import { createClaudeSink, createCodexSink } from './sinks.js'

const assistant = (id: string, input: number, cacheRead: number, cacheCreation: number) => JSON.stringify({
  type: 'assistant',
  message: { id, content: [], usage: { input_tokens: input, output_tokens: 5, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheCreation } }
})

it('carries only the final Codex model input across a cumulative turn.completed frame', async () => {
  let meta: TurnMeta | undefined
  const sink = createCodexSink({
    onSession: async () => {}, onDelta: async () => {}, onError: async () => {},
    onDone: async (_text, value) => { meta = value }
  })
  for (const input_tokens of [160_000, 190_000]) {
    await sink.line(JSON.stringify({ type: 'event_msg', payload: {
      type: 'token_count', info: { last_token_usage: { input_tokens, cached_input_tokens: 110_000 } }
    } }))
  }
  await sink.line(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 13_500_000, cached_input_tokens: 13_370_000 } }))
  expect(meta).toMatchObject({ contextInputTokens: 190_000, inputTokens: 13_500_000 })
})

describe('createClaudeSink', () => {
  it('reports the input of the last model call beside the cumulative result usage', async () => {
    let meta: TurnMeta | undefined
    let calls: ModelCall[] = []
    const sink = createClaudeSink({
      onCalls: value => { calls = value },
      onSession: async () => {}, onDelta: async () => {}, onError: async () => {},
      onDone: async (_text, value) => { meta = value }
    })
    await sink.line(assistant('m1', 2, 31_000, 1_000))
    await sink.line(assistant('m2', 2, 32_000, 4_000))
    await sink.line(assistant('m3', 2, 36_000, 3_000))
    await sink.line(JSON.stringify({
      type: 'result', subtype: 'success', result: 'ok', session_id: 's', num_turns: 3,
      usage: { input_tokens: 6, output_tokens: 15, cache_read_input_tokens: 99_000, cache_creation_input_tokens: 8_000 }
    }))
    expect(meta?.contextInputTokens).toBe(39_002)
    // Every message of the model is one call, whatever number of lines it took.
    expect(calls).toMatchObject([
      { inputTokens: 2, cacheReadTokens: 31_000, cacheCreationTokens: 1_000 }, { cacheReadTokens: 32_000 }, { cacheReadTokens: 36_000, cacheCreationTokens: 3_000 }
    ])
    expect((meta?.inputTokens ?? 0) + (meta?.cacheReadTokens ?? 0) + (meta?.cacheCreationTokens ?? 0)).toBe(107_006)
  })
})
