import { goesPastDispatcher } from './route.js'
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import type { PlanRuntime } from './workspace.js'
import { DEFAULT_AGENT_POLICY } from '@sislexa/agent-contracts'
import type { ChatAccounting } from '../billing/chatAccounting.js'
import type { PlanRunState } from '@voicechat/shared'
import { describe, expect, it, vi } from 'vitest'
import { parseRolePlan, planWaves, type LlmClient } from '@voicechat/shared'
import { recoverPlans } from './journal.js'
import { storageMaterial } from './run.js'
import { cleanCheckText, dispatcherCleanText, dispatcherText, plannerNoBrowserText, plannerReadBrowserText, plannerText, plannerWriteText, workerText } from './prompts.js'
import { setupRestHarness } from '../routes/restHarness.js'
import { createTurnManager } from '../turns.js'
import { TurnBudget } from '../turnRecovery.js'
import { TurnStages } from '../turnStages.js'
import { dispatcherAnswers, plannerAnswers, plannerForwards, plans, writeForwards, writePlans, comparisonGraph } from './cases.js'
import * as routing from './route.js'
import { cleanCandidate, cleanPlan, PLANNER_HISTORY_LIMIT, plannerContext, routeRoles, skipDispatcher } from './route.js'

const forward = JSON.stringify({ kind: 'forward', reason: 'Нужна история', plan: true })
const answer = (text: string) => JSON.stringify({ kind: 'answer', text })
const plan = (goal: string, count = 3) => ({
  version: 1, goal, stages: comparisonGraph.slice(0, count).map(stage => ({
    ...stage, title: 'Проверка ' + stage.id, task: goal, constraints: [], access: 'read',
    result: { type: 'text', requirements: ['Отчёт'] }
  }))
})
const planned = (goal: string, count?: number) => JSON.stringify({ kind: 'plan', plan: plan(goal, count) })

it('preserves the original read-only planner except for discoverable context', () => {
  const rule = ' Если неизвестны только путь, файл, машина, название или другие сведения, которые исполнитель может выяснить сам, выбирай forward.'
  expect(plannerText).toContain(rule)
  expect(createHash('sha256').update(plannerText.replace(rule, '')).digest('hex'))
    .toBe('cdb42f34d6a32ed7b53fde584712910439d4dd80eb3206406eca3473dd82e9b2')
})

it('schedules the planner example as two independent checks followed by a comparison', () => {
  const example = plannerText.split('\n\n').find(block => block.startsWith('Пример для просьбы'))
  const parsed = parseRolePlan(example?.slice(example.indexOf('\n') + 1) ?? '')
  if (!parsed.ok) throw new Error(parsed.error)
  if (parsed.value.kind !== 'plan') throw new Error('Expected a plan')

  expect(parsed.value.plan.stages).toMatchObject(comparisonGraph)
  expect(planWaves(parsed.value.plan).map(wave => wave.map(stage => stage.id)))
    .toEqual([['s1', 's2'], ['s3']])
})

it('reads storage text in chunks and passes the preview through the attachment channel', async () => {
  const result = await storageMaterial(['storage:log', 'storage:photo'], async (path, offset) => {
    if (path === 'storage:photo') return { content: [
      { type: 'text', text: 'Preview' }, { type: 'image', data: 'abcd', mimeType: 'image/jpeg' }
    ] }
    return { content: [{ type: 'text', text: JSON.stringify(offset === 0
      ? { text: 'first', nextOffset: 5 } : { text: 'second', nextOffset: null }) }] }
  })
  expect(result.text).toContain('firstsecond')
  expect(result.images).toMatchObject([{ serverPath: 'storage:photo', dataBase64: 'abcd' }])
})

