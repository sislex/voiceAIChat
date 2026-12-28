import { expect, it } from 'vitest'
import type { LlmRequest } from '@voicechat/shared'
import { LlmKbReranker } from './reranker.js'

it('ranks sections with the given small model and no tools', async () => {
  let sent: LlmRequest | undefined
  const reranker = new LlmKbReranker({ send(request, handlers) { sent = request; queueMicrotask(() => handlers.onDone('{"selected":["a","unknown"]}')); return { cancel() {} } } }, 'gpt-6-luna')
  expect(await reranker.rerank('q', [{ chunkId: 'a' }] as never, 3)).toEqual(['a'])
  expect(sent).toMatchObject({ model: 'gpt-6-luna', textOnly: true, executionDisabled: true, systemPromptMode: 'replace', reasoningEffort: 'low' })
})
