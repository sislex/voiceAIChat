import { expect, it } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import type { TurnStage } from '@voicechat/shared'
import { buildStageSnapshot } from '../turnStageSnapshots.js'
import { setupRestHarness } from './restHarness.js'

const harness = setupRestHarness()
const url = '/api/studio/usage'

it('separates owned work, lab runs and replays and retains expired turns in coverage', async () => {
  const { db, U, SECRET, inj, app } = harness
  const now = Date.now() - 1000
  const chat = db.chat
  const work = await chat.createConversation(U, 'Work')
  const lab = await chat.createConversation(U, 'Lab')
  const replay = await chat.createConversation(U, 'Replay')
  const experiment = await chat.createLabExperiment(U, { name: 'Usage', projectId: null, tasks: [], variants: [] }, [
    { taskId: 'a', variantId: 'v', attempt: 1 },
    { taskId: 'b', variantId: 'v', attempt: 1,
      source: { conversationId: work.id, turnId: 'original', stageId: 'model', attempt: 1 } }
  ])
  const runs = await chat.listLabRuns(experiment.id)
  await chat.updateLabRun(runs[0]!.id, { status: 'running', conversationId: lab.id })
  await chat.updateLabRun(runs[1]!.id, { status: 'running', conversationId: replay.id })

  async function record(conversationId: string, turnId: string, expired = false) {
    const row: TurnStage = { conversationId, turnId, stageId: 'model', kind: 'model',
      attempt: 1, ordinal: 2, startedAt: now, durationMs: 1, status: 'completed', model: null,
      provider: null, toolName: null, errorReason: null, inputTokens: null, outputTokens: null,
      inputBytes: null, outputBytes: null }
    await chat.recordTurnStage({ ...row, kind: 'assembly', ordinal: 1, stageId: 'assembly',
      attachedItemIds: ['mcp-kb-search', 'mcp-kb-document'] }, now)
    await chat.recordTurnStage(row, now)
    const snapshot = buildStageSnapshot(row, { input: 'private', output: 'private',
      tools: ['mcp__kb__search', 'mcp__kb__document'] })!
    if (expired) snapshot.expiresAt = now
    await chat.recordStageSnapshot(snapshot, 100000)
    if (turnId === 'original') {
      for (const ordinal of [3, 4, 4]) {
        await chat.recordTurnStage({ ...row, ordinal, kind: 'tool', stageId: 'tool-' + ordinal,
          toolName: 'mcp__kb__search' }, now)
      }
    }
  }
  await record(work.id, 'original')
  await record(lab.id, 'run')
  await record(replay.id, 'repeat')
  await record(work.id, 'old', true)
  const response = await inj({ method: 'GET', url })
  expect(response.statusCode).toBe(200)
  expect(response.body).not.toContain('private')
  expect(response.json()).toMatchObject({ scope: 'work', totalTurns: 2, coverage: 0.5, attachedCoverage: 1,
    sort: 'demand', items: [{ itemId: 'mcp-kb-search', attached: 2, sent: 1, invoked: 2, completed: 2 },
      { itemId: 'mcp-kb-document', attached: 2, sent: 1, invoked: 0 }] })
  expect((await inj({ method: 'GET', url: url + '?scope=lab' })).json())
    .toMatchObject({ totalTurns: 2, coverage: 1, items: [{ invoked: 0 }, { invoked: 0 }] })
  expect((await inj({ method: 'GET', url: url + '?projectId=other' })).json()).toMatchObject({ totalTurns: 0 })
  await db.identity.createUser('outsider', 'password', 'developer')
  const token = signToken({ name: 'outsider', role: 'developer' }, SECRET)
  for (const scope of ['work', 'lab']) {
    const other = await app.inject({ method: 'GET', url: url + '?scope=' + scope,
      headers: { authorization: 'Bearer ' + token } })
    expect(other.json()).toMatchObject({ totalTurns: 0, items: [] })
  }
})

it('defaults to seven days, accepts 31 days and rejects invalid filters', async () => {
  const get = async (suffix: string) => harness.inj({ method: 'GET', url: url + suffix })
  const { from, to } = (await get('')).json()
  expect(to - from).toBe(7 * 86400000)
  expect((await get('?from=0&to=2678400000')).statusCode).toBe(200)
  for (const query of ['from=0&to=2678400001', 'from=2&to=1', 'scope=all', 'kind=bad', 'from=', 'userId=other',
    'sort=unknown', 'period=31d', 'tz=Invalid/Zone', 'itemId=']) {
    expect((await get('?' + query)).statusCode).toBe(400)
  }
})