describe('roles turn', () => {
  const h = setupRestHarness()
  async function setup(text: string, replies: string[], enabled = true, roles = true, approval = true, file = false, execute = false, chatTextOnly = false,
    planRuntime?: PlanRuntime, browser: 'panel' | 'tool' | false = false, rolesReadModel?: string) {
    const userId = h.U
    const { id: conversationId } = await h.db.chat.createConversation(userId, 'Roles', browser === 'panel' ? 'web-recorder' : null)
    if (roles) await h.db.chat.setConversationProcessing(userId, conversationId, 'roles')
    const messages = () => h.db.chat.listMessages(userId, conversationId)
    await h.db.chat.addMessage(userId, conversationId, 'ai', 'Previous answer', '09:00')
    const source = await h.db.chat.addMessage(userId, conversationId, 'u1', text, '09:01', undefined, undefined,
      undefined, file ? [{ uploadId: 'original', name: 'a.txt', path: '/a.txt', size: 5, mimeType: 'text/plain' }] : [])
    const calls: Parameters<LlmClient['send']>[0][] = []
    const cancel = vi.fn()
    const resolveUpload = vi.fn(() => ({ serverPath: '/a.txt', runnerName: 'a.txt', dataBase64: Buffer.from('hello').toString('base64') }))
    const files = { register: vi.fn(), unregister: vi.fn() }
    const billed = vi.fn()
    const accounting = {
      stopsInBackground: () => false,
      wrap: (client: LlmClient): LlmClient => ({ send(request, handlers) {
        billed(request)
        return client.send(request, handlers)
      } })
    } as unknown as ChatAccounting
    const policy = { ...DEFAULT_AGENT_POLICY }
    const manager = createTurnManager({
      ...(browser && { previewMcpBaseUrl: 'http://localhost/preview?k=test', previewTurns: { issue: () => 'browser' } }),
      chatTextOnly, rolesExecute: execute, planRuntime, rolesWrite: !!planRuntime, rolesReadModel, ...(execute && { accounting, remoteFileTool: files,
        agents: { isOnline: () => true, nameOf: () => 'Laptop', policyOf: () => policy },
        mcpBaseUrl: 'http://localhost/mcp/remote-bash?k=secret' }),
      db: h.db, rolesMode: enabled, rolesRequireApproval: approval, resolveUpload,
      claude: { send(request, handlers) {
        calls.push(request)
        let reply = replies.shift()
        if (planRuntime && request.remote && new URL(request.remote.mcpUrl).searchParams.has('plan')) {
          const cwd = new URL(request.remote.mcpUrl).searchParams.get('cwd')!
          const file = join(cwd, 'file')
          const before = readFileSync(file, 'utf8')
          if (request.previewMcpUrl) {
            const url = request.systemPrompt?.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
            if (!url) throw Error('missing application URL')
            reply = execFileSync('curl', ['-fsS', url + '/file'], { encoding: 'utf8' })
          } else if (request.readOnlyRemote) reply = 'Read ' + before
          else writeFileSync(file, before + (reply ?? 'interrupted'))
        }
        if (reply === 'error') void handlers.onError('runner failure')
        else if (reply !== undefined) {
          const usage = { inputTokens: 10, outputTokens: 3, cacheReadTokens: 8, cacheCreationTokens: 2, costUsd: 0.125 }
          handlers.onUsage?.(usage)
          void handlers.onDone(reply, usage)
        }
        return { cancel }
      } }
    })
    const base = { userId, conversationId, segments: [{ speakerId: 1, text }] }
    const start = () => manager.start({ ...base, messageId: source.id, attachments: file ? ['original'] : [] })
    const retry = (messageId: string) => manager.start({ ...base, segments: [], answerWithModel: { messageId } })
    const stages = () => h.db.chat.turnStages(userId, conversationId)
    const progress: PlanRunState[] = []
    const errors: string[] = []
    manager.subscribe(event => {
      if (event.t === 'claude.plan') progress.push(event.run)
      if (event.t === 'claude.error') errors.push(event.message)
    })
    const run = (messageId: string, retry?: string[]) => manager.start({ ...base, segments: [], runPlan: { messageId, retry } })
    return { policy, errors, manager, messages, files, progress, billed, run, calls, start, stages, retry, resolveUpload, cancel, conversationId, source }
  }

  const checked = JSON.stringify({ answer: 'Together', complete: true, missing: [] })

  async function writingPlan(replies: string[], text = 'Edit', response?: string, browser: 'panel' | 'tool' | false = false, choice?: string) {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'role-run-')))
    onTestFinished(() => rmSync(home, { recursive: true, force: true }))
    const cwd = join(home, 'repo')
    mkdirSync(cwd)
    const env = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' }
    const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
    git('init', '-q')
    writeFileSync(join(cwd, 'file'), 'base')
    git('add', '.')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'init')
    const runtime: PlanRuntime = {
      isOnline: () => true, platformOf: () => process.platform,
      async exec(_agent, command) {
        const r = spawnSync('bash', ['-c', command], { env, encoding: 'utf8' })
        return { output: r.stdout + r.stderr, exitCode: r.status, timedOut: false }
      }
    }
    const graph = plan('Edit')
    graph.stages[0].access = graph.stages[1].access = 'write'
    const output = response ?? JSON.stringify({ kind: 'plan', plan: graph })
    replies.unshift(choice ?? forward, output)
    const t = await setup(text, replies, true, true, true, false, true, false, runtime, browser)
    if (choice) await h.db.chat.setConversationProcessing(h.U, t.conversationId, 'dispatcher')
    const machine = await h.db.machines.createAgent(h.U, 'Laptop')
    await h.db.chat.setConversationExecTarget(h.U, t.conversationId, machine.id, cwd, undefined, 'claude', 'sonnet')
    await t.start()
    await t.manager.idle()
    return { ...t, machine, output, cwd, git, original: (await t.messages()).at(-1)! }
  }
  it.each([
    ['noFolder', 'выберите папку Git в настройках беседы', 'рабочая папка не выбрана'],
    ['notGit', 'выберите папку Git в настройках беседы', 'не найден репозиторий Git'],
    ['offline', 'подключите её', 'не в сети'],
    ['windows', 'выберите машину', 'Windows'],
    ['policy', 'разрешите запись', 'настройками машины'],
    ['permission', 'запросите доступ', 'недостаточных прав'],
    ['planMode', 'смените режим', 'режиме «План»'],
  ])('explains %s on a read-only proposal without disclosing the target', async (reason, action, cause) => {
    const exec = vi.fn(async () => ({ exitCode: 1, output: 'fatal: /private/repo', timedOut: false }))
    const text = reason === 'noFolder' ? 'Файлы менять можно, проект в /some/project' : 'Исправь ошибку в проекте'
    const t = await setup(text, [forward, planned('Review')], true, true, true, false, true, false, {
      exec, isOnline: () => reason !== 'offline', platformOf: () => reason === 'windows' ? 'win32' : 'linux'
    })
    const machine = await h.db.machines.createAgent(h.U, 'HiddenMachine')
    await h.db.chat.setConversationExecTarget(h.U, t.conversationId, machine.id,
      reason === 'noFolder' ? null : '/private/repo', undefined, 'claude', 'sonnet', reason === 'planMode' ? 'plan' : undefined)
    if (reason === 'policy') t.policy.allowWrite = false
    if (reason === 'permission') {
      const spy = vi.spyOn(h.db.machines, 'canWriteAgent').mockResolvedValue(false)
      onTestFinished(() => { spy.mockRestore() })
    }
    await t.start()
    await t.manager.idle()
    const result = (await t.messages()).at(-1)!
    expect(result.meta?.plan).toEqual(plan('Review'))
    expect(result.text).toContain(cause)
    expect(result.text).toContain(action)
    expect(result.text).not.toMatch(/HiddenMachine|Laptop|private|some\/project|fatal/)
    expect(result.text).not.toContain(machine.id)
    expect(exec).toHaveBeenCalledTimes(reason === 'notGit' ? 1 : 0)
    expect(t.calls).toHaveLength(2)
    expect(t.calls[1].systemPrompt).toBe(plannerText)
  })

  it.each(['Проверь файлы и сравни подходы', 'Найди ошибки, не меняй файлы', 'Создай план проверки кода', 'Добавь в ответ список файлов', 'Объясни, как изменить код без правок'])(
    'does not warn about writes for %s', async text => {
      const t = await setup(text, [forward, planned('Review')], true, true, true, false, true, false, {
        exec: vi.fn(), isOnline: () => true, platformOf: () => 'linux'
      })
      await t.start()
      await t.manager.idle()
      expect((await t.messages()).at(-1)?.text).toBe('Review\n1. Проверка s1\n2. Проверка s2\n3. Проверка s3')
    })

  it.each(writeForwards)('%s forwards small edits even when writes are available', async (_, text, reason) => {
    const t = await writingPlan(['Done'], text, JSON.stringify({ kind: 'forward', reason }))
    expect(t.calls[1].systemPrompt).toBe(plannerText + '\n\n' + plannerWriteText + '\n' + plannerNoBrowserText)
    expect(t.calls).toHaveLength(3)
    expect(t.original.text).toBe('Done')
    expect(t.original.meta?.plan).toBeUndefined()
  })

  it.each(writePlans)('%s shows the requested plan with the expected access', async (_, text, access) => {
    const graph = plan(text, access.length)
    graph.stages.forEach((stage, i) => { stage.access = access[i] })
    if (access[1] === 'read' && access[0] === 'write') graph.stages[1].needs = ['s1']
    const t = await writingPlan([], text, JSON.stringify({ kind: 'plan', plan: graph }))
    expect(t.calls[1].systemPrompt).toBe(plannerText + '\n\n' + plannerWriteText + '\n' + plannerNoBrowserText)
    expect(t.original.meta?.plan).toEqual(graph)
    expect(t.original.text).toBe([text, ...graph.stages.map((s, i) => (i + 1) + '. ' + s.title)].join('\n'))
    expect(t.calls[1].prompt).toContain(text)
    expect(t.calls).toHaveLength(2)
  })

  it.each(['plan', 'workspace', 'policy', 'tester', 'machine grant'])('blocks saved writes and forwards new ones after losing access (%s)', async denial => {
    const replies: string[] = []
    const t = await writingPlan(replies)
    expect(t.original.meta?.plan).toBeDefined()
    if (denial === 'plan') {
      await h.db.chat.setConversationExecTarget(h.U, t.conversationId, t.machine.id, t.cwd, undefined, 'claude', 'sonnet', 'plan')
    } else if (denial === 'workspace') {
      const get = h.db.chat.getConversation.bind(h.db.chat)
      const spy = vi.spyOn(h.db.chat, 'getConversation').mockImplementation(async (...args) => {
        const chat = await get(...args)
        return chat && { ...chat, workspace: { mode: 'shared_main', readOnly: true, path: t.cwd,
          baseSha: 'a'.repeat(40), branch: 'main', state: 'ready', diagnostic: null } }
      })
      onTestFinished(() => { spy.mockRestore() })
    } else if (denial === 'policy') t.policy.allowWrite = false
    else if (denial === 'tester') {
      const user = await h.db.identity.getUser(h.U)
      const spy = vi.spyOn(h.db.identity, 'getUser').mockResolvedValue({ ...user!, role: 'tester' })
      onTestFinished(() => { spy.mockRestore() })
    } else {
      const spy = vi.spyOn(h.db.machines, 'canWriteAgent').mockResolvedValue(false)
      onTestFinished(() => { spy.mockRestore() })
    }
    await t.run(t.original.id)
    await t.manager.idle()
    expect(t.calls).toHaveLength(2)
    expect(t.errors.at(-1)).toContain('Запись файлов')
    replies.push(forward, t.output, 'Done')
    const next = await h.db.chat.addMessage(h.U, t.conversationId, 'u1', 'Edit again', '09:03')
    await t.manager.start({ userId: h.U, conversationId: t.conversationId, messageId: next.id,
      segments: [{ speakerId: 1, text: next.text }] })
    await t.manager.idle()
    expect(t.calls[3].systemPrompt).toBe(plannerText)
    expect(t.calls).toHaveLength(5)
    expect((await t.messages()).at(-1)?.meta?.plan).toBeUndefined()
    expect((await t.stages())?.stages.find(stage => stage.kind === 'planner')).toMatchObject({
      outcome: 'forwarded', reason: expect.stringContaining('Запись файлов')
    })
  })


  it.each(['panel', false] as const)('tells a read-only planner about the browser of the conversation (%s)', async browser => {
    const t = await setup('Проверь страницу отдельным этапом', [forward, planned('Проверка', 1)], true, true, true, false, true, false, undefined, browser)
    await t.start()
    await t.manager.idle()
    expect(t.calls[1].systemPrompt).toBe(plannerText + (browser ? '\n\n' + plannerReadBrowserText : ''))
  })

  describe('clean page check', () => {
    const request = 'Проверь страницу http://localhost:1234/ : поиск находит книгу, счётчик верный'
    const clean = JSON.stringify({ kind: 'clean' })
    const result = JSON.stringify({ kind: 'result', summary: 'Готово', output: '1 — да' })
    const page = (text: string, replies: string[], browser: 'panel' | false = 'panel', file = false) =>
      setup(text, replies, true, true, true, file, true, false, undefined, browser)

    it('gives the worker the request word for word and only the browser', async () => {
      const t = await page(request, [clean, result])
      await t.start()
      await t.manager.idle()
      expect(t.calls).toHaveLength(2)
      expect(t.calls[0].systemPrompt).toBe(dispatcherText + '\n\n' + dispatcherCleanText)
      const worker = t.calls[1]
      expect(worker.prompt).toContain('Задание: ' + request)
      expect(worker.prompt).not.toContain('Previous answer')
      expect(worker.systemPrompt).toBe(workerText + '\n\n' + cleanCheckText)
      expect(worker).toMatchObject({ sessionId: null, systemPromptMode: 'replace', toolOnly: true })
      expect(worker.previewMcpUrl).toBe('http://localhost/preview?k=test&turn=browser')
      for (const key of ['remote', 'kbMcpUrl', 'webMcpUrl', 'makeMcpUrl', 'imageStudioMcpUrl'] as const) expect(worker[key]).toBeUndefined()
      const answer = (await t.messages()).at(-1)!
      expect(answer.text).toBe('1 — да')
      expect(answer.meta).toMatchObject({ answeredBy: { role: 'worker' }, planRun: { status: 'done' }, costUsd: 0.25 })
    })

    it('runs on the cheaper model and repeats a failed stage on the chosen one', async () => {
      const cheap = 'claude:haiku'
      for (const [replies, models, costUsd] of [
        [[clean, result], ['claude-haiku-5-5'], 0.25],
        [[clean, 'error', result], ['claude-haiku-5-5', 'claude-opus-5-6[1m]'], 0.25]
      ] as const) {
        const t = await setup(request, [...replies], true, true, true, false, true, false, undefined, 'panel', cheap)
        await h.db.chat.setConversationExecTarget(h.U, t.conversationId, null, null, undefined, 'claude', 'opus[1m]')
        await t.start()
        await t.manager.idle()
        expect(t.calls.slice(1).map(call => call.model)).toEqual(models)
        const answer = (await t.messages()).at(-1)!
        expect(answer).toMatchObject({ text: '1 — да', meta: { costUsd } })
        const workers = (await t.stages())!.stages.filter(stage => stage.kind === 'worker')
        expect(workers.map(stage => stage.model)).toEqual(models)
      }
    })

    it('never replaces the chosen model with a costlier one', async () => {
      const t = await setup(request, [clean, result], true, true, true, false, true, false, undefined, 'panel', 'claude:opus[1m]')
      await h.db.chat.setConversationExecTarget(h.U, t.conversationId, null, null, undefined, 'claude', 'haiku')
      await t.start()
      await t.manager.idle()
      expect(t.calls[1].model).toBe('claude-haiku-5-5')
    })

    it('answers with the conversation when the request is unclear without it', async () => {
      const t = await page(request, [clean, JSON.stringify({ kind: 'needs_input', missing: ['Какая книга'] }), 'Полный ответ'])
      await t.start()
      await t.manager.idle()
      expect(t.calls).toHaveLength(3)
      expect(t.calls[2].prompt).toContain('Previous answer')
      const answer = (await t.messages()).at(-1)!
      expect(answer.text).toBe('Полный ответ')
      expect(answer.meta?.planRun).toBeUndefined()
      expect(answer.meta?.costUsd).toBeCloseTo(0.375)
      expect(await h.db.chat.pendingPlans()).toEqual([])
    })

    it('keeps the ordinary route when the dispatcher forwards or answers', async () => {
      for (const reply of [forward, answer('Готово')]) {
        const direct = reply !== forward
        const t = await page(request, direct ? [reply, 'Обычный ответ'] : [reply, forward, 'Обычный ответ'])
        await t.start()
        await t.manager.idle()
        expect(t.calls).toHaveLength(direct ? 2 : 3)
        expect(t.calls.some(call => call.systemPrompt?.includes(plannerText))).toBe(!direct)
        expect((await t.messages()).at(-1)?.text).toBe('Обычный ответ')
      }
    })

    it.each([
      ['no browser', request, false, false],
      ['an attachment', request, 'panel', true],
      ['no address', 'Проверь страницу библиотеки', 'panel', false],
      ['a reference to recent changes', 'Проверь на http://localhost:1234/, что последние правки работают', 'panel', false],
      ['a reference to an agreement', 'Проверь http://localhost:1234/ по плану, о котором договорились', 'panel', false],
      ['a repeated check', 'Проверь ещё раз http://localhost:1234/ на ширине 390', 'panel', false],
      ['no check', 'Открой http://localhost:1234/ и исправь кнопку', 'panel', false]
    ] as const)('is not offered with %s', async (_, text, browser, file) => {
      const t = await page(text, [forward, forward, 'Обычный ответ'], browser, file)
      await t.start()
      await t.manager.idle()
      expect(t.calls.some(call => call.systemPrompt?.includes(dispatcherCleanText))).toBe(false)
    })
  })

  it.each(['panel', 'tool', false] as const)('runs the UI check only in a conversation with a browser panel (%s)', async browser => {
    const graph = plan('Edit', 2)
    graph.stages[0].access = 'write'
    Object.assign(graph.stages[1], { needs: ['s1'], browser: true })
    const response = JSON.stringify({ kind: 'plan', plan: graph })
    graph.stages[1].access = 'write'
    expect(parseRolePlan(JSON.stringify({ kind: 'plan', plan: graph }), { write: true }).ok).toBe(false)
    const t = await writingPlan(['A', 'read', JSON.stringify({ answer: '{{s1}} {{s2}}', complete: true, missing: [] })],
      'Edit', response, browser)
    writeFileSync(join(t.cwd, 'index.html'), 'test')
    expect(t.calls[1].systemPrompt?.includes('В этой беседе нет браузера')).toBe(browser !== 'panel')
    await t.run(t.original.id)
    await t.manager.idle()
    const result = (await t.messages()).at(-1)!
    expect(result.text).not.toContain('Версия:')
    expect(result.text.match(/ждут подтверждения/g)).toHaveLength(1)
    if (browser !== 'panel') {
      expect(result.meta?.planRun?.stages).toMatchObject([{ status: 'done' },
        { status: 'needs_input', missing: [expect.stringContaining('браузера')] }])
      expect(t.calls).toHaveLength(3)
      return
    }
    const commit = result.meta!.planRun!.changes!.headCommit
    expect(t.git('show', commit + ':file')).toBe('baseA')
    expect(t.calls[3].previewMcpUrl).toBe('http://localhost/preview?k=test&turn=browser')
    expect(t.calls[3].systemPrompt).toContain(commit)
    expect(t.calls[3].systemPrompt).not.toContain('stands_list')
    expect(result.text).toContain('baseA')
    expect(result.text).toContain(commit)
  }, 30000)

  it('checks committed edits in the copy and rewinds subsequent writes on retry', async () => {
    const t = await writingPlan(['A', 'B', 'read', checked, 'C', 'D', 'read', checked])
    await t.run(t.original.id)
    await t.manager.idle()
    const first = (await t.messages()).at(-1)!
    expect(first.meta?.planRun).toMatchObject({ status: 'done', runs: 4, costUsd: 0.5,
      changes: { status: 'pending', files: [{ path: 'file', status: 'modified' }] } })
    const changes = first.meta!.planRun!.changes!
    expect(await h.db.chat.planChange(h.U, t.conversationId, changes.operationId)).toMatchObject({ cwd: t.cwd, status: 'pending' })
    expect(t.calls[4].prompt).toContain('изменено файлов: 1')
    expect(t.calls[5].prompt).toContain('Read baseAB')
    expect(t.calls[5].systemPrompt).not.toContain('ждут подтверждения')
    expect(t.calls[5].prompt).not.toContain('Версия:')
    expect(first.text.match(/ждут подтверждения/g)).toHaveLength(1)
    await t.run(first.id, ['s1'])
    await t.manager.idle()
    const last = (await t.messages()).at(-1)!.meta!.planRun!
    expect(last.changes?.operationId).toBe(changes.operationId)
    expect((await t.messages()).find(m => m.id === first.id)?.meta?.planRun?.changes).toBeUndefined()
    expect(last.runs).toBe(4)
    expect(t.calls.at(-1)?.prompt).toContain('Read baseCD')
    expect(t.git('rev-list', '--count', changes.baseCommit + '..' + last.changes!.headCommit)).toBe('2')
    expect(readFileSync(join(t.cwd, 'file'), 'utf8')).toBe('base')
  }, 20000)

  it('stops before any worker call when the selected folder is no longer a repository', async () => {
    const t = await writingPlan([])
    rmSync(join(t.cwd, '.git'), { recursive: true })
    await t.run(t.original.id)
    await t.manager.idle()
    expect(t.calls).toHaveLength(2)
    expect(t.errors.at(-1)).toContain('папку Git')
  })

  it('checks access again before continuing a plan with saved changes', async () => {
    const t = await writingPlan(['A', 'B', 'read', checked])
    await t.run(t.original.id)
    await t.manager.idle()
    const previous = (await t.messages()).at(-1)!
    expect(previous.meta?.planRun?.changes?.status).toBe('pending')
    const calls = t.calls.length
    t.policy.allowWrite = false
    await t.run(previous.id, ['s1'])
    await t.manager.idle()
    expect(t.calls).toHaveLength(calls)
    expect(t.errors.at(-1)).toContain('Запись файлов')
  }, 20_000)

  it('discards the files of a failed writer before the next independent writer', async () => {
    const t = await writingPlan(['error', 'B', checked])
    await t.run(t.original.id)
    await t.manager.idle()
    const run = (await t.messages()).at(-1)?.meta?.planRun
    expect(run?.stages.map(s => s.status)).toEqual(['error', 'done', 'waiting'])
    expect(run?.changes?.status).toBe('pending')
    expect(t.git('show', run!.changes!.headCommit + ':file')).toBe('baseB')
  }, 15000)

  it('restores a cancelled writer from the journal without repeating the committed stage', async () => {
    const replies = ['A']
    const t = await writingPlan(replies)
    const pending = t.run(t.original.id)
    await vi.waitFor(() => expect(t.calls).toHaveLength(4), { timeout: 5000 })
    await recoverPlans(h.db.chat)
    const interrupted = (await t.messages()).at(-1)!
    expect(interrupted.meta?.planRun?.stages[1].status).toBe('cancelled')
    expect(interrupted.meta?.planRun?.changes).toBeUndefined()
    await t.manager.flushInterrupted()
    await pending
    await t.manager.idle()
    replies.push('B', 'read', checked)
    await t.run(interrupted.id)
    await t.manager.idle()
    expect(t.calls.at(-1)?.prompt).toContain('Read baseAB')
    expect((await t.messages()).at(-1)?.meta?.planRun).toMatchObject({ status: 'done', runs: 3, changes: { status: 'pending' } })
  }, 20000)

  it.each([true, false])('isolates material and restores it on retry after later messages (textOnly=%s)', async textOnly => {
    const graph = plan('Review', 2)
    Object.assign(graph.stages[0], { material: 'request' })
    const text = 'Составь план. BEGIN' + 'x'.repeat(60_000) + 'END'
    const t = await setup(text, [JSON.stringify({ kind: 'plan', plan: graph }), 'First', 'Second', checked, 'Again', checked],
      true, true, true, true, true, textOnly)
    await t.start()
    await t.manager.idle()
    await t.run((await t.messages()).at(-1)!.id)
    await t.manager.idle()
    const result = (await t.messages()).at(-1)!
    await h.db.chat.addMessage(h.U, t.conversationId, 'u1', 'Later message', '09:03')
    await t.run(result.id, ['s1'])
    await t.manager.idle()
    expect(t.calls).toHaveLength(6)
    const [, first, other, checker, retry, rechecked] = t.calls
    expect(first.prompt.startsWith('Материал:')).toBe(true)
    expect(first.prompt).toContain(text)
    const label = textOnly ? 'hello' : '/a.txt'
    expect(first.prompt).toContain(label)
    expect(first.prompt.indexOf(label)).toBeLessThan(first.prompt.indexOf('Задание:'))
    if (!textOnly) expect(first.attachments?.[0].dataBase64).toBe(Buffer.from('hello').toString('base64'))
    expect(retry.attachments).toEqual(first.attachments)
    expect(retry.prompt).toBe(first.prompt)
    for (const call of t.calls.slice(1)) expect(JSON.stringify(call)).not.toMatch(/Previous answer|Later message/)
    for (const call of [other, checker, rechecked]) {
      expect(call.prompt).not.toMatch(/BEGIN|hello|Материал:/)
      expect(call.attachments).toBeUndefined()
    }
  })

  it('marks truncation in the worker prompt and persisted stage state on immediate execution', async () => {
    const graph = plan('Review', 1)
    Object.assign(graph.stages[0], { material: 'request' })
    const t = await setup('Составь план ' + 'x'.repeat(199_987) + 'END', [JSON.stringify({ kind: 'plan', plan: graph }), 'Done'],
      true, true, false, false, true)
    await t.start()
    await t.manager.idle()
    expect(t.calls[1].prompt).toContain('x'.repeat(199_987) + '\n[материал обрезан]')
    expect(t.calls[1].prompt).not.toContain('END')
    expect((await t.messages()).at(-1)?.meta?.planRun?.stages[0]).toMatchObject({ materialTruncated: true })
  })

  it('executes a saved graph, bills every call once and keeps the original plan', async () => {
    const t = await setup('Private request', [forward, planned('Compare'), 'First', 'Second', 'Third', checked],
      true, true, true, false, true)
    await t.start()
    await t.manager.idle()
    const before = await t.messages()
    const id = before.at(-1)!.id
    const machine = await h.db.machines.createAgent(h.U, 'Laptop')
    await h.db.chat.setConversationExecTarget(h.U, t.conversationId, machine.id, '/assets', undefined, 'claude', 'sonnet')
    t.billed.mockClear()
    await t.run(id)
    await t.manager.idle()
    expect(t.billed).toHaveBeenCalledTimes(4)
    expect(t.calls).toHaveLength(6)
    expect(t.progress.some(run => run.stages.filter(s => s.status === 'running').length === 2)).toBe(true)
    const workers = t.calls.slice(2, 5)
    for (const worker of workers) {
      expect(worker).toMatchObject({ model: expect.stringMatching(/^claude-sonnet-/), permissionMode: 'default', readOnlyRemote: true,
        executionDisabled: false, toolOnly: true, sessionId: null })
      expect(worker.previewMcpUrl).toBeUndefined()
      expect(new URL(worker.remote!.mcpUrl).searchParams.get('ro')).toBe('1')
      expect(worker.prompt).not.toContain('Private request')
      expect(worker.prompt).not.toContain('Previous answer')
    }
    expect(workers[2].prompt).toContain('Проверка s1\nFirst')
    expect(workers[2].prompt).toContain('Проверка s2\nSecond')
    const after = await t.messages()
    expect(after.slice(0, -1)).toEqual(before)
    expect(after.at(-1)).toMatchObject({ text: 'Together', meta: { costUsd: 0.5, inputTokens: 40,
      answeredBy: { role: 'checker' }, plan: plan('Compare'), turnId: expect.any(String),
      planRun: { status: 'done', runs: 4, sourceMessageId: id, costUsd: 0.5 } } })
    expect(t.progress.at(-1)).toEqual(after.at(-1)?.meta?.planRun)
    expect((await t.stages())?.limits?.used.costUsd).toBe(0.5)
  })

  it('reuses stored results on retry, including after a format correction', async () => {
    const t = await setup('Private', [forward, planned('Compare'), '{', 'Second', 'First', 'error',
      checked, 'Fixed', checked], true, true, true, false, true)
    await t.start()
    await t.manager.idle()
    await t.run((await t.messages()).at(-1)!.id)
    await t.manager.idle()
    const partial = (await t.messages()).at(-1)!
    expect(partial.meta?.planRun).toMatchObject({ status: 'partial', runs: 5 })
    expect(partial.meta?.planRun?.stages[2].error).toBe('runner failure')
    expect(partial.text).toContain('runner failure')
    await t.run(partial.id, ['s3'])
    await t.manager.idle()
    expect(t.calls).toHaveLength(9)
    expect(t.calls[7].prompt).toContain('First')
    expect(t.calls[7].prompt).toContain('Second')
    expect((await t.messages()).at(-1)?.meta?.planRun).toMatchObject({ status: 'done', runs: 2 })
  })

  it('logs a failed result write without losing the answer or billing twice', async () => {
    const t = await setup('Private', [forward, planned('Compare'), 'First', 'Second', 'Third', checked],
      true, true, true, false, true)
    await t.start()
    await t.manager.idle()
    const failure = new Error('test checkpoint failure')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const record = vi.spyOn(h.db.chat, 'recordPlanStageResult').mockRejectedValueOnce(failure)
    try {
      await t.run((await t.messages()).at(-1)!.id)
      await t.manager.idle()
      expect(warn).toHaveBeenCalledWith('[roles] Unable to checkpoint plan', expect.any(String), failure)
      expect((await t.messages()).at(-1)).toMatchObject({ text: 'Together',
        meta: { costUsd: 0.5, planRun: { status: 'done' } } })
      expect(t.calls).toHaveLength(6)
    } finally {
      record.mockRestore()
      warn.mockRestore()
    }
  })

  it.each(['shutdown', 'crash'])('preserves paid work across %s and resumes only on request', async stop => {
    const replies = [forward, planned('Compare'), 'First', 'Second']
    const t = await setup('Private', replies, true, true, true, false, true)
    await t.start()
    await t.manager.idle()
    const original = (await t.messages()).at(-1)!
    const pending = t.run(original.id)
    await vi.waitFor(() => expect(t.calls).toHaveLength(5))
    const turnId = t.manager.active(h.U)[0].turnId!
    const chat = h.db.chat
    expect((await chat.planStageResults(h.U, t.conversationId, turnId))?.map(r => r.output))
      .toEqual(['First', 'Second'])
    if (stop === 'shutdown') await t.manager.flushInterrupted()
    await Promise.all([recoverPlans(chat), recoverPlans(chat)])
    await recoverPlans(chat)
    const recovered = (await t.messages()).filter(m => m.meta?.turnId === turnId)
    expect(recovered).toHaveLength(1)
    const [message] = recovered
    expect(message.text).toContain('First')
    expect(message.text).toContain('Second')
    expect(message.meta).toMatchObject({ interrupted: true, costUsd: 0.25, inputTokens: 20,
      plan: original.meta!.plan, planRun: { status: 'cancelled', sourceMessageId: original.id,
        stages: [{ status: 'done' }, { status: 'done' }, { status: 'cancelled' }] } })
    expect(t.calls).toHaveLength(5)
    // Release the simulated dead worker only after checking startup recovery.
    if (stop === 'crash') await t.manager.flushInterrupted()
    await pending
    await t.manager.idle()
    replies.push('Third', checked)
    await t.run(message.id)
    await t.manager.idle()
    expect(t.calls).toHaveLength(7)
    expect(t.calls[5].prompt).toContain('First')
    expect(t.calls[5].prompt).toContain('Second')
    expect((await t.messages()).at(-1)?.meta).toMatchObject({ costUsd: 0.25, planRun: { status: 'done', runs: 2 } })
    expect(await chat.pendingPlans()).toEqual([])
  })

  it('restores active progress, rejects duplicate runs and saves completed work on stop', async () => {
    const t = await setup('Private', [forward, planned('Compare'), 'First'], true, true, true, false, true)
    await t.start()
    await t.manager.idle()
    const id = (await t.messages()).at(-1)!.id
    const machine = await h.db.machines.createAgent(h.U, 'Laptop')
    await h.db.chat.setConversationExecTarget(h.U, t.conversationId, machine.id)
    const pending = t.run(id)
    await vi.waitFor(() => expect(t.progress.at(-1)?.stages[0]?.status).toBe('done'))
    expect(t.manager.active(h.U)[0].planRun).toEqual(t.progress.at(-1))
    const token = new URL(t.calls[2].remote!.mcpUrl).searchParams.get('files')
    expect(token).toBeTruthy()
    expect(new URL(t.calls[3].remote!.mcpUrl).searchParams.get('files')).toBe(token)
    expect(t.files.unregister).not.toHaveBeenCalledWith(token)
    await t.run(id)
    expect(await h.db.chat.listQueuedTurns(h.U, t.conversationId)).toHaveLength(0)
    await t.manager.cancel(t.conversationId)
    await pending
    await t.manager.idle()
    expect(t.cancel).toHaveBeenCalledOnce()
    expect(t.files.unregister).toHaveBeenCalledWith(token)
    expect(t.calls).toHaveLength(4)
    const last = (await t.messages()).at(-1)!
    expect(last.text).toContain('First')
    expect(last.meta?.planRun?.status).toBe('cancelled')
    expect(last.meta?.planRun?.stages.map(s => s.status)).toEqual(['done', 'cancelled', 'cancelled'])
  })

  it('resumes nested work from private subplans and keeps completed siblings', async () => {
    const split = JSON.stringify({ kind: 'split', plan: plan('Parts', 2) })
    const t = await setup('Private', [forward, planned('Compare', 1), split, 'First', 'error', 'Second', checked],
      true, true, true, false, true)
    await t.start()
    await t.manager.idle()
    await t.run((await t.messages()).at(-1)!.id)
    await t.manager.idle()
    const partial = (await t.messages()).at(-1)!
    expect(partial.meta?.planRun?.stages.map(s => s.id)).toEqual(['s1', 's1/s1', 's1/s2'])
    await t.run(partial.id, ['s1/s2'])
    await t.manager.idle()
    expect(t.calls).toHaveLength(7)
    expect(t.calls[6].prompt).toContain('First')
    expect(t.calls[6].prompt).not.toContain('Private')
    expect((await t.messages()).at(-1)).toMatchObject({ text: 'Together', meta: {
      costUsd: 0.25, planRun: { status: 'done', runs: 2 } } })
  })

  it('charges only actual sends up to the shared limit, including the final checker', async () => {
    const graph = plan('Compare', 1)
    graph.stages = Array.from({ length: 29 }, (_, index) => ({ ...graph.stages[0], id: 'step-' + index }))
    const t = await setup('Private', [forward, JSON.stringify({ kind: 'plan', plan: graph }),
      ...graph.stages.map(stage => stage.id), checked], true, true, true, false, true)
    await t.start()
    await t.manager.idle()
    await t.run((await t.messages()).at(-1)!.id)
    await t.manager.idle()
    expect(t.calls).toHaveLength(32)
    expect((await t.messages()).at(-1)?.meta?.planRun).toMatchObject({ runs: 30, status: 'done' })
    expect((await t.stages())?.limits?.used.costUsd).toBe(3.75)
  })

  it('runs without approval in the planning turn and rejects invalid sources', async () => {
    const t = await setup('Private', [forward, planned('Read', 1), 'Done'], true, true, false, false, true)
    await t.start()
    await t.manager.idle()
    const messages = await t.messages()
    expect(messages).toHaveLength(3)
    expect(messages[2].meta?.planRun?.sourceMessageId).toBe(messages[2].id)
    expect(messages.at(-1)).toMatchObject({ text: 'Done', meta: { answeredBy: { role: 'worker' },
      planRun: { runs: 3, status: 'done' }, costUsd: 0.375 } })
    await t.run(messages[0].id)
    const other = await setup('Other', [forward, planned('Other')])
    await other.start()
    await other.manager.idle()
    const id = (await other.messages()).at(-1)!.id
    await other.run(id)
    await t.run(id)
    expect(t.calls).toHaveLength(3)
    expect(other.calls).toHaveLength(2)
  })

  it('lets the dispatcher run a plan that changes nothing and shows one that writes', async () => {
    const choice = JSON.stringify({ path: 'plan', history: 'none', data: [], reason: 'two parts' })
    const read = await setup('Private', [choice, planned('Read', 1), 'Done'], true, false, true, false, true)
    await h.db.chat.setConversationProcessing(h.U, read.conversationId, 'dispatcher')
    await read.start()
    await read.manager.idle()
    expect((await read.messages()).at(-1)).toMatchObject({ text: 'Done', meta: { planForecast: { reason: 'unknown' }, planRun: { status: 'done' } } })
    // A cheap search of an ordinary turn is a worker as well, but says nothing about a plan.
    const stage = (await read.stages())!.stages.find(item => item.kind === 'worker')!
    await h.db.chat.recordTurnStage({ ...stage, turnId: 'ordinary', costUsd: 0.001 }, stage.startedAt)
    expect(await h.db.chat.pastPlanStages(h.U)).toMatchObject([{ costUsd: 0.125 }])
    // The same harmless plan waits when the request itself asks for a confirmation.
    const asked = await setup('Сначала предложи план, до моего подтверждения ничего не выполняй', [choice, planned('Read', 1), 'Done'], true, false, true, false, true)
    await h.db.chat.setConversationProcessing(h.U, asked.conversationId, 'dispatcher')
    await asked.start()
    await asked.manager.idle()
    expect(asked.calls).toHaveLength(2)
    const shown = (await asked.messages()).at(-1)!
    expect(shown.meta?.plan).toBeDefined()
    expect(shown.meta?.planRun).toBeUndefined()
    const edit = await writingPlan([], 'Edit', undefined, false, choice)
    expect(edit.calls).toHaveLength(2)
    expect(edit.original.meta).toMatchObject({ planForecast: { reason: 'writes' }, dispatch: { path: 'plan' }, plan: { goal: 'Edit' } })
    expect(edit.original.meta?.planRun).toBeUndefined()
  })

  it.each([...dispatcherAnswers, ...plannerAnswers])('%s saves one answer and bills each call once', async (id, text, expected) => {
    const dispatch = id.startsWith('D')
    const t = await setup(text, dispatch ? [answer(expected)] : [forward, answer(expected)])
    await t.start()
    await t.manager.idle()
    expect(t.calls).toHaveLength(dispatch ? 1 : 2)
    expect(t.calls[0]?.prompt).toBe(text)
    expect(t.calls[0]?.reasoningEffort).toBe('low')
    if (!dispatch) expect(t.calls[1]?.reasoningEffort).toBe('medium')
    if (!dispatch) expect(t.calls[1]?.prompt).toContain('Previous answer')
    for (const call of t.calls) expect(call).toMatchObject({ textOnly: true, executionDisabled: true, sessionId: null })
    const costUsd = t.calls.length * 0.125
    expect((await t.messages()).at(-1)).toMatchObject({ text: expected, meta: { costUsd,
      answeredBy: { role: dispatch ? 'dispatcher' : 'planner' } } })
    const stages = await t.stages()
    expect(stages?.limits?.used.costUsd).toBe(costUsd)
    expect(stages?.stages.at(-1)).toMatchObject({ outcome: 'answered', costUsd: 0.125, cacheReadTokens: 8, cacheCreationTokens: 2 })
  })

  it('leaves the previous answer available to the main model even with no planner history', async () => {
    const [text, goal] = ['А теперь покороче', 'Сократить предыдущий ответ']
    const t = await setup(text, [forward, planned(goal, 1), 'Short'], true, true, false)
    const run = routing.routeRoles
    const stub = vi.spyOn(routing, 'routeRoles').mockImplementationOnce(options => run({ ...options, history: text }))
    try { await t.start() } finally { stub.mockRestore() }
    await t.manager.idle()
    expect(t.calls[1]?.prompt).toBe(text)
    expect(t.calls[2]?.prompt).toContain('Previous answer')
    expect(t.calls[2]?.prompt).not.toContain('Проверка s1')
    expect((await t.messages()).at(-1)).toMatchObject({ text: 'Short', meta: { plan: plan(goal, 1) } })
  })

  it('prices a Codex handoff separately from dispatcher and planner calls', async () => {
    const [, text, reason] = plannerForwards[0]!
    const userId = h.U
    await h.db.settings.saveSettings(userId, {
      ...await h.db.settings.getSettings(userId), llmProvider: 'codex', codexModel: 'gpt-6-luna'
    })
    const { id: conversationId } = await h.db.chat.createConversation(userId, 'Codex roles')
    await h.db.chat.setConversationProcessing(userId, conversationId, 'roles')
    const replies = [forward, JSON.stringify({ kind: 'forward', reason }), 'Done']
    const client: LlmClient = { send(_, handlers) {
      const reply = replies.shift()!
      void handlers.onDone(reply, reply === 'Done'
        ? { codexThreadUsage: { inputTokens: 1000, cacheReadTokens: 800, outputTokens: 10, cacheCreationTokens: 0 } }
        : { costUsd: 0.125 })
      return { cancel: vi.fn() }
    } }
    const manager = createTurnManager({ db: h.db, claude: client, codex: client, rolesMode: true })
    await manager.start({ userId, conversationId, segments: [{ speakerId: 1, text }] })
    await manager.idle()
    const stages = (await h.db.chat.turnStages(userId, conversationId))!.stages
    const total = (await h.db.chat.listMessages(userId, conversationId)).at(-1)?.meta?.costUsd
    expect(stages.find(stage => stage.kind === 'model')?.costUsd).toBeCloseTo(33 / 1e6, 10)
    expect(total).toBeCloseTo(0.25 + 33 / 1e6, 10)
    expect(stages.reduce((sum, stage) => sum + (stage.costUsd ?? 0), 0)).toBeCloseTo(total!, 10)
  })

  it.each(plannerForwards)('%s goes to the ordinary model with tools and history, without a plan', async (_id, text, reason) => {
    const t = await setup(text, [forward, JSON.stringify({ kind: 'forward', reason }), 'Done'], true, true, false, false, true)
    await t.start()
    await t.manager.idle()
    expect(t.calls).toHaveLength(3)
    expect(t.calls[2]).not.toMatchObject({ textOnly: true })
    expect(t.calls[2]?.prompt).toContain(text)
    const last = (await t.messages()).at(-1)!
    expect(last).toMatchObject({ text: 'Done', meta: { costUsd: 0.375 } })
    expect(last.meta).not.toHaveProperty('plan')
    expect(last.meta).not.toHaveProperty('planRun')
    const stages = (await t.stages())!.stages
    expect(stages.find(stage => stage.kind === 'planner')).toMatchObject({ outcome: 'forwarded', reason })
    expect(stages.find(stage => stage.kind === 'model')?.costUsd).toBe(0.125)
    expect(stages.reduce((sum, stage) => sum + (stage.costUsd ?? 0), 0)).toBeCloseTo(last.meta!.costUsd!, 10)
  })

  it.each(plans)('%s stores a validated plan without executing it', async (_id, text, goal, count) => {
    const t = await setup(text, [forward, planned(goal, count)])
    await t.start()
    await t.manager.idle()
    const message = (await t.messages()).at(-1)!
    expect(message.text).toContain('Проверка s1')
    expect(message.meta?.plan).toEqual(plan(goal, count))
    expect(t.calls).toHaveLength(2)
    const stages = await t.stages()
    expect(stages?.stages.at(-1)).toMatchObject({ parentStageId: 'dispatcher', outcome: 'planned',
      planStageCount: count, planDepth: count === 3 ? 2 : 1 })
    expect(await h.db.chat.stageSnapshot(h.U, t.conversationId, stages!.turnId!, 'planner')).toMatchObject({
      kind: 'planner', input: { value: expect.stringContaining(text) }, choice: { value: expect.stringContaining(goal) }
    })
    if (count === 3) expect(message.meta?.plan?.stages).toMatchObject(comparisonGraph)
  })

  it('resubmits the saved request and upload once without duplicating the user message', async () => {
    const t = await setup('Read it by a plan', [planned('Read'), 'Done'], true, true, true, true)
    await t.start()
    await t.manager.idle()
    expect(t.calls).toHaveLength(1)
    expect((await t.stages())?.stages.find(stage => stage.kind === 'dispatcher')).toMatchObject({ status: 'skipped', reason: 'Есть вложение' })
    const previous = await t.messages()
    t.resolveUpload.mockClear()
    await t.retry(t.source.id)
    await t.retry(previous.at(-1)!.id)
    await t.manager.idle()
    expect(t.resolveUpload.mock.calls[0]).toContain('original')
    expect(t.calls).toHaveLength(2)
    expect(t.calls[1]?.prompt).toContain('Read it by a plan')
    expect(t.calls[1]?.prompt).not.toContain('Проверка s1')
    expect((await t.messages()).map(m => m.text)).toEqual([...previous.map(m => m.text), 'Done'])
  })

  it('does not pay for the planner when the dispatcher sees no plan', async () => {
    const direct = JSON.stringify({ kind: 'forward', reason: 'Нужно исправить файл' })
    const t = await setup('Исправь ошибку при открытии пустого списка', [direct, 'Done'])
    await t.start()
    await t.manager.idle()
    expect(t.calls).toHaveLength(2)
    expect(t.calls[1].prompt).toContain('Previous answer')
    const stages = (await t.stages())!.stages
    expect(stages.some(stage => stage.kind === 'planner')).toBe(false)
    expect((await t.messages()).at(-1)).toMatchObject({ text: 'Done', meta: { costUsd: 0.25 } })
  })

  it('sends a short request the dispatcher cannot answer straight to the main model', async () => {
    const t = await setup('Read it', ['Done'], true, true, true, true)
    await t.start()
    await t.manager.idle()
    expect(t.calls).toHaveLength(1)
    expect((await t.messages()).at(-1)?.text).toBe('Done')
  })

  it('asks the dispatcher about a plan for a long request with a link', async () => {
    const text = 'Смотри https://example.org ' + 'подробность '.repeat(200)
    const t = await setup(text, [forward, planned('Работа')])
    await t.start()
    await t.manager.idle()
    expect(t.calls).toHaveLength(2)
    expect((await t.messages()).at(-1)?.meta?.plan).toEqual(plan('Работа'))
  })

  it.each(['error', 'invalid', '{"kind":"plan","plan":{}}', planned('Read')])('falls through on %s', async output => {
    const t = await setup('Составь план и прочитай', ['invalid', output, 'Done'], true, true, false)
    await t.start()
    await t.manager.idle()
    expect(t.calls).toHaveLength(3)
    const last = (await t.messages()).at(-1)!
    expect(last).toMatchObject({ text: 'Done', meta: { costUsd: output === 'error' ? 0.25 : 0.375 } })
    expect(last.meta?.plan).toEqual(output === planned('Read') ? plan('Read') : undefined)
  })

  it.each([[false, true], [true, false]])('preserves ordinary turns with flag %s and roles %s', async (enabled, roles) => {
    const t = await setup('Hello', ['Done'], enabled, roles)
    await t.start()
    await t.manager.idle()
    expect(t.calls).toHaveLength(1)
    expect((await t.messages()).at(-1)?.text).toBe('Done')
  })

  it('cancels the active role and rejects concurrent resubmission', async () => {
    const t = await setup('Hello', [forward])
    const pending = t.start()
    await vi.waitFor(() => expect(t.calls).toHaveLength(2))
    const another = await h.db.chat.addMessage(h.U, t.conversationId, 'ai', 'Earlier', '09:02')
    await t.retry(another.id)
    expect(await h.db.chat.listQueuedTurns(h.U, t.conversationId)).toHaveLength(0)
    await t.manager.cancel(t.conversationId)
    await pending
    await t.manager.idle()
    expect(t.cancel).toHaveBeenCalledOnce()
    expect(t.calls).toHaveLength(2)
    expect((await t.stages())?.stages.at(-1)?.status).toBe('cancelled')
  })
})

