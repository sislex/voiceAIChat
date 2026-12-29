import { expect, it, vi } from 'vitest'
import { ROLE_LIMITS, type LlmClient, type TurnPlan, type TurnStage } from '@voicechat/shared'
import { registry } from '../prompt/builtinRegistry.js'
import { TurnBudget } from '../turnRecovery.js'
import { TurnStages } from '../turnStages.js'
import { assemble, type AssembleOptions } from './assemble.js'
import { roleRunLimit } from './route.js'

const full = { answer: 'Total 3', complete: true, missing: [] }

function setup(reply = JSON.stringify(full)) {
  const plan: TurnPlan = { version: 1, goal: 'Sum', stages: ['A', 'B'].map(id => ({
    id, title: 'Source ' + id, task: 'Read ' + id, needs: [], constraints: [], access: 'read',
    result: { type: 'text', requirements: ['Number'] }
  })) }
  const rows: TurnStage[] = []
  const budget = new TurnBudget()
  const cancel = vi.fn()
  const send = vi.fn<LlmClient['send']>((_, handlers) => {
    const usage = { costUsd: 0.125, inputTokens: 10, outputTokens: 4 }
    handlers.onUsage?.(usage)
    if (reply === 'error') handlers.onError('offline')
    else if (reply !== 'timeout') void handlers.onDone(reply, usage)
    return { cancel }
  })
  const options: AssembleOptions = {
    userId: 'u', budget, text: 'Add the numbers', plan, usage: { costUsd: 0.25 },
    stages: new TurnStages('c', 't', async row => { rows.push(row) }, () => {}, Date.now, undefined, undefined, budget),
    target: { provider: 'claude', model: 'selected', client: roleRunLimit(true)({ send }) },
    builtin: id => registry.get(id)!.defaultText,
    run: { sourceMessageId: 'm', status: 'done', runs: 2,
      stages: plan.stages.map(({ id, title }) => ({ id, title, needs: [], attempt: 1, status: 'done' })) },
    outputs: new Map([['A', 'First 1'], ['B', 'Second 2']])
  }
  return { options, rows, send, cancel }
}

it('checks once in a fresh session with only the request and plan data', async () => {
  const { options, rows, send } = setup()
  const context = { ...options, history: 'previous private message', messages: ['previous private message'] }
  expect(await assemble(context)).toEqual(full)
  expect(send).toHaveBeenCalledTimes(1)
  const request = send.mock.calls[0][0]
  expect(request).toMatchObject({ model: 'selected', sessionId: null, systemPromptMode: 'replace',
    executionDisabled: true, textOnly: true, permissionMode: 'plan', systemPrompt: expect.stringContaining('проверяющий') })
  expect(JSON.stringify(request)).not.toContain('previous private message')
  expect(JSON.parse(request.prompt)).toEqual({ request: options.text, plan: options.plan, missing: [],
    results: [expect.objectContaining({ output: 'First 1' }), expect.objectContaining({ output: 'Second 2' })],
    result: { type: 'text', requirements: [] } })
  expect(rows).toMatchObject([{ kind: 'checker', status: 'completed', costUsd: 0.125 }])
  expect(options.run.runs).toBe(3)
  expect(options.usage).toEqual({ costUsd: 0.375, inputTokens: 10, outputTokens: 4 })
  expect(options.budget.snapshot().used.costUsd).toBe(0.125)
})

it('preserves missing inputs despite a complete verdict and excludes stale outputs', async () => {
  const { options, send } = setup()
  options.plan.stages[0].result.type = 'findings'
  options.run.status = 'partial'
  Object.assign(options.run.stages[1], { status: 'needs_input', missing: ['Invoice'] })
  const checked = await assemble(options)
  expect(checked).toMatchObject({ complete: false, missing: ['Invoice'] })
  expect(checked.answer).toContain('Invoice')
  expect(send.mock.calls[0][0].prompt).not.toContain('Second 2')
})

it('explains empty runs without calling the model', async () => {
  const { options, send } = setup()
  options.outputs = new Map()
  Object.assign(options.run.stages[0], { status: 'error', error: 'Offline' })
  const result = await assemble(options)
  expect(result.complete).toBe(false)
  expect(result.answer).toContain('Offline')
  expect(result.answer).toContain('Source B')
  expect(send).not.toHaveBeenCalled()
})

