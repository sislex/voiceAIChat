import { hasProjectPermission } from '@sislexa/identity/server/users/auth'
import { gitBaseEnv } from '../git/scripts.js'
import { buildShellCommand } from '../util/shell.js'
import {
  parseRolePlan, type Conversation, type PlanRunState, type TurnPlan, type TurnMeta, type LlmRequest
} from '@voicechat/shared'
import type { StartTurnRequest, TurnManagerDeps } from '../turns.js'
import { redact } from '../util/redact.js'
import { addSpend, type RoleCallOptions, type RoleRoute, type Target } from './route.js'
import { PlanWorkspace, type PlanLocation } from './workspace.js'
import { executePlan, type PlanExecution } from './execute.js'
import type { PlanJournal } from './journal.js'
import { assemble } from './assemble.js'
import { MATERIAL_LIMIT, runWorker, writableRemote } from './worker.js'
import type { readChatFile } from '../fileStorage/chatRead.js'

/** Read only message-bound storage paths, sharing the normal per-turn read and byte limits. */
export async function storageMaterial(paths: string[], read: (path: string, offset: number) => ReturnType<typeof readChatFile>) {
  const images: NonNullable<LlmRequest['attachments']> = []
  const blocks: string[] = []
  for (const path of paths) {
    let offset: number | null = 0
    let body = ''
    try {
      do {
        const { content } = await read(path, offset)
        const image = content.find(item => item.type === 'image')
        const label = content.find(item => item.type === 'text')!.text
        if (image) {
          images.push({ serverPath: path, runnerName: 'input-' + images.length + '.jpg', dataBase64: image.data, preserveServerPath: true })
          body = label
          break
        }
        const chunk: { text: string; nextOffset: number | null } = JSON.parse(label)
        body += chunk.text
        offset = chunk.nextOffset
      } while (offset !== null && body.length <= MATERIAL_LIMIT)
    } catch {
      body += '\n[не удалось прочитать вложение полностью]'
    }
    blocks.push(path + '\n' + body)
  }
  return { text: blocks.join('\n\n'), images }
}

export const writeDenials = {
  noFolder: 'Запись файлов недоступна, потому что рабочая папка не выбрана — выберите папку Git в настройках беседы.',
  notGit: 'Запись файлов недоступна, потому что в рабочей папке не найден репозиторий Git — выберите папку Git в настройках беседы.',
  offline: 'Запись файлов недоступна, потому что машина не в сети — подключите её и повторите запрос.',
  windows: 'Запись файлов в этапах не поддерживается на Windows — выберите машину с Linux или macOS.',
  policy: 'Запись файлов запрещена настройками машины — разрешите запись на машине или выберите другую.',
  permission: 'Запись файлов недоступна из-за недостаточных прав — запросите доступ на запись у администратора.',
  planMode: 'Запись файлов отключена в режиме «План» — смените режим в настройках беседы.',
}

function denied(reason: keyof typeof writeDenials) {
  return { allowed: false as const, reason, message: writeDenials[reason] }
}

// Resolve the target from this turn, never from a saved plan or a model response.
export async function planWriteAccess(deps: TurnManagerDeps, userId: string, conversation: Conversation | null,
  agentId: string | null | undefined, cwd: string | undefined, base: LlmRequest) {
  const runtime = deps.planRuntime
  if (!deps.rolesWrite || !deps.rolesExecute || !conversation) return denied('permission')
  if (conversation.permissionMode === 'plan' || base.permissionMode === 'plan') return denied('planMode')
  if (!cwd) return denied('noFolder')
  if (!agentId || !runtime) return denied('offline')
  const role = (await deps.db.identity.getUser(userId))?.role
  if (conversation.workspace?.readOnly || !role || !hasProjectPermission(role, 'repository:write') ||
      !await deps.db.machines.canWriteAgent(userId, agentId, conversation.projectId)) return denied('permission')
  if (!runtime.isOnline(agentId)) return denied('offline')
  if (runtime.platformOf(agentId) === 'win32') return denied('windows')
  if (deps.agents?.policyOf(agentId)?.allowWrite === false) return denied('policy')
  if (!writableRemote(base)) return denied('permission')
  try {
    const command = buildShellCommand('git rev-parse --show-toplevel', cwd, gitBaseEnv())
    const result = await runtime.exec(agentId, command, 10_000)
    if (result.timedOut) return denied('offline')
    if (result.exitCode !== 0 || !result.output.trim()) return denied('notGit')
    return { allowed: true as const, runtime, agentId, cwd }
  } catch {
    return denied('offline')
  }
}

