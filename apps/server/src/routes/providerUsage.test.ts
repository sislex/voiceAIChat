import { expect, it } from 'vitest'
import { ProviderUsage } from './providerUsage.js'

it('merges fragmented Anthropic usage without summing cumulative output counters', () => {
  const observer = new ProviderUsage('anthropic', true)
  const text = [
    { type: 'message_start', message: { model: 'claude-sonnet-4-5', usage: { input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 10 } } },
    { type: 'message_delta', usage: { output_tokens: 5 } },
    { type: 'message_delta', usage: { output_tokens: 10 } }
  ].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('')
  for (const byte of Buffer.from(text)) observer.push(Buffer.from([byte]))
  expect(observer.finish()?.usage.tokens).toEqual({ inputTokens: 100, outputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 10 })
})
it.each([false, true])('prices OpenAI Responses usage, subtracting cached input (SSE %s)', sse => {
  const observer = new ProviderUsage('openai', sse)
  const response = { model: 'gpt-5.6-sol', usage: { input_tokens: 100, output_tokens: 10, input_tokens_details: { cached_tokens: 20 } } }
  observer.push(Buffer.from(sse ? 'event: response.completed\ndata: ' + JSON.stringify({ type: 'response.completed', response }) + '\n\n' : JSON.stringify(response)))
  expect(observer.finish()?.usage.tokens).toEqual({ inputTokens: 80, outputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 0 })
})
it('does not charge provider errors without usage', () => {
  const observer = new ProviderUsage('anthropic', false)
  observer.push(Buffer.from('{"error":{"type":"overloaded_error"}}'))
  expect(observer.finish()).toBeUndefined()
})
