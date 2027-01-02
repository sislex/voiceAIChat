import Fastify from 'fastify'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LlmClient, ModeTrialSettings, TurnMeta, TurnStage } from '@voicechat/shared'
import { VoiceChatDb } from '../db/database.js'
import { checkLabSpec } from '../routes/lab.js'
import { registerModeTrials } from '../routes/modeTrials.js'
import type { StartTurnRequest } from '../turns.js'
import { labEffects } from './effects.js'
import { comparableTrial, ModeTrials, parseJudge } from './modeTrials.js'
import { createLab } from './runner.js'

vi.mock('@sislexa/identity/server/users/auth', async original => ({
  ...await original<typeof import('@sislexa/identity/server/users/auth')>(), requireAdmin: async () => undefined
}))

const ON: ModeTrialSettings = { enabled: true, defaultProcessing: 'dispatcher', compareWith: 'normal', sharePercent: 100, dailyBudgetUsd: 20, excludedConversations: [] }
let db: VoiceChatDb
let judged = ''
const prompts: string[] = [], starts: StartTurnRequest[] = []
let during: (request: StartTurnRequest) => Promise<void>
const judge = { send(request, handlers) { prompts.push(request.prompt); handlers.onDone(judged, { costUsd: .01 } as TurnMeta); return { cancel() {} } } } as LlmClient

/** The repeat is answered by a stand-in for the turn manager: it stores a reply as a real turn does. */
function service(over: { random?: () => number } = {}, files?: unknown, prodAgentId?: string) {
  const start = vi.fn(async (request: StartTurnRequest) => {
    starts.push(request)
    await during(request)
    await db.chat.addMessage(request.userId, request.conversationId, 'ai', 'Repeated answer', '12:05', 'claude', { turnId: 'repeat', durationMs: 4_000, costUsd: .5, model: 'claude-sonnet-5-6' })
  })
  const lab = createLab({ db, prodAgentId, turns: { start, async cancel() {}, labRolesEnabled: true } as never, pollMs: 1, ...(files ? { files } : {}) } as never)
  return { start, trials: new ModeTrials({ db, lab, check: checkLabSpec, release: '0.1.900', judge: { provider: 'claude', model: 'claude-haiku-5-5', client: judge }, random: () => .1, pollMs: 1, filesWaitMs: 1, ...over }) }
}
async function answered(text = 'What changed?', meta: Partial<TurnMeta> = {}, attachments?: never, target?: string) {
  const { id } = await db.chat.createConversation('ann', 'Work')
  await db.chat.addMessage('ann', id, 'u0', text, '12:00', undefined, undefined, undefined, attachments)
  await db.chat.setConversationExecTarget('ann', id, null, undefined, undefined, 'claude', 'claude-sonnet-5-6')
  await db.chat.addMessage('ann', id, 'ai', 'Own answer', '12:01', 'claude', { turnId: 'turn-1', durationMs: 1_000, costUsd: .1, model: 'claude-sonnet-5-6', ...meta }, target)
  return id
}
async function settle(trials: ModeTrials, id: string) {
  trials.consider('ann', id, 'turn-1')
  await vi.waitFor(async () => { const [trial] = await db.chat.listModeTrials(0); expect(trial && trial.status !== 'running').toBe(true) })
  return (await db.chat.listModeTrials(0))[0]!
}

beforeEach(async () => {
  db = new VoiceChatDb(':memory:')
  await db.identity.createUser('ann', '', 'developer')
  prompts.length = starts.length = 0
  during = async () => undefined
  judged = '{"kind":"search","complexity":"simple","topic":"Последние изменения","winner":"A","reason":"A точнее, чем B"}'
})
afterEach(() => db.close())

