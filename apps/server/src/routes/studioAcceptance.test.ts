import { expect, it, vi } from 'vitest'
import { EMPTY_CAPABILITIES, dispatcherPrompt, instructionContextId, skillText } from '@voicechat/shared'
import type { LlmClient, LlmRequest } from '../claude/types.js'
import { itemId } from '../studio/items.js'
import { createTurnManager } from '../turns.js'
import { setupRestHarness } from './restHarness.js'

const task = 'Review the cart total before checkout.'
const answer = 'Compare line quantities with the invoice.'
const skillBody = skillText({ id: 'invoice', title: 'Invoice', when: task, text: answer, tools: [] })
const rule = 'Check the currency first.'
const selected = instructionContextId('mode-instruction-currency')
const skill = instructionContextId('mode-skill-invoice')
const usage = { inputTokens: 32, outputTokens: 8, costUsd: 0.125 }
const calls: LlmRequest[] = []
const body = (req: LlmRequest) => (req.systemPrompt ?? '') + req.prompt
// A machine-less workspace request can have exactly the same plan flags as dispatch.
const dispatchHeader = dispatcherPrompt(EMPTY_CAPABILITIES, task).split('\n')[0] + '\n'
const claude: LlmClient = {
  send(req, handlers) {
    calls.push(req)
    const dispatch = req.systemPrompt?.startsWith(dispatchHeader)
    queueMicrotask(() => {
      if (dispatch) {
        void handlers.onDone(JSON.stringify({ scenario: 'review', skills: ['invoice'] }), { inputTokens: 6, outputTokens: 2, costUsd: 0 })
      } else {
        void handlers.onDone(body(req).includes(skillBody) ? 'Invoice checked' : answer, usage)
      }
    })
    return { cancel() {} }
  }
}

const h = setupRestHarness({ now: Date.now, claude })
async function api(url: string, method: 'GET' | 'POST' | 'PUT' = 'GET', payload?: object, status = 200) {
  const res = await h.inj({ method, url, ...(payload && { payload }) })
  expect(res.statusCode, method + ' ' + url + ' ' + res.body.slice(0, 300)).toBe(status)
  return res.json()
}

