import { expect, it } from 'vitest'
import type { TurnStage } from './turnStages'
import { buildTurnTrace } from './turnTrace'
import { parseCodexLine } from './codexStream'

let ordinal = 0
const row = (patch: Partial<TurnStage>): TurnStage => ({ conversationId: 'c', turnId: 't', stageId: 's' + ++ordinal, attempt: 1, ordinal, kind: 'worker', startedAt: 0, durationMs: 1_000,
  provider: 'codex', model: 'gpt-6.1-terra', status: 'completed', errorReason: null, inputTokens: 10, outputTokens: 1, inputBytes: null, outputBytes: null, toolName: null, ...patch })

it('splits a stage with tools into its calls and shares the charged price between them', () => {
  const trace = buildTurnTrace('c', 't', [
    row({ kind: 'dispatcher', status: 'skipped' }), row({ kind: 'assembly', startedAt: 1 }),
    row({ kind: 'model', stageId: 'model', startedAt: 1_000, durationMs: 30_000, costUsd: .03, request: { history: true, userMessage: true }, calls: [
      { startedAt: 1_000, durationMs: 9_000, inputTokens: 1_000, cacheReadTokens: 0, outputTokens: 100 },
      { startedAt: 15_000, durationMs: 5_000, inputTokens: 100, cacheReadTokens: 1_000, outputTokens: 50 }
    ] }),
    row({ kind: 'tool', stageId: 'tool-1', toolName: 'make:read', startedAt: 10_000, durationMs: 4_000 }),
    row({ kind: 'tool', stageId: 'tool-2', toolName: 'make:write', startedAt: 11_000, status: 'error' })
  ])
  expect(trace).toMatchObject({ mode: 'normal', calls: 2, startedAt: 0, durationMs: 31_000, costUsd: .03 })
  expect(trace.stages.map(stage => stage.title)).toEqual(['Ответ модели'])
  const [first, second] = trace.stages[0]!.calls
  expect(first).toMatchObject({ number: 1, inputTokens: 1_000, given: { history: true }, merged: false, tools: [{ name: 'make:read' }, { name: 'make:write', status: 'error', detail: { stageId: 'tool-2' } }] })
  expect(second).toMatchObject({ number: 2, cacheReadTokens: 1_000, given: { continued: true }, tools: [] })
  expect(first!.costUsd! + second!.costUsd!).toBeCloseTo(.03)
  expect(first!.costUsd!).toBeGreaterThan(second!.costUsd!)
})

it('groups the steps of a change and says when calls are not separated', () => {
  const trace = buildTurnTrace('c', 't', [
    row({ planStageId: 'change-gate', title: 'Разбор просьбы', costUsd: .001 }),
    row({ planStageId: 'change-edit', title: 'Правка', startedAt: 2_000, costUsd: .1 }),
    row({ planStageId: 'change-edit', title: 'Сверка с просьбой', startedAt: 3_000, costUsd: null }),
    row({ planStageId: 'check-1', stageId: 'page', title: 'Проверка страницы', startedAt: 4_000, costUsd: .01 }),
    row({ kind: 'tool', parentStageId: 'page', toolName: 'browser:read', startedAt: 4_500 })
  ])
  expect(trace).toMatchObject({ mode: 'direct_change', calls: 4 })
  expect(trace.costUsd).toBeCloseTo(.111)
  expect(trace.stages.map(stage => [stage.title, stage.calls.length])).toEqual([['Разбор просьбы', 1], ['Правка', 2], ['Проверка страницы', 1]])
  expect(trace.stages[2]!.calls[0]).toMatchObject({ merged: true, tools: [{ name: 'browser:read' }] })
})

it('reads the calls that the runner adds to the end of a Codex turn', () => {
  const usage = { input_tokens: 250, output_tokens: 30, calls: [{ startedAt: 5, durationMs: 7, input: 100, cached: 40, output: 10 }, { input: 'x' }] }
  expect(parseCodexLine(JSON.stringify({ type: 'turn.completed', usage }))).toMatchObject({ calls: [
    { startedAt: 5, durationMs: 7, inputTokens: 60, cacheReadTokens: 40, outputTokens: 10 }, { startedAt: 0, durationMs: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 }] })
  expect(parseCodexLine('{"type":"turn.completed","usage":{"input_tokens":1}}')).not.toHaveProperty('calls')
})

it('lists the shadow dispatcher last and keeps it out of the totals', () => {
  const trace = buildTurnTrace('c', 't', [
    row({ kind: 'dispatcher', stageId: 'shadow-dispatcher', title: 'Диспетчер (в тени)', status: 'error', startedAt: 0, durationMs: 90_000, costUsd: .5 }),
    row({ kind: 'model', stageId: 'model', startedAt: 1_000, durationMs: 2_000, costUsd: .03 })
  ])
  expect(trace).toMatchObject({ mode: 'normal', outcome: 'completed', calls: 1, startedAt: 1_000, durationMs: 2_000, costUsd: .03 })
  expect(trace.stages.map(stage => [stage.title, stage.shadow ?? false])).toEqual([['Ответ модели', false], ['Диспетчер (в тени)', true]])
})
