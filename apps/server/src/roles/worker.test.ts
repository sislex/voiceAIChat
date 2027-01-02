import { expect, it, vi } from 'vitest'
import { parseModeCapabilities, ROLE_LIMITS, type LlmClient, type LlmRequest, type LlmStreamHandlers,
  type PlanStage, type TurnStage } from '@voicechat/shared'
import { TurnBudget } from '../turnRecovery.js'
import { TurnStages } from '../turnStages.js'
import { roleRunLimit } from './route.js'
import { requestMaterial, runWorker, searchBase, stagePrompt, workerRequest } from './worker.js'

const stage: PlanStage = {
  id: 's1', title: 'Проверка', task: 'Проверь данные отчёта', access: 'read', needs: [],
  constraints: ['Не публикуй'], result: { type: 'text', requirements: ['Укажи даты'] }
}
const url = 'https://example.org/tools?token=abc&ro=0&ro=0'
const base = {
  model: 'sonnet', userId: 'u', prompt: 'SECRET request and history', systemPrompt: 'SECRET rules',
  sessionId: 'SECRET id', attachments: [{ serverPath: 'SECRET', runnerName: 'a', dataBase64: '' }],
  remote: { agentName: 'test', mcpUrl: url, ciMcpUrl: 'SECRET' }, makeMcpUrl: url, kbMcpUrl: url,
  previewMcpUrl: url, imageStudioMcpUrl: url, webMcpUrl: url,
  consoleMcpUrl: 'SECRET', historyMcpUrl: 'SECRET', kanbanMcpUrl: 'SECRET'
}

const workspace = { agentId: 'copy-agent', cwd: '/copy dir' }
const writer = { ...stage, access: 'write' as const }

it.each(['Посмотри видео', 'Проверь отчёт'])('limits media credentials to the requesting stage %s', async task => {
  const { options, requests } = setup('Done')
  const media = { url: 'https://example.org/media', paths: ['storage:conversation:one/clip.mp4'] }
  await runWorker({ ...options, stage: { ...stage, task }, media })
  const requested = task.includes('видео')
  expect(requests[0].historyMcpUrl).toBe(requested ? media.url : undefined)
  expect(requests[0].systemPrompt?.includes(media.paths[0])).toBe(requested)
})

it('preserves the serialized read request without a copy', () => {
  const ro = 'https://example.org/tools?token=abc&ro=1'
  expect(JSON.stringify(workerRequest(base, 'task', 'system'))).toBe(JSON.stringify({
    userId: 'u', model: 'sonnet', sessionId: null, prompt: 'task', systemPrompt: 'system', systemPromptMode: 'replace',
    permissionMode: 'default', readOnlyRemote: true, executionDisabled: false, toolOnly: true,
    remote: { mcpUrl: ro, agentName: 'test' }, kbMcpUrl: ro, webMcpUrl: ro, makeMcpUrl: ro, imageStudioMcpUrl: ro
  }))
})

it.each(['read', 'write'] as const)('scopes %s to the copy and keeps other services read-only', async access => {
  const { options, requests } = setup('Done')
  const remote = { ...base.remote, mcpUrl: url + '&agent=user&cwd=/user&root=/user&root=/other', projectMachines: ['other'] }
  await runWorker({ ...options, base: { ...base, remote }, stage: { ...stage, access }, workspace })
  const req = requests[0]
  expect(req).toMatchObject({ toolOnly: true, readOnlyRemote: access === 'read', executionDisabled: false,
    systemPrompt: access === 'write' ? 'builtin.roles.writer' : expect.stringMatching(/^builtin\.roles\.worker\n\n.*копия.*сборку, тесты/) })
  const params = new URL(req.remote!.mcpUrl).searchParams
  expect(params.getAll('root')).toEqual([workspace.cwd])
  expect(params.get('cwd')).toBe(workspace.cwd)
  expect(params.get('agent')).toBe(workspace.agentId)
  expect(params.get('plan')).toBe('1')
  expect(params.getAll('ro')).toEqual(access === 'read' ? ['1'] : [])
  expect(req.remote!.projectMachines).toBeUndefined()
  for (const address of [req.kbMcpUrl, req.webMcpUrl, req.makeMcpUrl, req.imageStudioMcpUrl])
    expect(new URL(address!).searchParams.getAll('ro')).toEqual(['1'])
})

it('never upgrades a read-only turn to a writer', () => {
  const remote = { ...base.remote, mcpUrl: url + '&ro=1' }
  expect(() => workerRequest({ ...base, remote }, 'task', 'system', false, 'write', workspace)).toThrow('запрещена')
})

it('fails before sending a writer without a copy', async () => {
  const { options, requests } = setup('Done')
  expect(await runWorker({ ...options, stage: writer })).toMatchObject({ ok: false, error: expect.stringContaining('рабочая копия') })
  expect(requests).toHaveLength(0)
})

