import { describe, expect, it, vi } from 'vitest'
import { instructionContextId, type LlmClient, type LlmRequest, type LlmStreamHandlers } from '@voicechat/shared'
import { leanOmissions, makeFlow, makeFlowClient } from './makeFlow.js'

function start(input: string, patch: Partial<LlmRequest> = {}, plan = false) {
  const calls: { request: LlmRequest; handlers: LlmStreamHandlers; cancel: () => void }[] = []
  const client: LlmClient = {
    send(request, handlers) {
      const cancel = vi.fn()
      calls.push({ request, handlers, cancel })
      return { cancel }
    }
  }
  const done = vi.fn()
  const error = vi.fn()
  const handle = makeFlowClient(client, makeFlow(input, false)!, 'QA rules', plan, { browser: 'browser instructions' }).send({
    prompt: 'Required', model: 'test', sessionId: 'original',
    makeMcpUrl: 'https://test.invalid/make?turn=1', previewMcpUrl: 'https://test.invalid/browser', ...patch
  }, { onSession: vi.fn(), onDelta: vi.fn(), onDone: done, onError: error })
  return { calls, done, error, handle }
}

describe('temporary Make modes', () => {
  it('keeps Make commands out of the CLI command position', () => {
    for (const prompt of ['/make-ui build', '/lean /parallel review || preview', '/ui check', '/lean build']) {
      const { calls } = start(prompt, { prompt })
      expect(calls.length).toBeGreaterThan(0)
      for (const { request } of calls) {
        expect(request.prompt.trimStart()).not.toMatch(/^\//)
        expect(request.prompt).not.toContain(prompt)
      }
    }
  })
  it('only activates a temporary profile for the current request', () => {
    expect(makeFlow('объясни код', false)).toBeUndefined()
    expect(makeFlow('Добавь кнопку и протестируй', false)?.kind).toBe('sequence')
    expect(makeFlow('/make-ui измени файл', true)?.kind).toBe('ui')
    expect(makeFlow('Параллельно проверь код и UI', false)?.kind).toBe('parallel')
  })
  it('preserves required and relevant items during opt-in pruning', () => {
    const flow = makeFlow('Сократи контекст: /ui проверь скриншот', false)!
    const item = { title: '', description: '', enabled: true }
    const ids = leanOmissions(flow, [
      { ...item, id: 'keep', kind: 'console' }, { ...item, id: 'skip', kind: 'git' },
      { ...item, id: 'shot', kind: 'image' }, { ...item, id: 'custom' }
    ], new Set(['mcp-history', instructionContextId('keep')]))
    expect([...ids]).toEqual(['mcp-make-design', instructionContextId('skip')])
  })
  it('starts both readers before either finishes and combines usage once', async () => {
    const { calls, done } = start('/lean /parallel review || preview')
    expect(calls).toHaveLength(2)
    const [review, ui] = calls
    for (const { request } of calls) {
      expect(request.makeMcpUrl).toContain('&ro=1')
      expect(request.sessionId).toBeNull()
      expect(request.prompt).toContain('Required')
      expect(request.remote).toBeUndefined()
    }
    expect(review.request.previewMcpUrl).toBeUndefined()
    expect(review.request.prompt).not.toContain('browser instructions')
    expect(ui.request.previewMcpUrl).toBeTruthy()
    expect(ui.request.prompt).toContain('QA rules')
    ui.handlers.onDone('ui result', { inputTokens: 7 })
    review.handlers.onDone('code result', { inputTokens: 5 })
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    expect(done.mock.calls[0][0]).toMatch(/code result[\s\S]*ui result/)
    expect(done.mock.calls[0][1].inputTokens).toBe(12)
  })
  it('passes development results to UI without write access', async () => {
    const { calls } = start('/make-ui измените форму')
    expect(calls).toHaveLength(1)
    expect(calls[0].request.makeMcpUrl).not.toContain('ro=1')
    calls[0].handlers.onDone('implemented')
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    expect(calls[1].request.prompt).toContain('implemented')
    expect(calls[1].request.makeMcpUrl).toContain('&ro=1')
    calls[1].handlers.onDone('tested')
  })
  it('keeps plan read-only and skips follow-up testing', async () => {
    const { calls, done } = start('/make-ui edit', {}, true)
    expect(calls[0].request.makeMcpUrl).toContain('ro=1')
    calls[0].handlers.onDone('plan')
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    expect(calls).toHaveLength(1)
  })
  it('keeps the successful review if the browser is unavailable', async () => {
    const { calls, done } = start('/parallel test', { previewMcpUrl: undefined })
    expect(calls).toHaveLength(1)
    calls[0].handlers.onDone('reviewed')
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    expect(done.mock.calls[0][0]).toContain('Браузер недоступен')
    expect(done.mock.calls[0][0]).toContain('reviewed')
  })
  it('cancels both and ignores late replies', async () => {
    const { calls, done, handle } = start('/parallel test')
    handle.cancel()
    expect(calls).toHaveLength(2)
    for (const call of calls) {
      expect(call.cancel).toHaveBeenCalledTimes(1)
      call.handlers.onDone('late')
    }
    await Promise.resolve()
    expect(done).not.toHaveBeenCalled()
  })
})
