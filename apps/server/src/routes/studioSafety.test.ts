import { expect, it, vi } from 'vitest'
import { builtinOperatorMode, EMPTY_CAPABILITIES, type SharedMode, type TurnStage } from '@voicechat/shared'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { setupRestHarness } from './restHarness.js'
import { itemId } from '../studio/items.js'
import { guardStudioTurn, recordStudioFailure } from '../studio/safety.js'
import { StudioFreshnessService } from '../studio/freshness.js'
import { observations, observeCatalog } from '../studio/itemDiscovery.js'
import { digest, snapshotItems } from '../turnSnapshots.js'

const h = setupRestHarness()
const mode: SharedMode = { ...builtinOperatorMode(100), builtin: false, id: 'shared:safety',
  createdBy: h.U, assistantMode: 'workspace', grants: [], version: 1,
  capabilities: { ...EMPTY_CAPABILITIES, skills: [{ id: 'review', title: 'Review', text: 'Read',
    when: 'On request', tools: [] }], scenarios: [{ id: 'check', title: 'Check', when: 'Review',
    inputs: [], steps: ['Check'], done: 'Complete', skills: ['review'], models: [], tools: [] }] } }
const skill = itemId('skill', 'mode', mode.id, 'review')
const scenario = itemId('scenario', 'mode', mode.id, 'check')
const parent = itemId('mode', 'shared', mode.id)
const url = (id: string) => '/api/studio/items/' + encodeURIComponent(id) + '/safety'
const post = (payload: Record<string, unknown>) => h.inj({ method: 'POST', url: url(skill), payload })

async function evidence(version: number, passed: boolean, input = 'private task') {
  const { id } = await h.db.chat.createConversation(h.U, 'Private')
  const item = [...snapshotItems([], mode.capabilities).values()].find(x => x.source === 'skill')!
  const ref = { conversationId: id, turnId: 'turn-' + id, attempt: 1 }
  await h.db.chat.beginTurnSnapshot(id, ref.turnId, 1, { before: {
    model: 'test', provider: 'test', parameters: { sharedModeId: mode.id, sharedModeVersion: version,
      studioInputHash: digest(input) }, coreVersion: '1', items: [item], attachedItemIds: [item.id],
    tools: [], orderRevision: '1', blocks: [{ itemIds: [item.id], field: 'prompt', title: 'skill', offset: 0, bytes: 1 }],
    files: [], history: { count: 0, lastMessageId: null, hash: '' }, redacted: false, truncated: false
  }, request: { prompt: 'x', system: '', composite: false } })
  const model: TurnStage = { ...ref, ordinal: 1, startedAt: 1, kind: 'model', stageId: 'm', status: 'completed',
    errorReason: null, durationMs: 1, model: 'test', provider: 'test', inputTokens: 1, outputTokens: 1,
    inputBytes: 1, outputBytes: 1, toolName: null, claimCheck: passed ? 'confirmed' : 'failed',
    claims: [{ text: 'Ran', actionClass: 'run', stageId: 'x', verdict: passed ? 'confirmed' : 'failed' }] }
  const after = { response: 'private answer', changes: [], workspaceComplete: true,
    calls: [{ stageId: 'x', tool: 'bash', result: 'ok', arguments: '', truncated: false, hash: '1' }],
    metrics: {}, resolvedModel: 'test', reportedTools: [], status: 'completed' as const, reason: null,
    redacted: false, truncated: false, events: [model, { ...model, kind: 'tool' as const, stageId: 'x', toolName: 'bash' }] }
  await h.db.chat.finishTurnSnapshot(id, ref.turnId, 1, after)
  return { ref, after }
}

