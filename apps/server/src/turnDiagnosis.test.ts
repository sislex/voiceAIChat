import { expect, it } from 'vitest'
import type { TurnSnapshot, TurnStage } from '@voicechat/shared'
import { diagnoseTurn } from './turnDiagnosis.js'

const model: TurnStage = {
  conversationId: 'c', turnId: 't', stageId: 'model', ordinal: 1, attempt: 1, kind: 'model',
  startedAt: 1, durationMs: 1, model: 'claude-test', provider: 'claude', status: 'completed',
  errorReason: null, inputTokens: 10, outputTokens: 1, inputBytes: null, outputBytes: null, toolName: null
}
const tool: TurnStage = { ...model, kind: 'tool', stageId: 'tool-2', ordinal: 2, toolName: 'read' }
const secret = 'private user request'
function snapshot(result = '', response = ''): TurnSnapshot {
  return {
    attempt: 1, complete: true,
    before: { provider: 'claude', model: 'claude-test', parameters: {}, coreVersion: '1',
      items: ['a','b'].map(id => ({ id, source: 'instruction', text: secret, revision: '1', hash: '1' })),
      blocks: [{ itemIds: ['a','b'], field: 'system', title: secret, bytes: 42, offset: 0 }],
      attachedItemIds: ['a','b','missing'], orderRevision: '1', tools: [], files: [],
      history: { count: 1, lastMessageId: '1', hash: '1' }, redacted: false, truncated: false },
    after: { response, events: [], status: 'completed', reason: null, calls: [
      { stageId: tool.stageId, tool: tool.toolName, arguments: secret, result, hash: '1', truncated: false }
    ], changes: [], metrics: {}, workspaceComplete: true, resolvedModel: null, reportedTools: null,
    redacted: false, truncated: false }
  }
}

it('compares required instructions to sent blocks and treats a reported conflict as a hypothesis', () => {
  const data = snapshot('', 'Conflicting instructions ' + secret)
  data.before.parameters.requiredItemIds = ['missing','a']
  const rows = diagnoseTurn([model], data)
  expect(rows).toMatchObject([
    { code: 'instruction_skipped', itemId: 'missing', confidence: 'hypothesis' },
    { code: 'instruction_conflict', confidence: 'hypothesis' }
  ])
  expect(JSON.stringify(rows)).not.toContain(secret)
})

it.each([
  ['ECONNREFUSED', 'connection_failure'], ['Invalid params -32602', 'bad_arguments'],
  ['EACCES', 'permission_denied'], ['file not found', 'file_missing'],
  ['tool not available', 'tool_unavailable'], ['rate limit exceeded', 'limit_reached']
])('attributes a failed tool to %s without inferring wrong selection', (message, code) => {
  const rows = diagnoseTurn([{ ...model, claims: [{ text: secret, actionClass: 'update', verdict: 'failed',
    stageId: tool.stageId }] }, { ...tool, status: 'error', errorReason: 'tool_failed' }], snapshot(message + secret))
  expect(rows).toMatchObject([{ code, stageId: tool.stageId, confidence: 'confirmed',
    recommendation: expect.stringMatching(/\S/) }])
  expect(JSON.stringify(rows)).not.toContain(secret)
})

it('distinguishes an unmatched action from an explicit tool rejection and a failed test', () => {
  const claim = { ...model, claims: [{ text: secret, actionClass: 'update', verdict: 'unconfirmed' }] } as TurnStage
  expect(diagnoseTurn([claim, tool])).toMatchObject([{ code: 'wrong_tool', confidence: 'hypothesis' }])
  const rows = diagnoseTurn([model, tool], null, [{ kind: 'tools_forbidden', passed: false, detail: 'read, ' + secret }])
  expect(rows).toMatchObject([{ code: 'check_failed', confidence: 'confirmed' },
    { code: 'wrong_tool', stageId: tool.stageId, confidence: 'confirmed' }])
  expect(JSON.stringify(rows)).not.toContain(secret)
})

it('requires both a knowledge miss and a report of insufficient data', () => {
  const stages = [model, { ...tool, toolName: 'mcp__kb__search' }]
  expect(diagnoseTurn(stages, snapshot('[]'))).toEqual([])
  expect(diagnoseTurn(stages, snapshot('[]', 'Недостаточно данных'))).toMatchObject([
    { code: 'knowledge_gap', confidence: 'hypothesis' }])
})

it('distinguishes storage clipping, near-window input and actual history truncation', () => {
  const data = snapshot()
  data.before.truncated = true
  expect(diagnoseTurn([model], data)).toEqual([])
  expect(diagnoseTurn([{ ...model, inputTokens: 182000 }])).toMatchObject([
    { code: 'context_overload', confidence: 'hypothesis' }])
  data.before.parameters.historyTruncated = true
  expect(diagnoseTurn([model], data)).toMatchObject([{ code: 'context_overload', confidence: 'confirmed' }])
})