function validated(plan: unknown, write = false): TurnPlan | undefined {
  const parsed = parseRolePlan(JSON.stringify({ kind: 'plan', plan }), { write })
  if (parsed.ok && parsed.value.kind === 'plan' && !parsed.value.plan.stages.some(s => s.id.includes('/')))
    return parsed.value.plan
}

type Source = { plan: TurnPlan; sourceMessageId: string; previous?: PlanExecution; location?: PlanLocation }

export async function savedPlan(deps: TurnManagerDeps, req: StartTurnRequest): Promise<Source | undefined> {
  const { userId, conversationId, runPlan } = req
  if (!deps.rolesMode || !runPlan || req.answerWithModel || req.delegation ||
      req.labRun || req.fromQueue || typeof runPlan.messageId !== 'string') return
  const { messageId, retry = [], skip = [] } = runPlan
  if (![retry, skip].every(ids => Array.isArray(ids) && ids.every(id => typeof id === 'string'))) return
  const chat = deps.db.chat
  const message = await chat.getMessage(userId, conversationId, messageId)
  if (message?.role !== 'ai') return
  const state = message.meta?.planRun
  const original = !message.meta?.plan && state
    ? await chat.getMessage(userId, conversationId, state.sourceMessageId) : undefined
  const plan = validated(message.meta?.plan ?? (original?.role === 'ai' && original.meta?.plan), true)
  if (!plan || (!deps.rolesExecute && !plan.stages.some(s => s.access === 'write'))) return
  const known = new Set(state?.stages.map(s => s.id) ?? plan.stages.map(s => s.id))
  if ([...retry, ...skip].some(id => !known.has(id)) || retry.some(id => skip.includes(id))) return
  const source: Source = { plan, sourceMessageId: messageId }
  if (!state || !message.meta?.turnId) return source

  if (plan.stages.some(s => s.access === 'write')) {
    const row = await chat.planWorkspace(conversationId, messageId)
    if (row) source.location = { agentId: row.agent_id, cwd: row.cwd, planId: row.operation_id }
    else if (state.changes) return
  }
  const previous: PlanExecution = { state, answers: new Map(), splits: new Map() }
  const invalid = new Set([...retry, ...skip])
  for (const id of [...invalid]) {
    for (const stage of state.stages) if (stage.id.startsWith(id + '/')) invalid.add(stage.id)
  }
  const rows = await chat.planStageResults(userId, conversationId, message.meta.turnId)
  for (const row of rows ?? []) {
    if (!row.output || row.truncated) continue
    if (row.attempt === 0 && row.status === 'waiting') {
      try {
        const parent = state.stages.find(s => s.id === row.stageId)
        const split = validated(JSON.parse(row.output), parent?.access === 'write')
        if (split) previous.splits.set(row.stageId, split)
      } catch { /* Regenerate a damaged subplan. */ }
    } else if (row.status === 'done' && !invalid.has(row.stageId) &&
        state.stages.some(s => s.id === row.stageId && s.status === 'done' && s.attempt === row.attempt)) {
      previous.answers.set(row.stageId, { kind: 'result', summary: row.summary ?? '', output: row.output })
    }
  }
  invalidate(previous, invalid)
  return { ...source, previous }
}

// Discard downstream outputs, including any children computed from an invalid input.
function invalidate(previous: PlanExecution, ids: Set<string>) {
  for (const id of ids) {
    previous.answers.delete(id)
    for (const stage of previous.state.stages) {
      if (stage.id === id && stage.parentId) ids.add(stage.parentId)
      if (stage.needs.includes(id)) {
        ids.add(stage.id)
        for (const child of previous.state.stages) if (child.id.startsWith(stage.id + '/')) ids.add(child.id)
      }
    }
  }
}

