import {
  claudeModelAlias, codexTurnCostUsd, estimateCostUsd, parseRoleDispatch, parseRolePlan, planWaves,
  type LlmClient, type LlmProvider, type LlmRequest, type ReasoningEffort, type TurnMeta, type TurnPlan, type TurnRequestInfo
} from '@voicechat/shared'
import { runUsage } from '../llm/runUsage.js'
import { dispatcherCleanText, plannerBrowserText, plannerNoBrowserText, plannerReadBrowserText } from './prompts.js'
import { dispatcherModel } from '../prompt/dispatcher.js'
import { redact } from '../operator/operatorMcp.js'
import { errorReason, type TurnBudget } from '../turnRecovery.js'
import type { TurnStages } from '../turnStages.js'
import type { StartTurnRequest, TurnManagerDeps } from '../turns.js'

export async function repeatRequest(deps: TurnManagerDeps, req: StartTurnRequest) {
  const id = req.runPlan?.messageId ?? req.answerWithModel?.messageId
  if (req.delegation || req.queueOnly || req.answerQuestionId || typeof id !== 'string' || !id) return
  const source = await deps.db.chat.answerSource(req.userId, req.conversationId, id)
  if (!source) return
  return { ...req, messageId: source.id, segments: [{ speakerId: 0, text: source.text }],
    attachments: source.attachments?.flatMap(a => a.uploadId ? [a.uploadId] : []), assistantContext: undefined }
}

export { roleRunLimit } from './limit.js'

/** A planner reads the whole history on the user's own model, so it needs far more time than the dispatcher. */
const ROLE_TIMEOUT_MS = { dispatcher: 25_000, planner: 120_000, checker: 120_000 } as const

export type Target = { provider: LlmProvider; model: string; client: LlmClient }
type Options = {
  userId: string
  budget: TurnBudget
  stages: TurnStages
  text: string
  history: string
  skip?: string
  /** The dispatcher of the mode already chose the skills of this turn: see goesPastDispatcher. */
  dispatched?: boolean
  /** The dispatcher of the conversation decided that the request needs a plan. */
  needsPlan?: boolean
  dispatcher?: Target
  planner: Target
  builtin: (id: string) => string
  /** Whether a plan waits for the user; a function decides by the plan itself. */
  approval?: boolean | ((plan: TurnPlan) => Promise<boolean>)
  browser?: boolean
  /** A self-contained page check may run without the conversation. */
  clean?: boolean
  /** Address open in the browser of the conversation, for a page check that names none. */
  page?: string
  write?: boolean | (() => Promise<boolean | { message: string }>)
  prices?: Parameters<typeof codexTurnCostUsd>[2]
  onSpend?: (usage: TurnMeta) => void
  timeoutMs?: number
  /** The wait before the one repeat of a step refused for too many requests. */
  busyPauseMs?: number
  reasoningEffort?: ReasoningEffort
}

export function skipDispatcher(request: StartTurnRequest, text: string, stand: boolean) {
  if (request.attachments?.length) return 'Есть вложение'
  if (request.assistantContext?.selection != null) return 'Выбран элемент'
  if (stand) return 'Выбран стенд'
  if (Array.from(text).length > 400) return 'Просьба длиннее 400 знаков'
  if (/(?:[a-z][\w+.-]*:\/\/|www\.|mailto:|\[[^\]]+\]\([^)]+\)|(?:[\p{L}\d-]+\.)+(?:[\p{L}]{2,}\/|com\b|org\b|net\b|io\b|ru\b|рф(?!\p{L})))/iu.test(text))
    return 'В просьбе есть ссылка'
}

const PAGE_ADDRESS = /https?:\/\/\S/iu
const PAGE_CHECK = /провер|протест|убедись|check|test|verify/iu
/** Words that point at the conversation. A false match only costs the ordinary route. */
const CONVERSATION_REFERENCE = new RegExp([
  '(?:последн|недавн|прошл|предыдущ|внес[её]нн|сделанн|новы[ехм])\\p{L}*\\s+(?:правк|изменени|исправлени|верси|обновлени|доработк|раз(?!\\p{L})|сообщени|ответ)',
  'договорил|обсуждал|обсудил|(?:как|о ч[её]м)\\s+(?:я\\s+)?(?:писал|говорил|просил)', 'то же самое|тот же|те же|ещ[её] раз|снова|повторно|(?:как|указанн\\p{L}*|описанн\\p{L}*)\\s+выше',
  '(?:latest|recent|previous|last)\\s+(?:changes?|fix(?:es)?|version|message)|\\bagain\\b|as (?:discussed|agreed)|\\babove\\b'
].join('|'), 'iu')
const CLEAN_REQUEST_LIMIT = 6_000

