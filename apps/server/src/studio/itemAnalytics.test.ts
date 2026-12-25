import { expect, it } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { builtinOperatorMode, EMPTY_CAPABILITIES, parseModeCapabilities, type SharedMode } from '@voicechat/shared'
import { setupRestHarness } from '../routes/restHarness.js'
import { createTurnManager } from '../turns.js'
import type { LlmClient, LlmStreamHandlers } from '../claude/types.js'
import { turnMode } from '../prompt/capabilitySource.js'
import { itemId } from './items.js'
import { stability } from './itemStability.js'
import { participated } from './itemEvidence.js'

const h = setupRestHarness()
const root = '/api/studio/items/'
const builtin = 'builtinText:builtin.no-tools-answer'
const url = (id: string, suffix: string) => root + encodeURIComponent(id) + '/' + suffix
const get = (id: string, suffix = 'versions') => h.inj({ method: 'GET', url: url(id, suffix) })
const save = (id: string, text: string) => h.inj({ method: 'PUT', url: url(id, 'draft'), payload: { text } })
const publish = (id: string, expectedRevision: string | number) =>
  h.inj({ method: 'POST', url: url(id, 'publish'), payload: { expectedRevision } })

function makeMode(): SharedMode {
  return { ...builtinOperatorMode(100), builtin: false, id: 'shared:card', createdBy: h.U,
    name: 'Review', instructions: 'Original', disabled: ['mcp-kb-search'], assistantMode: 'workspace',
    capabilities: { ...EMPTY_CAPABILITIES, skills: [{ id: 'review', title: 'Review', text: 'Read',
      when: 'On request', tools: ['mcp__kb__search', 'missing_tool'] }] } }
}


it('separates published versions and resolves a result back to its live attempt', async () => {
  const requests: string[] = [], handlers: LlmStreamHandlers[] = []
  const claude: LlmClient = { send(request, stream) {
    requests.push(request.systemPrompt ?? '')
    handlers.push(stream)
    return { cancel() {} }
  } }
  const manager = createTurnManager({ db: h.db, claude, chatTextOnly: true })
  const conv = await h.db.chat.createConversation(h.U, 'Card')
  async function run(n: number) {
    const msg = await h.db.chat.addMessage(h.U, conv.id, `u${n}`, 'Hello', '10:00')
    await manager.start({ userId: h.U, conversationId: conv.id, messageId: msg.id,
      segments: [{ speakerId: 1, text: msg.text }] })
    await handlers[n]!.onDone('Answer')
    await manager.idle()
    return (await h.db.chat.turnStages(h.U, conv.id))!.turnId!
  }
  const text = 'Review the résumé.'
  expect((await save(builtin, text)).statusCode).toBe(200)
  const before = await run(0)
  expect(requests[0]).not.toContain(text)
  expect((await publish(builtin, 0)).statusCode).toBe(200)
  const after = await run(1)
  expect(requests[1]).toContain(text)
  const v0 = (await get(builtin, 'results?revision=0')).json()
  const v1 = (await get(builtin, 'results?revision=1&page=1')).json()
  expect(v0.items.map((row: { turnId: string }) => row.turnId)).toEqual([before])
  expect(v1.items.map((row: { turnId: string }) => row.turnId)).toEqual([after])
  expect(v1.stability).toEqual({ status: 'insufficient_data', count: 1 })
  const hit = v1.items[0]
  const attempt = await h.db.chat.turnSnapshot(h.U, hit.conversationId, hit.turnId, hit.attempt)
  expect(attempt?.before.items).toContainEqual(expect.objectContaining({ id: 'builtin.no-tools-answer', revision: '1' }))
  const usage = await get(builtin, 'usage?revision=1')
  expect(usage.statusCode).toBe(200)
  expect(usage.json().recentCalls).toContainEqual({ conversationId: conv.id, turnId: hit.turnId,
    attempt: hit.attempt, stageId: 'model', startedAt: expect.any(Number) })
  expect(usage.json().series).toContainEqual(expect.objectContaining({ attempts: 1 }))

  const exp = await h.db.chat.createLabExperiment(h.U, { name: 'Proof', projectId: null, tasks: [], variants: [] },
    [{ taskId: 't', variantId: 'v', attempt: 1 }])
  const [lab] = await h.db.chat.listLabRuns(exp.id)
  await h.db.chat.updateLabRun(lab!.id, { status: 'running', conversationId: conv.id, startedAt: Date.now() })
  await h.db.chat.updateLabRun(lab!.id, { status: 'passed', finishedAt: Date.now(),
    result: { model: 'test', durationMs: 42, costUsd: 0.1 } })
  expect((await get(builtin, 'results?revision=1')).json().items).toEqual([
    expect.objectContaining({ source: 'lab', experimentId: exp.id, runId: lab!.id, costUsd: 0.1 })
  ])
  expect((await get(builtin, 'results?revision=0')).json().items).toEqual([])
})