it('follows selected blocks through chat, replay, comparison, skill verification and rollback', async () => {
  calls.length = 0
  const { db, U } = h
  const turns = createTurnManager({ db, claude })
  const capabilities = { ...EMPTY_CAPABILITIES, instructions: [
    { id: 'currency', title: 'Currency', text: rule, required: true },
    { id: 'omit', title: 'Optional', text: 'Unused delivery note', required: false }
  ] }
  const { mode } = await api('/api/shared-modes', 'POST', {
    name: 'Invoice review', assistantMode: 'workspace', instructions: 'Review quantities.',
    disabled: [instructionContextId('mode-instruction-omit')], capabilities
  }, 201)
  const { id } = await db.chat.createConversation(U, 'Cart review')
  const base = '/api/conversations/' + id
  const apply = (sharedModeVersion: number) => api(base + '/context-configuration', 'POST',
    { sharedModeId: mode.id, sharedModeVersion })
  const firstPreview = await apply(1)
  expect(firstPreview.promptPreview.text).toContain(rule)
  expect(firstPreview.promptPreview.text).not.toContain('Unused delivery note')

  async function evidence(conversation: string, response: string) {
    const history = await db.chat.turnStages(U, conversation)
    const model = history!.stages.find(s => s.kind === 'model')!
    expect(model).toMatchObject({ status: 'completed', inputTokens: 32, outputTokens: 8 })
    const snapshot = await db.chat.turnSnapshot(U, conversation, model.turnId, model.attempt)
    expect(snapshot?.after).toMatchObject({ response, metrics: usage })
    return { model, snapshot: snapshot!, stages: history!.stages }
  }

  async function work(index: number) {
    const msg = await db.chat.addMessage(U, id, `u${index}`, task, '10:00')
    const start = calls.length
    await turns.start({ userId: U, conversationId: id, messageId: msg.id, segments: [{ speakerId: 1, text: task }] })
    await turns.idle()
    expect(calls).toHaveLength(start + 1)
    const request = calls[start]!
    expect(body(request)).toContain(rule)
    expect(body(request)).not.toContain(skillBody)
    expect(body(request)).not.toContain('Unused delivery note')
    const saved = await evidence(id, answer)
    expect(saved.stages).toContainEqual(expect.objectContaining({ kind: 'assembly', status: 'completed' }))
    const manifest = (await db.chat.lastMessageRequest(U, id))!.request!.contextManifest!
    expect(manifest.flatMap(b => b.itemIds)).toContain(selected)
    expect(manifest.flatMap(b => b.itemIds)).not.toContain(skill)
    return { ...saved, manifest, request }
  }

  async function counts(scope: 'lab' | 'work', count: number) {
    const report = await api('/api/studio/usage?scope=' + scope + '&itemId=' + encodeURIComponent(selected))
    expect(report.totalTurns).toBe(count)
    expect(report.totals.costUsd).toBeCloseTo(count * usage.costUsd)
    expect(report.items).toContainEqual(expect.objectContaining({ itemId: selected, sent: count, uniqueTurns: count }))
  }

  const original = await work(0)
  await counts('work', 1)
  const { turnId, stageId, attempt } = original.model
  const source = { conversationId: id, turnId, stageId, attempt }
  const turn = base + '/turns/' + turnId
  const stage = turn + '/stages/' + encodeURIComponent(stageId)
  const messages = await db.chat.listMessages(U, id)
  const experiments = '/api/lab/experiments'
  async function finished(key: string) {
    return vi.waitFor(async () => {
      const view = await api(experiments + '/' + key)
      expect(view.experiment.status).toBe('finished')
      expect(view.runs).toHaveLength(1)
      return view.runs[0]
    }, { timeout: 8500, interval: 100 })
  }
  const replay = await api(stage + '/replay?attempt=' + attempt, 'POST', {}, 201)
  const run = await finished(replay.experimentId)
  expect(calls).toHaveLength(2)
  expect(run).toMatchObject({ id: replay.run.id, source, status: 'passed', result: { answer, ...usage } })
  expect(run.conversationId).not.toBe(id)
  expect(calls[1]).toMatchObject({ prompt: original.request.prompt, systemPrompt: original.request.systemPrompt ?? '',
    executionDisabled: true, textOnly: true })
  await evidence(run.conversationId, answer)
  const comparison = await api(stage + '/comparison?attempt=' + attempt)
  expect(comparison).toMatchObject({
    original: { id: stageId, attempt, status: 'completed', inputTokens: 32, outputTokens: 8 },
    replays: [{ id: run.id, answer, ...usage, capabilitiesChanged: false, outcome: 'passed' }],
    metrics: {
      firstAttempt: { calls: 1, durationMs: original.model.durationMs, costUsd: usage.costUsd },
      repeats: { calls: 1, durationMs: run.result.durationMs, costUsd: usage.costUsd },
      total: { calls: 2, durationMs: original.model.durationMs! + run.result.durationMs, costUsd: usage.costUsd * 2 }
    }
  })
  expect((await api(turn + '/stages')).metrics).toEqual(comparison.metrics)
  expect(await db.chat.listMessages(U, id)).toEqual(messages)
  await counts('work', 1)
  await counts('lab', 1)

  const saved = await api(turn + '/actions/save', 'POST', {
    kind: 'skill', name: 'Invoice', targetModeId: mode.id, stageId, attempt
  })
  const draft = await api(saved.href)
  expect(draft).toMatchObject({ kind: 'skill', text: answer, sourceRef: source })
  expect((await db.settings.getSharedMode(mode.id))?.version).toBe(1)
  const edited = await api('/api/shared-modes/' + mode.id, 'PUT', {
    ...mode, capabilities: { ...capabilities, dispatcher: { enabled: true, model: 'claude:haiku' },
      scenarios: [{ id: 'review', title: 'Review', when: task, inputs: [], steps: ['Check invoice'],
        done: 'Invoice checked', skills: [], tools: [], models: ['claude:sonnet'] }],
      skills: [{ id: 'invoice', title: draft.name, when: task, text: draft.text, tools: [] }] }
  })
  expect(edited.mode.version).toBe(2)
  await apply(2)
  const spec = { name: 'Verify invoice skill', projectId: null, keepConversations: true,
    tasks: [{ id: 'cart', title: 'Cart', prompt: task, checks: [{ kind: 'contains', values: ['Invoice checked'] }] }],
    variants: [{ id: 'review', provider: 'claude', model: 'haiku', assistantMode: 'workspace', sharedModeId: mode.id }] }
  const { estimate } = await api(experiments + '/validate', 'POST', spec)
  const beforeTrial = calls.length
  const trial = await api(experiments, 'POST', { ...spec, confirmedBudgetUsd: estimate.maxCostUsd }, 201)
  const verified = await finished(trial.experiment.id)
  const trialCalls = calls.slice(beforeTrial)
  expect(trialCalls).toHaveLength(2)
  const [dispatch, solution] = trialCalls
  expect(dispatch!.systemPrompt).toContain(`- invoice — Invoice: ${task}`)
  expect(body(dispatch!)).not.toContain(skillBody)
  expect(solution!.model).toBe('claude-haiku-5-5')
  expect(body(solution!)).toContain(skillBody)
  expect(verified).toMatchObject({ status: 'passed', result: { answer: expect.stringContaining('Invoice checked'), ...usage } })
  expect(verified.result.checks).toContainEqual(expect.objectContaining({ passed: true }))
  const proof = await evidence(verified.conversationId, 'Invoice checked')
  expect(proof.stages).toContainEqual(expect.objectContaining({ kind: 'dispatcher', status: 'completed' }))
  expect(proof.snapshot.before.blocks.flatMap(b => b.itemIds)).toContain(skill)
  const skillUsage = await api('/api/studio/usage?scope=lab&itemId=' + encodeURIComponent(skill))
  expect(skillUsage.items).toMatchObject([{ itemId: skill, sent: 1, uniqueTurns: 1 }])
  await counts('lab', 2)
  await counts('work', 1)

  const card = '/api/studio/items/' + encodeURIComponent(itemId('mode', 'shared', mode.id))
  await api(card + '/rollback', 'POST', { revision: 1, expectedRevision: 2 })
  expect(await db.settings.getSharedMode(mode.id)).toMatchObject({
    version: 3, instructions: mode.instructions, capabilities: mode.capabilities
  })
  const restored = await work(1)
  expect(restored.model.turnId).not.toBe(turnId)
  expect(restored.manifest).toEqual(original.manifest)
  expect(await db.chat.turnSnapshot(U, id, turnId, attempt)).toEqual(original.snapshot)
  await counts('work', 2)
  await counts('lab', 2)
}, 25000)