it('blocks the visible chain, evicts observations and stops previously queued transitive rechecks', async () => {
  const execute = vi.fn(async () => ({ result: 'passed' as const, costUsd: 1 }))
  const service = new StudioFreshnessService(h.db, { execute, dailyBudgetUsd: 10, now: () => 1000 })
  const context = { userId: h.U, mode: 'workspace' as const, sharedModeId: mode.id }
  const ids = [mode.id, 'shared:second', 'shared:third']
  for (const [i, id] of ids.entries()) {
    await h.db.settings.saveSharedMode({ ...mode, id }, null)
    await service.confirm({ itemId: id, revision: '1',
      dependencies: i ? [{ kind: 'item', id: ids[i - 1], hash: '1' }] : [] }, 0)
    await h.db.freshness.enqueue(id, '1', 'schedule')
  }
  observeCatalog(context, 'kb', [])
  expect(observations(context, new Set()).size).toBe(1)
  const res = await post({ action: 'quarantine', version: '1' })
  expect(res.statusCode).toBe(200)
  expect(res.json().affected.map((r: { itemId: string }) => r.itemId).sort()).toEqual([parent, scenario, skill].sort())
  expect(observations(context, new Set()).size).toBe(0)
  expect((await h.inj({ method: 'GET', url: url(scenario) })).json().blocked).toBe(true)
  await service.run()
  expect(execute).not.toHaveBeenCalled()
  expect((await service.status(ids[2])).recommended).toBe(false)
  await expect(guardStudioTurn(h.db, mode.id, 1)).rejects.toThrow('studio_quarantined')
})

it('requires a new version, matching regression, latest passing check and moderator approval', async () => {
  await h.db.settings.saveSharedMode(mode, null)
  const failure = (await evidence(1, false)).ref
  const result = await post({ action: 'quarantine', version: '1', failure })
  expect(result.json().incidents[0].regression.failure).toBe('unsupported_claim')
  const stored = await h.db.settings.getAppConfig('studio.safety.v1')
  for (const secret of ['private task', 'private answer', failure.conversationId]) expect(stored).not.toContain(secret)
  await expect(guardStudioTurn(h.db, null, undefined, undefined, true,
    { user: h.U, source: failure })).rejects.toThrow('studio_quarantined')
  await h.db.settings.saveSharedMode({ ...mode, version: 2 }, 1)
  const approve = () => post({ action: 'approve', version: '2' })
  const verify = async (pass: boolean, input?: string) =>
    post({ action: 'verify', version: '2', evidence: (await evidence(2, pass, input)).ref })
  expect((await approve()).statusCode).toBe(409)
  await verify(true, 'different task')
  expect((await approve()).statusCode).toBe(409)
  await verify(true)
  expect((await verify(false)).json().blocked).toBe(true)
  expect((await approve()).statusCode).toBe(409)
  expect((await verify(true)).json().blocked).toBe(true)
  const released = await approve()
  expect(released.json()).toMatchObject({ blocked: false, incidents: [{ replacement: { version: '2' } }] })
  await expect(guardStudioTurn(h.db, mode.id, 1)).rejects.toThrow()
  await guardStudioTurn(h.db, mode.id, 2)
})

it('counts distinct failures and hides moderation data before reading it', async () => {
  await h.db.settings.saveSharedMode(mode, null)
  const { after } = await evidence(1, false)
  const record = (input: string) => recordStudioFailure(h.db, mode.id, '1', digest(input), after, () => 42)
  for (const input of ['a', 'a', 'b']) await record(input)
  await guardStudioTurn(h.db, mode.id, 1)
  await record('c')
  expect((await h.inj({ method: 'GET', url: url(parent) })).json()).toMatchObject({
    blocked: true, incidents: [{ reason: 'error_threshold', openedAt: 42 }] })
  await h.db.identity.createUser('outsider', 'password', 'developer')
  const headers = { authorization: 'Bearer ' + signToken({ name: 'outsider', role: 'developer' }, h.SECRET) }
  const read = vi.spyOn(h.db.settings, 'getAppConfig')
  expect((await h.inj({ method: 'GET', url: url(parent), headers })).statusCode).toBe(404)
  expect(read).not.toHaveBeenCalledWith('studio.safety.v1')
})
