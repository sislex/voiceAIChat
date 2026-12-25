import { expect, it } from 'vitest'
import { EMPTY_CAPABILITIES, instructionContextId, type TurnStage } from '@voicechat/shared'
import { buildStageSnapshot } from '../turnStageSnapshots.js'
import { replayInput } from './stageReplay.js'

const stage: TurnStage = { conversationId: 'c', turnId: 't', stageId: 'model', attempt: 1, ordinal: 1,
  kind: 'model', startedAt: Date.now(), durationMs: 1, provider: 'claude', model: 'sonnet', status: 'completed',
  errorReason: null, inputTokens: 1, outputTokens: 1, inputBytes: 1, outputBytes: 1, toolName: null }

it('keeps the selection and renders linked skills once in a UTF-8 prompt', () => {
  const snapshot = buildStageSnapshot(stage, { input: '🙂old / old', output: 'ok', blocks: [
    { field: 'prompt', title: 'Scenario', offset: 4, bytes: 3,
      itemIds: ['mode-scenario-check', 'mode-skill-help'].map(instructionContextId) }
  ] })!
  const result = replayInput(snapshot, { ...EMPTY_CAPABILITIES,
    scenarios: [{ id: 'check', title: 'Check', when: 'always', inputs: [], steps: ['New step'],
      done: 'checked', skills: ['help'], tools: [], models: [] }],
    skills: [{ id: 'help', title: 'Help', when: 'always', text: 'New skill', tools: [] }] })
  if (typeof result === 'string') throw Error(result)
  expect(result.system).toBe('')
  expect(result.prompt).toMatch(/^🙂[\s\S]*New step[\s\S]* \/ old$/)
  expect(result.prompt.split('New skill')).toHaveLength(2)
  expect(replayInput(snapshot)).toEqual({ system: '', prompt: '🙂old / old' })
})

it('rejects composite model requests even without redaction or truncation', () => {
  expect(replayInput(buildStageSnapshot(stage, { input: 'x', output: 'y', composite: true }))).toBe('missing')
})