it('requires five observations and keeps missing costs out of the deviation', () => {
  const values = [1,2,3,4,5].map(x => ({ status: x === 1 ? 'error' : 'completed', costUsd: x, durationMs: x * 10 }))
  expect(stability(values.slice(0,4))).toEqual({ status: 'insufficient_data', count: 4 })
  expect(stability(values)).toMatchObject({ count: 5, successRate: 0.8, costUsdStdDev: Math.sqrt(2),
    durationMsStdDev: Math.sqrt(200) })
  expect(stability(values.map(v => ({ ...v, costUsd: null })))).toMatchObject({ costUsdStdDev: null })
})

it('does not infer participation from equal text or another mode', () => {
  const query = { group: 'mode', mode: 'a', revision: '2', key: 'rule', from: 0, to: 10, user: 'user' }
  const proof = { mode: 'a', version: '2', order: 'legacy', items: [['rule','hash','hash'] as [string,string,string]] }
  expect(participated(proof, query)).toBe(true)
  expect(participated({ ...proof, mode: 'b' }, query)).toBe(false)
  expect(participated({ ...proof, version: '1' }, query)).toBe(false)
  expect(participated({ ...proof, items: [] }, query)).toBe(false)
})

it('checks the stored Make rule and filters it in the runtime mode', async () => {
  const mode = makeMode()
  const condition = { variable: 'mode', operator: 'eq', value: 'make', action: 'include' } as const
  const rule = { id: 'make-only', title: 'Make', text: 'Make instruction', required: true, condition }
  mode.capabilities!.instructions = [rule]
  await h.db.settings.saveSharedMode(mode, null)
  const id = itemId('instruction','mode',mode.id,rule.id)
  const check = async (context: object) => (await h.inj({ method: 'POST', url: url(id, 'condition/check'),
    payload: { context } })).json()
  expect(await check({ mode: 'make' })).toMatchObject({ applies: true })
  expect(await check({ mode: 'workspace' })).toMatchObject({ applies: false, reason: 'value_mismatch' })
  expect(await check({})).toMatchObject({ applies: false, status: 'not_applicable', variable: 'mode' })
  expect(turnMode({ id: 'test', assistantMode: 'workspace' }, mode)?.capabilities?.instructions).toEqual([])
  expect(turnMode({ id: 'test', assistantMode: 'make' }, mode)?.capabilities?.instructions).toEqual([rule])
  for (const patch of [{ operator: 'eval' }, { value: 'other' }, { action: 'run' }]) {
    expect(parseModeCapabilities({ instructions: [{ ...rule, condition: { ...condition, ...patch } }] }).ok).toBe(false)
  }
})

it('shares a stage template and reads both scenarios against the archived skill revision', async () => {
  const mode = makeMode()
  mode.capabilities!.skills[0]!.stageTemplate = true
  mode.capabilities!.skills[0]!.tools = []
  mode.capabilities!.scenarios = ['first','second'].map(id => ({
    id, title: id, when: 'Always', steps: ['Review'], inputs: [], skills: ['review'], done: 'Checked', tools: [], models: []
  }))
  await h.db.settings.saveSharedMode(mode, null)
  const skill = itemId('skill','mode',mode.id,'review')
  const ids = ['first','second'].map(key => itemId('scenario','mode',mode.id,key))
  expect((await get(skill, 'usage')).json().scenarios.map((r: { id: string }) => r.id).sort()).toEqual(ids)
  expect((await save(skill,'Revised')).statusCode).toBe(200)
  expect((await publish(skill,1)).json().revision).toBe('2')
  for (const id of ids) {
    for (const revision of ['1','2']) {
      const result = await get(id, 'composition?revision=' + revision)
      expect(result.json().dependencies).toContainEqual(expect.objectContaining({ id: skill, revision, status: 'ok' }))
    }
  }
  expect((await get(skill,'composition?revision=1')).json().preview.text).toContain('Read')
  expect((await get(skill,'composition?revision=2')).json().preview.text).toContain('Revised')
  expect((await get(skill,'composition?revision=3')).statusCode).toBe(404)
})

it('keeps private usage, historical composition, conditions and results inaccessible', async () => {
  const mode = makeMode()
  await h.db.settings.saveSharedMode(mode, null)
  await h.db.identity.createUser('outsider', 'password', 'developer')
  const headers = { authorization: 'Bearer ' + signToken({ name: 'outsider', role: 'developer' }, h.SECRET) }
  const id = itemId('mode', 'shared', mode.id)
  for (const suffix of ['usage', 'results?revision=1', 'composition?revision=1']) {
    expect((await h.inj({ method: 'GET', url: url(id, suffix), headers })).statusCode).toBe(404)
  }
  expect((await h.inj({ method: 'POST', url: url(id, 'condition/check'), headers,
    payload: { context: {} } })).statusCode).toBe(404)
})

it('distinguishes inherited blocks from local content and immutable rules', async () => {
  const mode = makeMode()
  await h.db.settings.saveSharedMode(mode, null)
  const block = async (key: string) => (await h.inj({ method: 'GET',
    url: root + encodeURIComponent(itemId('contextBlock', key)) + '?mode=' + encodeURIComponent(mode.id) })).json()
  expect(await block('history')).toMatchObject({ inherited: true, dynamic: true, immutable: true })
  expect(await block('skills')).toMatchObject({ inherited: false, dynamic: true, immutable: false })
  expect(await block('rules')).toMatchObject({ immutable: true })
})
