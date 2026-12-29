import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LlmClient, LlmRequest, LlmStreamHandlers, TurnMeta, TurnStage } from '@voicechat/shared'
import { TurnBudget } from '../turnRecovery.js'
import { TurnStages } from '../turnStages.js'
import { createStageTool, pageCheckStage, researchStage } from './stageTool.js'

const url = 'https://example.org/tools?token=abc'
const base = {
  model: 'cheap', userId: 'u', prompt: 'SECRET request and history', systemPrompt: 'SECRET rules', sessionId: 'SECRET',
  remote: { agentName: 'test', mcpUrl: url }, makeMcpUrl: url, kbMcpUrl: url, webMcpUrl: url, imageStudioMcpUrl: url,
  previewMcpUrl: url, historyMcpUrl: 'SECRET', kanbanMcpUrl: 'SECRET'
}

function setup(waitMs?: number, research = false, prepare?: () => Promise<{ problem?: string; fact?: string } | undefined>, more: Partial<Parameters<typeof createStageTool>[0]> = {}) {
  const requests: LlmRequest[] = []
  const handlers: LlmStreamHandlers[] = []
  const rows: TurnStage[] = []
  const spent: TurnMeta[] = []
  const cancel = vi.fn()
  const budget = new TurnBudget()
  const stages = new TurnStages('c', 't', async row => { rows.push(row) }, () => {}, Date.now, undefined, undefined, budget)
  const client: LlmClient = { send(request, h) { requests.push(request); handlers.push(h); return { cancel } } }
  const page = createStageTool({ kind: research ? 'research' : 'check', plan: research ? researchStage : pageCheckStage('http://localhost:1/open'), base, client, provider: 'claude', wrap: value => value, stages, budget, waitMs,
    prepare, builtin: id => id, mask: value => value, onSpend: usage => { spent.push(usage) }, ...more })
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
    const result = t.run({ task: 'Открой http://localhost:1/ и проверь счётчик' })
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

  it('gives the check the earlier prohibitions of the user', async () => {
    const t = setup(undefined, false, undefined, { plan: pageCheckStage(undefined, ['Платных запросов не отправляй.']) })
    const result = t.run({ task: 'Проверь форму' })
    await t.reply('да')
    await result
    expect(t.requests[0]!.prompt).toMatch(/Запреты:[\s\S]*Прямая просьба в задании важнее[\s\S]*- Платных запросов не отправляй\./)
    expect(pageCheckStage()('Проверь форму').constraints).toEqual([])
  })

  it('tells Codex to run known steps in one script', async () => {
    const claude = setup(), codex = setup(undefined, false, undefined, { provider: 'codex' })
    for (const t of [claude, codex]) { const result = t.run({ task: 'Проверь счётчик' }); await t.reply('да'); await result }
    expect(codex.requests[0]!.systemPrompt).toContain('tools.mcp__browser__')
    expect(claude.requests[0]!.systemPrompt).not.toContain('tools.mcp__browser__')
  })

  it('takes a complete task without choosing skills and stops it at its own limit', async () => {
    const send = vi.fn(() => ({ cancel: vi.fn() }))
    const t = setup(undefined, false, undefined, { mode: { capabilities: { skills: [{ id: 's', name: 'Осмотр' }], scenarios: [], instructions: [] },
      dispatcher: { provider: 'codex', model: 'luna', client: { send } }, allowed: [] } as never })
    expect(await t.run({ task: 'Проверь счётчик', plain: { timeoutMs: 30 } })).toMatchObject({ status: 'error' })
    expect(send).not.toHaveBeenCalled()
    expect(t.requests).toHaveLength(1)
  })

  it('takes the skills the caller chose and does not choose again', async () => {
    const send = vi.fn(() => ({ cancel: vi.fn() }))
    const skills = ['focus', 'width', 'table'].map(id => ({ id, title: id, when: '', text: 'Правило ' + id, tools: [] }))
    const t = setup(undefined, false, undefined, { mode: { capabilities: { skills, scenarios: [], instructions: [], dispatcher: { enabled: true, model: '' } },
      dispatcher: { provider: 'codex', model: 'luna', client: { send } }, allowed: () => true } as never })
    const result = t.run({ task: 'Проверь фокус', skills: ['focus', 'width'] })
    await t.reply('да')
    await result
    expect(send).not.toHaveBeenCalled()
    expect(t.requests[0]!.systemPrompt).toContain('Правило focus')
    expect(t.requests[0]!.systemPrompt).not.toContain('Правило table')
  })

  it('calls no model while the browser is not connected', async () => {
    let state: { problem?: string; fact?: string } = { problem: 'Превью не открыто' }
    const t = setup(undefined, false, async () => state)
    expect(await t.run({ task: 'Проверь' })).toEqual({ status: 'error', text: 'Превью не открыто' })
    expect(t.requests).toHaveLength(0)
    state = { fact: 'Открыт стенд http://localhost:31273' }
    const result = t.run({ task: 'Проверь' })
    await t.reply('ok')
    expect(await result).toEqual({ status: 'done', text: 'ok' })
    expect(t.requests[0].prompt).toContain('Открыт стенд http://localhost:31273\n\nПроверь')
  })

  it('answers «running» before the tool timeout and gives the result by id, one check at a time', async () => {
    const t = setup(5)
    const first = await t.run({ task: 'Проверь' })
    expect(first).toMatchObject({ status: 'running', id: expect.any(String) })
    expect(await t.run({ task: 'Ещё одна' })).toMatchObject({ status: 'running', id: first.id })
    expect(await t.run({ id: 'other' })).toMatchObject({ status: 'error' })
    expect(t.requests).toHaveLength(1)
    const result = t.run({ id: first.id })
    await t.reply('ok')
    expect(await result).toEqual({ status: 'done', text: 'ok' })
    expect(await t.run({ id: first.id })).toMatchObject({ status: 'error' })
  })

  it('reports a runner failure and still allows another check', async () => {
    const t = setup()
    const failed = t.run({ task: 'Проверь' })
    await vi.waitFor(() => expect(t.handlers).toHaveLength(1))
    t.handlers.shift()!.onError('runner failure')
    expect(await failed).toMatchObject({ status: 'error', text: expect.any(String) })
    const again = t.run({ task: 'Проверь' })
    await t.reply('ok')
    expect(await again).toEqual({ status: 'done', text: 'ok' })
  })

  it('rejects an empty or oversized task without a model call', async () => {
    const t = setup()
    expect(await t.run({ task: ' ' })).toMatchObject({ status: 'error' })
    expect(await t.run({ task: 'x'.repeat(4_001) })).toMatchObject({ status: 'error' })
    expect(t.requests).toHaveLength(0)
  })

  it('stops the running check together with the turn', async () => {
    const t = setup(5)
    await t.run({ task: 'Проверь' })
    t.close()
    expect(t.cancel).toHaveBeenCalledOnce()
    expect(await t.run({ task: 'Проверь' })).toMatchObject({ status: 'error' })
  })

  it('gives a research stage read-only services without the conversation', async () => {
    const t = setup(undefined, true)
    const result = t.run({ task: 'Найди, где строится меню' })
    await t.reply('src/menu.ts:12')
    expect(await result).toEqual({ status: 'done', text: 'src/menu.ts:12' })
    const [request] = t.requests
    expect(JSON.stringify(request)).not.toContain('SECRET')
    expect(request).toMatchObject({ sessionId: null, toolOnly: true, readOnlyRemote: true, permissionMode: 'default' })
    for (const address of [request.kbMcpUrl, request.makeMcpUrl, request.webMcpUrl, request.remote?.mcpUrl]) expect(new URL(address!).searchParams.get('ro')).toBe('1')
    expect(request.previewMcpUrl).toBeUndefined()
    expect(t.rows.some(row => row.planStageId === 'research-1')).toBe(true)
  })

  it('gives the same task to trial models, keeps their answers in the journal and out of the turn', async () => {
    const rows: TurnStage[] = [], spent: TurnMeta[] = [], budget = new TurnBudget()
    const stages = new TurnStages('c', 't', async row => { rows.push(row) }, () => {}, Date.now, undefined, undefined, budget)
    const model = (answer?: string) => {
      const requests: LlmRequest[] = [], cancel = vi.fn()
      const client: LlmClient = { send(request, h) {
        requests.push(request)
        if (answer) void h.onDone(JSON.stringify({ kind: 'result', summary: 'x', output: answer }), { costUsd: 0.01 })
        return { cancel }
      } }
      return { client, requests, cancel }
    }
    const main = model('стенд 2, a.ts:1-2 — тут'), quick = model('стенд 2, b.ts:1-2 — там'), slow = model()
    const tool = createStageTool({ kind: 'research', plan: researchStage, base, client: main.client, provider: 'claude', wrap: client => client, stages, budget,
      builtin: id => id, mask: value => value, onSpend: usage => { spent.push(usage) }, finish: async text => text + ' + исходник',
      trials: [{ provider: 'codex', model: 'quick', client: quick.client }, { provider: 'claude', model: 'slow', client: slow.client }] })
    expect(await tool.run({ task: 'Найди меню' })).toEqual({ status: 'done', text: 'стенд 2, a.ts:1-2 — тут + исходник' })
    await vi.waitFor(() => expect(spent).toHaveLength(2))
    expect([quick, slow].map(item => item.requests[0]?.prompt)).toEqual([main.requests[0]!.prompt, main.requests[0]!.prompt])
    expect(quick.requests[0]).toMatchObject({ model: 'quick', readOnlyRemote: true })
    tool.close()
    expect(slow.cancel).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(rows.find(row => row.planStageId === 'research-1-trial2')).toMatchObject({ model: 'slow', status: 'cancelled' }))
    expect(rows.filter(row => row.planStageId === 'research-1-trial1').at(-1)).toMatchObject({ model: 'quick', provider: 'codex', status: 'completed', costUsd: 0.01, answer: 'стенд 2, b.ts:1-2 — там' })
  })
})
