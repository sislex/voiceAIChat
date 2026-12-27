import { describe, expect, it, vi } from 'vitest'
import { parseRolePlan, planWaves, type LlmClient } from '@voicechat/shared'
import { plannerText } from './prompts.js'
import { setupRestHarness } from '../routes/restHarness.js'
import { createTurnManager } from '../turns.js'
import { TurnBudget } from '../turnRecovery.js'
import { TurnStages } from '../turnStages.js'
import { dispatcherAnswers, plannerAnswers, plans, comparisonGraph } from './cases.js'
import * as routing from './route.js'
import { routeRoles, skipDispatcher } from './route.js'

const forward = JSON.stringify({ kind: 'forward', reason: 'Нужна история' })
const answer = (text: string) => JSON.stringify({ kind: 'answer', text })
const plan = (goal: string, count = 3) => ({
  version: 1, goal, stages: comparisonGraph.slice(0, count).map(stage => ({
    ...stage, title: 'Проверка ' + stage.id, task: goal, constraints: [], access: 'read',
    result: { type: 'text', requirements: ['Отчёт'] }
  }))
})
const planned = (goal: string, count?: number) => JSON.stringify({ kind: 'plan', plan: plan(goal, count) })

it('schedules the planner example as two independent checks followed by a comparison', () => {
  const example = plannerText.split('\n\n').find(block => block.startsWith('Пример для просьбы'))
  const parsed = parseRolePlan(example?.slice(example.indexOf('\n') + 1) ?? '')
  if (!parsed.ok) throw new Error(parsed.error)
  if (parsed.value.kind !== 'plan') throw new Error('Expected a plan')

  expect(parsed.value.plan.stages).toMatchObject(comparisonGraph)
  expect(planWaves(parsed.value.plan).map(wave => wave.map(stage => stage.id)))
    .toEqual([['s1', 's2'], ['s3']])
})