it('repeats the request in the other mode without cost, traces or events for the user', async () => {
  const { trials } = service()
  await trials.save(ON)
  const id = await answered()
  expect((await db.chat.getConversation('ann', id))?.processing).toBe('dispatcher')
  let repeatMode: string | undefined, visible = 0
  during = async request => {
    repeatMode = (await db.chat.getConversation('ann', request.conversationId))?.processing
    visible = (await db.chat.listConversations('ann')).length
    expect(labEffects(request.conversationId)?.liveReads).toBe(true)
  }
  const trial = await settle(trials, id)
  expect(starts).toHaveLength(1)
  expect(starts[0]).toMatchObject({ labRun: true, servicePaid: true, userId: 'ann' })
  expect(starts[0]!.billingSession).toBeUndefined()
  expect({ repeatMode, visible }).toEqual({ repeatMode: 'normal', visible: 1 })
  expect(trial).toMatchObject({ status: 'compared', release: '0.1.900', place: 'workspace', kind: 'search', complexity: 'simple', topic: 'Последние изменения', winner: 'dispatcher', verdict: '«Диспетчер» точнее, чем «Обычный»',
    main: { mode: 'dispatcher', costUsd: .1, durationMs: 1_000 }, other: { mode: 'normal', costUsd: .5, durationMs: 4_000 }, serviceCostUsd: .51 })
  // Nothing of the repeat stays with the user: neither the conversation nor its price nor a laboratory entry.
  expect(await db.chat.listLabExperiments('ann')).toEqual([])
  expect(await db.chat.getConversation('ann', starts[0]!.conversationId)).toBeNull()
  expect((await db.chat.usageReport('ann', 'day')).totals.costUsd).toBeCloseTo(.1)
})

it.each([
  { mode: 'operator', snapshot: true },
  { mode: 'operator', snapshot: false },
  { mode: 'workspace', snapshot: true },
  { mode: 'workspace', snapshot: false },
] as const)('rehearses without a foreign machine in $mode mode (snapshot: $snapshot)', async ({ mode, snapshot }) => {
  await db.identity.createUser('bob', '', 'developer')
  const foreign = await db.machines.createAgent('bob', 'Private')
  const { trials } = service({}, undefined, foreign.id)
  await trials.save(ON)
  const id = await answered('Check status', {}, undefined, snapshot ? foreign.id : undefined)
  if (mode === 'operator') {
    await db.identity.setUserRole('ann', 'admin')
    const project = await db.projects.createProject('ann', { name: 'Work' })
    await db.chat.setConversationProject('ann', id, project.id)
    await db.chat.setConversationAssistantMode('ann', id, mode)
  }
  await db.chat.setConversationExecTarget('ann', id, foreign.id, '/private', undefined, 'claude', 'claude-sonnet-5-6')
  const dispatch = vi.fn(async () => null)
  during = async request => {
    await labEffects(request.conversationId)!.call('remote', 'bash', { command: 'deploy' }, dispatch)
  }
  expect(await settle(trials, id)).toMatchObject({ place: mode, status: 'limited', reason: 'Повтор без машины' })
  expect(starts[0]).toMatchObject({ execTarget: 'none', userId: 'ann', labRun: true })
  expect(dispatch).not.toHaveBeenCalled()
  expect(await db.machines.canUseAgent('ann', foreign.id, (await db.chat.getConversation('ann', id))!.projectId)).toBe(false)
})

it('keeps the live operator target, including no target, instead of inheriting the lab prod machine', async () => {
  await db.identity.setUserRole('ann', 'admin')
  const project = await db.projects.createProject('ann', { name: 'Work' })
  const own = await db.machines.createAgent('ann', 'Own')
  const { trials } = service({}, undefined, 'foreign-prod')
  await trials.save(ON)
  for (const target of [own.id, undefined]) {
    const id = await answered('Check status', {}, undefined, target)
    await db.chat.setConversationProject('ann', id, project.id)
    await db.chat.setConversationAssistantMode('ann', id, 'operator')
    await db.chat.setConversationExecTarget('ann', id, null, undefined, undefined, 'claude', 'claude-sonnet-5-6')
    trials.consider('ann', id, 'turn-1')
    await vi.waitFor(() => expect(starts.at(-1)?.execTarget).toBe(target ?? 'none'))
    await trials.idle()
  }
  expect((await db.chat.listModeTrials(0)).map(row => row.status)).toEqual(['compared', 'compared'])
})

it('does not even record a skip for an excluded conversation', async () => {
  const { trials } = service()
  const id = await answered('/command')
  await trials.save({ ...ON, excludedConversations: [id] })
  trials.consider('ann', id, 'turn-1')
  await settle(trials, await answered())
  expect((await db.chat.listModeTrials(0)).map(row => row.conversationId)).not.toContain(id)
  expect(starts).toHaveLength(1)
})