it('rebuilds the same UTC day twice and retains usage after snapshot pruning', async () => {
  const { db: { chat }, U, inj, app, SECRET } = harness
  const day = 86400000
  const at = (Math.floor(Date.now() / day) - 20) * day + day - 500
  const conversation = await chat.createConversation(U, 'Historical')
  const row: TurnStage = { conversationId: conversation.id, turnId: 'historical', stageId: 'model',
    kind: 'model', attempt: 1, ordinal: 2, startedAt: at, durationMs: 1, status: 'completed',
    model: null, provider: null, toolName: null, errorReason: null, inputTokens: null,
    outputTokens: null, inputBytes: null, outputBytes: null }
  await chat.recordTurnStage({ ...row, kind: 'assembly', stageId: 'assembly', ordinal: 1,
    attachedItemIds: ['mcp-kb-search'] }, at)
  for (const attempt of [1, 2]) {
    const model = { ...row, attempt, inputTokens: 50, outputTokens: 10, inputBytes: 8,
      cacheReadTokens: 900, cacheCreationTokens: 50, startedAt: at + (attempt - 1) * 1000 }
    await chat.recordTurnStage(model, at)
    const snapshot = buildStageSnapshot(model, { tools: ['mcp__kb__search'], input: 'private',
      blocks: [{ field: 'prompt', offset: 0, bytes: 4, itemIds: ['mcp-kb-search'], title: 'Search' }] },
      undefined, model.startedAt)!
    snapshot.expiresAt = at + 7 * day
    await chat.recordStageSnapshot(snapshot, 100000)
  }
  await chat.recordTurnStage({ ...row, stageId: 'call', kind: 'tool', ordinal: 3,
    toolName: 'mcp__kb__search', startedAt: at + 2000 }, at)
  const path = url + '?period=30d&itemId=mcp-kb-search'
  const read = async (target = path) => (await inj({ method: 'GET', url: target })).json()
  await chat.captureStudioUsage(U, row.turnId, at + 3000)
  const initial = await read()
  expect(initial).toMatchObject({ totals: { inputTokens: 100, cacheReadTokens: 1800, cacheCreationTokens: 100, outputTokens: 20 }, totalTurns: 1, coverage: 1, attachedCoverage: 1,
    items: [{ uniqueTurns: 1, sent: 1, attached: 1, invoked: 1, completed: 1,
      sentTokensEstimate: 1000, estimatedFromBytes: false, previous: null, change: null }] })
  expect(initial.series).toHaveLength(30)
  expect(initial.series[9]).toMatchObject({ day: new Date(at).toISOString().slice(0, 10), invoked: 1 })
  expect(initial.series[10].invoked).toBe(0)
  await chat.captureStudioUsage(U, row.turnId, at + 4000)
  expect(await read()).toEqual(initial)
  await chat.pruneStageSnapshots(Date.now())
  await chat.captureStudioUsage(U, row.turnId)
  expect(await read()).toEqual(initial)
  expect((await read(path + '&tz=Asia%2FBangkok')).items).toMatchObject([{ sent: 1, uniqueTurns: 1 }])
  expect(await read(path + '&scope=lab')).toMatchObject({ totalTurns: 0, coverage: 0 })
  expect((await read(url + '?period=90d&itemId=mcp-kb-search')).series).toHaveLength(90)
  expect(await read(url + '?period=all')).toMatchObject({ totalTurns: 1, items: [{ previous: null }] })
  await harness.db.identity.createUser('outsider', 'password', 'developer')
  const token = signToken({ name: 'outsider', role: 'developer' }, SECRET)
  const response = await app.inject({ method: 'GET', url: path, headers: { authorization: 'Bearer ' + token } })
  expect(response.json()).toMatchObject({ totalTurns: 0, coverage: 0 })
  expect(response.json().series[9].sent).toBeNull()
})

it('requires a matching owned experiment and keeps late cost out of other accounts', async () => {
  const { db: { chat }, U, inj } = harness
  const at = Date.now() - 1000
  const conversation = await chat.createConversation(U, 'Costs')
  const itemId = 'mcp-kb-search'
  const stage: TurnStage = { conversationId: conversation.id, turnId: 'cost-turn', stageId: 'model',
    kind: 'model', attempt: 1, ordinal: 1, startedAt: at, durationMs: 30, status: 'completed',
    model: 'unknown', provider: null, toolName: null, errorReason: null, inputTokens: 120,
    outputTokens: 14, inputBytes: 20, outputBytes: null }
  await chat.recordTurnStage(stage, at)
  await chat.recordStageSnapshot(buildStageSnapshot(stage, { tools: [itemId] })!, 100000)
  await chat.captureStudioUsage(U, stage.turnId, at + 1000)
  const get = async () => (await inj({ method: 'GET', url: url + '?sort=savings&itemId=' + itemId })).json()
  expect((await get()).items[0]).toMatchObject({ confirmedSavings: null, turnsEstimatedCostUsd: null, turnsCostUsd: null, itemCostEstimateUsd: null })
  await chat.captureStudioUsage(U, stage.turnId, Date.now(), { costUsd: 0.4 })
  const variant = { provider: 'claude', assistantMode: 'chat', model: 'haiku' } as const
  const exp = await chat.createLabExperiment(U, { name: 'Compare', projectId: null, tasks: [],
    variants: [{ ...variant, id: 'a' }, { ...variant, id: 'b', disabledContext: [itemId] }] },
    ['a', 'b'].map(variantId => ({ variantId, taskId: 'same', attempt: 1 })))
  const runs = await chat.listLabRuns(exp.id)
  await chat.updateLabRun(runs[0]!.id, { status: 'passed', finishedAt: at, result: { inputTokens: 100, costUsd: 0.5 } })
  expect((await get()).items[0].confirmedSavings).toBeNull()
  await chat.updateLabRun(runs[1]!.id, { status: 'passed', finishedAt: at, result: { inputTokens: 80, costUsd: 0.3 } })
  expect(await get()).toMatchObject({ totals: { inputTokens: 120, costUsd: 0.4 },
    items: [{ turnsCostUsd: 0.4, confirmedSavings: { tokens: 20, costUsd: 0.2, experimentId: exp.id, runs: 2 } }] })
  await harness.db.identity.createUser('separate', 'password', 'developer')
  const token = signToken({ name: 'separate', role: 'developer' }, harness.SECRET)
  const other = await harness.app.inject({ method: 'GET', url: url + '?itemId=' + itemId,
    headers: { authorization: 'Bearer ' + token } })
  expect(other.json()).toMatchObject({ totalTurns: 0, totals: { inputTokens: null, costUsd: null },
    items: [{ itemId, confirmedSavings: null }] })
  expect(other.body).not.toContain(exp.id)
})
