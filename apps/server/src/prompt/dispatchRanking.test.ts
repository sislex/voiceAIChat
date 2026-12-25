import { expect, it } from 'vitest'
import type { LlmClient, ModeCapabilities, TurnStage } from '@voicechat/shared'
import { TurnStages } from '../turnStages.js'
import { dispatchCapabilities, dispatchSkipDecision } from './dispatcher.js'
import { modelDecision, recheckDispatch, validDispatchRequest } from './dispatchRanking.js'

const mode: ModeCapabilities = {
  dispatcher: { enabled: true, model: '' }, instructions: [], skills: [],
  scenarios: [
    ['edit', 'Update cart code', 'make_write_file'],
    ['view', 'Cart preview', 'make_preview_link'],
    ['other', 'Export reports', 'browser_click']
  ].map(([id, when, tool]) => ({
    id, title: id, when, tools: [tool], inputs: [], steps: [], done: '', skills: [], models: []
  }))
}
const request = 'Update cart code preview PRIVATE_MARKER'
const original = modelDecision(mode, request, { scenarioId: 'other' })

it('ranks distinct description matches and keeps the model choice separate', () => {
  const result = recheckDispatch(original, {})
  expect(result.selected?.id).toBe('edit')
  expect(result.candidates.map(item => item.reason)).toEqual(['best_match', 'lower_score', 'below_threshold'])
  expect(result.candidates[0]).toMatchObject({ score: 3, matchedKeywords: ['update', 'cart', 'code'] })
  expect(original.selected?.id).toBe('other')
  expect(original.candidates[2]).toMatchObject({ score: 0, reason: 'model_selected' })
  expect(JSON.stringify([original, result])).not.toContain('PRIVATE_MARKER')
})

it('rejects every candidate below threshold and breaks ties by catalogue order', () => {
  const empty = recheckDispatch(modelDecision(mode, 'unrelated content', {}), {})
  expect(empty.selected).toBeNull()
  expect(empty.candidates.every(item => item.result === 'rejected' && item.reason === 'below_threshold')).toBe(true)
  const tie = recheckDispatch(modelDecision(mode, 'cart cart', {}), {})
  expect(tie.selected?.id).toBe('edit')
  expect(tie.candidates[1].reason).toBe('tie_break')
})

it('applies explicit exclusions and constraints without mutating stored features', () => {
  const before = JSON.stringify(original)
  for (const options of [{ excludedScenarioIds: ['edit'] }, { constraints: { previewOnly: true } },
    { constraints: { noCodeChanges: true } }]) {
    const result = recheckDispatch(original, options)
    expect(result.selected?.id).toBe('view')
    expect(result.candidates[0].reason).toBe('excluded_by_user')
  }
  expect(JSON.stringify(original)).toBe(before)
  expect(validDispatchRequest({ constraints: { previewOnly: 'true' } })).toBe(false)
  expect(validDispatchRequest({ excludedScenarioIds: [null] })).toBe(false)
})

it('records a closed skip reason before the stage is saved', () => {
  const rows: TurnStage[] = []
  const stages = new TurnStages('c', 't', async row => { rows.push(row) }, () => {})
  const stage = stages.main('dispatcher')
  const context = { lab: false, followUp: false, hasConversation: true }
  stage.row.decision = dispatchSkipDecision(mode, 'ok', context)
  expect(dispatchSkipDecision(undefined, request, context).skipReason).toBe('disabled_in_mode')
  expect(dispatchSkipDecision(mode, request, { ...context, lab: true }).skipReason).toBe('lab_run')
  expect(dispatchSkipDecision({ ...mode, scenarios: [] }, request, context).skipReason).toBe('no_scenarios')
  expect(dispatchSkipDecision(mode, request, context).skipReason).toBe('error')
  stage.finish('skipped')
  expect(rows[0]).toMatchObject({ status: 'skipped', decision: { skipReason: 'follow_up', selected: null } })
})

it('records a projection without changing the model answer or copying its reason', async () => {
  const rows: TurnStage[] = []
  const stages = new TurnStages('c', 't', async row => { rows.push(row) }, () => {})
  const client = {
    send(_input: unknown, callbacks: { onDone: (answer: string) => void }) {
      callbacks.onDone(JSON.stringify({ scenario: 'other', reason: 'PRIVATE_MARKER' }))
      return { cancel() {} }
    }
  } as unknown as LlmClient
  const result = await dispatchCapabilities(client, 'haiku', mode, request, 'u', () => true,
    1000, stages.main('dispatcher'), undefined, { excludedScenarioIds: ['other', 'edit'] })
  expect(result?.scenarioId).toBe('other')
  expect(rows[0].decision).toMatchObject({ method: 'model', selected: { id: 'other' },
    recalculated: { method: 'keyword', selected: { id: 'view' } } })
  expect(JSON.stringify(rows[0].decision)).not.toContain('PRIVATE_MARKER')
})
