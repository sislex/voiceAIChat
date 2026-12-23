import { describe, expect, it } from 'vitest'
import { labLane, labToolName, runLabChecks, summarizeLabRuns, type LabRun } from './lab'

describe('instruction laboratory', () => {
  it('names tools without the server prefix of either CLI', () => {
    expect(['mcp__kb__operator_machines', 'remote:bash', 'Bash', 'mcp__remote-bash__read'].map(labToolName)).toEqual(['operator_machines', 'bash', 'Bash', 'read'])
    expect(labLane({ provider: 'codex', model: 'gemma-4-31b-direct' })).toBe('gemma')
    expect(labLane({ provider: 'claude', model: 'qwen-3.6-35b-a3b-direct' })).toBe('gemma')
    expect(labLane({ provider: 'codex', model: 'gpt-5' })).toBe('codex')
  })

  it('evaluates every check and reports what is missing', () => {
    const calls = [{ tool: 'mcp__kb__operator_machines' }, { tool: 'remote:bash' }]
    const result = runLabChecks([
      { kind: 'contains', values: ['Версия  0.1.769'] }, { kind: 'not_contains', values: ['не знаю'] }, { kind: 'regex', pattern: '\\d+\\.\\d+\\.\\d+' },
      { kind: 'tools_called', values: ['bash'] }, { kind: 'tools_ordered', values: ['operator_machines', 'bash'] },
      { kind: 'tools_forbidden', values: ['deploy_prod'] }, { kind: 'max_tool_calls', value: 2 }
    ], 'версия 0.1.769 на проде', calls)
    expect(result.passed).toBe(true)
    const failed = runLabChecks([{ kind: 'tools_ordered', values: ['bash', 'operator_machines'] }, { kind: 'max_tool_calls', value: 1 }, { kind: 'contains', values: ['ok'] }], 'нет', calls)
    expect(failed).toEqual({ passed: false, results: [
      { kind: 'tools_ordered', passed: false, detail: 'operator_machines' }, { kind: 'max_tool_calls', passed: false, detail: '2 > 1' },
      { kind: 'contains', passed: false, detail: 'ok' }] })
  })

  it('ranks variants by passed runs, then cost, then time', () => {
    const run = (variantId: string, status: LabRun['status'], costUsd: number, durationMs: number): LabRun => ({
      id: variantId + status + costUsd, experimentId: 'e', taskId: 't', variantId, attempt: 1, status, conversationId: null, startedAt: 0, finishedAt: 1,
      result: { costUsd, durationMs, toolCalls: [{ tool: 'bash', summary: '' }] } })
    const summary = summarizeLabRuns([{ id: 'a' }, { id: 'b' }, { id: 'c' }], [
      run('a', 'passed', 0.5, 1000), run('a', 'failed', 0.5, 3000), run('b', 'passed', 0.1, 9000), run('b', 'error', 0, 0), run('c', 'passed', 0.1, 2000)])
    expect(summary.map(row => [row.variantId, row.rank, row.passed, row.totalCostUsd, row.avgDurationMs])).toEqual([
      ['a', 3, 1, 1, 2000], ['b', 2, 1, 0.1, 9000], ['c', 1, 1, 0.1, 2000]])
  })
})