it('measures both answers by their stages and repeats with the chosen model when the dispatcher answered', async () => {
  const { trials } = service()
  await trials.save(ON)
  const id = await answered('What changed?', { durationMs: 5, model: 'gpt-6-luna' })
  await db.chat.setConversationExecTarget('ann', id, null, undefined, undefined, null, null)
  const stage = (conversationId: string, turnId: string, patch: Partial<TurnStage>): TurnStage => ({ conversationId, turnId, stageId: patch.kind!, attempt: 1, ordinal: 1, kind: 'model', startedAt: 1_000, durationMs: 0,
    provider: 'claude', model: 'claude-sonnet-5-6', status: 'completed', errorReason: null, inputTokens: 1, outputTokens: 1, inputBytes: null, outputBytes: null, toolName: null, ...patch })
  await db.chat.recordTurnStage(stage(id, 'turn-1', { kind: 'dispatcher', provider: 'codex', model: 'gpt-6-luna', durationMs: 7_000, costUsd: .002 }), 1_000)
  await db.chat.recordTurnStage(stage(id, 'turn-1', { kind: 'assembly', ordinal: 2, startedAt: 8_000 }), 1_000)
  during = async request => {
    await db.chat.recordTurnStage(stage(request.conversationId, 'repeat', { kind: 'model', durationMs: 9_000, costUsd: .7 }), 1_000)
    await db.chat.recordTurnStage(stage(request.conversationId, 'repeat', { kind: 'summary', ordinal: 2, startedAt: 11_000, durationMs: 60_000, costUsd: 5 }), 1_000)
  }
  const trial = await settle(trials, id)
  expect(trial).toMatchObject({ status: 'compared', main: { durationMs: 7_000, costUsd: .002 }, other: { model: 'claude-sonnet-5-6', durationMs: 9_000, costUsd: .7 } })
})

it('repeats a request that followed an unanswered form', async () => {
  const { trials } = service()
  await trials.save(ON)
  const { id } = await db.chat.createConversation('ann', 'Work', 'make')
  await db.chat.setConversationExecTarget('ann', id, null, undefined, undefined, 'claude', 'claude-sonnet-5-6')
  await db.chat.addMessage('ann', id, 'u0', 'Plan it', '12:00')
  await db.chat.addMessage('ann', id, 'ai', 'Which one?\n```questions\n[{"q":"Which?","options":["One","Two"]}]\n```', '12:01', 'claude', { turnId: 'turn-0' })
  await db.chat.addMessage('ann', id, 'u0', 'Do something else', '12:02')
  await db.chat.addMessage('ann', id, 'ai', 'Done', '12:03', 'claude', { turnId: 'turn-1', durationMs: 1_000, costUsd: .1, model: 'claude-sonnet-5-6' })
  let pending: unknown
  during = async request => { pending = await db.chat.pendingUserInput('ann', request.conversationId) }
  expect(await settle(trials, id)).toMatchObject({ status: 'compared', place: 'make' })
  expect(starts).toHaveLength(1)
  expect(pending).toBeUndefined()
})

it('hides which mode wrote an answer and maps the verdict back whatever the order', async () => {
  const { trials } = service({ random: () => .9 })
  await trials.save({ ...ON })
  const trial = await settle(trials, await answered())
  expect(prompts[0]!.indexOf('Repeated answer')).toBeLessThan(prompts[0]!.indexOf('Own answer'))
  expect(prompts[0]).not.toMatch(/dispatcher|normal/i)
  expect(trial).toMatchObject({ winner: 'normal', verdict: '«Обычный» точнее, чем «Диспетчер»' })
})

it('gives the repeat the files of the request from the conversation that owns them', async () => {
  const { trials } = service()
  await trials.save(ON)
  const id = await answered('What is wrong here?', {}, [{ uploadId: 'shot-1', path: '/files/shot.png', name: 'shot.png', mimeType: 'image/png', size: 10 }] as never)
  expect(await settle(trials, id)).toMatchObject({ status: 'compared' })
  expect(starts[0]).toMatchObject({ labRun: true, attachments: ['shot-1'], attachmentSource: id })
  expect(prompts[0]).toContain('Attached files: 1')
})

