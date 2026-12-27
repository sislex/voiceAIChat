import { describe, expect, it } from 'vitest'
import { analyzeLabRuns, labModelMatches, labLane, labToolName, runLabChecks, summarizeLabRuns, type LabRun, type LabVariant } from './lab'

describe('instruction laboratory', () => {
  it('pins short names within the provider and preserves ambiguity', () => {
    for (const name of [' Haiku ', 'claude-haiku', 'claude-haiku-5-5'])
      expect(labModelMatches('claude', name)).toEqual(['claude-haiku-5-5'])
    expect(labModelMatches('claude', 'sonnet')).toEqual(['claude-sonnet-5-6'])
    expect(labModelMatches('claude', 'claude-sonnet-5-5')).toEqual(['claude-sonnet-5-5'])
    expect(labModelMatches('codex', 'haiku')).toEqual([])
    expect(labModelMatches('claude', 'haiku-invalid')).toEqual([])
    expect(labModelMatches('codex', 'gpt-6').length).toBeGreaterThan(1)
  })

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

  it('tells needed instructions, gaps of a weak model and an instruction that carried over', () => {
    const variant = (id: string, model: string, extra: Partial<LabVariant> = {}): LabVariant => ({ id, provider: 'claude', model, assistantMode: 'operator', ...extra })
    const run = (variantId: string, taskId: string, passed: boolean, tools: string[], inputTokens = 1000): LabRun => ({
      id: variantId + taskId, experimentId: 'e', taskId, variantId, attempt: 1, status: passed ? 'passed' : 'failed', conversationId: null, startedAt: 0, finishedAt: 1,
      result: { inputTokens: 10, cacheReadTokens: inputTokens - 10, durationMs: inputTokens, toolCalls: tools.map(tool => ({ tool, summary: '' })), checks: passed ? [] : [{ kind: 'tools_called', passed: false, detail: 'prod_disk' }] } })
    const variants = [
      variant('strong', 'opus'), variant('strong-lean', 'opus', { disabledContext: ['instruction:kb'] }), variant('strong-bare', 'opus', { disabledContext: ['instruction:operator'] }),
      variant('weak', 'local'), variant('weak-hint', 'local', { extraInstructions: 'Диск прода смотри prod_disk.' })
    ]
    const analysis = analyzeLabRuns({ variants }, [
      run('strong', 'disk', true, ['mcp__kb__prod_disk']), run('strong', 'ver', true, ['mcp__kb__prod_status']),
      run('strong-lean', 'disk', true, ['mcp__kb__prod_disk'], 700), run('strong-lean', 'ver', true, ['mcp__kb__prod_status'], 700),
      run('strong-bare', 'disk', false, ['remote:bash'], 400), run('strong-bare', 'ver', true, ['mcp__kb__prod_status'], 400),
      run('weak', 'disk', false, ['remote:bash']), run('weak', 'ver', true, ['mcp__kb__prod_status']),
      run('weak-hint', 'disk', true, ['mcp__kb__prod_disk']), run('weak-hint', 'ver', true, ['mcp__kb__prod_status'])
    ])
    expect(analysis.referenceId).toBe('strong')
    expect(analysis.ablation).toEqual([
      { variantId: 'strong-lean', baselineId: 'strong', disabledContext: ['instruction:kb'], verdict: 'not_needed', passedDelta: 0, inputTokensSaved: 300, durationMsSaved: 300 },
      { variantId: 'strong-bare', baselineId: 'strong', disabledContext: ['instruction:operator'], verdict: 'needed', passedDelta: -1, inputTokensSaved: 600, durationMsSaved: 600 }
    ])
    expect(analysis.gaps).toEqual([{ variantId: 'weak', referenceId: 'strong', taskId: 'disk', missingTools: ['prod_disk'], extraTools: ['bash'], failedChecks: ['tools_called: prod_disk'] }])
    expect(analysis.transfer).toEqual([{ variantId: 'weak-hint', baselineId: 'weak', extraInstructions: 'Диск прода смотри prod_disk.', verdict: 'helps', passedDelta: 1, gainedTasks: ['disk'], lostTasks: [] }])
  })

})

it('passes only verified or claim-free responses when the claims check is requested', () => {
  for (const verdict of ['none', 'confirmed', 'unconfirmed', 'failed', undefined] as const) {
    const passed = verdict === 'none' || verdict === 'confirmed'
    expect(runLabChecks([{ kind: 'claims' }], 'answer', [], verdict)).toEqual({
      passed, results: [{ kind: 'claims', passed, detail: verdict ?? 'missing' }]
    })
  }
})