it('passes a single text result through unchanged', async () => {
  const { options, send } = setup()
  options.plan.stages.pop()
  expect(await assemble(options)).toEqual({ ...full, answer: 'First 1' })
  expect(send).not.toHaveBeenCalled()
})

it.each(['error', 'timeout', '{"answer":"invalid"}'])('keeps titled outputs on %s', async reply => {
  const { options, rows, cancel } = setup(reply)
  const result = await assemble({ ...options, timeoutMs: 5 })
  expect(result.complete).toBe(false)
  expect(result.answer).toContain('Source A\nFirst 1')
  expect(result.answer).toContain('Source B\nSecond 2')
  // Only a broken answer format is asked for again; a runner failure is not.
  const calls = reply === 'error' || reply === 'timeout' ? 1 : 2
  expect(rows).toMatchObject(Array.from({ length: calls }, () => ({ kind: 'checker', status: 'error' })))
  expect(options.usage.costUsd).toBe(0.25 + calls * 0.125)
  if (reply === 'timeout') expect(cancel).toHaveBeenCalledOnce()
})

it('assembles a nested text output into the requested table using only local paths', async () => {
  const { options, send, rows } = setup(JSON.stringify({ ...full, answer: 'A | 1' }))
  options.parent = { id: 'P', task: 'Format', result: { type: 'table', requirements: ['Two columns'] } }
  options.plan.stages.pop()
  options.run.stages.push({ ...options.run.stages[0], id: 'P/A', parentId: 'P' })
  options.outputs = new Map([...options.outputs, ['P/A', 'Nested 1']])
  expect((await assemble(options)).answer).toBe('A | 1')
  const prompt = send.mock.calls[0][0].prompt
  expect(JSON.parse(prompt)).toMatchObject({ request: 'Format', result: options.parent.result,
    results: [{ output: 'Nested 1' }] })
  expect(prompt).not.toContain(options.text)
  expect(rows).toMatchObject([{ kind: 'checker', parentStageId: 'P', depth: 1 }])
})

it('asks once more when the answer lost its JSON frame', async () => {
  const { options, rows, send } = setup()
  send.mockImplementationOnce((_, handlers) => {
    void handlers.onDone('Sum\",\"complete\":true,\"missing\":[]}', { costUsd: 0.125 })
    return { cancel: vi.fn() }
  })
  expect(await assemble(options)).toEqual(full)
  expect(send).toHaveBeenCalledTimes(2)
  expect(JSON.parse(send.mock.calls[1]![0].prompt).previousAnswerRejected).toContain('Некорректный JSON')
  expect(rows.map(row => row.status)).toEqual(['error', 'completed'])
  expect(options.usage.costUsd).toBe(0.5)
})

it('waits and asks once more when the provider refuses for too many requests', async () => {
  const { options, send } = setup()
  send.mockImplementationOnce((_, handlers) => {
    handlers.onError('exceeded retry limit, last status: 429 Too Many Requests')
    return { cancel: vi.fn() }
  })
  expect(await assemble({ ...options, busyPauseMs: 1 })).toEqual(full)
  expect(send).toHaveBeenCalledTimes(2)
})

it('falls back without starting a call beyond the run limit', async () => {
  const { options, send } = setup()
  options.run.runs = ROLE_LIMITS.maxRuns
  expect((await assemble(options)).answer).toContain('Second 2')
  expect(send).not.toHaveBeenCalled()
})

it('inserts ready outputs verbatim without expanding marks inside them', async () => {
  const { options } = setup(JSON.stringify({ ...full, answer: '## One\n{{A}}\n\n## Two\n{{B}}\n{{other}}' }))
  options.outputs = new Map([['A', 'costs $& and {{B}}'], ['B', 'Second 2']])
  expect(await assemble(options)).toEqual({ ...full, answer: '## One\ncosts $& and {{B}}\n\n## Two\nSecond 2\n{{other}}' })
})

it('drops the mark of an unfinished stage and still names the gap', async () => {
  const { options } = setup(JSON.stringify({ ...full, answer: '{{A}}\n\n{{B}}' }))
  options.plan.stages[0].result.type = 'findings'
  Object.assign(options.run.stages[1], { status: 'needs_input', missing: ['Invoice'] })
  const { answer, complete } = await assemble(options)
  expect(complete).toBe(false)
  expect(answer).toContain('First 1')
  expect(answer).toContain('Invoice')
  expect(answer).not.toMatch(/\{\{|Second 2/)
})
