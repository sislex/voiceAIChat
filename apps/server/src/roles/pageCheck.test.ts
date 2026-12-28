import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LlmClient, LlmRequest, LlmStreamHandlers, TurnMeta, TurnStage } from '@voicechat/shared'
import { TurnBudget } from '../turnRecovery.js'
import { TurnStages } from '../turnStages.js'
import { createPageCheck } from './pageCheck.js'

const url = 'https://example.org/tools?token=abc'
const base = {
  model: 'cheap', userId: 'u', prompt: 'SECRET request and history', systemPrompt: 'SECRET rules', sessionId: 'SECRET',
  remote: { agentName: 'test', mcpUrl: url }, makeMcpUrl: url, kbMcpUrl: url, webMcpUrl: url, imageStudioMcpUrl: url,
  previewMcpUrl: url, historyMcpUrl: 'SECRET', kanbanMcpUrl: 'SECRET'
}

function setup(waitMs?: number) {
  const requests: LlmRequest[] = []
  const handlers: LlmStreamHandlers[] = []
  const rows: TurnStage[] = []
  const spent: TurnMeta[] = []
  const cancel = vi.fn()
  const budget = new TurnBudget()
  const stages = new TurnStages('c', 't', async row => { rows.push(row) }, () => {}, Date.now, undefined, undefined, budget)
  const client: LlmClient = { send(request, h) { requests.push(request); handlers.push(h); return { cancel } } }
  const page = createPageCheck({ base, client, provider: 'claude', wrap: value => value, stages, budget, waitMs,
    builtin: id => id, page: 'http://localhost:1/open', mask: value => value, onSpend: usage => { spent.push(usage) } })
  const reply = async (text: string) => {
    await vi.waitFor(() => expect(handlers.length).toBeGreaterThan(0))
    handlers.shift()!.onDone(JSON.stringify({ kind: 'result', summary: 'Готово', output: text }), { inputTokens: 10, outputTokens: 3, costUsd: 0.05 })
  }
  return { ...page, requests, handlers, rows, spent, cancel, reply }
}

afterEach(() => { vi.useRealTimers() })

describe('page check', () => {
  it('gives a clean browser stage the task only and returns its conclusion with the spend', async () => {
    const t = setup()
    const result = t.check({ task: 'Открой http://localhost:1/ и проверь счётчик' })
    await t.reply('1 — да')
    expect(await result).toEqual({ status: 'done', text: '1 — да' })
    expect(t.requests).toHaveLength(1)
    const [request] = t.requests
    expect(request.prompt).toContain('проверь счётчик')
    expect(JSON.stringify(request)).not.toContain('SECRET')
    expect(request).toMatchObject({ model: 'cheap', sessionId: null, toolOnly: true })
    expect(request.previewMcpUrl).toContain('https://example.org')
    for (const key of ['remote', 'kbMcpUrl', 'makeMcpUrl', 'webMcpUrl', 'imageStudioMcpUrl'] as const) expect(request[key]).toBeUndefined()
    expect(t.spent).toMatchObject([{ costUsd: 0.05 }])
  })

  it('answers «running» before the tool timeout and gives the result by id, one check at a time', async () => {
    const t = setup(5)
    const first = await t.check({ task: 'Проверь' })
    expect(first).toMatchObject({ status: 'running', id: expect.any(String) })
    expect(await t.check({ task: 'Ещё одна' })).toMatchObject({ status: 'running', id: first.id })
    expect(await t.check({ id: 'other' })).toMatchObject({ status: 'error' })
    expect(t.requests).toHaveLength(1)
    const result = t.check({ id: first.id })
    await t.reply('ok')
    expect(await result).toEqual({ status: 'done', text: 'ok' })
    expect(await t.check({ id: first.id })).toMatchObject({ status: 'error' })
  })

  it('reports a runner failure and still allows another check', async () => {
    const t = setup()
    const failed = t.check({ task: 'Проверь' })
    await vi.waitFor(() => expect(t.handlers).toHaveLength(1))
    t.handlers.shift()!.onError('runner failure')
    expect(await failed).toMatchObject({ status: 'error', text: expect.any(String) })
    const again = t.check({ task: 'Проверь' })
    await t.reply('ok')
    expect(await again).toEqual({ status: 'done', text: 'ok' })
  })

  it('rejects an empty or oversized task without a model call', async () => {
    const t = setup()
    expect(await t.check({ task: ' ' })).toMatchObject({ status: 'error' })
    expect(await t.check({ task: 'x'.repeat(4_001) })).toMatchObject({ status: 'error' })
    expect(t.requests).toHaveLength(0)
  })

  it('stops the running check together with the turn', async () => {
    const t = setup(5)
    await t.check({ task: 'Проверь' })
    t.close()
    expect(t.cancel).toHaveBeenCalledOnce()
    expect(await t.check({ task: 'Проверь' })).toMatchObject({ status: 'error' })
  })
})