it('does not judge a repeat that needed a real action', async () => {
  const { trials } = service()
  await trials.save(ON)
  during = async request => { await labEffects(request.conversationId)!.call('remote', 'bash', { command: 'deploy' }, async () => null) }
  const trial = await settle(trials, await answered())
  expect(trial).toMatchObject({ status: 'limited', reason: 'Нужно действие: bash', kind: 'search' })
  expect(trial.winner).toBeUndefined()
  expect(prompts[0]).not.toContain('Repeated answer')
})

it('stops a repeat at its first real action instead of paying it to the end', async () => {
  const { trials } = service()
  await trials.save(ON)
  let signal: AbortSignal | undefined
  during = async request => {
    const effects = labEffects(request.conversationId)!
    await effects.call('kanbanMcpUrl', 'kanban_task_create', {}, async () => null)
    signal = effects.abort.signal
    // The model would go on working here: only the stop ends it.
    await new Promise(resolve => signal!.addEventListener('abort', resolve, { once: true }))
  }
  expect(await settle(trials, await answered())).toMatchObject({ status: 'limited', reason: 'Нужно действие: kanban_task_create', kind: 'search' })
  expect(signal?.aborted).toBe(true)
  expect(await db.chat.listTrialExperiments()).toEqual([])
})

it('compares a repeat that only looked at the browser state, an image or a web page', async () => {
  const { trials } = service()
  await trials.save(ON)
  const passed: string[] = []
  during = async request => {
    const effects = labEffects(request.conversationId)!
    for (const [slot, name] of [['previewMcpUrl', 'status'], ['remote', 'image'], ['webMcpUrl', 'web_fetch']] as const)
      await effects.call(slot, name, {}, async () => { passed.push(name) })
  }
  expect(await settle(trials, await answered())).toMatchObject({ status: 'compared' })
  expect(passed).toEqual(['status', 'image', 'web_fetch'])
})

it('waits for the files of the answer and does not repeat a change of the workshop files', async () => {
  const source = vi.fn(async () => null)
  const { trials, start } = service({}, { source })
  await trials.save(ON)
  const make = (await db.chat.createConversation('ann', 'Workshop', 'make')).id
  await db.chat.setConversationExecTarget('ann', make, null, undefined, undefined, 'claude', 'claude-sonnet-5-6')
  await db.chat.addMessage('ann', make, 'u0', 'Change the button', '12:00')
  await db.chat.addMessage('ann', make, 'ai', 'Changed', '12:01', 'claude', { turnId: 'turn-1', durationMs: 1_000, costUsd: .1, model: 'claude-sonnet-5-6' })
  await db.chat.recordTurnStage({ conversationId: make, turnId: 'turn-1', stageId: 'edit', attempt: 1, ordinal: 1, kind: 'tool', startedAt: 1_000, durationMs: 5, provider: null, model: null, status: 'completed',
    errorReason: null, inputTokens: null, outputTokens: null, inputBytes: null, outputBytes: null, toolName: 'make:make_edit_file' } as TurnStage, 1_000)
  expect(await settle(trials, make)).toMatchObject({ status: 'skipped', reason: 'Повтор не мог менять файлы', serviceCostUsd: 0 })
  expect(source).toHaveBeenCalledTimes(3)
  expect(start).not.toHaveBeenCalled()
})

it('does not count a verdict on an operation even when the repeat blocked nothing', async () => {
  const { trials } = service()
  await trials.save(ON)
  judged = '{"kind":"operation","complexity":"complex","topic":"Выпуск изменений","winner":"A","reason":"B не продолжил работу"}'
  const trial = await settle(trials, await answered('Release it'))
  expect(trial).toMatchObject({ status: 'limited', reason: 'Просьба требует настоящих действий', kind: 'operation' })
  expect(trial.winner).toBeUndefined()
})

it('does not judge a change that the repeat had no files for, also in records saved earlier', async () => {
  const { trials } = service()
  await trials.save(ON)
  judged = '{"kind":"interface","complexity":"medium","topic":"Упрощение фильтров","winner":"A","reason":"B лишь предлагает план"}'
  const trial = await settle(trials, await answered('Simplify the filters'))
  expect(trial).toMatchObject({ status: 'limited', reason: 'Повтор не мог менять файлы', kind: 'interface' })
  expect(trial.winner).toBeUndefined()
  const saved = { ...trial, status: 'compared' as const, winner: 'normal' as const, verdict: 'x' }
  expect(comparableTrial(saved)).not.toHaveProperty('winner')
  const withFiles = { ...saved, main: { ...saved.main, files: 2 } }
  expect(comparableTrial(withFiles)).toBe(withFiles)
})