it('repairs only the first answer without tools and accepts mixed splits', async () => {
  const first = '{"kind":"result","output":"edited file"'
  const split = { kind: 'split', plan: { version: 1, goal: 'check', stages: [stage, { ...writer, id: 's2' }] } }
  const { options, requests } = setup(first, JSON.stringify(split))
  expect(await runWorker({ ...options, stage: writer, workspace })).toMatchObject({ ok: true, result: { kind: 'split' } })
  expect(requests).toHaveLength(2)
  const repair = requests[1]
  expect(repair.prompt).toContain(first)
  expect(repair.prompt).not.toContain(stage.task)
  expect(repair).toMatchObject({ textOnly: true, executionDisabled: true })
  expect(JSON.stringify(repair)).not.toMatch(/McpUrl|remote|attachments/)
})

function setup(...answers: string[]) {
  const budget = new TurnBudget()
  const rows: TurnStage[] = []
  const stages = new TurnStages('c', 't', async row => { rows.push(row) }, () => {}, Date.now, undefined, undefined, budget)
  const requests: LlmRequest[] = []
  const handlers: LlmStreamHandlers[] = []
  const cancel = vi.fn()
  const client: LlmClient = { send(request, h) {
    requests.push(request)
    handlers.push(h)
    const answer = answers.shift()
    if (answer !== undefined) {
      const usage = { inputTokens: 10, outputTokens: 3, costUsd: 0.01 }
      h.onUsage?.(usage)
      h.onDone(answer, usage)
    }
    return { cancel }
  } }
  const options = { base, client, provider: 'claude' as const, stage, planStageId: stage.id, parentStageId: 'planner',
    inputs: new Map(), depth: 1, stages, budget, builtin: (id: string) => id, wrap: roleRunLimit(true) }
  return { options, requests, handlers, rows, cancel }
}

it('isolates the task, selects only named dependencies and bounds their combined size', async () => {
  const { options, requests } = setup('Готово')
  options.inputs.set('a', { title: 'Даты', output: '1 мая' })
  options.inputs.set('b', { title: 'SECRET sibling', output: 'SECRET' })
  await expect(runWorker({ ...options, stage: { ...stage, needs: ['a'], model: 'other' } }))
    .resolves.toMatchObject({ ok: true, result: { kind: 'result', output: 'Готово' } })
  expect(requests).toHaveLength(1)
  expect(JSON.stringify(requests)).not.toContain('SECRET')
  expect(requests[0]).toMatchObject({ sessionId: null, model: 'sonnet', systemPrompt: 'builtin.roles.worker',
    permissionMode: 'default', executionDisabled: false, toolOnly: true, readOnlyRemote: true })
  for (const part of ['Даты', '1 мая', stage.task, 'Укажи даты', 'Не публикуй']) expect(requests[0]?.prompt).toContain(part)
  options.inputs.set('c', { title: 'C', output: 'x'.repeat(40_000) })
  const prompt = stagePrompt({ ...stage, needs: ['c', 'c'] }, options.inputs)
  expect(prompt.length).toBeLessThan(49_000)
  expect(prompt).toContain('[вход обрезан]')
})

it('keeps image inputs and a full dependency budget alongside the common material prefix', async () => {
  const { options, requests } = setup('Done')
  const images = [{ serverPath: 'storage:photo', runnerName: 'input-0.jpg', dataBase64: 'abcd' }]
  const material = requestMaterial('x'.repeat(200_000), images)
  options.inputs.set('a', { title: 'A', output: 'y'.repeat(47_998) })
  await runWorker({ ...options, stage: { ...stage, material: 'request', needs: ['a'] }, material })
  expect(requests[0].attachments).toEqual(images)
  expect(requests[0].prompt).toContain('y'.repeat(47_998))
  expect(requests[0].prompt).not.toMatch(/обрезан|SECRET/)
})

