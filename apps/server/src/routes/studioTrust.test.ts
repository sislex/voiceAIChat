import { expect, it } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { builtinOperatorMode, EMPTY_CAPABILITIES, type SharedMode, type TurnStage } from '@voicechat/shared'
import { setupRestHarness } from './restHarness.js'
import { snapshotItems } from '../turnSnapshots.js'
import { StudioFreshnessService } from '../studio/freshness.js'
import { itemId } from '../studio/items.js'

const h = setupRestHarness()
const mode: SharedMode = { ...builtinOperatorMode(100), builtin: false, id: 'shared:trust',
  createdBy: h.U, assistantMode: 'workspace', grants: [], version: 1,
  capabilities: { ...EMPTY_CAPABILITIES, skills: [{ id: 'review', title: 'Review', text: 'Read',
    when: 'On request', tools: [] }] } }
const url = '/api/studio/items/' + encodeURIComponent(itemId('skill', 'mode', mode.id, 'review')) + '/trust'

function recorder(conversation: () => string) {
  const skill = [...snapshotItems([], mode.capabilities).values()][0]!
  return async function record(turn: string, claimCheck: 'confirmed' | 'unconfirmed', hash = skill.hash, sent = true,
    toolName = 'bash') {
    const id = conversation()
    await h.db.chat.beginTurnSnapshot(id, turn, 1, { before: {
      model: 'test', provider: 'test', parameters: { sharedModeId: mode.id }, coreVersion: '1',
      items: [{ ...skill, hash }], attachedItemIds: [skill.id], tools: [], orderRevision: '1',
      blocks: sent ? [{ itemIds: [skill.id], field: 'prompt', title: 'skill', offset: 0, bytes: 1 }] : [],
      files: [], history: { count: 0, lastMessageId: null, hash: '' }, redacted: false, truncated: false
    }, request: { prompt: 'x', system: '', composite: false } })
    const model: TurnStage = { conversationId: id, turnId: turn, attempt: 1, ordinal: 1, startedAt: 100,
      kind: 'model', stageId: 'm', status: 'completed', errorReason: null, durationMs: 1,
      model: 'test', provider: 'test', inputTokens: 1, outputTokens: 1, inputBytes: 1, outputBytes: 1,
      toolName: null, claimCheck, claims: [{ text: 'Ran', actionClass: 'run', stageId: 'x', verdict: claimCheck }] }
    await h.db.chat.finishTurnSnapshot(id, turn, 1, { response: '', changes: [], workspaceComplete: true,
      calls: [], metrics: {}, resolvedModel: 'test', reportedTools: [], status: 'completed', reason: null,
      redacted: false, truncated: false, events: [model, { ...model, kind: 'tool', stageId: 'x', toolName }] })
  }
}

it('keeps Make preview successes out of real orders and requests evidence for small samples', async () => {
  await h.db.settings.saveSharedMode(mode, null)
  const { id } = await h.db.chat.createConversation(h.U, 'Make', 'make')
  const record = recorder(() => id)
  await record('preview', 'confirmed', undefined, true, 'make_preview_link')
  const get = async (task: string) => (await h.inj({ method: 'GET', url: url + '?task=' + task })).json()
  expect((await get('make-preview')).personal).toMatchObject({ applications: 1, successes: 1 })
  expect((await get('make-order')).personal).toMatchObject({ applications: 0, level: 'experimental',
    reasons: ['insufficient_data'], nextAction: 'independent_check' })
  await record('order', 'unconfirmed', undefined, true, 'make_order')
  expect((await get('make-order')).personal).toMatchObject({ applications: 1, successes: 0 })
  expect((await get('')).error).toBe('invalid_request')
  expect((await h.inj({ method: 'GET', url })).json()).toMatchObject({
    context: null, personal: { nextAction: 'select_context', recommended: false }
  })
})

it('withdraws trust for a stale dependency without scheduling a recheck on GET', async () => {
  await h.db.settings.saveSharedMode(mode, null)
  const { id } = await h.db.chat.createConversation(h.U, 'Trust')
  await recorder(() => id)('ok', 'confirmed')
  const freshness = new StudioFreshnessService(h.db, { now: () => 100 })
  await freshness.confirm({ itemId: mode.id, revision: '1',
    dependencies: [{ kind: 'model', id: 'claude:test', hash: 'obsolete' }] }, 0)
  const res = await h.inj({ method: 'GET', url })
  expect(res.json().personal).toMatchObject({ level: 'experimental', recommended: false,
    reasons: expect.arrayContaining(['dependency_changed']), nextAction: 'independent_check' })
  expect((await h.db.freshness.versions(mode.id))[0]?.pending).toBeNull()
})

it('raises trust for a closed item without changing its grants or exposing the card', async () => {
  await h.db.settings.saveSharedMode(mode, null)
  let { id } = await h.db.chat.createConversation(h.U, 'Trust')
  const record = recorder(() => id)
  const skill = [...snapshotItems([], mode.capabilities).values()][0]!
  await record('old', 'confirmed', 'other-version')
  await record('attached', 'confirmed', skill.hash, false)
  await record('ok', 'confirmed')
  const res = await h.inj({ method: 'GET', url })
  expect(res.statusCode).toBe(200)
  expect(res.json()).toMatchObject({ accessScope: 'personal', sharingEnabled: false, community: null,
    personal: { level: 'personal', users: 1, applications: 1, successes: 1 } })
  await record('claim', 'unconfirmed')
  expect((await h.inj({ method: 'GET', url })).json().personal).toMatchObject({
    level: 'experimental', applications: 2, successes: 1, successRate: 0.5 })
  expect((await h.inj({ method: 'GET', url: url + '?environment=lab' })).json().personal.applications).toBe(0)
  const variant = { provider: 'claude' as const, model: 'test', assistantMode: 'workspace' as const, sharedModeId: mode.id }
  const lab = await h.db.chat.createLabExperiment(h.U, {
    name: 'Compare', projectId: null, tasks: [{ id: 't', title: 'Review', prompt: 'Run', checks: [] }],
    variants: [{ ...variant, id: 'on', disabledContext: [] }, { ...variant, id: 'off', disabledContext: [skill.id] }]
  }, ['on', 'off'].map(variantId => ({ taskId: 't', variantId, attempt: 1 })))
  for (const run of await h.db.chat.listLabRuns(lab.id)) {
    const on = run.variantId === 'on'
    id = (await h.db.chat.createConversation(h.U, run.variantId)).id
    await h.db.chat.updateLabRun(run.id, { status: 'passed', conversationId: id, result: {
      checks: [{ kind: 'contains', passed: true, detail: '' }], inputTokens: on ? 60 : 100
    } })
    if (on) await record('lab', 'confirmed')
  }
  expect((await h.inj({ method: 'GET', url: url + '?environment=lab' })).json().personal)
    .toMatchObject({ applications: 1, successes: 1, tokensSaved: 40 })
  expect((await h.inj({ method: 'GET', url })).json().personal.applications).toBe(2)
  const payload = { version: '1', enabled: true }
  expect((await h.inj({ method: 'PUT', url, payload })).json()).toMatchObject({ sharingEnabled: true, community: null })
  expect((await h.db.settings.getSharedMode(mode.id))?.grants).toEqual([])
  await h.db.identity.createUser('outsider', 'password', 'developer')
  const headers = { authorization: 'Bearer ' + signToken({ name: 'outsider', role: 'developer' }, h.SECRET) }
  expect((await h.inj({ method: 'GET', url, headers })).statusCode).toBe(404)
  expect((await h.inj({ method: 'PUT', url, headers, payload })).statusCode).toBe(404)
})
