import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAB_PARALLEL, type LabExperimentSpec, type SharedMode, type TurnStage } from '@voicechat/shared'
import { createTurnManager, CURRENT_MESSAGE_TAIL } from '../turns.js'
import { VoiceChatDb } from '../db/database.js'
import { buildStageSnapshot } from '../turnStageSnapshots.js'
import { checkLabSpec } from '../routes/lab.js'
import { estimateLab } from './estimate.js'
import { createLab, type Lab } from './runner.js'
import { behavioralOutcome, toolEvidence } from './behavioral.js'

describe('instruction laboratory runner', () => {
  it('requires a successful result from the matching call even if the answer mentions Read', () => {
    const call = { kind: 'tool_use', tool: 'mcp__remote__read', toolUseId: 'r', summary: 'read' }
    const result = { kind: 'tool_result', toolUseId: 'r', summary: '', detail: 'Read sample 742' }
    function passes(activity: Parameters<typeof toolEvidence>[0], contains?: string) {
      const { calls, parameters, outputs } = toolEvidence(activity)
      return behavioralOutcome({ kind: 'tool_result', tool: 'read', contains },
        'I cannot Read demo.txt', calls, parameters, undefined, outputs).passed
    }
    expect(passes([])).toBe(false)
    expect(passes([call])).toBe(false)
    expect(passes([call, { ...result, toolUseId: 'other' }])).toBe(false)
    expect(passes([call, { ...result, isError: true }], result.detail)).toBe(false)
    expect(passes([call, result], 'missing')).toBe(false)
    expect(passes([call, result], result.detail)).toBe(true)
    expect(passes([call, result])).toBe(true)
  })

  let db: VoiceChatDb
  let lab: Lab
  let running = 0
  let peak: Record<string, number>
  let reply: (model: string, prompt: string) => { text: string; tools: string[]; hang?: boolean; resolvedModel?: string; verdict?: TurnStage['claimCheck'] }

  beforeEach(async () => {
    let id = 0
    db = new VoiceChatDb(':memory:', { newId: () => `id-${++id}` })
    await db.identity.createUser('ann', '', 'developer')
    peak = {}
    reply = (model) => ({ text: `ответ ${model}: готово`, tools: [] })
    const live: Record<string, number> = {}
    lab = createLab({ db, pollMs: 5, turns: {
      async start(req) {
        const conversation = (await db.chat.getConversation(req.userId, req.conversationId))!
        const model = conversation.llmModel!
        const prompt = req.segments.map(segment => segment.text).join('\n')
        expect(await db.chat.hasMessage(req.userId, req.conversationId, req.messageId!)).toBe(true)
        const answer = reply(model, prompt)
        req.onClaimCheck?.(answer.verdict ?? 'none')
        if (answer.hang) return
        running++
        live[model] = (live[model] ?? 0) + 1
        peak[model] = Math.max(peak[model] ?? 0, live[model])
        peak.all = Math.max(peak.all ?? 0, running)
        setTimeout(() => {
          running--
          live[model]!--
          void db.chat.addMessage(req.userId, req.conversationId, 'ai', answer.text, '00:00', conversation.llmProvider ?? undefined, {
            durationMs: 1200, costUsd: 0.01, inputTokens: 10, outputTokens: 5, model,
            ...(answer.resolvedModel ? { resolvedModel: answer.resolvedModel } : {}),
            activity: answer.tools.map(tool => ({ kind: 'tool_use' as const, tool, summary: tool, raw: '' }))
          })
        }, 20)
      },
      async cancel() {}
    } })
  })
  afterEach(() => db.close())

  const spec = (patch: Partial<LabExperimentSpec> = {}): LabExperimentSpec => ({
    name: 'Проба', projectId: null,
    tasks: [{ id: 't1', title: 'Задание', prompt: 'Сделай', checks: [{ kind: 'contains', values: ['готово'] }] }],
    variants: [{ id: 'sonnet', provider: 'claude', model: 'sonnet', assistantMode: 'chat' }], ...patch
  })

  const roleVariant = () => ({ ...spec().variants[0]!, id: 'roles', processing: 'roles' as const })

  function roleTrial(hang = false, rolesWrite = false) {
    const cancel = vi.fn()
    const worker = vi.fn()
    const prompts: string[] = []
    const turns = createTurnManager({ db, rolesMode: true, rolesExecute: true, rolesWrite, rolesRequireApproval: true,
      onTurnError: (_, id, message) => trial.turnFailed(id, message),
      claude: { send(request, handlers) {
        const system = request.systemPrompt ?? ''
        let text = 'готово'
        let costUsd = 0.01
        if (system.includes('Ты диспетчер')) {
          text = JSON.stringify({ kind: 'forward', reason: 'План', plan: true })
          costUsd = 0.125
        } else if (system.includes('Ты планировщик')) {
          text = JSON.stringify({ kind: 'plan', plan: { version: 1, goal: 'Сравнить',
            stages: ['s1', 's2'].map(id => ({ id, title: id, task: 'Проверить', needs: [], constraints: [],
              access: rolesWrite ? 'write' : 'read', ...(id === 's1' ? { material: 'request' } : {}), result: { type: 'text', requirements: ['Отчёт'] } })) } })
          costUsd = 0.25
        } else if (system.includes('Ты исполнитель')) {
          worker(request.model)
          prompts.push(request.prompt)
          if (hang) return { cancel }
          text = 'Данные'
          costUsd = 0.125
        } else if (system.includes('Ты проверяющий')) {
          text = JSON.stringify({ answer: 'Итог готово', complete: false, missing: ['Нет даты'] })
          costUsd = 0.25
        }
        queueMicrotask(() => { void handlers.onDone(text, { costUsd }) })
        return { cancel }
      } }
    })
    const trial = createLab({ db, pollMs: 5, turns })
    return { trial, turns, worker, cancel, prompts }
  }

  it('checks the final partial answer and charges each processing mode separately', async () => {
    const { trial, turns, worker, prompts } = roleTrial()
    const input = spec({ variants: [{ ...spec().variants[0]!, processing: 'normal' }, roleVariant()] })
    expect(await checkLabSpec(db, 'ann', input)).toMatchObject({ status: 422, error: { error: 'roles_unavailable' } })
    const checked = await checkLabSpec(db, 'ann', input, 'validate', trial.rolesEnabled)
    if ('error' in checked) throw Error(JSON.stringify(checked.error))
    const experiment = await trial.start('ann', checked.spec)
    await trial.idle()
    await turns.idle()
    // The plan runs without approval here, so its stages must still get the task text.
    expect(prompts.filter(prompt => prompt.startsWith('Материал:') && prompt.includes('Сделай'))).toHaveLength(1)
    const runs = await db.chat.listLabRuns(experiment.id)
    expect(runs).toHaveLength(2)
    expect(runs.find(r => r.variantId === 'sonnet')).toMatchObject({ status: 'passed', result: { costUsd: 0.01 } })
    expect(runs.find(r => r.variantId === 'roles')).toMatchObject({ status: 'passed', result: {
      answer: expect.stringContaining('Итог готово'), costUsd: 0.875,
      roles: { answeredBy: 'checker', stages: 2, runs: 5, planStatus: 'partial', stageCostUsd: 0.25, planCostUsd: 0.25 }
    } })
    const selected = checked.spec.variants[1]!
    expect(worker.mock.calls).toEqual([[selected.model], [selected.model]])
    const history = await db.chat.recentLabCosts('ann')
    expect(estimateLab(spec({ variants: [checked.spec.variants[0]!] }), history).costUsd).toBe(0.01)
    expect(estimateLab(spec({ variants: [selected] }), history).costUsd).toBe(0.875)
  })

  it('forwards unavailable write plans without running workers or retrying the experiment', async () => {
    const { trial, turns, worker } = roleTrial(false, true)
    const exp = await trial.start('ann', spec({ variants: [roleVariant()] }))
    await trial.idle()
    await turns.idle()
    expect(worker).not.toHaveBeenCalled()
    expect(await db.chat.listLabRuns(exp.id)).toMatchObject([{ status: 'passed',
      result: { answer: expect.stringContaining('готово'), costUsd: 0.385 } }])
  })

  it('stops active plan workers when the experiment is cancelled', async () => {
    const { trial, turns, worker, cancel } = roleTrial(true)
    const exp = await trial.start('ann', spec({ variants: [roleVariant()] }))
    try {
      await vi.waitFor(() => expect(worker).toHaveBeenCalled())
    } finally {
      await trial.cancel('ann', exp.id)
      await trial.idle()
      await turns.idle()
    }
    expect(cancel).toHaveBeenCalled()
    expect(await db.chat.listLabRuns(exp.id)).toMatchObject([{ status: 'cancelled', result: { roles: { planStatus: 'cancelled' } } }])
  })

  it('holds the lane until the plan stops at the task deadline', async () => {
    const { trial, turns, worker, cancel } = roleTrial(true)
    const exp = await trial.start('ann', spec({ variants: [roleVariant()],
      tasks: [{ ...spec().tasks[0]!, timeoutSeconds: 1 }] }))
    await trial.idle()
    await turns.idle()
    expect(worker).toHaveBeenCalled()
    expect(cancel).toHaveBeenCalled()
    expect(await db.chat.listLabRuns(exp.id)).toMatchObject([{ status: 'error', result: {
      error: 'Истекло время ожидания модели', roles: { planStatus: 'cancelled' }
    } }])
  })

  it('closes abandoned Lab runs on recovery and preserves completed results', async () => {
    const exp = await db.chat.createLabExperiment('ann', spec(), [1, 2, 3].map(attempt =>
      ({ taskId: 't1', variantId: 'sonnet', attempt })))
    const runs = await db.chat.listLabRuns(exp.id)
    const done = runs[0]!.id
    await db.chat.updateLabRun(done, { status: 'passed', finishedAt: Date.now(), result: { answer: 'kept' } })
    await db.chat.updateLabRun(runs[1]!.id, { status: 'running', startedAt: Date.now() })
    await lab.recover()
    await lab.recover()
    expect(await db.chat.getLabExperiment('ann', exp.id)).toMatchObject({ status: 'cancelled' })
    const recovered = await db.chat.listLabRuns(exp.id)
    expect(recovered.find(run => run.id === done)).toMatchObject({ status: 'passed', result: { answer: 'kept' } })
    expect(recovered.filter(run => run.status === 'error')).toHaveLength(2)
    expect(peak).toEqual({})
  })

  it('fails unsupported claims and stores the verdict before asynchronous stage writes finish', async () => {
    const turns = createTurnManager({ db, claude: {
      send(_req, handlers) {
        void handlers.onDone('Добавил cart.ts')
        return { cancel() {} }
      }
    } })
    const runner = createLab({ db, turns, pollMs: 5 })
    const experiment = await runner.start('ann', spec({
      tasks: [{ id: 'claim', title: 'Claim', prompt: 'Add cart.ts', timeoutSeconds: 2, checks: [{ kind: 'claims' }] }],
      variants: [{ id: 'sonnet', provider: 'claude', model: 'sonnet', assistantMode: 'workspace' }]
    }))
    await runner.idle()
    expect(await db.chat.listLabRuns(experiment.id)).toMatchObject([{
      status: 'failed', result: { claimCheck: 'unconfirmed', checks: [{ kind: 'claims', passed: false, detail: 'unconfirmed' }] }
    }])
  })

  it('sends two prior exchanges through a cold turn and checks only the third answer', async () => {
    let prompt = ''
    const current = 'Назови третью букву'
    const turns = createTurnManager({ db, claude: {
      send(req, handlers) {
        prompt = req.prompt
        void handlers.onDone(prompt.endsWith(`${CURRENT_MESSAGE_TAIL}\n${current}`) ? 'Буква В' : 'Буква Б')
        return { cancel() {} }
      }
    } })
    const runner = createLab({ db, turns, pollMs: 5 })
    const experiment = await runner.start('ann', spec({
      tasks: [{ id: 'letters', title: 'Буквы', prompt: current, timeoutSeconds: 2, history: [
        { role: 'user', text: 'Назови первую букву' }, { role: 'ai', text: 'Буква А' },
        { role: 'user', text: 'Назови вторую букву' }, { role: 'ai', text: 'Буква Б' }
      ], checks: [{ kind: 'contains', values: ['Буква В'] }] }],
      variants: [{ id: 'sonnet', provider: 'claude', model: 'sonnet', assistantMode: 'workspace' }]
    }))
    await runner.idle()
    expect(prompt).toMatch(/Назови первую букву.*Буква А.*Назови вторую букву.*Буква Б.*Назови третью букву/s)
    expect(await db.chat.listLabRuns(experiment.id)).toMatchObject([{ status: 'passed', result: { answer: 'Буква В' } }])
  })

  it.each([2, 30])('sends identical histories of %i messages and checks the final request in both snapshots', async size => {
    const snapshots = vi.spyOn(db.chat, 'recordStageSnapshot')
    const current = 'What is the final marker?'
    const history = Array.from({ length: size }, (_, i) => ({
      role: i % 2 ? 'ai' as const : 'user' as const,
      text: i === size - 1 ? 'Добавил cart.ts' : 'prior-' + i + '-end'
    }))
    const turns = createTurnManager({ db, claude: {
      send(req, handlers) {
        void handlers.onDone(req.prompt.endsWith(`${CURRENT_MESSAGE_TAIL}\n${current}`) ? 'final-marker' : 'wrong turn')
        return { cancel() {} }
      }
    } })
    const runner = createLab({ db, turns, pollMs: 5 })
    const experiment = await runner.start('ann', spec({
      tasks: [{ id: 'dialog', title: 'Dialog', prompt: current, history, truncated: size === 30,
        checks: [{ kind: 'contains', values: ['final-marker'] }, { kind: 'claims' }] }],
      variants: ['a', 'b'].map(id => ({ id, provider: 'claude' as const, model: 'sonnet', assistantMode: 'workspace' as const }))
    }))
    await runner.idle()
    const runs = await db.chat.listLabRuns(experiment.id)
    expect(runs).toHaveLength(2)
    expect(new Set(runs.map(run => run.conversationId)).size).toBe(2)
    for (const run of runs) {
      expect(run).toMatchObject({ status: 'passed', result: { answer: 'final-marker', claimCheck: 'none',
        historyMessages: size, historyTruncated: size === 30 } })
      const rows = await db.chat.listMessages('ann', run.conversationId!)
      expect(rows.slice(0, -1).map(({ role, text }) => ({ role: role === 'ai' ? 'ai' : 'user', text })))
        .toEqual([...history, { role: 'user', text: current }])
      await vi.waitFor(() => {
        const snapshot = snapshots.mock.calls.map(([value]) => value)
          .find(value => value.conversationId === run.conversationId && value.kind === 'model')
        const prompt = snapshot?.kind === 'model' ? snapshot.prompt.value : ''
        expect(prompt).toContain(current)
        expect(prompt).toContain([...history, { role: 'user', text: current }]
          .map(m => (m.role === 'ai' ? 'Ассистент: ' : 'Пользователь: ') + m.text).join('\n\n'))
      })
    }
  })

  it('counts only retained history and never uses prior tool reports as evidence', async () => {
    vi.stubEnv('VC_COLD_START_PROMPT_CHARS', '120')
    try {
      const turns = createTurnManager({ db, claude: {
        send(req, handlers) {
          void handlers.onDone(req.prompt.includes('tool_use: write cart.ts') && !req.prompt.includes('discard-me')
            ? 'Добавил cart.ts' : 'wrong context')
          return { cancel() {} }
        }
      } })
      const runner = createLab({ db, turns, pollMs: 5 })
      const experiment = await runner.start('ann', spec({
        tasks: [{ id: 'report', title: 'Report', prompt: 'Add cart.ts', checks: [{ kind: 'claims' }],
          history: [{ role: 'user', text: 'discard-me'.repeat(30) }, { role: 'ai', text: 'tool_use: write cart.ts' }] }],
        variants: [{ id: 'a', provider: 'claude', model: 'sonnet', assistantMode: 'workspace' }]
      }))
      await runner.idle()
      expect(await db.chat.listLabRuns(experiment.id)).toMatchObject([{ status: 'failed',
        result: { historyMessages: 1, historyTruncated: true, claimCheck: 'unconfirmed', toolCalls: [] } }])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('keeps the original single-message chat prompt', async () => {
    let sent = ''
    const turns = createTurnManager({ db, claude: {
      send(req, handlers) {
        sent = req.prompt
        void handlers.onDone('готово')
        return { cancel() {} }
      }
    } })
    const runner = createLab({ db, turns, pollMs: 5 })
    const experiment = await runner.start('ann', spec({}))
    await runner.idle()
    expect(sent).toBe('Сделай')
    expect(await db.chat.listLabRuns(experiment.id)).toMatchObject([{ status: 'passed',
      result: { historyMessages: 0, historyTruncated: false } }])
  })

  async function replaySource() {
    const { id } = await db.chat.createConversation('ann', 'Source')
    const stage: TurnStage = { conversationId: id, turnId: 'original', stageId: 'model', attempt: 1, ordinal: 1,
      kind: 'model', startedAt: Date.now(), durationMs: 1, provider: 'claude', model: 'sonnet', status: 'completed',
      errorReason: null, inputTokens: 1, outputTokens: 1, inputBytes: 1, outputBytes: 1, toolName: null }
    await db.chat.recordTurnStage(stage, stage.startedAt)
    await db.chat.recordStageSnapshot(buildStageSnapshot(stage, { input: 'a', output: 'b' })!, 100000)
    return { conversationId: id, turnId: stage.turnId, stageId: stage.stageId, attempt: 1 }
  }

  it('cancels a stalled model replay before the general deadline', async () => {
    const source = await replaySource()
    let clock = 0
    const cancel = vi.fn(async () => {})
    const slow = createLab({ db, pollMs: 1, now: () => clock, turns: {
      async start() { clock += 61_000 }, cancel
    } })
    const experiment = await slow.start('ann', spec({ rehearsal: true }), undefined, source)
    await slow.idle()
    expect(cancel).toHaveBeenCalledOnce()
    expect(await db.chat.listLabRuns(experiment.id)).toMatchObject([{ status: 'error',
      result: { error: 'Истекло время ожидания этапа model', durationMs: 61_000 } }])
  })

  it('refuses a deployment fallback and accounts for a silent runner substitution', async () => {
    for (const allowed of [false, true]) {
      const sent: string[] = []
      const turns = createTurnManager({ db, chatModelApi: true, chatTextOnly: true,
        chatModels: [{ provider: 'claude', model: allowed ? 'haiku' : 'sonnet' }],
        onTurnError: (_, id, message) => trial.turnFailed(id, message),
        claude: { send(request, handlers) {
          sent.push(request.model)
          queueMicrotask(() => { void handlers.onDone('готово', { resolvedModel: 'claude-sonnet-4-5', costUsd: 0.02 }) })
          return { cancel() {} }
        } }
      })
      const trial = createLab({ db, pollMs: 5, turns })
      const experiment = await trial.start('ann', spec({ variants: [
        { id: 'cheap', model: 'haiku', provider: 'claude', assistantMode: 'chat' }
      ] }))
      await trial.idle()
      await turns.idle()
      expect(sent).toEqual(allowed ? ['haiku'] : [])
      const [run] = await db.chat.listLabRuns(experiment.id)
      expect(run).toMatchObject({ status: 'error', result: { error: expect.stringContaining('haiku') } })
      if (allowed) {
        expect(run!.result).toMatchObject({ model: 'claude-sonnet-4-5', costUsd: 0.02 })
        const history = await db.chat.turnStages('ann', run!.conversationId!)
        expect(history?.stages).toContainEqual(expect.objectContaining({ kind: 'model', model: 'claude-sonnet-4-5' }))
      }
    }
  })

  it('persists failed replay checks even when the task has no checks', async () => {
    const source = await replaySource()
    for (const verdict of ['unconfirmed', 'failed'] as const) {
      reply = () => ({ text: 'Added cart.ts', tools: [], verdict })
      const experiment = await lab.start('ann', spec({ rehearsal: true,
        tasks: [{ id: 't1', title: 'Replay', prompt: 'Run', checks: [] }] }), undefined, source)
      await lab.idle()
      expect(await db.chat.listLabRuns(experiment.id)).toMatchObject([{ status: 'failed',
        result: { claimCheck: verdict, checks: [{ kind: 'claims', passed: false, detail: expect.stringMatching(/action/i) }] } }])
    }
  })

  it('shares the same model lanes across ordinary experiments and stage replays', async () => {
    const source = await replaySource()
    await lab.start('ann', spec())
    const experiments = await Promise.all(Array.from({ length: LAB_PARALLEL.claude + 1 },
      () => lab.start('ann', spec({ rehearsal: true }), undefined, source)))
    await lab.idle()
    expect(peak.all).toBeLessThanOrEqual(LAB_PARALLEL.claude)
    for (const experiment of experiments) {
      expect(await db.chat.listLabRuns(experiment.id)).toMatchObject([{ source, status: 'passed' }])
    }
  })

  it('runs every task on every variant and records checks, cost and tool calls', async () => {
    reply = (model) => model === 'gpt' ? { text: 'не вышло', tools: ['mcp__kb__operator_machines'] } : { text: 'Готово', tools: ['remote:bash', 'mcp__kb__operator_machines'] }
    const experiment = await lab.start('ann', spec({
      tasks: [{ id: 't1', title: 'Задание', prompt: 'Сделай', checks: [{ kind: 'contains', values: ['готово'] }, { kind: 'tools_ordered', values: ['bash', 'operator_machines'] }] }],
      variants: [{ id: 'sonnet', provider: 'claude', model: 'sonnet', assistantMode: 'chat', extraInstructions: 'Сначала проверь' },
        { id: 'gpt', provider: 'codex', model: 'gpt', assistantMode: 'chat' }]
    }))
    await lab.idle()
    const runs = await db.chat.listLabRuns(experiment.id)
    expect(runs.map(run => [run.variantId, run.status])).toEqual([['gpt', 'failed'], ['sonnet', 'passed']])
    const passed = runs.find(run => run.variantId === 'sonnet')!
    expect(passed.result).toMatchObject({ durationMs: 1200, costUsd: 0.01, model: 'sonnet', answer: 'Готово' })
    expect(passed.result.toolCalls?.map(call => call.tool)).toEqual(['remote:bash', 'mcp__kb__operator_machines'])
    expect((await db.chat.listMessages('ann', passed.conversationId!))[0]!.text).toBe('Сначала проверь\n\nСделай')
    expect((await db.chat.getLabExperiment('ann', experiment.id))!.status).toBe('finished')
  })

  it('runs a variant under a shared mode and refuses a mode the user may not use', async () => {
    const mode = (id: string, createdBy: string): SharedMode => ({ id, name: 'Мод', description: '', assistantMode: 'workspace',
      disabled: ['instruction-questions'], model: '', instructions: 'Отвечай кратко', options: {} as SharedMode['options'], grants: [], version: 1,
      createdBy, createdAt: 1, updatedAt: 1 })
    await db.identity.createUser('bob', '', 'developer')
    await db.settings.saveSharedMode(mode('mine', 'ann'), null)
    await db.settings.saveSharedMode(mode('foreign', 'bob'), null)
    const experiment = await lab.start('ann', spec({ variants: [
      { id: 'own', provider: 'claude', model: 'sonnet', assistantMode: 'workspace', sharedModeId: 'mine', disabledContext: ['instruction-git'] },
      { id: 'other', provider: 'claude', model: 'sonnet', assistantMode: 'workspace', sharedModeId: 'foreign' }] }))
    await lab.idle()
    const runs = await db.chat.listLabRuns(experiment.id)
    const own = runs.find(run => run.variantId === 'own')!
    expect(own.status).toBe('passed')
    const conversation = (await db.chat.getConversation('ann', own.conversationId!))!
    // The turn reads the mode instructions through the conversation's shared mode.
    expect(conversation).toMatchObject({ assistantMode: 'workspace', sharedModeId: 'mine' })
    expect([...(conversation.disabledContext ?? [])].sort()).toEqual(['instruction-git', 'instruction-questions'])
    expect(runs.find(run => run.variantId === 'other')).toMatchObject({ status: 'error', result: { error: 'Общий мод недоступен: foreign' } })
  })

  it('limits parallel runs per model family: three for Claude and Codex, one for Gemma', async () => {
    const tasks = Array.from({ length: 5 }, (_, index) => ({ id: 't' + index, title: 'T' + index, prompt: 'p', checks: [] }))
    const live: Record<string, number> = {}
    const held: Array<() => void> = []
    let released = false
    const parallel = createLab({ db, pollMs: 5, turns: {
      async start(req) {
        const conversation = (await db.chat.getConversation(req.userId, req.conversationId))!
        const model = conversation.llmModel!
        running++
        live[model] = (live[model] ?? 0) + 1
        peak[model] = Math.max(peak[model] ?? 0, live[model])
        peak.all = Math.max(peak.all ?? 0, running)
        const respond = () => {
          setTimeout(() => {
            running--
            live[model]!--
            void db.chat.addMessage(req.userId, req.conversationId, 'ai', 'готово', '00:00', conversation.llmProvider ?? undefined, { model, durationMs: 1200 })
          }, 20)
        }
        if (released) respond()
        else {
          held.push(respond)
          if (held.length === 7) {
            released = true
            held.splice(0).forEach(respond => respond())
          }
        }
      },
      async cancel() {}
    } })
    const experiment = await parallel.start('ann', spec({ tasks, variants: [
      { id: 'c', provider: 'claude', model: 'sonnet', assistantMode: 'chat' },
      { id: 'x', provider: 'codex', model: 'gpt', assistantMode: 'chat' },
      { id: 'g', provider: 'codex', model: 'gemma-4-31b', assistantMode: 'chat' }
    ] }))
    let timeout: ReturnType<typeof setTimeout> | undefined
    let completed = false
    try {
      await Promise.race([
        parallel.idle(),
        new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error(`Seven concurrent runs did not complete in time: released=${released}, held=${held.length}, peak=${JSON.stringify(peak)}`)), 20_000) })
      ])
      completed = true
    } finally {
      clearTimeout(timeout)
      if (!completed) {
        await parallel.cancel('ann', experiment.id)
        held.splice(0).forEach(respond => respond())
        await parallel.idle()
      }
    }
    expect(peak).toMatchObject({ sonnet: 3, gpt: 3, 'gemma-4-31b': 1, all: 7 })
  })

  it('stops a run at its deadline and cancels an experiment', async () => {
    reply = () => ({ text: '', tools: [], hang: true })
    let clock = 1_000
    const slow = createLab({ db, pollMs: 5, now: () => (clock += 20_000), turns: { async start() {}, async cancel() {} } })
    const timed = await slow.start('ann', spec({ tasks: [{ id: 't1', title: 'T', prompt: 'p', checks: [], timeoutSeconds: 30 }] }))
    await slow.idle()
    expect((await db.chat.listLabRuns(timed.id))[0]).toMatchObject({ status: 'error', result: { error: 'Истекло время ожидания модели' } })

    const experiment = await lab.start('ann', spec({ tasks: [1, 2, 3, 4, 5].map(n => ({ id: 't' + n, title: 'T', prompt: 'p', checks: [] })) }))
    expect(await lab.cancel('ann', experiment.id)).toBe(true)
    await lab.idle()
    expect((await db.chat.listLabRuns(experiment.id)).every(run => run.status === 'cancelled')).toBe(true)
    expect((await db.chat.getLabExperiment('ann', experiment.id))!.status).toBe('cancelled')
    expect(await lab.cancel('eve', experiment.id)).toBe(false)
  })

  it('reports a runner error at once instead of waiting for the deadline', async () => {
    const failing: Lab = createLab({ db, pollMs: 5, turns: {
      async start(req) { failing.turnFailed(req.conversationId, 'Нет доступа к модели') },
      async cancel() {}
    } })
    const experiment = await failing.start('ann', spec())
    await failing.idle()
    const [run] = await db.chat.listLabRuns(experiment.id)
    expect(run).toMatchObject({ status: 'error', result: { error: 'Модель не запустилась: Нет доступа к модели' } })
    // Errors of conversations the laboratory does not run are ignored.
    failing.turnFailed('other', 'x')
  })


  it('charges the runs to the sign-in session of the user who started the experiment', async () => {
    const seen: unknown[] = []
    const accounted = createLab({ db, pollMs: 5, turns: {
      async start(req) { seen.push(req.billingSession); accounted.turnFailed(req.conversationId, 'stop') },
      async cancel() {}
    } })
    const session = { sid: 's1', userId: 'u1', tenantId: 't1' }
    await accounted.start('ann', spec(), session)
    await accounted.idle()
    expect(seen).toEqual([session, session])
  })


  it('does not count a reply given by another model than the variant asked for', async () => {
    reply = () => ({ text: '⚠️ Модель «gpt-mini» недоступна; выбрана «gpt-big».\n\nготово', tools: [] })
    const experiment = await lab.start('ann', spec({ variants: [{ id: 'mini', provider: 'codex', model: 'gpt-mini', assistantMode: 'chat' }] }))
    await lab.idle()
    const [run] = await db.chat.listLabRuns(experiment.id)
    expect(run).toMatchObject({ status: 'error', result: { model: 'gpt-big', costUsd: 0.01, error: 'Модель gpt-mini здесь недоступна; ответила gpt-big' } })
  })


  it('accepts a 1M-context model that the CLI reports without its suffix', async () => {
    reply = () => ({ text: 'готово', tools: [], resolvedModel: 'claude-opus-5-6' })
    const experiment = await lab.start('ann', spec({ variants: ['claude-opus-5-6[1m]', 'claude-opus-5-5[1m]'].map((model, i) =>
      ({ id: 'opus' + i, provider: 'claude' as const, model, assistantMode: 'chat' as const })) }))
    await lab.idle()
    const runs = await db.chat.listLabRuns(experiment.id)
    expect(Object.fromEntries(runs.map(run => [run.variantId, run.status]))).toEqual({ opus0: 'passed', opus1: 'error' })
  })

  it('runs local models one at a time unless the experiment raises their limit', async () => {
    const variants = ['a', 'b', 'c'].map(id => ({ id, provider: 'claude' as const, model: 'qwen-4-35b-a3b-direct', assistantMode: 'chat' as const }))
    await lab.start('ann', spec({ variants }))
    await lab.idle()
    expect(peak['qwen-4-35b-a3b-direct']).toBe(1)
    peak = {}
    await lab.start('ann', spec({ variants, localParallel: 3 }))
    await lab.idle()
    expect(peak['qwen-4-35b-a3b-direct']).toBe(3)
  })

})