it('repeats a request of Make in a copy of its files, as a Make conversation with the recent pictures', async () => {
  const close = vi.fn(async () => ({ changes: [{ path: 'index.html', status: 'changed', added: 2, removed: 0 }], diff: '+repeat', cut: false }))
  const files = { copiesWorkshop: true, source: async () => null, openWorkshop: vi.fn(async () => ({ close })),
    workshopChanges: vi.fn(async () => ({ changes: [{ path: 'index.html', status: 'changed', added: 1, removed: 1 }], diff: '+own', cut: false })) }
  const { trials } = service({}, files)
  await trials.save(ON)
  const { id } = await db.chat.createConversation('ann', 'Site', 'make')
  await db.chat.setConversationExecTarget('ann', id, null, undefined, undefined, 'claude', 'claude-sonnet-5-6')
  const shot = (uploadId: string) => [{ uploadId, path: `/files/${uploadId}.png`, name: 'shot.png', mimeType: 'image/png', size: 10 }] as never
  await db.chat.addMessage('ann', id, 'u0', 'Here is the page', '12:00', undefined, undefined, undefined, shot('shot-1'))
  await db.chat.addMessage('ann', id, 'u0', 'Move the button', '12:01', undefined, undefined, undefined, shot('shot-2'))
  await db.chat.addMessage('ann', id, 'ai', 'Moved', '12:02', 'claude', { turnId: 'turn-1', durationMs: 1_000, costUsd: .1, model: 'claude-sonnet-5-6', makeSnapshotId: 'before' })
  let repeat: Awaited<ReturnType<typeof db.chat.getConversation>> = null
  during = async request => {
    repeat = await db.chat.getConversation('ann', request.conversationId)
    const relay = vi.fn(async () => 'done')
    expect(await labEffects(request.conversationId)!.call('makeMcpUrl', 'make_edit_file', {}, relay)).toBe('done')
  }
  expect(await settle(trials, id)).toMatchObject({ status: 'compared', place: 'make', main: { files: 1 }, other: { files: 1 } })
  expect(repeat).toMatchObject({ assistantKind: 'make', assistantMode: 'make' })
  expect(files.openWorkshop).toHaveBeenCalledWith(id, starts[0]!.conversationId, 'before')
  expect(starts[0]).toMatchObject({ attachments: ['shot-1', 'shot-2'], attachmentSource: id })
  expect(prompts[0]).toContain('+own'); expect(prompts[0]).toContain('+repeat')
  expect(close).toHaveBeenCalledOnce()
})

it('counts requests that are not repeated with the reason', async () => {
  const { trials, start } = service()
  await trials.save({ ...ON, dailyBudgetUsd: 0 })
  expect(await settle(trials, await answered())).toMatchObject({ status: 'skipped', reason: 'Дневной предел расходов', other: null })
  await trials.save(ON)
  const id = await answered('/clear')
  trials.consider('ann', id, 'turn-1')
  const stopped = await answered('Do it', { interrupted: true })
  trials.consider('ann', stopped, 'turn-1')
  await vi.waitFor(async () => expect((await db.chat.listModeTrials(0)).map(trial => trial.reason)).toEqual(expect.arrayContaining(['Команда', 'Ответ остановлен'])))
  expect(start).not.toHaveBeenCalled()
})