describe('roles turn', () => {
  const h = setupRestHarness()
  async function setup(text: string, replies: string[], enabled = true, roles = true, approval = true, file = false) {
    const userId = h.U
    const { id: conversationId } = await h.db.chat.createConversation(userId, 'Roles')
    if (roles) await h.db.chat.setConversationProcessing(userId, conversationId, 'roles')
    const messages = () => h.db.chat.listMessages(userId, conversationId)
    await h.db.chat.addMessage(userId, conversationId, 'ai', 'Previous answer', '09:00')
    const source = await h.db.chat.addMessage(userId, conversationId, 'u1', text, '09:01', undefined, undefined,
      undefined, file ? [{ uploadId: 'original', name: 'a.txt', path: '/a.txt', size: 5, mimeType: 'text/plain' }] : [])
    const calls: Parameters<LlmClient['send']>[0][] = []
    const cancel = vi.fn()
    const resolveUpload = vi.fn(() => ({ serverPath: '/a.txt', runnerName: 'a.txt', dataBase64: Buffer.from('hello').toString('base64') }))
    const manager = createTurnManager({ db: h.db, rolesMode: enabled, rolesRequireApproval: approval, resolveUpload,
      claude: { send(request, handlers) {
        calls.push(request)
        const reply = replies.shift()
        if (reply === 'error') void handlers.onError('runner failure')
        else if (reply !== undefined) {
          const usage = { inputTokens: 10, outputTokens: 3, cacheReadTokens: 8, cacheCreationTokens: 2, costUsd: 0.125 }
          handlers.onUsage?.(usage)
          void handlers.onDone(reply, usage)
        }
        return { cancel }
      } }
    })
    const base = { userId, conversationId, segments: [{ speakerId: 1, text }] }
    const start = () => manager.start({ ...base, messageId: source.id, attachments: file ? ['original'] : [] })
    const retry = (messageId: string) => manager.start({ ...base, segments: [], answerWithModel: { messageId } })
    const stages = () => h.db.chat.turnStages(userId, conversationId)
    return { manager, messages, calls, start, stages, retry, resolveUpload, cancel, conversationId, source }
  }

  it.each([...dispatcherAnswers, ...plannerAnswers])('%s saves one answer and bills each call once', async (id, text, expected) => {
    const dispatch = id.startsWith('D')
    const t = await setup(text, dispatch ? [answer(expected)] : [forward, answer(expected)])
    await t.start()
    await t.manager.idle()
    expect(t.calls).toHaveLength(dispatch ? 1 : 2)
    expect(t.calls[0]?.prompt).toBe(text)
    expect(t.calls[0]?.reasoningEffort).toBe('low')
    if (!dispatch) expect(t.calls[1]?.reasoningEffort).toBe('medium')
    if (!dispatch) expect(t.calls[1]?.prompt).toContain('Previous answer')
    for (const call of t.calls) expect(call).toMatchObject({ textOnly: true, executionDisabled: true, sessionId: null })
    const costUsd = t.calls.length * 0.125
    expect((await t.messages()).at(-1)).toMatchObject({ text: expected, meta: { costUsd,
      answeredBy: { role: dispatch ? 'dispatcher' : 'planner' } } })
    const stages = await t.stages()
    expect(stages?.limits?.used.costUsd).toBe(costUsd)
    expect(stages?.stages.at(-1)).toMatchObject({ outcome: 'answered', costUsd: 0.125, cacheReadTokens: 8, cacheCreationTokens: 2 })
  })

  it('A01 leaves the previous answer available to the main model even with no planner history', async () => {
    const [, text, goal] = plans[0]
    const t = await setup(text, [forward, planned(goal, 1), 'Short'], true, true, false)
    const run = routing.routeRoles
    const stub = vi.spyOn(routing, 'routeRoles').mockImplementationOnce(options => run({ ...options, history: text }))
    try { await t.start() } finally { stub.mockRestore() }
    await t.manager.idle()
    expect(t.calls[1]?.prompt).toBe(text)
    expect(t.calls[2]?.prompt).toContain('Previous answer')
    expect(t.calls[2]?.prompt).not.toContain('Проверка s1')
    expect((await t.messages()).at(-1)).toMatchObject({ text: 'Short', meta: { plan: plan(goal, 1) } })
  })

  it.each(plans)('%s stores a validated plan without executing it', async (id, text, goal, counts) => {
    const t = await setup(text, [forward, planned(goal, counts[0])])
    await t.start()
    await t.manager.idle()
    const message = (await t.messages()).at(-1)!
    expect(message.text).toContain('Проверка s1')
    expect(message.meta?.plan).toEqual(plan(goal, counts[0]))
    expect(t.calls).toHaveLength(2)
    const stages = await t.stages()
    expect(stages?.stages.at(-1)).toMatchObject({ parentStageId: 'dispatcher', outcome: 'planned',
      planStageCount: counts[0], planDepth: counts[0] === 3 ? 2 : 1 })
    expect(await h.db.chat.stageSnapshot(h.U, t.conversationId, stages!.turnId!, 'planner')).toMatchObject({
      kind: 'planner', input: { value: expect.stringContaining(text) }, choice: { value: expect.stringContaining(goal) }
    })
    if (id === 'A07' || id === 'A08') expect(message.meta?.plan?.stages).toMatchObject(comparisonGraph)
  })

  it('resubmits the saved request and upload once without duplicating the user message', async () => {
    const t = await setup('Read it', [planned('Read'), 'Done'], true, true, true, true)
    await t.start()
    await t.manager.idle()
    expect(t.calls).toHaveLength(1)
    expect((await t.stages())?.stages.find(stage => stage.kind === 'dispatcher')).toMatchObject({ status: 'skipped', reason: 'Есть вложение' })
    const previous = await t.messages()
    t.resolveUpload.mockClear()
    await t.retry(t.source.id)
    await t.retry(previous.at(-1)!.id)
    await t.manager.idle()
    expect(t.resolveUpload.mock.calls[0]).toContain('original')
    expect(t.calls).toHaveLength(2)
    expect(t.calls[1]?.prompt).toContain('Read it')
    expect(t.calls[1]?.prompt).not.toContain('Проверка s1')
    expect((await t.messages()).map(m => m.text)).toEqual([...previous.map(m => m.text), 'Done'])
  })

  it.each(['error', 'invalid', '{"kind":"plan","plan":{}}', planned('Read')])('falls through on %s', async output => {
    const t = await setup('Read it', ['invalid', output, 'Done'], true, true, false)
    await t.start()
    await t.manager.idle()
    expect(t.calls).toHaveLength(3)
    const last = (await t.messages()).at(-1)!
    expect(last).toMatchObject({ text: 'Done', meta: { costUsd: output === 'error' ? 0.25 : 0.375 } })
    expect(last.meta?.plan).toEqual(output === planned('Read') ? plan('Read') : undefined)
  })

  it.each([[false, true], [true, false]])('preserves ordinary turns with flag %s and roles %s', async (enabled, roles) => {
    const t = await setup('Hello', ['Done'], enabled, roles)
    await t.start()
    await t.manager.idle()
    expect(t.calls).toHaveLength(1)
    expect((await t.messages()).at(-1)?.text).toBe('Done')
  })

  it('cancels the active role and rejects concurrent resubmission', async () => {
    const t = await setup('Hello', [forward])
    const pending = t.start()
    await vi.waitFor(() => expect(t.calls).toHaveLength(2))
    const another = await h.db.chat.addMessage(h.U, t.conversationId, 'ai', 'Earlier', '09:02')
    await t.retry(another.id)
    expect(await h.db.chat.listQueuedTurns(h.U, t.conversationId)).toHaveLength(0)
    await t.manager.cancel(t.conversationId)
    await pending
    await t.manager.idle()
    expect(t.cancel).toHaveBeenCalledOnce()
    expect(t.calls).toHaveLength(2)
    expect((await t.stages())?.stages.at(-1)?.status).toBe('cancelled')
  })
})

it('stops timed-out roles and returns control to the main model', async () => {
  const budget = new TurnBudget()
  const cancel = vi.fn()
  const stages = new TurnStages('c', 't', async () => {}, () => {})
  const target = { provider: 'claude' as const, model: 'haiku', client: { send: () => ({ cancel }) } }
  const route = await routeRoles({ userId: 'u', budget, stages, dispatcher: target, planner: target,
    text: 'Hi', history: 'History', builtin: () => 'System', timeoutMs: 1 })
  expect(cancel).toHaveBeenCalledTimes(2)
  expect(route.answer).toBeUndefined()
})

it('uses only structural signals to skip dispatch', () => {
  const req = { userId: 'u', conversationId: 'c', segments: [] }
  expect(skipDispatcher(req, 'я'.repeat(400), false)).toBeUndefined()
  expect(skipDispatcher(req, 'я'.repeat(401), false)).toBeTruthy()
  expect(skipDispatcher(req, 'https://example.org', false)).toBeTruthy()
  expect(skipDispatcher(req, 'Привет', true)).toBeTruthy()
  expect(skipDispatcher(req, dispatcherAnswers[7][1], false)).toBeUndefined()
})