/** Only an explicit address makes a page check independent of the conversation. */
export function cleanCandidate(request: StartTurnRequest, text: string, page?: string) {
  return !request.attachments?.length && request.assistantContext?.selection == null &&
    text.length <= CLEAN_REQUEST_LIMIT && PAGE_ADDRESS.test(page ? text + ' ' + page : text) && PAGE_CHECK.test(text) && !CONVERSATION_REFERENCE.test(text)
}

/** The open page matters only to a request that names no address of its own. */
const withPage = (text: string, page?: string) => page && !PAGE_ADDRESS.test(text) ? text + '\n\nОткрытая страница: ' + page : text

const PLAN_REQUEST = /(?<!\p{L})(?:план(?!шет|к|ет)\p{L}*|этап\p{L}*|подзадач\p{L}*|разбей|раздели\s+(?:на|работу|задач)\p{L}*|plan|stages?|subtasks?)(?!\p{L})/iu
/** A quoted name of a section, such as «Этапы», asks for nothing. */
const asksPlan = (text: string) => PLAN_REQUEST.test(text.replace(/«[^»]*»|"[^"\n]*"|“[^”]*”/g, ' '))
/** A shorter request the dispatcher cannot answer goes to the main model without any extra call. */
const DIRECT_LIMIT = 1_500
const DISPATCH_LIMIT = 6_000

/** Known before the prompt is built: the role dispatcher will not run and the main model answers or plans. */
export function goesPastDispatcher(request: StartTurnRequest, text: string) {
  return !!skipDispatcher(request, text, false) && (asksPlan(text) || text.length <= DIRECT_LIMIT)
    // Any address makes the candidate wider than the real one, so a clean check keeps its dispatcher.
    && !cleanCandidate(request, text, 'https://page')
}

/** The planner judges the size of the work from the request and the latest messages, not from the whole conversation. */
export const PLANNER_HISTORY_LIMIT = 24_000
export function plannerContext(history: string, request: string) {
  const limit = Math.max(PLANNER_HISTORY_LIMIT, request.length + 8_000)
  if (history.length <= limit) return history
  const tail = history.slice(-limit)
  const line = tail.indexOf('\n')
  return '[начало беседы опущено; если для плана нужно именно оно, выбери forward]\n' + (line < 0 || line > 2_000 ? tail : tail.slice(line + 1))
}

/** The request goes to the worker word for word: nothing is lost in a retelling. */
export function cleanPlan(text: string, page?: string): TurnPlan {
  return { version: 1, goal: text, stages: [{
    id: 's1', title: 'Проверка страницы', task: withPage(text, page), access: 'read', browser: true, clean: true, needs: [], constraints: [],
    result: { type: 'text', requirements: ['Ответ в том виде, о котором просят. По каждому проверенному пункту — итог и что наблюдалось.'] }
  }] }
}

export function roleDispatcher(deps: TurnManagerDeps, configured: string | undefined,
  usable: (value: string) => boolean, wrap: (client: LlmClient) => LlmClient): Target | undefined {
  const pair = dispatcherModel(configured ?? '', usable)
  if (!pair) return
  const [provider, ...parts] = pair.split(':')
  const model = parts.join(':')
  return provider === 'codex' ? { provider, model, client: wrap(deps.codex!) }
    : { provider: 'claude', model: claudeModelAlias(model), client: wrap(deps.claude) }
}

/** Read-only stages may run on a cheaper model; it never replaces the chosen model with a costlier one. */
export function readTarget(deps: TurnManagerDeps, chosen: Target, usable: (value: string) => boolean,
  wrap: (client: LlmClient) => LlmClient): Target | undefined {
  const pair = deps.rolesReadModel
  if (!pair || !usable(pair)) return
  const provider = pair.split(':')[0] === 'codex' ? 'codex' as const : 'claude' as const
  const model = pair.slice(pair.indexOf(':') + 1)
  // A stage mostly re-reads its own context: the weights follow a measured page check.
  const price = (value: string) => estimateCostUsd(value, { inputTokens: 100_000, cacheReadTokens: 900_000, outputTokens: 10_000 })
  const own = price(chosen.model), cheap = price(model)
  if (own == null || cheap == null || cheap >= own) return
  return provider === 'codex' ? { provider, model, client: wrap(deps.codex!) }
    : { provider, model: claudeModelAlias(model), client: wrap(deps.claude) }
}

const MAX_TRIALS = 3
/** `VC_STAGE_TRIALS=codex:gpt-6-luna,claude:haiku`: models that get every reading stage as well, to compare them on real work. */
export function stageTrials(deps: TurnManagerDeps, usable: (value: string) => boolean, wrap: (client: LlmClient) => LlmClient,
  configured = process.env.VC_STAGE_TRIALS ?? ''): Target[] {
  return [...new Set(configured.split(',').map(item => item.trim()).filter(Boolean))].filter(usable).slice(0, MAX_TRIALS).flatMap((pair): Target[] => {
    const provider = pair.startsWith('codex:') ? 'codex' as const : 'claude' as const
    const model = pair.slice(pair.indexOf(':') + 1)
    if (provider === 'codex') return deps.codex ? [{ provider, model, client: wrap(deps.codex) }] : []
    return [{ provider, model: claudeModelAlias(model), client: wrap(deps.claude) }]
  })
}

export interface RoleRoute {
  answer?: { text: string; request: TurnRequestInfo; role: 'dispatcher' | 'planner' | 'worker' | 'checker' }
  planRun?: TurnMeta['planRun']
  plan?: TurnPlan
  usage: TurnMeta
}

export function withRoleSpend(meta: TurnMeta, usage?: TurnMeta): TurnMeta {
  if (!usage) return meta
  const total = { ...meta }
  if (total.costUsd == null && total.claudeSessionCostUsd == null && (total.inputTokens || total.outputTokens))
    total.costUsd = estimateCostUsd(total.resolvedModel ?? total.model, total)
  addSpend(total, usage)
  return total
}

export function roleMeta(routing: RoleRoute, messageId?: string): TurnMeta {
  const { answer, plan } = routing
  const meta: TurnMeta = { ...(plan ? { plan } : {}), ...(messageId ? { sourceMessageId: messageId } : {}) }
  if (routing.planRun) meta.planRun = routing.planRun
  if (answer) {
    const { provider, model } = answer.request
    Object.assign(meta, routing.usage, { model, request: answer.request, answeredBy: { role: answer.role, provider, model } })
  }
  return meta
}

export function addSpend(total: TurnMeta, data: TurnMeta) {
  for (const key of ['inputTokens', 'outputTokens', 'cacheCreationTokens', 'cacheReadTokens', 'costUsd'] as const) {
    if (data[key] != null) total[key] = (total[key] ?? 0) + data[key]
  }
}

export type RoleCallOptions = Pick<Options, 'userId' | 'budget' | 'stages' | 'builtin' | 'prices' | 'onSpend' | 'timeoutMs' | 'reasoningEffort' | 'busyPauseMs'>

/** A provider that refused for the number of requests refuses an immediate repeat too. */
export const BUSY_PAUSE_MS = 15_000
export const providerBusy = (message: string) => /\b429\b|too many requests/i.test(message)

export async function callRole(options: RoleCallOptions, role: keyof typeof ROLE_TIMEOUT_MS,
  target: Target, prompt: string, systemPrompt: string,
  stage: ReturnType<TurnStages['begin']>, usage: TurnMeta, prior: TurnMeta): Promise<string> {
  const ask = () => sendRole(options, target.client, {
    userId: options.userId, model: target.model, sessionId: null, prompt, systemPrompt,
    systemPromptMode: 'replace', executionDisabled: true, textOnly: true, permissionMode: 'plan',
    reasoningEffort: role === 'dispatcher' ? 'low' : options.reasoningEffort
  }, stage, usage, prior, options.timeoutMs ?? ROLE_TIMEOUT_MS[role])
  try { return await ask() } catch (error) {
    // The dispatcher has a cheaper way out: the turn goes on without its choice.
    if (role === 'dispatcher' || !providerBusy(String(error)) || options.budget.stopped || options.budget.limit()) throw error
    await new Promise<void>(resolve => {
      const { signal } = options.budget.cancellation
      const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
      const timer = setTimeout(done, options.busyPauseMs ?? BUSY_PAUSE_MS)
      signal.addEventListener('abort', done, { once: true })
    })
    if (options.budget.stopped) throw Error('cancelled')
    return ask()
  }
}

export function sendRole(options: Pick<Options, 'budget' | 'stages' | 'onSpend'>, client: LlmClient,
  request: LlmRequest, stage: ReturnType<TurnStages['begin']>, usage: TurnMeta, prior: TurnMeta, timeoutMs: number, idleMs?: number): Promise<string> {
  const signal = options.budget.cancellation.signal
  return new Promise((resolve, reject) => {
    let handle: ReturnType<LlmClient['send']> | undefined
    let done = false
    let deltas = ''
    const settle = (result: string, failed = false) => {
      if (done) return
      done = true
      clearTimeout(timer)
      clearTimeout(idle)
      signal.removeEventListener('abort', abort)
      if (failed) reject(Error(result))
      else resolve(result)
    }
    const abort = () => {
      if (done) return
      settle(signal.aborted ? 'cancelled' : options.budget.remaining <= 0 ? 'timeout' : options.budget.limit() ?? 'timeout', true)
      try { handle?.cancel() } catch { /* The runner may have disconnected. */ }
    }
    const timer = setTimeout(abort, Math.max(0, Math.min(timeoutMs, options.budget.remaining)))
    // Each worker owns its silence deadline. Activity never extends the turn budget.
    const idle = idleMs ? setTimeout(abort, idleMs) : undefined
    if (signal.aborted || timeoutMs <= 0 || options.budget.limit()) return abort()
    signal.addEventListener('abort', abort, { once: true })
    const record = (data?: TurnMeta) => {
      if (done || !data) return
      idle?.refresh()
      Object.assign(usage, runUsage(data))
      usage.costUsd = data.costUsd ?? data.claudeSessionCostUsd ?? usage.costUsd
      stage.row.costUsd = usage.costUsd
      stage.usage(usage)
      options.onSpend?.(withRoleSpend(prior, usage))
      if (options.budget.limit()) abort()
    }
    try {
      handle = client.send(request, {
        onActivity(entry) {
          if (done || stage.row.kind !== 'worker') return
          idle?.refresh()
          options.stages.activity(entry, stage)
          if (options.budget.limit()) abort()
        },
        onCalls(calls) { if (!done) stage.row.calls = calls },
        onSession() { if (!done) idle?.refresh() },
        onDelta(delta) {
          if (done) return
          idle?.refresh()
          deltas += delta
        },
        onUsage: record,
        onDone(text, meta) { record(meta); settle(text || deltas) },
        onError(message) { settle(message, true) }
      })
    } catch (error) { settle(String(error), true) }
  })
}

export function finishRole(options: RoleCallOptions, target: Target, stage: ReturnType<TurnStages['begin']>,
  usage: TurnMeta, total: TurnMeta) {
  const { row } = stage
  row.costUsd = usage.costUsd ?? (target.provider === 'codex'
    ? codexTurnCostUsd(row.model ?? target.model, usage, options.prices ?? []) : estimateCostUsd(row.model ?? target.model, usage))
  if (row.costUsd != null) {
    usage.costUsd = row.costUsd
    stage.usage(usage)
  }
  addSpend(total, usage)
  options.onSpend?.(total)
  stage.finish(options.budget.stopped ? 'cancelled' : row.errorReason ? 'error' : 'completed', row.errorReason ?? undefined)
}

// Only the current request can trigger a notice; history and model output are not instructions.
function requestsFileChanges(text: string) {
  if (/без (?:изменений|правок)|только (?:отч[её]т|анализ|чтение)|read[- ]only|do not (?:edit|modify|change)/iu.test(text)) return false
  const actions = /(?<![\p{L}])(измени(?:те)?|поменяй|меняй|исправь|поправь|отредактируй|обнови|добавь|удали|переименуй|реализуй|внедри|внеси|создай|перепиши|сохрани|запиши|edit|modify|change|update|fix|implement|rename|delete|create)(?!\p{L})/giu
  for (const action of text.matchAll(actions)) {
    if (/^\s+(?:план|отч[её]т|список|описание|таблицу|в ответ|к ответу|a plan)(?!\p{L})/iu.test(text.slice(action.index + action[0].length))) continue
    if (!/(?:^|\s)(?:не|как|don’t|don't|how to)\s+$/iu.test(text.slice(0, action.index))) return true
  }
  return /(?:можно|разрешаю|нужно|надо|можешь)\s+(?:менять|изменять|изменить|править|редактировать|исправить|вносить (?:правки|изменения))/iu.test(text)
    || /(?:менять|править|редактировать)(?: файлы| код)? (?:можно|разрешаю|разрешено)/iu.test(text)
}

export async function routeRoles(options: Options): Promise<RoleRoute> {
  const result: RoleRoute = { usage: {} }
  const planAsked = asksPlan(options.text)
  // A dispatcher that cannot answer is still worth its price when a long request may need a plan.
  const dispatchSkipped = !!options.skip && !options.clean && (planAsked || options.text.length <= DIRECT_LIMIT)
  let planner = planAsked || !!options.needsPlan
  for (const role of ['dispatcher', 'planner'] as const) {
    if (options.budget.stopped || options.budget.limit()) break
    if (role === 'dispatcher' && options.dispatched) continue
    const dispatch = role === 'dispatcher'
    // A stage that never runs must not stay current: it would receive the usage of the whole turn.
    if (!dispatch && !planner) break
    const stage = options.stages.main(role)
    const { row, snapshot } = stage
    const target = options[role]
    if (!dispatch) Object.assign(row, { parentStageId: 'dispatcher', depth: 1 })
    const prompt = dispatch ? withPage(options.text.slice(0, DISPATCH_LIMIT), options.clean ? options.page : undefined) : options.history
    snapshot.input = prompt
    snapshot.composite = true
    if (!target || (dispatch && dispatchSkipped)) {
      row.reason = options.skip ?? 'Нет доступной модели диспетчера'
      row.outcome = 'forwarded'
      stage.finish('skipped')
      continue
    }
    row.provider = target.provider
    row.model = target.model
    const usage: TurnMeta = {}
    try {
      const access = !dispatch && (typeof options.write === 'function' ? await options.write() : options.write)
      const write = access === true
      const denial = typeof access === 'object' ? access.message : undefined
      const system = options.builtin('builtin.roles.' + role) +
        (write ? '\n\n' + options.builtin('builtin.roles.planner-write') : '') +
        (write ? '\n' + (options.browser ? plannerBrowserText : plannerNoBrowserText)
          : dispatch ? options.clean ? '\n\n' + dispatcherCleanText : ''
          : options.browser ? '\n\n' + plannerReadBrowserText : '')
      snapshot.system = system
      row.inputBytes = Buffer.byteLength(system + prompt)
      const output = await callRole(options, role, target, prompt, system, stage, usage, result.usage)
      snapshot.output = output
      row.outputBytes = Buffer.byteLength(output)
      const parsed = dispatch ? parseRoleDispatch(output) : parseRolePlan(output, { write: true })
      if (!parsed.ok) throw Error(parsed.error)
      const value = parsed.value
      if (value.kind === 'clean') {
        if (!options.clean) throw Error('Проверка без беседы в этом ходе недоступна')
        result.plan = cleanPlan(options.text, options.page)
        row.outcome = 'planned'
        row.reason = 'Проверка страницы без истории беседы'
        row.planStageCount = row.planDepth = 1
        break
      }
      // A request the dispatcher was not meant to answer is only checked for a clean run.
      if (dispatch && options.skip && value.kind === 'answer') {
        row.outcome = 'forwarded'
        row.reason = options.skip
        continue
      }
      if (value.kind === 'plan' && !write && value.plan.stages.some(stage => stage.access === 'write')) {
        row.outcome = 'forwarded'
        row.reason = denial ?? 'Запись файлов в плане недоступна для этого хода.'
        continue
      }
      if (value.kind === 'forward') {
        row.outcome = 'forwarded'
        row.reason = redact(value.reason).slice(0, 2048)
        if (dispatch && 'plan' in value) planner = true
        continue
      }
      if (value.kind === 'plan') {
        result.plan = value.plan
        row.outcome = 'planned'
        row.planStageCount = value.plan.stages.length
        row.planDepth = planWaves(value.plan).length
        if (typeof options.approval === 'function' ? !await options.approval(value.plan) : options.approval === false) break
      } else row.outcome = 'answered'
      let text = value.kind === 'answer' ? value.text : [value.plan.goal,
        ...value.plan.stages.map((s, i) => (i + 1) + '. ' + s.title)].join('\n')
      if (value.kind === 'plan' && denial && requestsFileChanges(options.text)) text += '\n\n' + denial
      snapshot.answer = text
      result.answer = { text, role, request: {
        provider: target.provider, model: row.model, prompt: system + '\n' + prompt,
        promptChars: system.length + 1 + prompt.length, resumed: false
      } }
      break
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      row.outcome = 'failed'
      row.errorMessage = row.reason = message === 'timeout' ? 'Истекло время ожидания ответа роли' : redact(message).slice(0, 2048)
      row.errorReason = message === 'timeout' ? 'timeout' : errorReason(message)
    } finally {
      finishRole(options, target, stage, usage, result.usage)
    }
  }
  return result
}