it('does not compare a request answered from the open page of the user, also in saved records', async () => {
  const { trials, start } = service()
  await trials.save(ON)
  const tool = (conversationId: string, toolName: string): TurnStage => ({ conversationId, turnId: 'turn-1', stageId: 'tool-' + toolName, attempt: 1, ordinal: 1, kind: 'tool', startedAt: 1_000, durationMs: 1,
    provider: null, model: null, status: 'completed', errorReason: null, inputTokens: null, outputTokens: null, inputBytes: null, outputBytes: null, toolName })
  const id = await answered('Read the price')
  await db.chat.recordTurnStage(tool(id, 'browser:read'), 1_000)
  const trial = await settle(trials, id)
  expect(trial).toMatchObject({ status: 'skipped', reason: 'Нужна открытая страница пользователя' })
  expect(start).not.toHaveBeenCalled()
  // A verdict from before the rule is withdrawn at the next start; one about changed files stays.
  const saved = { ...trial, status: 'compared' as const, winner: 'dispatcher' as const, verdict: 'x', reason: undefined }
  await db.chat.saveModeTrial('ann', saved)
  await db.chat.saveModeTrial('ann', { ...saved, id: 'files', main: { ...saved.main, files: 1 } })
  await trials.recover()
  const after = await db.chat.listModeTrials(0)
  expect(after.find(item => item.id === trial.id)).toMatchObject({ status: 'limited' })
  expect(after.find(item => item.id === trial.id)?.winner).toBeUndefined()
  expect(after.find(item => item.id === 'files')).toMatchObject({ status: 'compared', winner: 'dispatcher' })
})

it('looks at the browser without calling it work with a page', async () => {
  const { trials } = service()
  await trials.save(ON)
  const id = await answered()
  await db.chat.recordTurnStage({ conversationId: id, turnId: 'turn-1', stageId: 'tool-status', attempt: 1, ordinal: 1, kind: 'tool', startedAt: 1_000, durationMs: 1, provider: null, model: null, status: 'completed',
    errorReason: null, inputTokens: null, outputTokens: null, inputBytes: null, outputBytes: null, toolName: 'browser:status' }, 1_000)
  expect(await settle(trials, id)).toMatchObject({ status: 'compared' })
})

it('does nothing while switched off and closes trials of a stopped server', async () => {
  const { trials, start } = service()
  const id = await answered()
  expect((await db.chat.getConversation('ann', id))?.processing).toBe('normal')
  trials.consider('ann', id, 'turn-1')
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(await db.chat.listModeTrials(0)).toEqual([])
  expect(start).not.toHaveBeenCalled()
  await db.chat.saveModeTrial('ann', { id: 'left', createdAt: 5, conversationId: id, turnId: 't', release: 'r', place: 'make', status: 'running', main: { mode: 'normal', model: null, costUsd: null, durationMs: null, toolCalls: 0, files: 0 }, other: null, serviceCostUsd: 0 })
  await db.settings.setAppConfig('mode-trials.v1', JSON.stringify(ON))
  await service().trials.recover()
  expect(await db.chat.listModeTrials(0)).toMatchObject([{ status: 'failed', reason: 'Сервер перезапущен' }])
  expect((await db.chat.createConversation('ann', 'Next')).processing).toBe('dispatcher')
})

it('gives the administrator statistics and settings', async () => {
  const { trials } = service()
  const app = Fastify()
  registerModeTrials(app, db, trials, true)
  const url = '/api/admin/mode-trials'
  expect((await app.inject({ method: 'PUT', url: url + '/settings', payload: { sharePercent: 0 } })).statusCode).toBe(400)
  expect((await app.inject({ method: 'PUT', url: url + '/settings', payload: ON })).json()).toEqual({ settings: ON })
  await settle(trials, await answered())
  const body = (await app.inject({ url: url + '?days=7' })).json()
  expect(body).toMatchObject({ settings: ON, modes: ['normal', 'roles', 'dispatcher'], releases: ['0.1.900'], summary: { requests: 1, compared: 1 }, trials: [{ status: 'compared' }] })
  // The request and the answers stay in the conversation of their owner.
  expect(JSON.stringify(body)).not.toMatch(/What changed|Own answer|Repeated answer/)
  expect((await app.inject({ url: url + '?release=0.1.1' })).json().summary.requests).toBe(0)
  expect((await app.inject({ url: url + '?days=0' })).statusCode).toBe(400)
  await app.close()
  const plain = Fastify()
  registerModeTrials(plain, db, trials, false)
  expect((await plain.inject({ method: 'PUT', url: url + '/settings', payload: ON })).statusCode).toBe(422)
  await plain.close()
})

it('reads only the promised structure of a verdict', () => {
  expect(parseJudge('sorry')).toBeNull()
  expect(parseJudge('{"kind":"x","complexity":"y","winner":"C"}')).toEqual({ kind: 'other', complexity: 'medium', topic: '', reason: '', winner: null })
})