it('stops timed-out roles and returns control to the main model', async () => {
  const budget = new TurnBudget()
  const cancel = vi.fn()
  const stages = new TurnStages('c', 't', async () => {}, () => {})
  const target = { provider: 'claude' as const, model: 'haiku', client: { send: () => ({ cancel }) } }
  const route = await routeRoles({ userId: 'u', budget, stages, dispatcher: target, planner: target,
    text: 'Составь план', history: 'History', builtin: () => 'System', timeoutMs: 1 })
  expect(cancel).toHaveBeenCalledTimes(2)
  expect(route.answer).toBeUndefined()
})

it('uses only structural signals to skip dispatch', () => {
  const req = { userId: 'u', conversationId: 'c', segments: [] }
  expect(skipDispatcher(req, 'я'.repeat(400), false)).toBeUndefined()
  expect(skipDispatcher(req, 'я'.repeat(401), false)).toBeTruthy()
  expect(skipDispatcher(req, 'https://example.org', false)).toBeTruthy()
  expect(skipDispatcher(req, 'Привет', true)).toBeTruthy()
  expect(skipDispatcher(req, dispatcherAnswers[7][1], false)).toBeUndefined()
})

it('gives the planner the latest part of a long conversation', () => {
  expect(plannerContext('Короткая беседа', 'Просьба')).toBe('Короткая беседа')
  const history = Array.from({ length: 4_000 }, (_, i) => 'Сообщение ' + i).join('\n')
  const context = plannerContext(history, 'Просьба')
  expect(context.length).toBeLessThan(PLANNER_HISTORY_LIMIT + 200)
  expect(context).toMatch(/^\[начало беседы опущено[^\n]+\]\nСообщение \d+\n/)
  expect(context.endsWith('Сообщение 3999')).toBe(true)
})

it('takes the open page as the address of a check that names none', () => {
  const req = { userId: 'u', conversationId: 'c', segments: [] }
  const page = 'http://localhost:1234/shop'
  expect(cleanCandidate(req, 'Проверь, что поиск находит книгу')).toBe(false)
  expect(cleanCandidate(req, 'Проверь, что поиск находит книгу', page)).toBe(true)
  expect(cleanPlan('Проверь поиск', page).stages[0].task).toBe('Проверь поиск\n\nОткрытая страница: ' + page)
  expect(cleanPlan('Проверь http://localhost:9/', page).stages[0].task).toBe('Проверь http://localhost:9/')
})

it('does not take the quoted name of a section for a request to plan', () => {
  const long = ' Подробности: ' + 'слово '.repeat(300)
  const request = { attachments: ['x'] } as never
  expect(goesPastDispatcher(request, 'В разделе «Этапы» покажи цену.' + long)).toBe(false)
  expect(goesPastDispatcher(request, 'Разбей на этапы.' + long)).toBe(true)
})