async function restore(copy: Awaited<ReturnType<PlanWorkspace['open']>>, previous: PlanExecution) {
  const commits = await copy.history()
  const byCommit = new Map(previous.state.stages.flatMap(s => s.change ? [[s.change.commit, s.id] as const] : []))
  // A crash can leave a commit ahead of the last durable checkpoint.
  const lost = new Set([...byCommit].filter(([sha]) => !commits.includes(sha)).map(([, id]) => id))
  invalidate(previous, lost)
  let target = copy.base
  let rewind = false
  for (const sha of commits) {
    const id = byCommit.get(sha)
    if (!id || !previous.answers.has(id)) rewind = true
    if (!rewind) target = sha
    else if (id) invalidate(previous, new Set([id]))
  }
  await copy.reset(target)
}

interface Options extends RoleCallOptions, Source {
  journal: PlanJournal
  writeAccess?: Awaited<ReturnType<typeof planWriteAccess>>
  browser?: boolean
  text: string
  target: Target
  /** Cheaper model for read-only stages; the chosen model repeats a stage it failed. */
  readTarget?: Target
  media?: { url: string; paths: string[] }
  base: LlmRequest
  material?: Parameters<typeof runWorker>[0]['material']
  hasUploads?: boolean
  usage: TurnMeta
  parallel?: number
  workerIdleMs: number
  skip?: string[]
  mode?: Parameters<typeof runWorker>[0]['mode']
  mask: <T>(value: T) => T
  progress: (run: PlanRunState) => void
}

function outputs(execution: PlanExecution) {
  return new Map([...execution.answers].map(([id, answer]) => [id, answer.output]))
}