it('allows only read endpoints and requires a browser grant', () => {
  expect(workerRequest(base, '', '').previewMcpUrl).toBeUndefined()
  const request = workerRequest(base, '', '', true)
  const urls = JSON.stringify(request).match(/https:[^"]+/g)!
  expect(urls).toHaveLength(6)
  expect(request.previewMcpUrl).toBe('https://example.org/tools?token=abc')
  for (const value of urls.filter(url => url !== request.previewMcpUrl))
    expect(new URL(value).searchParams.getAll('ro')).toEqual(['1'])
  expect(JSON.stringify(request)).not.toContain('SECRET')
})

it('keeps concurrent calls with the same tool id in their own branches', async () => {
  const { options, handlers, rows } = setup()
  const runs = ['a', 'b'].map(planStageId => runWorker({ ...options, planStageId }))
  await Promise.resolve()
  const event = { toolUseId: 'same', summary: '', raw: '{}' }
  handlers.forEach((h, i) => h.onActivity?.({ ...event, kind: 'tool_use', tool: String(i) }))
  for (const i of [1, 0]) {
    handlers[i]!.onActivity?.({ ...event, kind: 'tool_result', detail: 'x'.repeat(i + 1) })
    handlers[i]!.onDone('done')
  }
  await Promise.all(runs)
  expect(rows.filter(r => r.kind === 'tool')).toMatchObject([
    { parentStageId: 'worker-b', toolName: '1', outputBytes: 2 },
    { parentStageId: 'worker-a', toolName: '0', outputBytes: 1 }
  ])
  expect(rows.find(r => r.stageId === 'worker-a')).toMatchObject({
    parentStageId: 'planner', depth: 1, planStageId: 'a', title: stage.title, outcome: 'done'
  })
})

it('retries invalid JSON once and accounts for cumulative usage once per request', async () => {
  const { options, requests } = setup('bad', 'bad')
  const outcome = await runWorker({ ...options, stage: { ...stage, result: { ...stage.result, type: 'files' } } })
  expect(outcome).toMatchObject({ ok: false, error: expect.stringContaining('JSON'), usage: { costUsd: 0.02, inputTokens: 20 } })
  expect(requests).toHaveLength(2)
  expect(requests[1]?.prompt).toContain('Некорректный JSON')
  expect(options.budget.snapshot().used.costUsd).toBe(0.02)
})

it.each([{ kind: 'needs_input', missing: ['дата'] },
  { kind: 'split', plan: { version: 1, goal: 'report', stages: [stage] } }])('returns $kind without retry', async result => {
  const { options, requests } = setup(JSON.stringify(result))
  expect(await runWorker(options)).toMatchObject({ ok: true, result })
  expect(requests).toHaveLength(1)
})

it.each(['timeout', 'cancelled'])('stops a silent model on %s', async reason => {
  const { options, cancel } = setup()
  const run = runWorker({ ...options, timeoutMs: reason === 'timeout' ? 20 : 1000 })
  await Promise.resolve()
  if (reason === 'cancelled') options.budget.cancellation.abort()
  expect(await run).toMatchObject({ ok: false, reason })
  expect(cancel).toHaveBeenCalledOnce()
})

it('enforces nesting and the shared model call limit including retries', async () => {
  const { options, requests } = setup('{}')
  expect(await runWorker({ ...options, depth: ROLE_LIMITS.maxDepth + 1 })).toMatchObject({ reason: 'limit_reached' })
  const counted = options.wrap({ send: () => ({ cancel() {} }) })
  for (let i = 1; i < ROLE_LIMITS.maxRuns; i++) counted.send(base, {} as LlmStreamHandlers)
  expect(await runWorker(options)).toMatchObject({ reason: 'limit_reached' })
  expect(requests).toHaveLength(1)
})

it('dispatches only the task and retains the selected conversation model', async () => {
  const mode = parseModeCapabilities({ dispatcher: { enabled: true, model: '' },
    instructions: [], scenarios: [], skills: [{ id: 'dates', title: 'Даты', when: 'отчёт', text: 'ISO-8601' }] })
  if (!mode.ok) throw Error(mode.error)
  const { options, requests } = setup('{"scenario":null,"skills":["dates"],"instructionsOff":[],"reason":"test"}', 'OK')
  const run = await runWorker({ ...options, mode: { capabilities: mode.value, allowed: () => true,
    dispatcher: { client: options.client, provider: 'claude', model: 'haiku' } } })
  expect(requests[0]?.prompt).toContain(stage.task)
  expect(requests[0]?.prompt).not.toContain('Укажи даты')
  expect(requests[1]?.systemPrompt).toContain('ISO-8601')
  expect(requests[1]?.model).toBe('sonnet')
  expect(run.usage.costUsd).toBe(0.02)
})

it('keeps machine reading available without a native plan mode', () => {
  const remote = { ...base.remote!, policySummary: 'policy', projectMachines: ['other'] }
  expect(workerRequest({ ...base, remote }, '', '')).toMatchObject({
    permissionMode: 'default', executionDisabled: false, toolOnly: true, readOnlyRemote: true,
    remote: { agentName: 'test', policySummary: 'policy', projectMachines: ['other'] }
  })
  expect(workerRequest({ ...base, remote: undefined }, '', '')).toMatchObject({ permissionMode: 'default', executionDisabled: true, toolOnly: true })
  const text = workerRequest({ ...base, textOnly: true }, '', '')
  expect(text).toMatchObject({ permissionMode: 'plan', executionDisabled: true, textOnly: true })
  expect(text.remote).toBeUndefined()
})

it('leaves a code search two tools of the stands and nothing of the other services', () => {
  const url = 'https://example.org/mcp?k=s&conv=c'
  const base = { model: 'm', userId: 'u', prompt: '', sessionId: null, kbMcpUrl: url, webMcpUrl: url, imageStudioMcpUrl: url, previewMcpUrl: url, remote: { agentName: 'a', mcpUrl: url } }
  const search = searchBase({ ...base, makeMcpUrl: url })
  const request = workerRequest(search, 'p', 's')
  expect(new URL(request.makeMcpUrl!).search).toBe('?k=s&conv=c&tools=stands_list%2Cstand_files&ro=1')
  for (const key of ['kbMcpUrl', 'webMcpUrl', 'imageStudioMcpUrl', 'previewMcpUrl', 'remote'] as const) expect(request[key]).toBeUndefined()
  // Without Make the machine is the only place to look.
  expect(searchBase(base)).toBe(base)
})