export async function runPlanTurn(options: Options): Promise<RoleRoute> {
  const { budget, stages, plan, target, usage, base, userId, mask, progress } = options
  const { model, provider } = target
  const safe = <T>(value: T) => mask(redact(value))
  const spend = (data: TurnMeta) => {
    addSpend(usage, data)
    options.onSpend?.({ ...usage })
  }
  let workspace: Awaited<ReturnType<PlanWorkspace['open']>> | undefined
  let location: PlanLocation | undefined
  if (plan.stages.some(s => s.access === 'write')) {
    const fail = (text: string): RoleRoute => ({ usage, plan, answer: { role: 'planner', text,
      request: { provider, model, prompt: plan.goal, promptChars: plan.goal.length, resumed: false } } })
    if (!options.writeAccess?.allowed) return fail(options.writeAccess?.message ?? writeDenials.permission)
    const { runtime, agentId, cwd } = options.writeAccess
    location = options.location ?? { agentId, cwd, planId: crypto.randomUUID() }
    if (location.agentId !== agentId || location.cwd !== cwd)
      return fail('Для продолжения выберите исходную машину и папку плана.')
    try {
      workspace = await new PlanWorkspace(runtime).open(location)
      await options.journal.track(location)
      if (options.previous) await restore(workspace, options.previous)
    } catch (error) {
      return fail('Не удалось открыть рабочую копию плана. ' + (error instanceof Error && error.message.startsWith('Перед повтором')
        ? error.message : 'Проверьте доступность машины и папку Git.'))
    }
  }
  const persistedPlan = safe(plan)
  budget.beginModel()
  const execution = await executePlan({
    ...options, workspace, model, metered: true, materialTruncated: options.material?.truncated,
    onChange(state, execution) {
      const run = safe({ ...state, status: 'running' as const })
      options.journal.checkpoint(persistedPlan, run, usage, provider, model, execution)
      progress(run)
    },
    async runStage(request, ctx) {
      await options.journal.pending
      ctx.signal.throwIfAborted()
      if (ctx.stage.browser && (!options.browser || base.textOnly))
        return { kind: 'needs_input', missing: ['В этой беседе нет браузера, интерфейс не проверен. Такая проверка работает в беседах Web Reader и Make.'] }
      const inputs = new Map<string, { title: string; output: string }>()
      request.inputs.forEach((input, i) => {
        if ('value' in input) inputs.set(ctx.stage.needs[i], { title: ctx.titles[i], output: input.value })
      })
      const material = ctx.stage.material ? options.material : undefined
      if (ctx.stage.material && !material) return { kind: 'error', error: 'Исходное сообщение недоступно' }
      const workerBase = { ...base, userId }
      if (!material && options.hasUploads && base.remote) {
        const url = new URL(base.remote.mcpUrl)
        url.searchParams.delete('files')
        workerBase.remote = { ...base.remote, mcpUrl: url.href }
      }
      const check = async (preview?: { url: string; commit: string }) => {
        ctx.signal.throwIfAborted()
        // A stage makes at most two attempts per model.
        const run = (chosen: Target, priorAttempts = 0) => runWorker({
          priorAttempts,
          workspace: workspace && location ? { agentId: location.agentId, cwd: workspace.cwd } : undefined,
          base: { ...workerBase, model: chosen.model }, media: options.media, material, provider: chosen.provider, client: chosen.client, wrap: client => client,
          stage: ctx.stage, inputs, planStageId: ctx.path, depth: ctx.depth,
          parentStageId: ctx.parentId ? 'worker-' + ctx.parentId : 'planner',
          stages, budget, builtin: options.builtin, prices: options.prices, mode: options.mode,
          preview, idleMs: options.workerIdleMs
        })
        const cheap = ctx.stage.access === 'read' && !material?.attachments?.length ? options.readTarget : undefined
        let worker = await run(cheap ?? target)
        if (cheap && !worker.ok && !budget.stopped && !budget.limit() && !['cancelled', 'limit_reached'].includes(worker.reason)) {
          spend(worker.usage)
          const failed = worker.usage
          worker = await run(target, 2)
          spend(worker.usage)
          addSpend(worker.usage, failed)
        } else spend(worker.usage)
        const result = worker.ok ? worker.result : { kind: 'error' as const, error: worker.error }
        return { ...safe(result), costUsd: worker.usage.costUsd }
      }
      if (!ctx.stage.browser || !workspace) return check()
      return workspace.withPreview(check)
    },
    async assemble(_, ctx) {
      await options.journal.pending
      ctx.signal.throwIfAborted()
      const local: TurnMeta = {}
      const checked = await assemble({ ...options, metered: true, usage: local, onSpend: undefined,
        run: ctx.execution.state, parent: { ...ctx.stage, id: ctx.path },
        plan: ctx.execution.splits.get(ctx.path)!, outputs: outputs(ctx.execution) })
      spend(local)
      return checked.complete
        ? { kind: 'result', output: safe(checked.answer), summary: safe(checked.answer.slice(0, 240)), costUsd: local.costUsd }
        : { kind: 'needs_input', missing: safe(checked.missing), costUsd: local.costUsd }
    }
  })
  const run = execution.state
  await options.journal.pending
  const update = () => {
    run.runs = budget.roleRuns.count()
    const current = safe({ ...run, status: 'running' as const })
    delete current.changes
    options.journal.checkpoint(persistedPlan, current, usage, provider, model, execution)
    progress(current)
  }
  if (workspace && location && (run.status === 'done' || run.status === 'partial')) {
    const { files, truncated } = await workspace.summary()
    if (files.length) run.changes = {
      operationId: location.planId, status: 'pending', baseCommit: workspace.base, headCommit: workspace.head,
      files: files.map(({ status, ...file }) => ({ ...file,
        status: status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'modified' })),
      ...(truncated ? { truncated: true } : {})
    }
  }
  budget.roleRuns.observe(update)
  const checked = await assemble({ ...options, metered: true, run, outputs: outputs(execution) })
  budget.roleRuns.observe()
  run.runs = budget.roleRuns.count()
  run.costUsd = usage.costUsd
  if (budget.stopped) run.status = 'cancelled'
  else if (budget.limit()) run.status = 'budget_exhausted'
  else if (!checked.complete && run.status === 'done') run.status = 'partial'
  if (run.status === 'cancelled' || run.status === 'budget_exhausted') delete run.changes
  else if (workspace && location && !run.changes) {
    try {
      await workspace.close()
      await options.journal.markClosed(location.planId)
    } catch { /* Maintenance retries unavailable machines. */ }
  }
  const planRun = safe(run)
  options.journal.checkpoint(persistedPlan, planRun, usage, provider, model, execution)
  await options.journal.pending
  progress(planRun)
  const role = plan.stages.length === 1 ? 'worker' : 'checker'
  let text = safe(checked.answer)
  for (const stage of planRun.stages) {
    if (stage.checkedCommit && !text.includes(stage.checkedCommit)) text += '\n\nПроверен коммит ' + stage.checkedCommit
  }
  if (run.changes && !text.includes('ждут подтверждения')) text += '\n\nПравки в рабочей копии ждут подтверждения.'
  return { usage, plan, planRun, answer: { role, text,
    request: { provider, model, prompt: plan.goal, promptChars: plan.goal.length, resumed: false } } }
}
