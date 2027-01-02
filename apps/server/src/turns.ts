import { guardStudioTurn, recordStudioFailure } from './studio/safety.js'
import { boundedActivity, liveActivity } from './activityBounds.js'
import { channels, observeCatalog } from './studio/itemDiscovery.js'
import { MAKE_BROWSER_LOCK } from './prompt/builtinRegistry.js'
import { Builtins, loadBuiltins, pinBuiltinTools } from './prompt/builtinItems.js'
import { PlanJournal } from './roles/journal.js'
import { requestMaterial } from './roles/worker.js'
import { writeDenials, planWriteAccess, runPlanTurn, savedPlan, storageMaterial } from './roles/run.js'
import { searchBase } from './roles/worker.js'
import { createStageTool, pageCheckStage, researchStage, type StageTool } from './roles/stageTool.js'
import { PAGE_CHECK_POINTS, pageCheckHint, researchHint } from './roles/stageToolText.js'
import { editableStands, makeLineReader, withSource, openStandWindow } from './roles/codeRefs.js'
import { changeCode, missedMessages, worthOneCall, writesWholeEdits, type StandCodeAccess } from './roles/codeChange.js'
import { BUSY_PAUSE_MS, addSpend, repeatRequest, roleRunLimit, roleMeta, withRoleSpend, roleDispatcher, plannerContext, readTarget, stageTrials, routeRoles, cleanCandidate, goesPastDispatcher, skipDispatcher, type RoleRoute } from './roles/route.js'
import { TOOL_TRANSIT_UNAVAILABLE_MESSAGE } from './llm/remoteClient.js'
import { ModelAvailability, type ModelAttempt } from './llm/modelAvailability.js'
import { TurnBudget, claudeTurnCost, errorReason, modelUnavailableMessage, preparationErrors, recoveryDecision, type ResumeTurn } from './turnRecovery.js'
import { redact } from './util/redact.js'
import { labEffects } from './lab/effects.js'
import { afterTurn } from './lab/attemptFiles.js'
import { pendingReplay } from './lab/stageReplay.js'
import { digest, registerSnapshotCatalog, sandboxInventory, AttemptEvents, fileInfo, inventory, prepareAttempt, snapshotItems, workspaceChanges } from './turnSnapshots.js'
import { stageSnapshotLimits } from './config.js'
import { buildStageSnapshot, requestBlocks } from './turnStageSnapshots.js'
import { ContextCalls } from './contextCalls.js'
import { dirtyProjectPattern, projectSyncMessage } from './projectSync.js'
import { TurnStages, bytes } from './turnStages.js'
import { ensureUserInputForm, formatQuestionsBlock, parseQuestions } from '@voicechat/shared/questions'
import { activeSharedMode, conversationOperatorAllowed, sharedModeViewer } from './sharedModes/access.js'
import { repositoryAccount } from './mcp/projectCheckout.js'
import { answerFromCode, answerFromPage, answerFromTalk } from './roles/codeAnswer.js'
import { shadowDispatch } from './roles/shadowDispatch.js'
import { chooseHistory, userLimits } from './prompt/chosenHistory.js'
import { operatorUnavailableReason } from './operator/operatorMcp.js'
import { workspaceFor } from './routes/studioWorkspace.js'
import { effectiveCapabilities } from './deploymentApplications.js'
import { deploymentModel, deploymentModelAccess, type ChatModelPolicy } from './chatModelPolicy.js'
import { conversationThreadCost, makeThreadRolloverDue, makeThreadRolloverNote, makeThreadRolloverTokens, resetConversationThread, ThreadResetError } from './conversationThread.js'
import { llmImageStudioGenerator } from './imageStudioBridge/generator.js'
import { renameChatSpaces } from './fileStorage/chatSpace.js'
import { type ChatOutput, chatFilesPrompt, chatInputImages, isChatMedia, SCREENSHOT_SIDES, listChatFiles, readChatFile } from './fileStorage/chatRead.js'
import type { FileStorageService } from '../../../packages/file-storage/src/service.js'
import { coldStartPrompt, chosenConversation, conversationHistory } from './prompt/coldStart.js'
import { attachmentsExceedExecutorBudget, inlineAttachmentsPrompt } from './prompt/inlineAttachments.js'
import { CHAT_TITLE_INSTRUCTION, chatTitleStream } from './chatTitle.js'
import { clientEvent } from './serviceData.js'
import type { ChatDelegation } from './auth/delegation.js'
import { billingOriginForConversation, capabilityForConversation, CONVERSATION_GONE, TARIFF_DENIED } from './accountAccess.js'
// Процесс-глобальный реестр ходов LLM. Ход привязан к разговору, а не к
// WS-соединению: обновление страницы/обрыв сети его НЕ отменяет — модель
// доигрывает ответ, сервер сам сохраняет его в БД. События хода рассылаются
// всем подключённым клиентам; при (пере)подключении клиент получает снапшот
// активных ходов с накопленным частичным текстом (claude.active).

import { readFileSync } from 'node:fs'
import { rememberPreferences, withUserMemory } from './userMemory.js'
import { answerPreferences, taskContextBlock } from './prompt/contextBlocks.js'
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { MakeService } from '@voicechat/make-contracts'
import { applyMakeFileBlocks, makeFileStreamFilter, makeTextFilesContext, makeToolCaller, makeToolFilesContext } from './makeTextFiles.js'
import { conversationContextUsage } from '@voicechat/shared'
import { leanOmissions, makeFlow, makeFlowClient } from './makeFlow.js'
import { instructionsForMakeTesting, turnChatInstructions } from './prompt/chatInstructionFilter.js'
import { applyRequiredOnly, compileModeContext, fixedSources, routeSelection, studioDefaults } from './prompt/modeAssembly.js'
import { threadPrompt } from './prompt/threadContext.js'
import { requestLayout } from './prompt/requestOrder.js'
import { TurnVariables } from './studio/turnVariables.js'
import { StudioVariables } from './studio/variables.js'
import { turnMode } from './prompt/capabilitySource.js'
import { studioDispatch } from './studio/routing.js'
import { dispatchCapabilities, dispatcherApplies, dispatcherModel, dispatcherNotice, dispatchSkipDecision } from './prompt/dispatcher.js'
import { DEFAULT_SETTINGS, type CapabilitySelection, type PlanForecast, type TurnDispatch, type TurnPlan } from '@voicechat/shared'
import { asksToWait, forecastPlan, namesPlan } from './roles/forecast.js'
import { SISLEXA_OPERATOR_MODE_ID, outlineText, skillText, MACHINE_STAND_HINT, resolveModeGraph, CLAUDE_MODELS, CODEX_MODELS, type ChatStorageBinding, codexTurnUsage, codexTurnCostUsd, effectiveChatInstructions, stripDisabledInstructionBlocks, parseTaskLaunchRequest, resumeSessionIdFor, buildPrompt, designPromptLines, makeDesignPreviewUrl, firstAllowedProvider, isProviderAllowed, modelChosen, claudeModelAlias, normalizeClaudeModel, parseImages, type ActiveTurn, type ClaudeInitInfo, type ClaudeLogEntry, type Message, type ServerMessage, type SttSegmentWire, type TurnMeta, type TurnRequestInfo, type TurnUsage, type LlmAttachment, type LlmProvider, type WidgetAssistantContext, toolNameForContextId, instructionContextId, effectiveDisabledContext, REQUIRED_ONLY_CONTEXT_ID, isChromiumReaderConversation, type Conversation, isWorkspaceAssistantMode, sharedModeAvailable } from '@voicechat/shared'
import { type AgentPolicy } from '@sislexa/agent-contracts'
import { followsMakePlan, shouldAutoPlanMake, stripMakeContext, OPERATOR_WITHOUT_PROJECT_NOTE, toolOnlyPermissionMode } from './turnGuards.js'
import type { VoiceChatDb } from './db/database.js'
import { hasImagesToRelocate, relocateImagesToMachine } from './imageRelocate.js'
import { resolveManagedChatStorage } from './uploads.js'
import type { LlmClient, LlmHandle, LlmStreamHandlers } from './claude/types.js'
import type { KnowledgeBaseService } from './kb/types.js'
import { kbViewOf } from './kb/access.js'
import { buildKbAutoContext, kbAutoContextEnabled } from './kb/autoContext.js'
import type { KbUsageTracker } from './kb/usage.js'
import { WebApprovals } from './mcp/webRequest.js'
import { WEB_RULE, type WebGrantFactory } from './mcp/webMcp.js'
import { VIDEO_INSTRUCTION_CONTEXT_ID, VIDEO_MODE_CONTEXT_ID } from '@voicechat/shared'
import { asksForMedia, withVideoMode } from './prompt/videoMode.js'
import { asksForCameraRecording, needsComputerTools, withComputerMode } from './prompt/computerMode.js'
import { applyChatModes, withChatModes } from './prompt/webMode.js'
import { ACCOUNTING_PENDING_MESSAGE, type ChatAccounting } from './billing/chatAccounting.js'
import type { LlmBillingSession } from '@voicechat/shared'
import { schemaDependencies } from './studio/freshness.js'
import { catalogSize, sourceRevision } from './llm/catalogSize.js'
import { promptSizeFailure, THREAD_BUSY_MESSAGE } from './llm/sinks.js'

/**
 * Tool-free turns (Chat, Required, text-only deployments): without it a model asked for something
 * only a tool could do answers with made-up tool calls instead of text.
 */
/**
 * A workspace prompt starts with the user's message and continues with tens of kilobytes of
 * instructions and hints. Without this line smaller models answered a short statement («запомни
 * решение…», «даю разрешение…») with «готов работать»: they read it as part of the rules.
 * Laboratory runs on production, 2026-12-24: 0 of 6 without the mark, 12 of 12 with it.
 */
// The wording is the measured one. A variant that added «всё, что идёт после него, — контекст» made
// models treat the message itself as context (failures on three of four models).
// It must not start with a dash: the runner passes the prompt to Claude CLI as an argument, and
// 0.1.782 with a leading «---» stopped every Claude workspace turn («unknown option») until rollback.
export const USER_MESSAGE_MARK = 'Сообщение пользователя. Это текущая задача: ответь на него и выполни то, о чём в нём сказано.'

/**
 * A cold-start prompt carries the whole history first and tens of kilobytes of rules after it, so the
 * current message sits in the middle. On production (2026-12-25) a local model then answered an earlier
 * request or described actions it never took. The message is repeated as the last block of the prompt.
 */
export const CURRENT_MESSAGE_TAIL = 'Выше — история разговора и правила. Ответы на более ранние сообщения уже даны, не возвращайся к ним. Текущее сообщение пользователя, на которое нужно ответить сейчас:'
const CURRENT_MESSAGE_TAIL_CHARS = 4_000
/**
 * A first message has no history, yet a mode can put 30–140 KB of rules after it. Measured on a local
 * model (2026-12-27, 108 KB of rules, two runs of 4 interface tasks): 3 and 5 of 17 defects found without
 * the repeated message, 9 and 10 with it.
 */
const RULES_BEFORE_TAIL_CHARS = 8_000
export function currentMessageTail(text: string, scenarioTitle?: string): string {
  const message = text.trim()
  if (!message || message.length > CURRENT_MESSAGE_TAIL_CHARS) return ''
  return `${CURRENT_MESSAGE_TAIL}\n${message}` + (scenarioTitle
    ? `\n\nДля него выбран сценарий «${scenarioTitle}»: выполни его шаги по порядку, начиная с первого, вызовами инструментов.` : '')
}

const TOOL_FREE_PREFIX = 'В этом ходе у тебя нет инструментов, доступа к файлам и командной строке. Отвечай только текстом и не изображай вызовы инструментов (invoke, Bash, Read и подобные); '
export const TOOL_FREE_TURN_HINT = TOOL_FREE_PREFIX + 'если просьба требует инструмента — скажи об этом и ответь текстом, насколько возможно.'

/**
 * Earlier answers of a conversation can belong to other models. Without its own name a model takes them for its own words:
 * Qwen and Inkling introduced themselves as Claude after one answer of Sonnet (sislexa.by, 2026-12-30).
 */
export function modelNameHint(provider: LlmProvider, model: string): string {
  const known = provider === 'claude' ? CLAUDE_MODELS.find(item => item.id === model || item.cliId === model) : undefined
  const label = known?.label.split(' — ')[0] ?? model
  const name = /^(Opus|Sonnet|Haiku|Fable) /.test(label) ? 'Claude ' + label : label
  const host = model.endsWith('-direct') || label.startsWith('Gemma ') ? ', её предоставляет Sislexa' : ''
  return `Сейчас отвечает модель ${name}${host}. Прежние ответы в беседе могли дать другие модели: не приписывай себе их имя и разработчика. Говори о модели, только если спросят.`
}

/** Встроенные инструменты Claude CLI, запрещённые в «только Make» (roadmap-3 п.2): у пользователя без машины не должно быть shell и файлов сервера. */
export const MAKE_ONLY_DISALLOWED_TOOLS = ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read', 'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch', 'Task', 'TodoWrite', 'KillShell', 'BashOutput']

/**
 * Claude Code cannot resume a session its profile does not hold. A model API stand meets this after
 * its provider changed: the stored session belongs to the previous provider's runner.
 */
export function isLostClaudeSession(message: string): boolean {
  return /no conversation found/i.test(message)
}

/** Codex cannot resume a thread whose rollout is gone; such a turn must start a new thread. */
export function isLostCodexThread(message: string): boolean {
  return /no rollout found for thread id|thread\/resume failed/i.test(message)
}

/** Навыки, которые реально передаются исполнителю после контекстных тумблеров. */
export function enabledContextSkills(skillNames: string[], disabledContext: Iterable<string>): string[] {
  const disabled = new Set(disabledContext)
  return skillNames.filter((name) => !disabled.has(`skill-${encodeURIComponent(name)}`))
}

export interface TurnManagerDeps {
  rolesMode?: boolean
  rolesExecute?: boolean
  rolesWrite?: boolean
  planRuntime?: import('./roles/workspace.js').PlanRuntime
  rolesParallel?: number
  /** `provider:model` for read-only plan stages. */
  rolesReadModel?: string
  /** Code of a stand for the one-call edit (roles/codeChange.ts). */
  standCode?: StandCodeAccess
  rolesRequireApproval?: boolean
  availability?: ModelAvailability
  chatModels?: ChatModelPolicy
  chatTextOnly?: boolean
  /** Disable workspace tools when using the upstream model API. */
  siteTariffs?: ReturnType<typeof import('./billing/siteTariffs.js').registerSiteTariffs>
  checkChatLimits?: (login:string,session:LlmBillingSession | undefined)=>Promise<string | undefined>
  chatModelApi?: boolean
  webGrant?: WebGrantFactory
  modelApiWeb?: boolean
  /** How often and how long a stopped model API answer asks the provider for its actual cost. */
  stoppedCostPollMs?: number
  stoppedCostWaitMs?: number
  /**
   * Model API stand: true while the provider relays this deployment's tools (llm/toolTransitClient.ts).
   * Workspace turns then keep their MCP tools; without it the stand is text-only.
   */
  modelApiTools?: () => boolean
  /** The wait before the one repeat of a turn the provider refused for too many requests. */
  busyPauseMs?: number
  deployment?: import('@voicechat/shared').DeploymentManifest
  delegation?: ChatDelegation
  accounting?: ChatAccounting
  db: VoiceChatDb
  claude: LlmClient
  /** Альтернативный движок Codex (используется при settings.llmProvider='codex'). */
  codex?: LlmClient
  conversationSummary?: { consider(userId: string, conversationId: string, stages?: TurnStages): void; refresh?(userId: string, conversationId: string, stages?: TurnStages): Promise<Conversation | null> }
  /** Клиент конкретного исполнителя из реестра. */
  engineClient?: (engine: { id: string; kind: 'claude' | 'codex'; baseUrl: string; token: string }) => LlmClient
  /** Поиск компактного контекста проекта перед ходом. */
  kb?: KnowledgeBaseService
  /** Телеметрия обращений к БЗ (авто-инъекция и вызовы модели); undefined — не считаем. */
  kbUsage?: KbUsageTracker
  /**
   * База URL MCP-эндпоинта базы знаний (с секретом k). Подключается и в ходе БЕЗ
   * машины: БЗ read-only и не зависит от агента.
   */
  kbMcpBaseUrl?: string
  /** Инструмент БЗ включён администратором (config.kbToolEnabled). */
  kbToolEnabled?: boolean
  /** Брокер токенов инструмента БЗ: токен живёт ровно один ход. */
  kbTool?: {
    register(token: string, entry: {
      userId: string
      conversationId: string
      projectId: string | null
      turnId: string
      onSkillLoaded?: (id: string, text: string) => void
      pageCheck?: () => StageTool | undefined
      research?: () => StageTool | undefined
      disabledTools?: Array<'search' | 'document' | 'topics'>
      runtimeContext?: {
        projectName?: string
        projectGitUrl?: string | null
        llm?: { provider: string; model: string; engineId: string | null; source: 'conversation' | 'project' | 'user' }
        userSettings?: Record<string, unknown>
      }
    }): void
    unregister(token: string): void
  }
  chatFileStorage?: FileStorageService
  historyMcpBaseUrl?: string
  historyTool?: {
    register(token: string, entry: import('./mcp/historyMcp.js').HistoryTurnEntry): void
    unregister(token: string): void
  }
  /**
   * База URL MCP-эндпоинта действий веб-превью (с секретом k). Только для хода
   * разговора: действия транслируются подключённым клиентам пользователя.
   */
  previewMcpBaseUrl?: string
  /** База URL MCP-эндпоинта консоли (с секретом k); ход адресуется query `conv`. */
  consoleMcpBaseUrl?: string
  /** База URL MCP-эндпоинта Make (с секретом k); ход адресуется query `conv` и `turn`. */
  measureToolCatalog?: boolean
  makeMcpBaseUrl?: string
  /** Transport of Core's own Make tool calls on a model API stand; tests replace it. */
  makeToolFetch?: typeof fetch
  /** Per-turn MCP URL of an external application signed for this core (deployment-profiles B17). */
  externalMcpUrl?: (application: import('@voicechat/shared').ApplicationId, context: { userId: string; conversationId: string; turnId?: string }) => string | undefined
  /** Base URL for Image Studio tools; the current user and conversation are appended per turn. */
  imageStudioMcpBaseUrl?: string
  /** База URL MCP-эндпоинта канбана (с секретом k); ход адресуется query `conv` и `turn`. */
  kanbanMcpBaseUrl?: string
  /** Снимок «что открыто» для инструментов канбана: пишется на старте хода. */
  widgetContexts?: { remember(conversationId: string, turnId: string, context: WidgetAssistantContext): void }
  /** Make глазами хода: контекст проекта в промпт, снимок «До правок» для meta, scope-источники рана (make/service.ts). */
  make?: Pick<MakeService, 'promptContext' | 'browserTarget' | 'turnSnapshot' | 'taskSources' | 'workspaceFocus'>
  /** Контекст студии картинок: список галереи + правило показа результата. */
  studioContext?: (conversationId: string) => Promise<string>
  /** Подписанные токены ходов для инструментов превью (`reader/turnToken.ts`): проверяет их любой процесс. */
  previewTurns?: { issue(entry: { userId: string; conversationId: string }): string }
  /** Why the preview panel of a conversation cannot act now; undefined when it answers. */
  previewState?: (userId: string, conversationId: string) => Promise<{ problem?: string; fact?: string } | undefined>
  /** Резолв id вложения → локальный путь либо уже прочитанные байты с машины. */
  resolveUpload?: (id: string, userId: string, options?: { conversationId: string; storageTools: boolean; remoteFiles?: boolean }) => string | LlmAttachment | null | undefined | Promise<string | LlmAttachment | null | undefined>
  /** Короткоживущий контекст вложений для бинарного remote:image. */
  remoteFileTool?: {
    register(token: string, attachments: Array<{ path: string; name: string; uploadId?: string; dataBase64: string }>, scope?: import('./mcp/remoteScreenMcp.js').ScreenTurn): void
    unregister(token: string): void
  }
  /** Онлайн-статус и политика машин-агентов (для проброса Bash на клиента). */
  agents?: {
    isOnline(id: string): boolean
    /** Подождать возврата офлайн-машины перед сохранением файлов (см. registry.waitForOnline). */
    waitOnline?(id: string): Promise<boolean>
    nameOf(id: string): string | undefined
    policyOf(id: string): AgentPolicy | undefined
    /** Файловые операции машины — нужны, чтобы переложить туда картинки хода. */
    fsList?(id: string, path: string): Promise<{ root: string; entries?: import('@sislexa/agent-contracts').FsEntry[] }>
    fsRead?(id: string, path: string): Promise<{ dataBase64?: string }>
    fsMkdir?(id: string, path: string): Promise<unknown>
    fsWrite?(id: string, path: string, dataBase64: string): Promise<unknown>
  }
  /** Чтение файла картинки с диска сервера или из профиля исполнителя. */
  readServerFile?: (userId: string, path: string) => Promise<{ name: string; dataBase64: string } | null>
  /**
   * Студия картинок: положить изображения из ответа ассистента в галерею
   * разговора вида images. Пути — из fenced-блоков image финального текста;
   * ошибки чтения глотаются в реализации: ход не должен падать из-за галереи.
   */
  captureStudioImages?: (userId: string, conversationId: string, finalText: string) => Promise<void>
  /** Привязка чата к хранилищу машины по умолчанию (Sislexa), если её ещё нет. */
  ensureChatStorage?: (userId: string, conversationId: string, machineId: string) => Promise<ChatStorageBinding | null>
  /** Системный preflight общей main-копии проекта перед запуском модели. */
  ensureProjectMainCurrent?: (args: { userId: string; projectId: string; conversationId: string; agentId: string; path: string; branch: string; gitUrl?: string | null }) => Promise<{ baseSha: string; autoHealed?: string }>
  /** База URL MCP-эндпоинта remote-bash (с секретом k); undefined — проброс выключен. */
  mcpBaseUrl?: string
  /** Источник времени (для детерминированных тестов). */
  now?: () => number
  /** Только подтверждённая auth-ошибка хода меняет единое auth-состояние. */
  onAuthError?: (userId: string, provider: LlmProvider, message: string) => void
  /** A turn ended with a runner error; server-side callers that wait for its reply stop waiting. */
  onTurnError?: (userId: string, conversationId: string, message: string) => void
  /** The full answer of a user's own turn is stored. */
  onAnswerSaved?: (userId: string, conversationId: string, turnId: string) => void
}

export interface ProjectMainIdentity {
  projectId: string
  machineId: string
  storageId: string
}
export interface ProjectMainSnapshot {
  baseSha: string
  path: string
  release(): void
}
export interface ProjectMainRefreshAdapter {
  refresh(identity: ProjectMainIdentity, signal?: AbortSignal): Promise<{ baseSha: string; path: string }>
}

/** Fair process-wide reader/writer coordination for the shared managed main checkout. */
export class ProjectMainSnapshotCoordinator {
  private entries = new Map<string, {
    readers: number
    writer: boolean
    pendingWriter: boolean
    refresh: Promise<{ baseSha: string; path: string }> | null
    changed: Promise<void>
    wake: () => void
  }>()
  constructor(private adapter: ProjectMainRefreshAdapter) {}
  private entry(identity: ProjectMainIdentity) {
    const key = [identity.projectId, identity.machineId, identity.storageId].join('\u0000')
    let state = this.entries.get(key)
    if (!state) {
      let wake = () => {}
      const changed = new Promise<void>((resolve) => { wake = resolve })
      state = { readers: 0, writer: false, pendingWriter: false, refresh: null, changed, wake }
      this.entries.set(key, state)
    }
    return state
  }
  private notify(state: ReturnType<ProjectMainSnapshotCoordinator['entry']>) {
    state.wake()
    let wake = () => {}
    state.changed = new Promise<void>((resolve) => { wake = resolve })
    state.wake = wake
  }
  private async wait(state: ReturnType<ProjectMainSnapshotCoordinator['entry']>, predicate: () => boolean, signal?: AbortSignal) {
    while (!predicate()) {
      if (signal?.aborted) throw signal.reason ?? new Error('Операция отменена')
      await state.changed
    }
  }
  private refresh(identity: ProjectMainIdentity, signal?: AbortSignal) {
    const state = this.entry(identity)
    if (state.refresh) return state.refresh
    state.pendingWriter = true
    const operation = (async () => {
      await this.wait(state, () => state.readers === 0 && !state.writer, signal)
      state.writer = true
      state.pendingWriter = false
      try { return await this.adapter.refresh(identity, signal) } finally {
        state.writer = false
        this.notify(state)
      }
    })()
    state.refresh = operation
    void operation.finally(() => {
      if (state.refresh === operation) state.refresh = null
      this.notify(state)
    }).catch(() => {})
    return operation
  }
  async acquireReadSnapshot(identity: ProjectMainIdentity, signal?: AbortSignal): Promise<ProjectMainSnapshot> {
    const state = this.entry(identity)
    const refreshed = await this.refresh(identity, signal)
    await this.wait(state, () => !state.writer && !state.pendingWriter, signal)
    state.readers++
    let released = false
    return { ...refreshed, release: () => {
      if (released) return
      released = true
      state.readers--
      this.notify(state)
    } }
  }
  invalidateProjectMain(identity: ProjectMainIdentity, signal?: AbortSignal) {
    return this.refresh(identity, signal)
  }
}

/** Запрос нового хода (соответствует клиентскому claude.send). */
async function loadAttachment(
  source: string | LlmAttachment | null | undefined | Promise<string | LlmAttachment | null | undefined>
): Promise<LlmAttachment | null> {
  const resolved = await source
  if (!resolved) return null
  if (typeof resolved !== 'string') return resolved
  try {
    return {
      serverPath: resolved,
      runnerName: basename(resolved),
      dataBase64: readFileSync(resolved).toString('base64')
    }
  } catch {
    return null
  }
}

export interface StartTurnRequest {
  reservedTurnId?: string
  onStartAccepted?: () => void | Promise<void>
  onStartRejected?: (code: string, message: string) => void
  answerWithModel?: { messageId: string }
  runPlan?: { messageId: string; retry?: string[]; skip?: string[] }
  dispatch?: import('@voicechat/shared').DispatchRecheckRequest
  /** Internal origin marker for skipped dispatch diagnostics only. */
  labRun?: boolean
  /** A background repeat: the service pays for it, and the user gets no events of it. */
  servicePaid?: boolean
  /** The conversation that owns the attachments of a repeated request. Set only by the laboratory runner. */
  attachmentSource?: string
  /** An attempt with files that must take the one-call change. */
  labDirect?: boolean
  onLabRoles?: (details: NonNullable<import('@voicechat/shared').LabRunResult['roles']>, costUsd?: number) => void
  /** Prior messages in the dispatched cold prompt, excluding the current user request. */
  onHistorySent?: (count: number) => void
  /** Internal lab observer, called before the final message becomes visible. */
  onLimitReached?: () => void
  onClaimCheck?: (value: import('@voicechat/shared').ClaimCheck) => void
  thin?: true
  delegation?: import('@voicechat/shared').ChatDelegationReference
  billingSession?: LlmBillingSession
  /** Владелец разговора (логин пользователя) — для изоляции данных. */
  userId: string
  conversationId: string
  /** Сохранённое пользовательское сообщение — идемпотентность очереди. */
  messageId?: string
  /** Internal queue dispatch marker; never accepted from the public WS request. */
  fromQueue?: boolean
  /** Server-generated continuation carried by the existing queue payload. */
  resumeTurn?: ResumeTurn
  /** Assistant message ID from a submitted form or explicit queue selection. */
  answerQuestionId?: string
  queueOnly?: boolean
  segments: SttSegmentWire[]
  attachments?: string[]
  verbose?: boolean
  /** Цель конкретного сообщения: id, null — сервер, 'none' — запрет команд. */
  execTarget?: string | null
  /** Ход-исправление грязной копии: системный preflight пропускается. */
  skipProjectSync?: boolean
  /** Безопасный снимок виджета; принимается только служебным чатом ассистента. */
  assistantContext?: WidgetAssistantContext
}

type QueueFrame = Extract<ServerMessage, { t: 'claude.queue' }>
type QueueSink = (frame: QueueFrame) => void

export interface TurnManager {
  readonly labRolesEnabled?: boolean
  /** Запустить ход в разговоре (прежний ход этого разговора отменяется). */
  start(req: StartTurnRequest): Promise<void>
  /** Отменить ход разговора; без conversationId — все активные ходы. */
  cancel(conversationId?: string): Promise<void>
  editQueued(userId: string, conversationId: string, id: string, text: string, segments: SttSegmentWire[]): Promise<void>
  deleteQueued(userId: string, conversationId: string, id: string): Promise<void>
  reorderQueued(userId: string, conversationId: string, ids: string[]): Promise<void>
  sendQueuedNow(userId: string, conversationId: string, id: string): Promise<void>
  queueControl(userId: string, request: import('@voicechat/shared').QueueControlRequest): Promise<void>
  queueSnapshot(userId: string, conversationId: string, send: QueueSink): Promise<void>
  resumeQueues(userId: string, send?: QueueSink): Promise<void>
  /** Resume queues paused only because the previous public chat turn of this billed subject was not settled yet. */
  resumeAfterAccounting(subject: string): Promise<void>
  /**
   * Подписка на события ходов (token/done/error/log). Слушатель получает id
   * владельца хода — сессия форвардит клиенту только события своего пользователя.
   */
  publishPlan?(userId: string, conversationId: string, turnId: string, run: NonNullable<TurnMeta['planRun']>): void
  subscribe(listener: (m: ServerMessage, ownerUserId: string) => void): () => void
  /** Снапшот активных ходов пользователя (для claude.active при подключении). */
  active(userId: string): ActiveTurn[]
  resetThread(userId: string, conversationId: string, summarize?: boolean): Promise<import('@voicechat/shared').ConversationThreadResetResponse | null>
  /**
   * Остановка сервера (деплой/SIGTERM): отменить активные ходы и сохранить их
   * накопленный частичный текст в БД с пометкой interrupted — иначе рестарт
   * теряет уже набранную часть ответа.
   */
  flushInterrupted(): Promise<void>
  /**
   * Дождаться хвостов ходов: сохранения ответа и продвижения очереди после done.
   * После круга 3 они асинхронны — тест (или остановка сервера) не должен закрывать
   * БД, пока хвост пишет в неё.
   */
  idle(): Promise<void>
}

type StageToolHandle = ReturnType<typeof createStageTool>

// Разбор сохранённого resume-id живёт в `@voicechat/shared` (`resumeSessionIdFor`):
// снимок контекста показывает по нему, пересобирается ли история.

/** Краткое описание политики машины для системного промпта Claude. */
function policySummary(p: AgentPolicy, selectedSkills?: string[], plan = false): string {
  const parts: string[] = []
  if (p.allowedDirs.length) parts.push(`Работай только в каталогах: ${p.allowedDirs.join(', ')}.`)
  parts.push(
    p.allowNetwork
      ? 'Доступ в сеть разрешён.'
      : 'Доступ в сеть запрещён — не используй curl/wget/ssh и подобное.'
  )
  // Codex describes its own sandbox as read-only, and the model then refused allowed edits untried.
  parts.push(
    !p.allowWrite ? 'Изменение файлов запрещено — только чтение.' : plan ? 'Изменение файлов разрешено.'
      : 'Изменение файлов на машине разрешено: remote:edit и remote:bash. Песочница «только чтение», о которой может сообщать среда, относится лишь к её локальным файлам; не сообщай о запрете записи, пока такой вызов не отклонён.'
  )
  if (p.denyPatterns.length) parts.push(`Запрещённые паттерны команд: ${p.denyPatterns.join(', ')}.`)
  if (p.allowPatterns.length) parts.push(`Разрешены только команды: ${p.allowPatterns.join(', ')}.`)
  const skills = selectedSkills === undefined
    ? p.skills
    : p.skills.filter((skill) => selectedSkills.includes(skill.name))
  if (skills.length) {
    parts.push(`Навыки этого разговора: ${skills.map((s) => `«${s.name}» → ${s.command}${s.description ? ` (${s.description})` : ''}`).join('; ')}.`)
  } else if (selectedSkills !== undefined) {
    parts.push('Для этого разговора навыки не выбраны.')
  }
  return `Политика машины: ${parts.join(' ')}`
}

/**
 * Суммарный вход хода: обычный ввод плюс токены кэша. Разложить его на «сколько
 * от БЗ» нельзя (CLI отдаёт итог по промпту) — число нужно как контекст рядом с
 * оценкой БЗ, а не как её замена.
 */
const CLOSE_FORM = 'Закрыть без ответа'
export const INTERRUPTED_BY_RESTART = 'Ответ прерван перезапуском сервера: текста ещё не было. Уже выполненные действия сохранились, напишите «продолжай», чтобы закончить.'

function turnInputTokens(meta: TurnMeta): number | null {
  const sum = (meta.inputTokens ?? 0) + (meta.cacheReadTokens ?? 0) + (meta.cacheCreationTokens ?? 0)
  return sum > 0 ? sum : null
}

const TURN_START_TIMEOUT_MS = 90_000
const TOOL_CHANNEL_WAIT_MS = 20_000
/** The model reads this again at every step of the turn; a paired run of 2026-12-29 sent 50 KB of history to a request that needed none of it. */
const ROLES_HISTORY_CHARS = 12_000
const SHORT_HISTORY_HINT = 'Ниже только последние сообщения беседы. Если для ответа нужно сказанное раньше, найди это через history_search и прочитай через history_get, не переспрашивай.'

class TurnStartTimeout extends Error {}

interface TurnState {
  operatorResume?: () => ResumeTurn | undefined
  releaseCatalog?: () => void
  releaseBuiltins?: () => void
  limitTimer?: ReturnType<typeof setTimeout>
  startupTimer?: ReturnType<typeof setTimeout>
  handle: LlmHandle
  modelAttempt?: ModelAttempt
  partial: string
  verbose: boolean
  /** Владелец хода (для фильтрации broadcast/active по пользователю). */
  userId: string
  /** Активность хода (для подробного вида сообщения); собирается всегда. */
  activity: ClaudeLogEntry[]
  /** Накопленные счётчики токенов хода (живой счётчик под сообщением). */
  usage?: TurnUsage
  roleUsage?: TurnMeta
  planRun?: TurnMeta['planRun']
  journal?: PlanJournal
  planWork?: Promise<RoleRoute>
  claudeSessionId?: string
  /** Ход завершён (done/error/flush) — поздние события CLI игнорируются. */
  done: boolean
  /** Контекст хода — чтобы flushInterrupted мог сохранить прерванный ответ. */
  provider: 'claude' | 'codex'
  model: string
  /** Real Claude model id from `system/init`; the alias stays in `model`. */
  resolvedModel?: string
  startedAt: number
  lastActivityAt: number
  requestInfo: TurnRequestInfo
  execTarget: string | null
  /** id хода: связывает обращения к БЗ с сохранённым сообщением и usage. */
  stages: TurnStages
  turnId: string
  /** Токен MCP-инструмента БЗ этого хода (снимается при завершении/отмене). */
  kbToolToken: string | null
  historyToolGrantId: string | null
  closeWeb?: () => void
  closeStageTools?: () => void
  /** Remembers the files as the turn left them: later edits of the user must not look like its work. */
  keepFiles?: () => void
  /** Токен бинарного файлового контекста remote:image. */
  remoteFileToken: string | null
  source: StartTurnRequest
  /** Stop pauses public chat output and its queue until the paid execution settles. */
  backgroundStop?: boolean
}

/** Кэп на число записей активности, хранимых у одного хода. */
const ACTIVITY_CAP = 500

type LiveProgress = Pick<import('@voicechat/shared').HttpTurnState, 'stage' | 'tools' | 'text' | 'startedAt' | 'costUsd'>

/** Scoped to one manager. No event history or completed answers are retained. */
export class TurnProgress {
  private readonly listeners = new Set<(userId: string, conversationId: string, turnId?: string) => void>()
  constructor(private readonly lookup: (id: string) => Pick<TurnState, 'userId' | 'turnId' | 'stages' | 'partial' | 'usage' | 'roleUsage'> | undefined) {}

  subscribe(userId: string, conversationId: string, turnId: string, wake: () => void) {
    const listener = (owner: string, id: string, changedTurn?: string) => {
      if (owner === userId && id === conversationId && (!changedTurn || changedTurn === turnId)) wake()
    }
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  changed(userId: string, conversationId: string, turnId?: string) {
    for (const listener of this.listeners) listener(userId, conversationId, turnId)
  }

  live(userId: string, conversationId: string, turnId: string): LiveProgress | undefined {
    const turn = this.lookup(conversationId)
    if (turn?.userId !== userId || turn.turnId !== turnId) return
    return {
      ...turn.stages.progress(), text: turn.partial, startedAt: turn.stages.startedAt,
      costUsd: withRoleSpend(turn.usage ?? {}, turn.roleUsage).costUsd ?? null
    }
  }
}

export function createTurnManager(deps: TurnManagerDeps): TurnManager & {
  progress: TurnProgress
  countUserTurns(operatorId: string): number
  userTurns(operatorId: string): import('./operator/deployTurns.js').DeployTurn[]
  holdStarts(): () => void
  dispatchNext(userId: string, conversationId: string): Promise<void>
  cancelOperatorChat(conversationId: string, messageId: string | null): Promise<void>
  busy(conversationId: string): boolean
  resumeDeploymentQueue(): Promise<void>
  notifyShip(userId: string, conversationId: string, text: string): Promise<void>
  interruptOperator(userId: string, conversationId: string, turnId: string): {
    resumeTurn: ResumeTurn; execTarget: string | null; release(): void
  } | undefined
  cancelActive(userId: string, conversationId: string, turnId: string): Promise<void>
} {
  const listeners = new Set<(m: ServerMessage, ownerUserId: string) => void>()
  const webApprovals = new WebApprovals()
  const turns = new Map<string, TurnState>()
  // Закрывает async-окно подготовки prompt/вложений до появления TurnState.
  const starting = new Map<string, AbortController | null>()
  type TurnIdentity = Pick<StartTurnRequest, 'userId' | 'conversationId' | 'messageId' | 'labRun'>
  const admitting = new Set<TurnIdentity>()
  const admittedAt = new WeakMap<TurnIdentity, number>()
  let deploymentHolds = 0
  async function resumeDeploymentQueue() {
    for (const row of await deps.db.chat.deploymentQueue()) await dispatchNext(row.user_id, row.conversation_id)
  }
  async function notifyShip(userId: string, conversationId: string, text: string) {
    const message = await deps.db.chat.addMessage(userId, conversationId, 'ai', text, timeHHMM())
    broadcast({ t: 'chat.message', conversationId, message }, userId)
  }
  function userTurns(operatorId: string) {
    const result = new Map<string, import('./operator/deployTurns.js').DeployTurn>()
    const include = (request: TurnIdentity, turn?: TurnState) => {
      const { userId, conversationId } = request
      if (userId === operatorId || request.labRun || result.has(conversationId)) return
      const startedAt = admittedAt.get(turn?.source ?? request) ?? turn?.startedAt ?? now()
      result.set(conversationId, { userId, conversationId, startedAt, lastActivityAt: turn?.lastActivityAt ?? startedAt })
    }
    for (const turn of turns.values()) include(turn.source, turn)
    for (const request of saving.values()) include(request, request.turn)
    for (const request of admitting) include(request)
    for (const request of queueStarting.values()) include(request)
    return [...result.values()]
  }
  const saving = new Map<string, TurnIdentity & { turn?: TurnState }>()
  const preparing = new Map<string, Pick<TurnState, 'userId' | 'turnId' | 'stages' | 'partial'> & {
    done: Promise<void>
  }>()
  const progress = new TurnProgress(id => turns.get(id) ?? saving.get(id)?.turn ?? preparing.get(id))
  /** Public chat queues held only until the previous turn is settled: conversation → Core user and billed subject. */
  const accountingPaused = new Map<string, { userId: string; subject: string }>()
  // Короткое окно атомарной замены хода через «Отправить сейчас»: повторная
  // команда не должна успеть продвинуть другой элемент очереди.
  const restarting = new Set<string>()
  // Завершённые ходы, чьё сохранение в БД ещё в полёте (перекладка картинок —
  // сетевой шаг). Держим их отдельно от активных `turns`, чтобы flushInterrupted
  // при остановке сервера успел сохранить готовый ответ, если async-запись не
  // завершилась (иначе последнее сообщение модели теряется без следа).
  const pendingSaves = new Set<() => void>()
  /** Незавершённые хвосты ходов (persist → dispatchNext) — для idle(). */
  const inflight = new Set<Promise<unknown>>()
  const track = (p: Promise<unknown>): void => {
    const chain = p.catch(() => {})
    inflight.add(chain)
    void chain.finally(() => inflight.delete(chain))
  }
  const now = deps.now ?? (() => Date.now())
  const availability = deps.availability ?? new ModelAvailability(now)

  function broadcast(m: ServerMessage, ownerUserId: string): void {
    // Admission failures have no assistant message for Lab to poll.
    if (m.t === 'claude.error' && m.conversationId && labEffects(m.conversationId))
      deps.onTurnError?.(ownerUserId, m.conversationId, m.message)
    if ('conversationId' in m && m.conversationId && labEffects(m.conversationId)?.liveReads) return
    if (m.t === 'claude.queue' || m.t === 'claude.usage' || m.t === 'claude.error')
      if (m.conversationId) progress.changed(ownerUserId, m.conversationId, m.t === 'claude.usage' ? turns.get(m.conversationId)?.turnId : undefined)
    for (const l of listeners) l(m, ownerUserId)
  }

  async function readQueue(userId: string, conversationId: string, published?: Message, removedMessageIds?: string[]): Promise<QueueFrame> {
    const waitingForUser = Boolean(await deps.db.chat.pendingUserInput(userId, conversationId))
    const preferences = await deps.db.chat.queuePreferences(userId, conversationId)
    const items = await deps.db.chat.listQueuedTurns(userId, conversationId)
    const paused = waitingForUser || await deps.db.chat.isTurnQueuePaused(userId, conversationId)
    const approvalId = !published && !preferences.autoSend && !preferences.waiting && !paused &&
      !turns.has(conversationId) && !starting.has(conversationId) && !saving.has(conversationId) && !queueStarting.has(conversationId)
      ? items.find(item => item.status === 'queued')?.id : undefined
    return {
      t: 'claude.queue',
      conversationId,
      // Keep editable text and preview references, never the image editor's mask.
      items: items.map(item => item.attachmentDetails ? {
        ...item, attachmentDetails: item.attachmentDetails.map(({ retouch: _retouch, ...preview }) => preview)
      } : item),
      paused,
      control: { ...preferences, ...(approvalId ? { approvalId } : {}) },
      // A queue held only for the previous answer's cost is waiting, not failed.
      ...(waitingForUser ? { pauseReason: 'user-input' as const } : accountingPaused.has(conversationId) ? { pauseReason: 'accounting' as const } : {}),
      ...(published ? { published } : {}),
      ...(removedMessageIds?.length ? { removedMessageIds } : {})
    }
  }

  async function emitQueue(userId: string, conversationId: string, published?: Message, removedMessageIds?: string[]): Promise<void> {
    broadcast(await readQueue(userId, conversationId, published, removedMessageIds), userId)
  }

  /** Время сообщения в формате ленты (HH:MM), как у клиента. */
  function timeHHMM(): string {
    const d = new Date(now())
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }

  async function performThreadReset(userId: string, conversationId: string, summarize: boolean, note?: string, stages?: TurnStages): Promise<Conversation | null> {
    const refresh = deps.conversationSummary?.refresh
    const conversation = await resetConversationThread(deps.db, refresh ? { refresh: (owner: string, id: string) => refresh(owner, id, stages) } : undefined, userId, conversationId, summarize, note)
    if (conversation) {
      const page = await deps.db.chat.pageMessages(userId, conversationId, 1)
      const note = page?.messages.at(-1)
      if (note) broadcast(await clientEvent(deps.db, userId, { t: 'chat.message', conversationId, message: note }), userId)
      broadcast(await clientEvent(deps.db, userId, { t: 'chat.conversation', conversation }), userId)
    }
    return conversation
  }

  async function resetThread(userId: string, conversationId: string, summarize = true): Promise<import('@voicechat/shared').ConversationThreadResetResponse | null> {
    if (!await deps.db.chat.getConversation(userId, conversationId)) return null
    if (turns.has(conversationId) || starting.has(conversationId) || saving.has(conversationId)) throw new ThreadResetError('turn_active', 409)
    starting.set(conversationId, null)
    try {
      const conversation = await performThreadReset(userId, conversationId, summarize)
      return conversation ? { ok: true, summary: conversation.summary ?? null } : null
    } finally {
      starting.delete(conversationId)
      track(dispatchNext(userId, conversationId))
    }
  }

  const stoppedSiteTurns = new Map<string, string>()
  const settling = new Map<string, Promise<void>>()
  function settleSiteTurn(login: string, turnId: string, usd: number | null) {
    if (!deps.siteTariffs) return
    const write = deps.siteTariffs.settle(turnId, usd)
    settling.set(login, write)
    track(write.then(() => {
      if (settling.get(login) === write) settling.delete(login)
    }, error => console.error('[site-tariffs] settlement failed', turnId, error)))
  }
  const checkingLimits = new Map<string,StartTurnRequest>()
  function queueIdentity({ reservedTurnId, dispatch }: StartTurnRequest) {
    return { ...(reservedTurnId ? { reservedTurnId } : {}), ...(dispatch ? { dispatch } : {}) }
  }

  async function start(req: StartTurnRequest): Promise<void> {
    const { userId, conversationId, messageId } = req
    const delivery = messageId && !req.fromQueue && !req.labRun && !req.answerWithModel && !req.runPlan
    const same = (other?: TurnIdentity) => other?.userId === userId &&
      other.conversationId === conversationId && other.messageId === messageId
    const inFlight = () => same(turns.get(conversationId)?.source) || same(saving.get(conversationId)) ||
      same(queueStarting.get(conversationId))
    // Reserve before the first await, including when two sockets deliver the same frame.
    if (delivery && (inFlight() || [...admitting].some(same))) return
    admittedAt.set(req, now())
    admitting.add(req)
    try {
      if (delivery && (await deps.db.chat.hasQueuedTurnOrAnswer(userId, conversationId, messageId) || inFlight())) return
      const execution = startChecked(req)
      if (req.onStartAccepted) track(execution)
      await execution
    } finally {
      admitting.delete(req)
      if (checkingLimits.get(userId) === req) checkingLimits.delete(userId)
    }
  }
  async function startChecked(req: StartTurnRequest): Promise<void> {
    const lockOwner = req
    let originalRequest = req
    const conversationId = req.conversationId
    const userId = req.userId
    function startError(message: string, code = 'turn_rejected') {
      lockOwner.onStartRejected?.(code, message)
      broadcast({ t: 'claude.error', conversationId, message }, userId)
    }
    async function rejectStart(message: string, persist = false, code?: string): Promise<void> {
      if (originalRequest.fromQueue) await retainFailedQueuedTurn(originalRequest, message)
      else if (persist && !req.labRun && !req.delegation && !req.runPlan && !req.answerWithModel) {
        const id = req.messageId ?? await deps.db.chat.lastUserMessageId(userId, conversationId)
        if (id) {
          const notice = await deps.db.chat.saveStartRejection(userId, conversationId, id, message, timeHHMM())
          if (notice) broadcast({ t: 'chat.message', conversationId, message: notice }, userId)
        }
      }
      startError(message, code)
    }
    if (req.delegation) {
      try {
        if (!deps.delegation || req.delegation.userId !== userId) throw Error('delegation_denied')
        if (req.attachments?.length || req.assistantContext) throw Error('delegation_denied')
        await deps.delegation.authorize(req.delegation, 'execute', conversationId)
        // Applications must use live delegated Billing admission, never the legacy fallback. Core ticket
        // delegations act within the user's own build and follow its billing like the user's own turns.
        if (!deps.accounting && !deps.delegation.referenceTicket(req.delegation)) throw Error('delegation_billing_required')
        req = { ...req, execTarget: 'none', skipProjectSync: true }
      } catch {
        // takeQueuedTurn removes the row before admission. Retain rejected work
        // for explicit recovery, without replacing its original grant reference.
        if (req.messageId) {
          await deps.db.chat.enqueueTurn(userId, conversationId, req.messageId, {
            ...queueIdentity(req), segments: req.segments, attachments: req.attachments, verbose: req.verbose, thin: req.thin,
            execTarget: req.execTarget, assistantContext: req.assistantContext,
            delegation: req.delegation, billingSession: req.billingSession
          }, false)
          await deps.db.chat.markQueuedTurnFailed(userId, conversationId, req.messageId, 'delegation_denied')
        }
        await deps.db.chat.setTurnQueuePaused(userId, conversationId, true)
        await emitQueue(userId, conversationId)
        broadcast({ t: 'claude.error', conversationId, message: 'delegation_denied' }, userId)
        return
      }
    }
    // Заблокированный пользователь не может запускать ходы (страховка сверх WS-гейта).
    const account = await deps.db.identity.getUser(userId)
    if (!account || account.blocked) {
      await rejectStart('Учётная запись недоступна.', true)
      return
    }
    if (req.fromQueue && req.messageId) {
      const scopes = await deps.db.chat.operatorMessageScopes(userId, conversationId, req.messageId)
      if (!scopes.length && 'operatorMessage' in req && req.operatorMessage) {
        await rejectStart('Связь чатов оператора удалена.')
        return
      }
      if (scopes.length) {
        const projects = new Set(await deps.db.projects.listMemberProjectIds(userId))
        if (scopes.some(s => !s.valid || !s.parent_project || !projects.has(s.parent_project) || !projects.has(s.project_id))) {
          await rejectStart('Поручение оператора недоступно. Проверьте проект и мод беседы.')
          return
        }
      }
    }
    const isolation = labEffects(conversationId)
    if (req.labRun && !isolation) throw Error('Missing lab sandbox')
    if (isolation && !req.labRun) throw Error('Lab conversation busy')
    let conv = await deps.db.chat.getConversation(userId, conversationId)
    if (conv?.assistantMode === 'operator' && !await conversationOperatorAllowed(deps.db, userId, conv)) {
      await rejectStart('Режим «Оператор» недоступен: его выдаёт администратор. Выберите другой мод.')
      return
    }
    const accountedTurn = !!deps.accounting && !!conv && !req.servicePaid
    const backgroundStop = !!deps.chatTextOnly && !!conv &&
      deps.accounting?.stopsInBackground(billingOriginForConversation(conv), !!req.delegation) === true
    const entitlements = await deps.db.identity.getAccountAccess(userId, conv?.tenantId)
    if (entitlements && deps.deployment) entitlements.capabilities = effectiveCapabilities(entitlements.capabilities, deps.deployment)
    if (!conv || !entitlements?.capabilities.includes(capabilityForConversation(conv)) || conv.scope === 'kanban' && !entitlements.capabilities.includes('projects.use')) {
      await rejectStart(conv ? TARIFF_DENIED : CONVERSATION_GONE, !!conv)
      return
    }
    const saved = req.runPlan !== undefined ? await savedPlan(deps, req) : undefined
    if (req.runPlan !== undefined && !saved) return rejectStart('plan_not_found')
    if (req.answerWithModel !== undefined || saved) {
      const repeat = await repeatRequest(deps, req)
      if (!repeat) return rejectStart('message_not_found')
      originalRequest = req = repeat
    }
    // Роль observer (auth-roadmap п.17) — только чтение: ходы модели не запускает.
    if (account.role === 'observer') {
      await rejectStart('Роль «наблюдатель» не может запускать ходы модели — попросите администратора выдать роль developer или tester.', true)
      return
    }
    // Месячный лимит расхода LLM (п.17): суммируем стоимость ответов пользователя с начала календарного месяца.
    const accountLimit = async () => {
      if (account.llmLimitUsd === null || account.llmLimitUsd < 0) return
      if (accountedTurn) return 'Для учётной записи установлен денежный лимит. Текущий CLI не поддерживает жёсткий потолок стоимости запроса.'
      const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0)
      const mine = (await deps.db.chat.usageSummary(monthStart.getTime())).find((u) => u.name === userId)
      const spent = mine ? Math.max(mine.totals.costUsd, mine.totals.costFromPrices ?? 0) : 0
      if (spent >= account.llmLimitUsd) {
        return `Достигнут месячный лимит расхода LLM: ${spent.toFixed(2)} из ${account.llmLimitUsd.toFixed(2)}. Лимит обновится первого числа следующего месяца. Лимит меняет администратор.`
      }
    }
    if (!deps.siteTariffs) {
      const refusal = await accountLimit()
      if (refusal) return rejectStart(refusal, true)
    }
    // Delegated requests may trigger a summary before ordinary turn preparation.
    const resume = req.fromQueue ? req.resumeTurn : undefined
    const budget = new TurnBudget(resume)
    const turnId = resume?.turnId ?? req.reservedTurnId ?? randomUUID()
    const attemptEvents = new AttemptEvents()
    const contextCalls = new ContextCalls()
    let historyCapture: ReturnType<typeof deps.db.chat.snapshotHistory> | undefined
    let recent: { id: string; role: import('@voicechat/shared').MessageRole; text: string }[] = []
    const historyAtStart = async () => {
      historyCapture ??= deps.db.chat.snapshotHistory(userId, conversationId, rows => { recent = rows })
      return historyCapture
    }
    let workspace: (() => ReturnType<typeof inventory>) | undefined
    let baseline: Awaited<ReturnType<typeof inventory>> = null
    const enforceSafety = !!isolation || process.env.VC_STUDIO_QUARANTINE === '1'
    const studioInputHash = digest(req.segments.map(s => s.text).join('\n').trim().replace(/\s+/g, ' '))
    let monitoredMode: number | undefined
    let recording: Promise<void> | undefined
    let snapshotRoot: string | undefined
    const version = process.env.VC_RELEASE_VERSION?.trim() || process.env.VC_RELEASE_COMMIT?.trim() || 'development'
    let pinnedClaude = false
    let assemblyWrite: Promise<void> | undefined
    let assemblyModel: string | undefined
    const resolveAssembly = (name?: string | null) => {
      if (!assemblyWrite || !name || name === 'default' || name === assemblyModel) return
      assemblyModel = name
      assemblyWrite = assemblyWrite.then(() => deps.db.chat.resolveAssemblyModel(conversationId, turnId, name))
      track(assemblyWrite)
    }
    let variables = new TurnVariables()
    let plannerCost: number | undefined
    const stages = new TurnStages(conversationId, turnId,
      async (row, start, draft, toolSnapshot) => {
        row = variables.mask(row)
        draft = variables.mask(draft)
        try { attemptEvents.record(row, draft) } catch { /* Optional diagnostics. */ }
        if (row.kind === 'planner') plannerCost = row.costUsd ?? undefined
        if (row.kind === 'model' && row.claimCheck) {
          try { req.onClaimCheck?.(row.claimCheck) } catch { /* Optional observer. */ }
        }
        if (resume && (row.kind === 'assembly' || row.kind === 'dispatcher') && row.status !== 'error') return
        const sample = budget.snapshot()
        if (row.errorReason === 'budget_exhausted' || row.errorReason === 'limit_reached') {
          sample.stopReason = row.errorReason
        } else if (row.kind === 'model' && row.recovery === 'stop' &&
            (row.errorReason === 'runner_unavailable' || row.errorReason === 'timeout') &&
            row.attempt >= sample.configured.maxAttempts) {
          sample.stopReason = 'limit_reached'
        }
        if (sample.stopReason === 'limit_reached') {
          try { req.onLimitReached?.() } catch { /* Optional observer. */ }
        }
        const write = deps.db.chat.recordTurnStage(row, start, sample)
        if (row.kind === 'assembly') assemblyWrite = write
        await write
        if (row.kind === 'model') resolveAssembly(row.model)
        if (row.kind === 'assembly' || row.kind === 'summary') return
        const limits = stageSnapshotLimits()
        const snapshot = toolSnapshot ?? buildStageSnapshot(row, draft, limits)
        if (snapshot) await deps.db.chat.recordStageSnapshot(variables.mask(snapshot), limits.conversationBytes)
      }, track, Date.now,
      client => client === deps.claude ? 'claude' : client === deps.codex ? 'codex' : null,
      usage => deps.db.chat.captureStudioUsage(userId, turnId, Date.now(), usage), budget,
      async usage => {
        const end = workspace ? workspace() : Promise.resolve(null)
        if (!recording) {
          // A rejected assembly has no provider request to replay.
          const history = await historyAtStart()
          await deps.db.chat.beginTurnSnapshot(conversationId, turnId, budget.attempt, {
            before: { provider: conv?.llmProvider ?? '', model: conv?.llmModel ?? '', parameters: {},
              history: variables.mask(history), files: (req.attachments ?? []).map(id => fileInfo(id, null)), coreVersion: version,
              attachedItemIds: [], items: [], tools: [], blocks: [], orderRevision: 'legacy',
              redacted: false, truncated: true }
          })
        } else await recording
        const after = { ...attemptEvents.finish(usage, workspaceChanges(baseline, await end)), context: contextCalls.finish(usage) }
        await deps.db.chat.finishTurnSnapshot(conversationId, turnId, budget.attempt, variables.mask(after))
        if (monitoredMode !== undefined && conv?.sharedModeId)
          await recordStudioFailure(deps.db, conv.sharedModeId, String(monitoredMode), studioInputHash, after)
      }, () => {
        // A completed model still has an asynchronous answer write ahead of it.
        if (turns.get(conversationId)?.turnId === turnId || preparing.get(conversationId)?.turnId === turnId)
          progress.changed(userId, conversationId, turnId)
      })
    // Delegated and deployment-deferred requests need a durable queue identity.
    if ((req.delegation || (deploymentHolds && !isolation && !req.fromQueue)) && !req.messageId) {
      const message = await deps.db.chat.addMessage(userId, conversationId, 'u0',
        req.segments.map(segment => segment.text).join('\n'), timeHHMM())
      req.messageId = message.id
      deps.conversationSummary?.consider(userId, conversationId, stages)
    }
    // A client-chosen queue key must name a stored message of this conversation: the queue row
    // references it, and a failed insert in a later model callback would stop the process.
    if (req.messageId && !(await deps.db.chat.hasMessage(userId, conversationId, req.messageId))) {
      broadcast({ t: 'claude.error', conversationId, message: 'message_not_found' }, userId)
      return
    }
    const httpAnswer = req.reservedTurnId && !req.fromQueue && req.answerQuestionId
    const action = req.segments.length === 1 ? req.segments[0]?.text.trim() : undefined
    if (!saved && !req.answerWithModel && conv.assistantKind === 'make' && !req.fromQueue && !req.queueOnly && !req.delegation && req.messageId &&
        action && (stripMakeContext(action) === '/dismiss' || (req.answerQuestionId && action === CLOSE_FORM))) {
      if (httpAnswer) return rejectStart('Ожидается ответ на вопрос.', false, 'invalid_answer')
      const question = await deps.db.chat.pendingUserInput(userId, conversationId)
      if (question && (!req.answerQuestionId || req.answerQuestionId === question.id) &&
          await deps.db.chat.answerPendingUserInput(userId, conversationId, question.id, req.messageId, true)) {
        broadcast({ t: 'claude.done', conversationId, text: '' }, userId)
        await dispatchNext(userId, conversationId)
        return
      }
    }
    req.messageId ??= await deps.db.chat.lastUserMessageId(userId, conversationId)
    // A manual first item must wait even if accounting finishes in the meantime.
    if (req.queueOnly && req.messageId && !req.fromQueue && !turns.has(conversationId)
        && !starting.has(conversationId) && !saving.has(conversationId) && !queueStarting.has(conversationId)) {
      await deps.db.chat.enqueueTurn(userId, conversationId, req.messageId, {
        ...queueIdentity(req), segments: req.segments, attachments: req.attachments, verbose: req.verbose, thin: req.thin,
        execTarget: req.execTarget, assistantContext: req.assistantContext,
        delegation: req.delegation, billingSession: req.billingSession
      }, true, true)
      await lockOwner.onStartAccepted?.()
      await emitQueue(userId, conversationId)
      return
    }
    if (backgroundStop && !turns.has(conversationId) && (!entitlements.userId || deps.accounting!.hasPendingUser(entitlements.userId))) {
      if (httpAnswer || saved || req.answerWithModel) return rejectStart(ACCOUNTING_PENDING_MESSAGE)
      // Another conversation can reserve this user after dispatchNext's check and
      // before this admission. Restore the extracted work without marking it failed.
      if (req.fromQueue && req.messageId) {
        await restoreQueuedTurn(req)
        await deps.db.chat.setTurnQueuePaused(userId, conversationId, true)
        if (entitlements.userId) accountingPaused.set(conversationId, { userId, subject: entitlements.userId })
        await emitQueue(userId, conversationId)
        broadcast({ t: 'claude.error', conversationId, message: ACCOUNTING_PENDING_MESSAGE }, userId)
        return
      }
      // A stopped answer is still being settled in the background, and the stop notice tells the
      // user they may ask the next question right away: keep a stored question (a new message, an
      // edit or a retry) in the paused queue; it starts once the previous answer is accounted.
      if (isolation) throw Error(ACCOUNTING_PENDING_MESSAGE)
      if (req.messageId && entitlements.userId) {
        await deps.db.chat.enqueueTurn(userId, conversationId, req.messageId, {
          ...queueIdentity(req), segments: req.segments,
          attachments: req.attachments,
          verbose: req.verbose, thin: req.thin,
          execTarget: req.execTarget,
          assistantContext: req.assistantContext,
          delegation: req.delegation,
          billingSession: req.billingSession
        })
        await deps.db.chat.setTurnQueuePaused(userId, conversationId, true)
        await lockOwner.onStartAccepted?.()
        accountingPaused.set(conversationId, { userId, subject: entitlements.userId })
        await emitQueue(userId, conversationId)
        return
      }
      broadcast({ t: 'claude.error', conversationId, message: ACCOUNTING_PENDING_MESSAGE }, userId)
      return
    }
    if (deploymentHolds && !isolation && !req.fromQueue && req.messageId) {
      const payload = {
        deploymentDeferred: true, ...queueIdentity(req), segments: req.segments,
        attachments: req.attachments, verbose: req.verbose, thin: req.thin,
        execTarget: req.execTarget, assistantContext: req.assistantContext,
        delegation: req.delegation, billingSession: req.billingSession,
        answerQuestionId: req.answerQuestionId, answerWithModel: req.answerWithModel, runPlan: req.runPlan
      }
      await deps.db.chat.enqueueTurn(userId, conversationId, req.messageId, payload)
      await lockOwner.onStartAccepted?.()
      await emitQueue(userId, conversationId)
      broadcast({ t: 'claude.error', conversationId,
        message: 'Идёт обновление сервера. Вопрос сохранён в очереди, ответ начнётся после обновления.' }, userId)
      if (!deploymentHolds) await dispatchNext(userId, conversationId)
      return
    }
    // A matching form answer can release the question, but cannot skip earlier items.
    const pending = !req.fromQueue && await deps.db.chat.pendingUserInput(userId, conversationId)
    const hasWaitingQueue = !req.fromQueue
      && ((pending && (!req.messageId || req.answerQuestionId !== pending.id))
        || (await deps.db.chat.listQueuedTurns(userId, conversationId)).length > 0)
    if (turns.has(conversationId) || starting.has(conversationId) || saving.has(conversationId)
        || (!req.fromQueue && queueStarting.has(conversationId)) || hasWaitingQueue) {
      if (isolation) throw Error('Lab conversation busy')
      if (httpAnswer || saved || req.answerWithModel) return rejectStart('В беседе уже идёт ход или есть очередь.')
      const messageId = req.messageId ?? await deps.db.chat.lastUserMessageId(userId, conversationId)
      if (!messageId) {
        broadcast({ t: 'claude.error', conversationId, message: 'Не удалось поставить вопрос в очередь.' }, userId)
        return
      }
      await deps.db.chat.enqueueTurn(userId, conversationId, messageId, {
        ...queueIdentity(req), segments: req.segments,
        attachments: req.attachments,
        verbose: req.verbose, thin: req.thin,
        execTarget: req.execTarget,
        assistantContext: req.assistantContext,
        delegation: req.delegation,
        billingSession: req.billingSession
      })
      await lockOwner.onStartAccepted?.()
      await emitQueue(userId, conversationId)
      // The previous save or summary may have drained an empty queue during the insert.
      if (!turns.has(conversationId) && !starting.has(conversationId) && !saving.has(conversationId)) {
        await dispatchNext(userId, conversationId)
      }
      return
    }
    // Stop can arrive after dequeue but before preparation has an AbortController.
    const reservation = req.fromQueue && queueStarting.get(conversationId)
    if (reservation && reservation.messageId === req.messageId && stoppedReservations.has(reservation)) return
    starting.set(conversationId, budget.cancellation)
    if ((deps.checkChatLimits || deps.siteTariffs) && !req.servicePaid) {
      let message = ''
      if (checkingLimits.has(userId) || [...turns.values()].some(active=>active.userId===userId)) {
        message = ACCOUNTING_PENDING_MESSAGE
      } else {
        checkingLimits.set(userId,lockOwner)
        try {
          const reason=await deps.checkChatLimits?.(userId,req.billingSession)
          if (reason) {
            message = reason === 'daily_user_budget_exhausted' ? 'Дневной лимит исчерпан. Он обновляется ежедневно в полночь.'
              : reason === 'weekly_user_budget_exhausted' ? 'Недельный лимит исчерпан. Он обновляется в понедельник в полночь.'
              : 'Месячный лимит исчерпан. Он обновляется первого числа месяца в полночь.'
          }
        } catch { message='Не удалось проверить лимиты. Повторите запрос позже.' }

      }
      if (message) {
        starting.delete(conversationId)
        await rejectStart(message, message !== ACCOUNTING_PENDING_MESSAGE)
        return
      }
    }
    let answeredQuestion: Message | undefined
    let previousReply: Message | undefined
    try {
      const latest = await deps.db.chat.latestAssistantState(userId, conversationId)
      previousReply = latest?.message
      const question = latest?.question
      if (httpAnswer && !question) {
        starting.delete(conversationId)
        return rejectStart('Вопрос уже закрыт.', false, 'question_not_pending')
      }
      if (question && (req.answerQuestionId !== question.id || !req.messageId ||
          !await deps.db.chat.answerPendingUserInput(userId, conversationId, question.id, req.messageId))) {
        if (req.fromQueue && req.messageId) await restoreQueuedTurn(req)
        await emitQueue(userId, conversationId)
        startError('Выберите сообщение в очереди и нажмите «Отправить сейчас».')
        starting.delete(conversationId)
        return
      }
      answeredQuestion = question
    } catch (error) {
      starting.delete(conversationId)
      throw error
    }

    let kbToolToken: string | null = null
    let historyToolGrantId: string | null = null
    let remoteFileToken: string | null = null
    let activeTurn: TurnState | undefined
    let finishPreparation: (() => void) | undefined
    const deadline = Date.now() + Math.min(TURN_START_TIMEOUT_MS, budget.remaining)
    // Race each dependency, never the entire start function: late resolutions must
    // not resume preparation and dispatch a second run after the user retries.
    async function prepare<T>(stage: string, work: Promise<T> | T): Promise<T> {
      let timer: ReturnType<typeof setTimeout> | undefined
      const signal = budget.cancellation.signal
      let abort: (() => void) | undefined
      try {
        return await Promise.race([work, new Promise<never>((_, reject) => {
          abort = () => reject(new TurnStartTimeout(stage))
          if (signal.aborted) return abort()
          signal.addEventListener('abort', abort, { once: true })
          timer = setTimeout(() => reject(new TurnStartTimeout(stage)), Math.max(0, deadline - Date.now()))
          timer.unref?.()
        })])
      } finally {
        if (abort) signal.removeEventListener('abort', abort)
        clearTimeout(timer)
      }
    }
    try {
    if (budget.stopped) throw new TurnStartTimeout('cancelled')
    const blocked = budget.limit()
    if (blocked) {
      stages.main('model')
      stages.close('error', undefined, undefined, blocked)
      starting.delete(conversationId)
      await rejectStart(blocked)
      return
    }
    // Refresh after admission: a reset could finish while access checks were awaiting.
    conv = await prepare('чтение беседы', deps.db.chat.getConversation(userId, conversationId))
    if (!conv) { starting.delete(conversationId); return }
    let chatPreferences: import('@voicechat/shared').ChatSettingsSnapshot['conversation'] | undefined
    try {
      const chatSettings = await prepare('настройки беседы', deps.db.settings.getChatSettings(userId, conversationId))
      chatPreferences = chatSettings?.conversation
      if (chatSettings?.conversation.threadReset === 'auto' && conv.claudeSessionId) {
        const cost = await prepare('стоимость треда', conversationThreadCost(deps.db, userId, conv))
        if (cost.recommendation === 'reset') {
          conv = await performThreadReset(userId, conversationId, true, undefined, stages) ?? conv
        }
      }
      const rolloverTokens = makeThreadRolloverTokens()
      if (conv && makeThreadRolloverDue(conv, rolloverTokens)) {
        conv = await performThreadReset(userId, conversationId, true, makeThreadRolloverNote(rolloverTokens), stages) ?? conv
      }
    } catch (error) {
      if (error instanceof TurnStartTimeout) throw error
      try {
        const message = error instanceof ThreadResetError ? error.code : 'thread_reset_failed'
        if (req.fromQueue) await rejectStart(message)
        else {
          await deps.db.chat.setTurnQueuePaused(userId, conversationId, true)
          await emitQueue(userId, conversationId)
          startError(message)
        }
      } finally { starting.delete(conversationId) }
      return
    }
    // Явная новая отправка/повтор — реакция пользователя, снимающая паузу после ошибки.
    await deps.db.chat.setTurnQueuePaused(userId, conversationId, false)
    accountingPaused.delete(conversationId)

    const settings = await prepare('настройки', deps.db.settings.getSettings(userId))
    const access = deploymentModelAccess(await prepare('доступ к модели', deps.db.identity.getUserLlmAccess(userId)), deps.chatModels)
    // Lab trials compare a fixed model, even when a mode proposes a different one.
    if (isolation) {
      const provider = conv.llmProvider
      const model = conv.llmModel
      const requested = provider === 'claude' && model ? normalizeClaudeModel(model) : model
      if (!provider || !requested || (provider === 'codex' && !deps.codex) ||
          !isProviderAllowed(access, provider) ||
          deploymentModel(access, provider, requested, deps.chatModels) !== requested) {
        starting.delete(conversationId)
        stages.close('error', undefined, undefined, 'runner_unavailable')
        broadcast({ t: 'claude.error', conversationId, message: `Модель ${provider}:${model} недоступна` }, userId)
        return
      }
    }
    // Only the user's own first segment can invoke a temporary mode.
    const first = req.segments[0]
    const input = first?.text.trim() ?? ''
    const replay = pendingReplay(conversationId, req.messageId)
    const direct = !saved && !req.answerWithModel && !isolation && !replay && !req.delegation && !req.assistantContext && !req.answerQuestionId
    const explicit = direct && /^\/mode(?:\s|$)/i.test(input)
    const tag = direct && !explicit && conv && !conv.disabledContext?.includes(REQUIRED_ONLY_CONTEXT_ID)
      && (conv.permissionMode ?? settings.permissionMode) !== 'plan'
      ? /^(#[\p{L}\p{N}_-]{1,32})\s+([\s\S]+)$/u.exec(input) : null
    const tagged = tag ? settings.contextPresets.filter(m => m.autoTag?.toLowerCase() === tag[1]!.toLowerCase()
      && (m.assistantMode === 'chat' || (m.assistantMode ?? 'workspace') === (conv?.assistantMode ?? 'workspace'))) : []
    const continuation = !isolation && !replay && !req.delegation && !req.assistantContext
      ? answeredQuestion?.meta?.userInput?.continuation : undefined
    const temporary = continuation?.temporaryMode
    const command = explicit || tagged.length > 0 || !!temporary
    if (temporary && conv) {
      // A continuation may narrow today's permissions, never expand them.
      conv = { ...conv, ...(temporary.assistantMode === 'chat' ? { assistantMode: 'chat' } : {}),
        disabledContext: [...new Set([...(conv.disabledContext ?? []), ...temporary.disabledContext])] }
    } else if (command && first && conv) {
      try {
        const rules = resolveModeGraph(settings.contextPresets, settings.requiredContextItems)
        const seen = new Set<string>()
        const disabled = new Set(conv.disabledContext ?? [])
        let task = explicit ? input : tag?.[2] ?? ''
        // Only consecutive explicit prefixes form a path. Never redispatch a tag's payload.
        do {
          if (seen.size >= 5) throw Error('Допустимо не более пяти уровней вызова модов.')
          let matches = tagged
          if (explicit) {
            const match = /^\/mode\s+(?:"([^"]+)"|([^\s"]+))\s+([\s\S]+)$/i.exec(task)
            if (!match) throw Error('Формат: /mode "Название мода" задание')
            const key = match[1] || match[2]
            const byId = settings.contextPresets.find(m => m.id === key)
            matches = byId ? [byId] : settings.contextPresets.filter(m => m.name === key)
            task = match[3]!
          }
          if (!task.trim()) throw Error('Укажите задание для мода')
          const preset = matches[0]
          if (!preset || matches.length !== 1) throw Error('Мод не найден или имя неоднозначно. Укажите ID мода.')
          if (seen.has(preset.id)) throw Error('Повторный вызов мода в одной цепочке запрещён.')
          seen.add(preset.id)
          const mode = preset.assistantMode ?? 'workspace'
          if (mode === 'operator' || (mode !== 'chat' && mode !== (conv.assistantMode ?? 'workspace')))
            throw Error('Разовый мод не может расширять режим разговора.')
          for (const id of rules.get(preset.id)!.keys()) disabled.add(id)
          conv = {...conv, assistantMode:mode, disabledContext:[...disabled]}
          const inheritedModel=rules.models.get(preset.id)
          if (inheritedModel) {
            const [provider,...parts] = inheritedModel.split(':')
            const model = parts.join(':')
            if ((provider!=='claude' && provider!=='codex') || (provider==='codex' && !deps.codex) ||
                !isProviderAllowed(access,provider) || !(provider==='claude'?CLAUDE_MODELS:CODEX_MODELS).some(m=>m.id===model) ||
                deploymentModel(access,provider,model,deps.chatModels)!==model) throw Error('Модель мода недоступна')
            conv = {...conv,llmProvider:provider,llmModel:model}
          }
        } while (explicit && /^\/mode(?:\s|$)/i.test(task))
        req = {...req,segments:[{...first,text:task},...req.segments.slice(1)]}
      } catch (error) {
        starting.delete(conversationId)
        await rejectStart(error instanceof Error ? error.message : 'Ошибка мода')
        return
      }
    }
    // A shared mode with a dispatcher: one tool-free call picks the scenario, the skills, the optional
    // instructions to leave out and the model of this turn. Any failure keeps the full set.
    const builtins = replay || req.delegation ? new Builtins() : await prepare('builtin items', loadBuiltins(deps.db))
    if (conv && !req.delegation && !isolation) {
      variables = new TurnVariables(await prepare('переменные', new StudioVariables(deps.db).resolveStudioVariables(userId, conv)))
    }
    const maskDelta = variables.stream()
    const sharedMode = replay || req.delegation || !conv ? null : await prepare('мод беседы', activeSharedMode(deps.db, userId, conv))
    const rawMode = replay || req.delegation || !conv ? null : turnMode(conv, sharedMode, builtins)
    let turnSharedMode = variables.template(rawMode)
    const personalInstructions = variables.template(settings.chatInstructions)
    let capabilitySelection: CapabilitySelection | null = resume?.selection ?? null
    const dispatchText = variables.mask(req.segments.map((segment) => segment.text).join(' '))
    const checkSafety = () => guardStudioTurn(deps.db, conv?.sharedModeId, turnSharedMode?.sharedModeVersion,
      builtins.applied, !!isolation, replay ? { user: userId, source: replay.source } : undefined)
    if (enforceSafety) await checkSafety()
    let dispatchCapabilitiesOf = turnSharedMode?.capabilities
    // Start the read before dispatch can change any conversation state.
    void historyAtStart().catch(() => {})
    const pairOf = (value: string) => { const [pairProvider, ...rest] = value.split(':'); return { pairProvider, pairModel: rest.join(':') } }
    const usable = (value: string) => {
      const { pairProvider, pairModel } = pairOf(value)
      return (pairProvider === 'claude' || (pairProvider === 'codex' && !!deps.codex)) && isProviderAllowed(access, pairProvider)
        && deploymentModel(access, pairProvider, pairModel, deps.chatModels) === pairModel
    }
    // One dispatcher for the whole request: who answers and with which part of the conversation.
    const dispatchable = !deps.siteTariffs && !!conv && !!dispatchText.trim() && !replay && !req.delegation && !req.answerWithModel && !answeredQuestion && !req.answerQuestionId && !saved
    const dispatching = dispatchable && !!deps.rolesMode && conv?.processing === 'dispatcher' && (!isolation || !!req.labRun)
    let before: Awaited<ReturnType<typeof deps.db.chat.historyText>> = []
    // Modes the dispatcher may take for one turn: never over the user's own pick, never a wider kind of conversation or operator rights.
    let otherModes: NonNullable<typeof sharedMode>[] = []
    const ownWishes = personalInstructions.filter(item => item.enabled && !item.kind && item.text?.trim()).map(item => item.text!.trim()).join('\n')
    const dispatchInput = async () => {
      const [history, viewer, modes] = await Promise.all([deps.db.chat.historyText(userId, conversationId, req.messageId), sharedModeViewer(deps.db, userId), deps.db.settings.listSharedModes()])
      // The history ends with the request itself.
      before = history.at(-1)?.role === 'ai' ? history : history.slice(0, -1)
      otherModes = conv?.sharedModeId ? [] : modes.filter(mode => !mode.archived && mode.id !== SISLEXA_OPERATOR_MODE_ID && mode.assistantMode !== 'operator'
        && mode.assistantMode === (conv?.assistantMode ?? 'workspace') && sharedModeAvailable(mode, viewer))
      return variables.mask({
        make: conv?.assistantKind === 'make', request: dispatchText, recent: before.slice(-4), messages: before.length, attachments: req.attachments?.length ?? 0, limits: userLimits(before),
        style: ownWishes,
        mode: turnSharedMode ? { name: turnSharedMode.name, capabilities: dispatchCapabilitiesOf } : undefined, modePinned: !!conv?.sharedModeId,
        modes: otherModes.map(({ id, name, description, capabilities }) => ({ id, name, description, capabilities }))
      })
    }
    const dispatchTarget = dispatching || dispatchable && !resume && !isolation && !req.labRun && process.env.VC_SHADOW_DISPATCHER === '1'
      ? roleDispatcher(deps, dispatchCapabilitiesOf?.dispatcher.model, usable, runner => accountedTurn
        ? deps.accounting!.wrap(runner, { login: userId, session: req.billingSession, originModuleId: billingOriginForConversation(conv!) }) : runner) : undefined
    // Связанный с проектом чат всегда работает на паре проекта (или на
    // пользовательском дефолте проекта). Для непривязанного чата остаётся
    // обычное переопределение разговора → пользователь.
    if (continuation && conv) conv = { ...conv, llmProvider: continuation.provider, llmModel: continuation.model }
    const projectLlm = conv?.projectId && conv.llmProvider === null
      ? await prepare('модель проекта', deps.db.ci.getCiLlmConfig('project', conv.projectId)) ?? await prepare('модель по умолчанию', deps.db.ci.ciLlmDefaultsForUser(userId))
      : null
    const wantProvider = conv?.llmProvider ?? projectLlm?.provider ?? settings.llmProvider
    const fallbackProvider = firstAllowedProvider(access)
    if (!fallbackProvider) {
      starting.delete(conversationId)
      startError('WARNING: Доступных движков и моделей для этого пользователя нет.', 'model_unavailable')
      stages.ensureCurrent()
      stages.close('error', undefined, undefined, 'runner_unavailable')
      return
    }
    const permittedProvider = isProviderAllowed(access, wantProvider) ? wantProvider : fallbackProvider
    const provider = permittedProvider === 'codex' && deps.codex ? 'codex' : 'claude'
    const role = account.role
    const wantedEngineId = conv?.llmEngineId ?? projectLlm?.llmEngineId ?? settings.llmEngineId
    const resolvedEngine = await prepare('выбор движка', deps.db.llm.resolveLlmEngine(wantedEngineId, provider, role))
    const selectedClient = resolvedEngine.engine && deps.engineClient
      ? deps.engineClient(resolvedEngine.engine)
      : provider === 'codex' ? deps.codex! : deps.claude
    // A ticket delegation is admitted through the issuing user session, attributed to its application.
    const ticket = req.delegation ? deps.delegation!.referenceTicket(req.delegation) : undefined
    const selectedModel = conv?.llmProvider === provider
      ? conv.llmModel
      : (projectLlm?.provider === provider ? projectLlm.model : null)
    const requestedModel = provider === 'codex'
      ? (selectedModel ?? settings.codexModel)
      : normalizeClaudeModel(selectedModel || settings.model)
    const permittedModel = deploymentModel(access, provider, requestedModel, deps.chatModels)
    if (!permittedModel) {
      starting.delete(conversationId)
      const chosen = modelChosen(requestedModel)
      const message = chosen ? preparationErrors.noModels : preparationErrors.selectModel
      startError(message, chosen ? 'model_unavailable' : 'model_required')
      stages.ensureCurrent()
      stages.close('error', undefined, undefined, 'model_unavailable', undefined, 'switch_model', message)
      return
    }
    // A replay can carry a concrete runner ID from the source stage.
    const catalogModel = provider === 'claude' ? CLAUDE_MODELS.find(item => item.id === permittedModel) : undefined
    const model = isolation && selectedModel ? selectedModel
      : catalogModel?.cliId ?? permittedModel
    const runnerUrl = resolvedEngine.engine?.baseUrl
    if (availability.blocked(provider, model, runnerUrl)) {
      starting.delete(conversationId)
      const message = modelUnavailableMessage(model)
      await rejectStart(message, true)
      stages.ensureCurrent()
      stages.close('error', undefined, undefined, 'model_unavailable', undefined, 'switch_model', message)
      return
    }
    if (deps.siteTariffs && !req.servicePaid) {
      let refusal: string | undefined
      try {
        if (!deps.siteTariffs.isLocal(model)) {
          await settling.get(userId)
          refusal = stoppedSiteTurns.has(userId) ? ACCOUNTING_PENDING_MESSAGE : await accountLimit()
        }
        refusal ??= await deps.siteTariffs.checkChatLimits(userId, model, turnId)
      } catch {
        refusal = 'Не удалось проверить тариф. Повторите запрос позже.'
      }
      if (refusal) {
        starting.delete(conversationId)
        await rejectStart(refusal, true)
        stages.ensureCurrent()
        stages.close('error', undefined, undefined, 'budget_exhausted')
        return
      }
    }
    // Snapshot for the whole turn: a model API stand has tools only while the provider relays them.
    // A stand configured as text-only stays tool-free even when the provider offers the transit:
    // otherwise Make would lose both its tools and the text file protocol.
    const modelApiTransit = !deps.chatModelApi || !!deps.modelApiTools?.()
    if (isolation?.demo && !replay && !modelApiTransit) {
      starting.delete(conversationId)
      stages.ensureCurrent()
      stages.close('error', undefined, undefined, 'runner_unavailable')
      startError('Инструмент read недоступен через API моделей')
      return
    }
    const modelApiNoTools = !!deps.chatModelApi && (!modelApiTransit || !!deps.chatTextOnly)
    const chatFilesEnabled = !isolation && !replay && conv?.assistantKind !== 'make' && !req.delegation
      && (!isWorkspaceAssistantMode(conv?.assistantMode) || !!deps.chatTextOnly || modelApiNoTools)
      && modelApiTransit && !!deps.chatFileStorage && !!deps.historyTool && !!deps.historyMcpBaseUrl
    const workspaceMode = !replay && !(deps.webGrant && deps.chatTextOnly) && !modelApiNoTools && !chatFilesEnabled && isWorkspaceAssistantMode(conv?.assistantMode)
    // Make uses only an explicitly configured machine; project/default machines are not inherited.
    // The remote endpoint confines its operations to workdir; project writes use the Make API.
    const makeChat = conv?.assistantKind === 'make'
    // Единый resolver используется также REST-каталогом и task-chat context:
    // null хранит наследование, явный override не получает молчаливый fallback.
    // The server's tool-free policy needs neither a machine nor Git preflight,
    // regardless of saved or request-level machine preferences.
    const stand = workspaceMode && !makeChat && !req.delegation && !deps.chatTextOnly &&
      req.execTarget !== 'none' && conv?.execTarget !== 'none' && conv?.workspace?.mode !== 'task_workspace'
      ? await prepare('привязка стенда', deps.db.chat.machineStand(userId, conversationId)) : null
    const machine = !workspaceMode || (makeChat && (!conv?.execTarget || conv.execTarget === 'none')) || deps.chatTextOnly === true ? null : await prepare('выбор машины', deps.db.chat.resolveConversationMachine(userId, conversationId, {
      ...(stand ? { execTarget: stand.machineId } : !makeChat && req.execTarget !== undefined ? { execTarget: req.execTarget } : {}),
      ...(deps.agents ? { isOnline: (agentId: string) => deps.agents!.isOnline(agentId) } : {})
    }))
    const executionDisabled = !workspaceMode || deps.chatTextOnly === true || machine?.source === 'disabled' || !!(stand && machine?.error)
    if (!stand && machine?.error === 'unavailable') {
      starting.delete(conversationId)
      await rejectStart('Выбранная машина больше недоступна для этого чата', false, 'machine_unavailable')
      stages.ensureCurrent()
      stages.close('error', undefined, undefined, 'runner_unavailable')
      return
    }
    if (!stand && machine?.error === 'offline' && machine.agentId) {
      starting.delete(conversationId)
      await rejectStart(`Выбранная машина «${deps.agents?.nameOf(machine.agentId) ?? machine.agentId}» offline`, false, 'machine_offline')
      stages.ensureCurrent()
      stages.close('error', undefined, undefined, 'runner_unavailable')
      return
    }
    const target = executionDisabled ? null : machine?.agentId ?? null
    // Пустой проект у admin сохраняет legacy server-side ход; если машины у
    // проекта есть, но ни одна не доступна online, это уже явная блокировка.
    // Make сюда не попадает: ему машина не нужна, и её отсутствие не блокировка.
    if (!makeChat && !executionDisabled && !target && conv?.projectId && (await prepare('список машин', deps.db.machines.listUsableAgents(userId, conv.projectId))).length > 0) {
      starting.delete(conversationId)
      await rejectStart('Нет доступной online-машины: запуск чата заблокирован', false, 'machine_unavailable')
      stages.ensureCurrent()
      stages.close('error', undefined, undefined, 'runner_unavailable')
      return
    }
    const attachmentSource = req.labRun ? req.attachmentSource : undefined
    const readAttachments = (ids?: string[]) => prepare('вложения', Promise.all((ids ?? []).map(async (uploadId) => ({
      uploadId, attachment: await loadAttachment(deps.resolveUpload?.(uploadId, userId, {
        conversationId: attachmentSource ?? conversationId, storageTools: chatFilesEnabled,
        remoteFiles: Boolean(target && deps.agents && deps.mcpBaseUrl && deps.remoteFileTool && !makeChat)
      }))
    }))))
    const httpFiles = req.reservedTurnId ? await readAttachments(req.attachments) : undefined
    if (httpFiles?.some(file => !file.attachment)) throw Error('Вложение недоступно')
    // HTTP admission ends before the first dispatcher or worker call. Queued
    // turns use the same live identity when their stored request is dispatched.
    if (req.reservedTurnId) {
      const done = new Promise<void>(resolve => { finishPreparation = resolve })
      preparing.set(conversationId, { userId, turnId, stages, partial: '', done })
      await lockOwner.onStartAccepted?.()
      progress.changed(userId, conversationId, turnId)
      if (budget.stopped) throw new TurnStartTimeout('cancelled')
    }
    const dispatchUsage: TurnMeta = {}
    const liveStage = dispatching && dispatchTarget ? stages.main('dispatcher') : undefined
    // Without a choice the turn goes the ordinary way with everything it has.
    const chose = liveStage ? await prepare('диспетчер', shadowDispatch({ userId, budget, stages, target: dispatchTarget!, live: { stage: liveStage, usage: dispatchUsage } }, dispatchInput)) : null
    // One change of code in several places is one work: the planner only answered that no plan is needed.
    const directCode = conv?.assistantKind === 'make' && (settings.directCodeChange !== false || !!req.labDirect) && process.env.VC_DIRECT_CODE_CHANGE !== '0'
    // Checks of a few places on pages share one browser and go one after another: one check of all of them is a plan's equal and cheaper.
    const fewPages = (item: NonNullable<typeof chose>) => item.data.includes('open_page') && item.data.every(kind => kind === 'open_page' || kind === 'stand') && (item.parts?.length ?? 0) <= PAGE_CHECK_POINTS
    const cameraChat = chatFilesEnabled && conv?.assistantMode === 'chat'
    let cameraRequest = cameraChat && asksForCameraRecording(dispatchText)
    // A name alone is meaningful only immediately after a machine clarification.
    let cameraReply: string | undefined
    if (cameraChat && !cameraRequest && req.messageId && dispatchText.length <= 204) {
      await historyAtStart()
      const [previous, question, current] = recent
      if (current?.id === req.messageId && previous.role !== 'ai' && question.role === 'ai'
        && asksForCameraRecording(previous.text) && /(?:како|выбер|уточни|which).*(?:компьютер|машин|камер|computer|machine)/iu.test(question.text)) {
        const name = dispatchText.trim().replace(/^на /iu, '')
        const context = await deps.db.chat.computerContext(userId, conversationId)
        const agents = context ? await deps.db.machines.listUsableAgents(userId, context.project_id) : []
        const exact = agents.filter(agent => agent.name.trim() === name)
        const matches = exact.length ? exact : agents.filter(agent => agent.name.trim().toLowerCase() === name.toLowerCase())
        if (matches.length === 1) cameraReply = matches[0].id
        cameraRequest = !!cameraReply
      }
    }
    // Plan stages have file media tools only. Recording requires the live Chat worker.
    const choice = chose && cameraRequest ? { ...chose, path: 'worker' as const }
      : chose?.path === 'plan' && (chose.format === 'code_change' && directCode || fewPages(chose)) && !namesPlan(dispatchText) ? { ...chose, path: 'worker' as const } : chose
    if (budget.stopped) throw new TurnStartTimeout('cancelled')
    // Records the same choice for the other modes. The turn does not wait for it and does not use it.
    if (dispatchTarget && !dispatching) void shadowDispatch({ userId, budget, stages, target: dispatchTarget }, dispatchInput)
    const picked = choice?.mode && choice.path !== 'answer' ? otherModes.find(mode => mode.id === choice.mode) : undefined
    // A mode stopped by the studio's safety check is left out; the turn goes on with the current one.
    const allowed = !!picked && (!enforceSafety || await guardStudioTurn(deps.db, picked.id, picked.version, builtins.applied, !!isolation).then(() => true, () => false))
    if (picked && conv && allowed) {
      // Only this turn sees it: the conversation keeps its mode, the model and the confirmations stay the user's own.
      conv = { ...conv, sharedModeId: picked.id, disabledContext: [...new Set([...(conv.disabledContext ?? []), ...picked.disabled])] }
      turnSharedMode = variables.template(turnMode(conv, picked, builtins))
      dispatchCapabilitiesOf = turnSharedMode?.capabilities
    }
    const mediaRequest = cameraRequest || (chatFilesEnabled || workspaceMode) && conv?.assistantKind !== 'make' && asksForMedia(dispatchText)
    const directAnswer = !mediaRequest && choice?.path === 'answer' && !choice.unsure ? choice.answer : undefined
    // The words of the question lead the search as well: the dispatcher only adds what the old message may say.
    const finding = choice && !directAnswer && choice.path !== 'plan' && choice.history === 'search' ? { ...choice, find: dispatchText.slice(0, 300) + ' ' + choice.find } : undefined
    const chosen = cameraReply ? recent.slice(0, 2)
      : choice && !directAnswer && choice.path !== 'plan' ? chooseHistory(before, finding ?? choice) : undefined
    const limits = choice ? userLimits(before) : []
    const dispatch: TurnDispatch | undefined = choice ? { path: directAnswer ? 'answer' : choice.path === 'plan' ? 'plan' : 'worker', ...(turnSharedMode ? { modeName: turnSharedMode.name } : {}),
      skills: (picked && !allowed ? [] : choice.skills).map(id => dispatchCapabilitiesOf?.skills.find(item => item.id === id)?.title ?? id), history: choice.history, messages: chosen?.length ?? 0,
      data: choice.data, reason: choice.reason, durationMs: liveStage?.row.durationMs ?? 0, costUsd: liveStage?.row.costUsd ?? null } : undefined
    if (choice) capabilitySelection = { ...(choice.scenario && !(picked && !allowed) ? { scenarioId: choice.scenario } : {}), skillIds: picked && !allowed ? [] : choice.skills, instructionsOff: [], reason: choice.reason }
    const useRoles = !deps.siteTariffs && (!!saved || choice?.path === 'plan' && !!deps.rolesExecute || deps.rolesMode && conv?.processing === 'roles' && !req.answerWithModel &&
      !req.delegation && (!isolation || (req.labRun && deps.rolesExecute)) && !replay && !resume && !answeredQuestion && !req.answerQuestionId)
    // A roles request that goes past the role dispatcher still gets only the skills and instructions it needs.
    const pastRoles = useRoles && !saved && dispatcherApplies(dispatchCapabilitiesOf, dispatchText) && goesPastDispatcher(req, dispatchText)
    const dispatchStage = choice || (useRoles && !pastRoles) || req.answerWithModel ? undefined : stages.main('dispatcher')
    const fastRouting = dispatchCapabilitiesOf?.dispatcher.enabled && dispatchCapabilitiesOf.dispatcher.fastRouting
    if (!deps.siteTariffs && dispatchStage && conv && turnSharedMode && dispatchCapabilitiesOf && (fastRouting || dispatcherApplies(dispatchCapabilitiesOf, dispatchText))) {
      const dispatcherPair = dispatcherModel(dispatchCapabilitiesOf.dispatcher.model, usable)
      if (fastRouting && !resume && !budget.stopped && !budget.limit()) {
        const decision = await prepare('routing', studioDispatch(deps.db, userId,
          { id: conv.sharedModeId ?? null, name: turnSharedMode.name }, dispatchCapabilitiesOf, dispatchText, req.dispatch))
        const route = decision.routing!
        capabilitySelection = routeSelection(dispatchCapabilitiesOf, route, usable)
        dispatchStage.row.decision = decision
        dispatchStage.snapshot.input = dispatchText
        dispatchStage.snapshot.output = JSON.stringify(capabilitySelection)
        dispatchStage.finish('completed')
      } else if (!resume && dispatcherPair && !budget.stopped && !budget.limit()) {
        const { pairProvider, pairModel } = pairOf(dispatcherPair)
        dispatchStage.row.provider = pairProvider
        dispatchStage.row.model = pairModel
        capabilitySelection = await prepare('диспетчер', dispatchCapabilities(pairProvider === 'codex' ? deps.codex! : deps.claude,
          pairProvider === 'claude' ? claudeModelAlias(pairModel) : pairModel, dispatchCapabilitiesOf, dispatchText, userId, usable, Math.min(25_000, Math.max(0, deadline - Date.now())), dispatchStage, budget.cancellation.signal, req.dispatch, builtins.text))
      }
    }
    if (budget.stopped) throw new TurnStartTimeout('cancelled')
    if (dispatchStage && !dispatchStage.row.provider && !dispatchStage.row.decision) {
      dispatchStage.snapshot.input = dispatchText
      dispatchStage.snapshot.output = 'null'
      dispatchStage.row.decision = dispatchSkipDecision(dispatchCapabilitiesOf, dispatchText, {
        lab: !!replay || !!req.labRun, followUp: !!resume || !!req.delegation, hasConversation: !!conv
      })
      dispatchStage.finish('skipped')
    }
    const assemblyStage = stages.main('assembly')
    assemblyStage.row.inputBytes = bytes(dispatchText)
    const countRun = useRoles ? budget.roleRuns : roleRunLimit(false)
    const client = countRun(accountedTurn ? deps.accounting!.wrap(selectedClient, { login: userId, session: ticket ? ticket.billingSession : req.billingSession,
      delegatedAuthorization: req.delegation && !ticket ? () => deps.delegation!.billingAuthorization(req.delegation!, conversationId) : undefined,
      application: req.delegation ? deps.delegation!.attribution(req.delegation) : undefined,
      authorize: req.delegation ? () => deps.delegation!.authorize(req.delegation!, 'execute', conversationId) : undefined,
      originModuleId: billingOriginForConversation(conv), ...(resolvedEngine.engine ? { engineId: resolvedEngine.engine.id } : {}) }) : selectedClient)
    // Preserve the approved version even when a legacy runner reports a family alias.
    pinnedClaude = provider === 'claude' && !isolation && /^claude-(haiku|sonnet|opus|fable)-\d/.test(model)
    assemblyStage.row.provider = provider
    assemblyStage.row.model = model
    // Account defaults are already projected by /api/settings under an explicit deployment policy.
    // Keep warnings for conversation/project choices and for ordinary unrestricted deployments.
    const reportProviderFallback = deps.chatModels === undefined || conv?.llmProvider != null || projectLlm?.provider != null
    const reportModelFallback = deps.chatModels === undefined || selectedModel != null
    const notices = [
      resolvedEngine.substituted ? `⚠️ Исполнитель «${wantedEngineId}» недоступен; ход выполнен через «${resolvedEngine.engine?.name ?? `default ${provider}`}».` : '',
      (reportProviderFallback || permittedProvider !== provider) && provider !== wantProvider ? `⚠️ Движок «${wantProvider}» недоступен; выбран «${provider}».` : '',
      reportModelFallback && permittedModel !== requestedModel ? `⚠️ Модель «${requestedModel}» недоступна; выбрана «${permittedModel}».` : ''
      ,capabilitySelection && dispatchCapabilitiesOf ? dispatcherNotice(dispatchCapabilitiesOf, capabilitySelection) : ''
    ].filter(Boolean)
    const engineNotice = notices.join('\n')
    // session-id хранится с префиксом провайдера ("claude:…"/"codex:…"); при
    // смене движка чужой resume-id игнорируем (свежий ход).
    // A text-only Claude run is started with `--no-session-persistence`: the runner keeps no session
    // to resume, so `--resume` fails with "No conversation found". Such a turn always rebuilds the
    // prompt from the stored history instead. Codex keeps its thread in the profile and resumes.
    const textOnlyClaude = provider === 'claude' && !req.delegation
      && (modelApiNoTools || !!deps.chatTextOnly || !isWorkspaceAssistantMode(conv?.assistantMode))
    const flow = !isolation && !replay && conv?.assistantKind === 'make' && conv.assistantMode === 'make' &&
      !req.delegation &&
      !conv.disabledContext?.includes(REQUIRED_ONLY_CONTEXT_ID)
      ? makeFlow(req.segments.map(segment => segment.text).join('\n'), !!conv.disabledContext?.includes('make-ui-test'))
      : undefined
    // A temporary tool profile cannot reuse an earlier CLI session or leave one behind.
    if (!command && flow && conv?.claudeSessionId) await deps.db.chat.setClaudeSession(userId, conversationId, null)
    const sessionId = useRoles || choice || req.answerWithModel || resume || replay || textOnlyClaude || flow || command ? null : resumeSessionIdFor(conv?.claudeSessionId ?? null, provider)
    // Reasoning settings are snapshotted before the turn starts; later UI changes affect only the next turn.
    const reasoningEffort = conv?.reasoningEffort ?? settings.reasoningEffort ?? 'medium'
    const deepThinking = conv?.deepThinking ?? settings.deepThinking ?? false
    // Режим прав: переопределение разговора приоритетнее общих настроек.
    let permissionMode = conv?.permissionMode ?? settings.permissionMode
    // Большая переделка Make (п.20): ход идёт в режиме «План» (файлы только на чтение), модель отвечает
    // планом и ждёт «да». Явно выставленный пользователем режим не трогаем — только default → plan.
    const testOnly = flow?.kind === 'ui' || flow?.kind === 'parallel'
    const makeAutoPlan = !testOnly && conv?.assistantKind === 'make' && permissionMode !== 'plan'
      && !req.answerQuestionId && !followsMakePlan(previousReply)
      && shouldAutoPlanMake(req.segments.map((s) => s.text).join(' '), sharedMode)
    if (makeAutoPlan) permissionMode = 'plan'
    // A direct request to change code needs no tool loop; everything else, and any failure, takes the ordinary route below.
    let changeNote = resume?.note
    const directChange = !useRoles && !directAnswer && (!choice || choice.format === 'code_change') && directCode
      && !!deps.rolesMode && !!deps.rolesExecute && !!deps.standCode && permissionMode !== 'plan' && !flow && !command && (!isolation || isolation.copy && req.labDirect) && !replay && !resume
      && !answeredQuestion && !req.answerQuestionId && !req.answerWithModel && !req.delegation
      && writesWholeEdits(model) && worthOneCall(req.segments.map(segment => segment.text).join(' '))
    const staged = flow && !makeAutoPlan && (testOnly || (!modelApiNoTools && !deps.chatTextOnly)) ? flow : undefined
    // Рабочий каталог разговора (`conv.workdir`) выбирается через проводник
    // МАШИНЫ — это путь на её хосте, и в контейнере сервера его нет. Он уходит
    // только в MCP-мост (`&cwd=`), где `remote.bash` делает `cd` на агенте.
    // Локальный `cwd` для CLI теперь не валидируем на сервере: исполнитель сам
    // решает, существует ли каталог и можно ли в него перейти.
    const desiredCwd = settings.workdir ?? undefined
    // Approved runs already use repeatRequest. Immediate runs must also use the published upload list.
    // Laboratory runs never wait for a person.
    const planApproval = req.labRun ? false : deps.rolesRequireApproval
    const immediate = useRoles && deps.rolesExecute && !saved && (planApproval === false || choice) && req.messageId
      ? await prepare('исходное сообщение', deps.db.chat.getMessage(userId, conversationId, req.messageId)) : undefined
    const roleSource = immediate && immediate.role !== 'ai' ? immediate : undefined
    const uploadIds = roleSource && !attachmentSource ? roleSource.attachments?.flatMap(a => a.uploadId ? [a.uploadId] : []) : req.attachments
    const workspaceMedia = workspaceMode && !isolation && !req.delegation && conv?.assistantKind !== 'make'
      && conv?.assistantKind !== 'console-reader' && (conv?.assistantMode ?? 'workspace') === 'workspace' && !!deps.chatFileStorage
    const storedChatFiles = chatFilesEnabled || workspaceMedia
      ? await prepare('файлы чата', listChatFiles({ db: deps.db, storage: deps.chatFileStorage! }, { userId, conversationId }).catch(() => []))
      : []
    const loadedAttachments = httpFiles ?? await readAttachments(uploadIds)
    const attachments = loadedAttachments.flatMap(({ attachment }) => attachment ? [attachment] : [])
    // A repeat without a file of the request would be compared with an answer that saw it.
    if (attachmentSource && attachments.length !== loadedAttachments.length) throw Error('Вложение просьбы недоступно')
    // Only the explicit comparison receives the normalized image. Never pass the upload path.
    let comparisonImage:LlmAttachment | undefined
    let comparisonImageError:string | undefined
    if (staged?.graph?.image && !staged.estimateOnly && staged.graph.budgetUsd===undefined && !req.delegation) {
      if (loadedAttachments.length!==1) comparisonImageError='Для сравнения нужно ровно одно изображение.'
      else if (attachments.length!==1) comparisonImageError='Вложение недоступно в текущем чате.'
      else if (!await prepare('поддержка изображений', selectedClient.supportsInputImages?.(userId).catch(() => false)))
        comparisonImageError='Исполнитель не подтвердил поддержку изображений для этого провайдера.'
      else {
        const [normalized]=await prepare('обработка изображения', chatInputImages(attachments))
        if (!normalized) comparisonImageError='Не удалось подготовить изображение. Поддерживаются PNG, JPEG, WebP и GIF.'
        else comparisonImage={...normalized,serverPath:normalized.runnerName}
      }
    }
    const inputImages = !chatFilesEnabled && !!deps.chatFileStorage && !req.delegation && conv?.assistantKind !== 'make'
      && (!modelApiTransit || !!deps.chatTextOnly || !isWorkspaceAssistantMode(conv?.assistantMode))
      && attachments.some(att => att.serverPath.startsWith('storage:'))
      && await prepare('поддержка изображений', selectedClient.supportsInputImages?.(userId).catch(() => false))
      ? await prepare('обработка изображений', chatInputImages(attachments.filter(att => att.serverPath.startsWith('storage:')))) : []
    const makeAttachmentLabels = loadedAttachments.flatMap(({ uploadId, attachment }) => attachment
      ? [JSON.stringify({ uploadId, name: attachment.runnerName })] : [])
    const attachmentPaths = attachments.map((att) => att.serverPath)
    // A model without tools cannot open a path: its attachments travel as prompt text instead, and
    // the files themselves are not sent to the executor (a 1 MB file overflowed the model API body).
    const toolFreeAttachments = conv?.assistantKind !== 'make' && (modelApiNoTools || !isWorkspaceAssistantMode(conv?.assistantMode)
      || !!deps.chatTextOnly || Boolean(req.delegation && !deps.delegation!.referenceTicket(req.delegation)))
    // A turn with tools sends the files to the executor inside the request body. Attachments that
    // do not fit there degrade to the prompt form instead of failing the turn with HTTP 413.
    const oversizeAttachments = !toolFreeAttachments && conv?.assistantKind !== 'make' && attachmentsExceedExecutorBudget(attachments)
    const inlineAttachments = toolFreeAttachments || oversizeAttachments
    const promptAttachmentPaths = inlineAttachments ? [] : attachmentPaths
    const storedPaths = new Set(chatFilesEnabled ? storedChatFiles.map(file => file.path) : [])
    const inputPaths = new Set(inputImages.map(image => image.serverPath))
    const inlineAttachmentText = inlineAttachments ? inlineAttachmentsPrompt(
      attachments.filter(att => !storedPaths.has(att.serverPath) && !inputPaths.has(att.serverPath)), oversizeAttachments ? 'oversize'
      // Advice to switch to Workspace is right only where Workspace has tools.
      : modelApiNoTools || deps.chatTextOnly ? 'server-no-tools' : 'no-tools') : ''
    const storedFilesText = chatFilesEnabled ? chatFilesPrompt(storedChatFiles) + '\n\n' + inlineAttachmentsPrompt(attachments.filter(att => storedPaths.has(att.serverPath) && att.dataBase64.length > 0), 'storage') : ''
    // Есть сессия → продолжаем одним ходом (--resume). Нет (новый разговор или
    // сессия сброшена после удаления/правки) → пересобираем промпт из текущей
    // истории БД, чтобы контекст модели совпадал с видимым (без удалённых реплик).
    // Хинт о формате уточняющих вопросов (```questions) — форма ответов в чате;
    // ```image — созданная картинка показывается прямо в сообщении.
    let knowledgeRevision: string | undefined
    let kbContext: TurnRequestInfo['kbContext']
    // Every roles turn starts without a thread and reads its history again at every step.
    // The latest messages are enough: older ones stay within reach of the history tools.
    const shortHistory = useRoles && isWorkspaceAssistantMode(conv?.assistantMode) && deps.historyMcpBaseUrl && deps.historyTool &&
      !effectiveDisabledContext(conv?.disabledContext ?? [], new Set(settings.requiredContextItems ?? [])).has('mcp-history')
      // A summary already carries the older part, so half of the messages is enough next to it.
      ? Number(process.env.VC_ROLES_HISTORY_CHARS) || ROLES_HISTORY_CHARS / (conv?.summary?.text?.trim() ? 2 : 1) : undefined
    const coldHistory = replay || command || (sessionId && !chatFilesEnabled) ? null
      : chosen ? await prepare('история сообщений', chosenConversation(deps.db.chat, userId, conversationId, req.messageId, chosen, before.length,
          conv?.assistantKind === 'make' ? makeAttachmentLabels : promptAttachmentPaths))
      : await prepare('история сообщений', conversationHistory(deps.db.chat,userId,conversationId,conv,req.messageId,
          conv?.assistantKind === 'make' ? makeAttachmentLabels : promptAttachmentPaths, shortHistory))
    // Direct turns can start before the first message is published. Attachment labels
    // alone do not mean the history already contains the incoming segments.
    const useSegments = !req.messageId && !coldHistory?.count && !conv?.summary?.text?.trim()
    let conversationPrompt = coldHistory && !useSegments ? coldHistory.text
      : buildPrompt(req.segments, conv?.assistantKind === 'make' ? makeAttachmentLabels : promptAttachmentPaths)
    if (sessionId && !coldHistory) {
      const missed = await prepare('пропущенные сообщения', deps.db.chat.messagesOutsideThread(userId, conversationId, req.messageId))
      if (missed.length) conversationPrompt = missedMessages(missed) + '\n\n' + conversationPrompt
    }
    if (temporary && answeredQuestion) {
      const exchange = await prepare('история мода', deps.db.chat.historyText(userId, conversationId, req.messageId,
        { fromMessageId: temporary.startId ?? answeredQuestion.id }))
      if (exchange.length) conversationPrompt = coldStartPrompt(exchange,
        conv?.assistantKind === 'make' ? makeAttachmentLabels : promptAttachmentPaths)
    }
    if (limits.length && !useSegments) conversationPrompt = 'Ограничения и разрешения, которые пользователь назвал раньше, его словами. Более поздние отменяют ранние:\n' + limits.map(item => '- ' + item).join('\n') + '\n\n' + conversationPrompt
    if ((shortHistory || chosen) && coldHistory?.truncated && !useSegments) conversationPrompt = SHORT_HISTORY_HINT + '\n\n' + conversationPrompt
    const plannerHistory = conversationPrompt
    if (inputImages.length) conversationPrompt += '\n\nИзображения переданы как визуальные входы запроса: ' + inputImages.map(image => JSON.stringify(image.serverPath)).join(', ') + '. Рассмотри их перед ответом; не выдумывай невидимые детали.'
    const mediaPaths = storedChatFiles.filter(file => isChatMedia(file.path)).map(file => file.path)
    if (workspaceMedia && mediaPaths.length) conversationPrompt += '\nМедиа беседы (данные): ' + JSON.stringify(mediaPaths.slice(0, 100))
    if (storedFilesText) conversationPrompt += '\n\n' + storedFilesText
    if (inlineAttachmentText) conversationPrompt = conversationPrompt ? `${conversationPrompt}\n\n${inlineAttachmentText}` : inlineAttachmentText
    // Режимы БЗ разговора (одно место на все три ветки):
    //   auto   — авто-инъекция контекста ДА + инструменты mcp__kb__* ДА;
    //   manual — авто-инъекции НЕТ, инструменты ДА (усиленный хинт «сначала БЗ»);
    //   off    — ничего.
    // Инспектор контекста: пункты, выключенные пользователем, не попадают ассистенту.
    const requiredContext = new Set(settings.requiredContextItems ?? [])
    const disabledContext = effectiveDisabledContext(conv?.disabledContext ?? [], requiredContext)
    if (flow?.lean) {
      for (const id of leanOmissions(flow, settings.chatInstructions, requiredContext)) disabledContext.add(id)
    }
    applyRequiredOnly(disabledContext, requiredContext, settings.chatInstructions)
    applyChatModes(disabledContext, disabledContext.has(REQUIRED_ONLY_CONTEXT_ID), requiredContext)
    const selectedComputer = cameraChat ? (await deps.db.chat.computerContext(userId, conversationId))?.computer_agent_id ?? null : null
    const computer = cameraChat && needsComputerTools(disabledContext, conversationPrompt,
      req.segments.map(segment => segment.text).join('\n'), !!selectedComputer, cameraRequest)
    const textOnlyTurn = !workspaceMode || !!deps.chatTextOnly || Boolean(req.delegation && !deps.delegation!.referenceTicket(req.delegation))
    // Build Core instructions independently of the conversation for tool-free turns.
    const webEnabled = !replay && !req.delegation && !disabledContext.has('mcp-web') && !!(deps.webGrant || deps.modelApiWeb)
    const messageMark = !textOnlyTurn && conversationPrompt.trim() ? builtins.text('builtin.message') : USER_MESSAGE_MARK
    const noTools = !replay && !req.delegation && textOnlyTurn && !webEnabled && !chatFilesEnabled && conv?.assistantKind !== 'make'
      ? TOOL_FREE_PREFIX + builtins.text('builtin.no-tools-answer')
      : TOOL_FREE_TURN_HINT
    let basePrompt = textOnlyTurn && webEnabled
      ? 'Используй только предоставленные инструменты. Shell и локальные файлы недоступны.'
      : textOnlyTurn ? (conv?.assistantKind === 'make' ? '' : chatFilesEnabled ? 'Используй только предоставленные инструменты текущей беседы. Shell, сеть и рабочие инструменты недоступны.' : noTools) : conversationPrompt.trim() ? `${messageMark}\n\n${conversationPrompt}` : conversationPrompt
    const prefixEnd = basePrompt.length
    const kbMode = workspaceMode && !disabledContext.has('knowledge-mode') ? (conv?.kbContextMode ?? 'auto') : 'off'
    // Chat намеренно не передаёт навыки: этот режим остаётся чистым диалогом.
    const effectiveSkills = workspaceMode ? enabledContextSkills(conv?.skillNames ?? [], disabledContext) : []
    // Любые MCP-источники, выключенные пользователем или модом
    // (remote/browser/console/make/kanban/kb/history), уходят в --disallowedTools.
    const disallowedTools: string[] = [...disabledContext].map(toolNameForContextId).filter((tool): tool is string => tool !== null && !(chatFilesEnabled && tool === 'mcp__history__*'))
    // Для цельных MCP-поверхностей deny-list остаётся защитой раннера, но
    // выключенная конфигурация не должна даже подключать сервер и рекламировать
    // его модели. Иначе модель видит подсказку об инструменте, который затем
    // отклоняется политикой.
    const browserToolsEnabled = !disabledContext.has('mcp-browser-preview')
    const consoleToolsEnabled = !disabledContext.has('mcp-console-pty')
    const makeToolsEnabled = !disabledContext.has('mcp-make-files')
    const kanbanToolsEnabled = !disabledContext.has('mcp-kanban-board')
    const historyEnabled = workspaceMode && !req.delegation && !disabledContext.has('mcp-history') && Boolean(deps.historyMcpBaseUrl && deps.historyTool)
    if (!replay && !req.delegation && (textOnlyTurn || model.endsWith('-direct')) && conv?.assistantKind !== 'make') {
      basePrompt += '\n\n' + modelNameHint(provider, model)
    }
    if (historyEnabled && (conv?.messageCount ?? 0) > 200) {
      basePrompt += '\n\n' + builtins.text('builtin.history')
    }
    const knowledgeStart = basePrompt.length
    if (workspaceMode && !req.delegation && deps.kb && kbMode === 'auto' && kbAutoContextEnabled()) {
      const kbQuery = req.segments.map((segment) => segment.text).join(' ').trim()
      if (kbQuery) {
        const usage = await prepare('учёт обращений к базе знаний', deps.kbUsage?.begin(
          { userId, conversationId, projectId: conv?.projectId ?? null, turnId, source: 'auto' },
          kbQuery
        ))
        try {
          // Вид пользователя: общий раздел + его персональные знания + знания
          // проекта чата. Права считает kbViewOf (kb/access.ts), а не ход.
          // Сборку блоков делает kb/autoContext.ts — та же, что у CI-рана.
          const auto = await prepare('поиск в базе знаний', buildKbAutoContext(deps.kb, kbQuery, {
            ...(await prepare('доступ к базе знаний', kbViewOf(deps.db, userId))),
            ...(conv?.projectId ? { projectId: conv.projectId } : {})
          }))
          if (auto.text) {
            knowledgeRevision = sourceRevision(auto.text)
            kbContext = { confidence: auto.bundle.confidence, sections: auto.contextSections }
            basePrompt = `${basePrompt}${auto.text}`
            usage?.complete({
              deliveredChars: auto.text.length,
              injected: true,
              bundleTokens: auto.bundle.estimatedTokens,
              confidence: auto.bundle.confidence,
              sections: auto.sections
            })
          } else {
            usage?.empty(auto.emptyReason ?? 'no-match', auto.bundle.confidence)
          }
        } catch (err) {
          // KB не должна блокировать основной ход: поиск может быть временно недоступны.
          usage?.fail(err instanceof Error ? err.message : String(err))
          if (err instanceof TurnStartTimeout) throw err
        }
      }
    }
    const studioRead = isolation || replay || req.delegation || req.assistantContext ? null
      : studioDefaults(deps.db, userId, conv?.projectId ?? null, disabledContext, dispatchText, kbMode)
    const defaults = studioRead ? await prepare('Studio knowledge', studioRead) : ''
    if (defaults) knowledgeRevision = sourceRevision([knowledgeRevision ?? null, defaults])
    // Контекст проекта — явная часть каждого хода связанного чата, даже если
    // у проекта ещё нет описания или репозитория: модель не должна угадывать,
    // к какому проекту относится разговор.
    const projectContext = conv?.projectId ? await prepare('контекст проекта', deps.db.projects.getProject(userId, conv.projectId)) : null
    const includeProject = workspaceMode && !!conv?.projectId && !disabledContext.has('project-binding')
    let taskBlock: string | null = null
    let boardBlock = ''
    // Контекст задачи, к которой привязан чат: иерархия, этап воркфлоу, папка и
    // ветка разработки. Без этого чат «знает» только проект, хотя task_id есть.
    // Контекст задачи выключается отдельно от проекта: постановка бывает
    // длинной, и «убрать критерии приёмки, оставив проект» — законное желание.
    if (workspaceMode && !req.delegation && conv?.taskId && !disabledContext.has('project-binding') && !disabledContext.has('task-context')) {
      const tc = await prepare('контекст задачи', deps.db.tasks.getTaskChatContext(userId, conversationId, deps.agents ? (agentId) => deps.agents!.isOnline(agentId) : undefined))
      if (tc) {
        const task = conv.projectId ? await prepare('задача проекта', deps.db.tasks.getCiTask(userId, conv.projectId, conv.taskId)) : null
        // Текст строит `prompt/contextBlocks.ts` — тот же код, что и предпросмотр
        // инспектора. Дизайн из Make: макет — часть постановки, без ссылки
        // модель его не найдёт.
        taskBlock = taskContextBlock({
          context: tc,
          description: task?.description ?? null,
          acceptanceCriteria: task?.acceptanceCriteria ?? null,
          designLines: task?.designs?.length ? designPromptLines(task.designs, makeDesignPreviewUrl) : []
        })
      }
    }
    // Панель ассистента работает и в приватном kanban-чате, и в обычном чате
    // проекта, выбранном в её селекторе. Признак второго — `assistantContext`:
    // его шлёт только эта панель, обычный чат сайдбара такого поля не имеет.
    // The operator mode coordinates the project board without the Kanban widget's snapshot.
    const kanbanTurn = workspaceMode && (Boolean(req.assistantContext) || (conv?.assistantMode as string | undefined) === 'operator')
      && (conv?.assistantKind === 'kanban' || (!conv?.assistantKind && Boolean(conv?.projectId)))
    // An external application gets its tools on its own turns and on the user's turns; never on another application's.
    const externalTools = (application: import('@voicechat/shared').ApplicationId, toolConversationId = conversationId) =>
      workspaceMode && (!req.delegation || req.delegation.applicationId === application)
        ? deps.externalMcpUrl?.(application, { userId, conversationId: toolConversationId, turnId }) : undefined
    // External Kanban (projects=https://…) serves `/mcp/kanban` with a core MCP token instead of the shared secret.
    const externalKanban = kanbanTurn && kanbanToolsEnabled ? externalTools('projects') : undefined
    // An operator conversation outside any project has no board tools although its instruction names them.
    if (workspaceMode && (conv?.assistantMode as string | undefined) === 'operator' && !conv?.assistantKind && !conv?.projectId) {
      boardBlock = OPERATOR_WITHOUT_PROJECT_NOTE
    }
    if (kanbanTurn && req.assistantContext) {
      // С инструментами канбана envelope не нужен: модель читает и меняет доску
      // сама. Без них (старый деплой, инструменты не подняты) остаётся прежний
      // режим предложений — иначе ассистент вообще ничего не сможет сделать.
      boardBlock = kanbanToolsEnabled && (deps.kanbanMcpBaseUrl || externalKanban)
        ? `\n\n## Режим канбан-ассистента\n${builtins.text('builtin.mode.kanban')}\n${JSON.stringify(req.assistantContext)}`
        : `\n\n## Режим канбан-ассистента\nОтветь JSON-объектом {"text":"...","commands":[]}. Доступные команды: navigate.project-settings, navigate.task, propose.task-update, propose.rephrase, propose.acceptance-criteria, propose.settings-update. Для поиска карточек используй toolResults.query: шлюз предпочитает семантический UI-снимок, а без него делает API-fallback. Любые изменения только propose; они проходят общий action-шлюз после подтверждения — не утверждай, что они применены. Используй только безопасный снимок ниже.\n${JSON.stringify(req.assistantContext)}`
    }
    // Инструкции чата (терминал/проводник, вопросы, картинки, task-launch, свои) —
    // включённые в настройках и не выключенные в инспекторе этого разговора.
    // У «Консоли с ассистентом» терминал уже открыт справа: подсказка «вставь
    // tool-блок console» модели не даётся, а такой блок из ответа вырезается.
    // Make: править проект — и есть задача чата, спрашивать «завести задачу или работать
    // в чате» (task-launch) бессмысленно; терминал в чат тоже не вставляем.
    // Фильтр по виду чата — общий с инспектором контекста
    // (`instructionsForAssistantKind` в `@voicechat/shared`): пока он жил здесь
    // двумя `.filter`, предпросмотр показывал подсказки, которых в этом чате
    // не будет. Канбан-ассистент с «Автопилотом» действует сам — task-launch
    // ему не даём (`turnChatInstructions`).
    const instructions = turnChatInstructions(
      effectiveChatInstructions(replay || req.delegation ? [] : flow ? personalInstructions : withVideoMode(withComputerMode(withChatModes(instructionsForMakeTesting(personalInstructions, conv, turnSharedMode, await operatorUnavailableReason(deps.db, userId, conv),
        // Without a dispatcher choice the roles turn still gets the short catalog: full texts load by id.
        capabilitySelection ?? (useRoles ? { skillIds: [], instructionsOff: [] } : null), builtins.text,
        // The dispatcher has already read every description: the model needs only the ids to reach the rest.
        !!capabilitySelection), conv, webEnabled, disabledContext, builtins.text), chatFilesEnabled ? conv : null, builtins.text), conv, builtins.text), disabledContext),
      conv,
      kanbanTurn,
      !!deps.chatTextOnly
    )
    // Тумблер `make-context` — такой же, как у прочих источников: инспектор его
    // показывает, значит ход обязан его слушать.
    // Model API stand: the model has no tools, so Core reads and writes Make files itself (makeTextFiles.ts).
    // Only an explicit «План» is read-only: the automatic plan of big requests needs the tool-driven flow.
    const makeText = !isolation && isWorkspaceAssistantMode(conv?.assistantMode) && !testOnly && modelApiNoTools && makeToolsEnabled && !req.delegation && conv?.assistantKind === 'make' && deps.makeMcpBaseUrl
      ? { readOnly: permissionMode === 'plan' && !makeAutoPlan,
          call: makeToolCaller(`${deps.makeMcpBaseUrl}&conv=${encodeURIComponent(conversationId)}&turn=${encodeURIComponent(turnId)}&note=${encodeURIComponent(req.segments.map((s) => s.text).join(' ').replace(/\s+/g, ' ').trim().slice(0, 80))}`, deps.makeToolFetch, budget.cancellation.signal),
          live: makeFileStreamFilter() }
      : undefined
    const makeTextContext = makeText ? await prepare('файлы Make', makeTextFilesContext(makeText.call, makeText.readOnly)) : null
    const makeTextBlock = makeTextContext?.instructions ?? ''
    const conversationEnd = conversationPrompt.length
    if (makeTextContext) conversationPrompt += `\n\n${makeTextContext.files}`
    const makeToolFiles = !staged && !makeText && workspaceMode && makeToolsEnabled && !req.delegation && conv?.assistantKind === 'make' && deps.makeMcpBaseUrl
      ? await prepare('снимок Make', makeToolFilesContext(
          makeToolCaller(`${deps.makeMcpBaseUrl}&conv=${encodeURIComponent(conversationId)}&turn=${encodeURIComponent(turnId)}`, deps.makeToolFetch, budget.cancellation.signal),
          permissionMode === 'plan',
          req.segments.some(segment => segment.text.includes('--- BEGIN UNTRUSTED WEB PREVIEW ELEMENT ---'))
            ? undefined : deps.make?.workspaceFocus?.bind(deps.make, conversationId)
        ).catch(() => null))
      : null
    const makeContextBlock = (workspaceMode || makeTextBlock) && !req.delegation && conv?.assistantKind === 'make' && deps.make && !disabledContext.has('make-context')
      ? await prepare('контекст Make', deps.make.promptContext(conversationId).catch(() => ''))
      : ''
    // Чат студии картинок: модель должна знать, что уже лежит в галерее, и
    // что нарисованное надо показать fenced-блоком — иначе оно туда не попадёт.
    const studioContextBlock = workspaceMode && !req.delegation && conv?.assistantKind === 'images' && deps.studioContext
      ? await prepare('контекст студии', deps.studioContext(conversationId).catch(() => ''))
      : ''
    // A selected embedded stand is the default Make browser. A separate stand window reports
    // no embedded target and therefore keeps its bound Playwright Reader route.
    const makeStandBrowser = workspaceMode && !req.delegation && conv?.assistantKind === 'make'
      ? await prepare('браузер Make', deps.make?.browserTarget?.(conversationId).catch(() => null) ?? null)
      : null
    const makeBrowser = workspaceMode && !req.delegation && conv?.assistantKind === 'make' && !makeStandBrowser
      ? await prepare('сеанс Make', makeBrowserSession(deps.db, userId, conv, entitlements.capabilities))
      : null
    let makeBrowserBlock = browserToolsEnabled && makeBrowser ? makeBrowserPromptBlock(makeBrowser, builtins.text) : ''
    const variableBlock = replay || disabledContext.has('studio-variables') ? '' : variables.prompt()
    const compiled = replay ? { blocks: [], offsets: [], text: '' } : compileModeContext({
      builtin: builtins.text,
      personalization: !req.delegation && !disabledContext.has('personalization')
        ? answerPreferences(settings.personalization, workspaceMode, chatPreferences) : null,
      instructions, project:includeProject ? projectContext : null,
      projectId:includeProject ? conv?.projectId ?? null : null,
      taskContext:taskBlock, makeContext:makeContextBlock, now:new Date()
    }, defaults, dispatchStage?.row.decision?.routing, {base:basePrompt, board:boardBlock, hasConversationPrompt:!!(textOnlyTurn && conversationPrompt.trim())}, variableBlock)
    const webRule = webEnabled ? '\n\n' + WEB_RULE : ''
    const filesBase = compiled.text + webRule + (makeToolFiles ? `\n\n${makeToolFiles}` : '')
    const makeRulesBase = filesBase + (makeTextBlock ? `\n\n${makeTextBlock}` : '')
    const promptBase = makeRulesBase + (!staged && makeBrowserBlock ? `\n\n${makeBrowserBlock}` : '') + (studioContextBlock ? `\n\n${studioContextBlock}` : '')
    // Режим вопроса (roadmap-4 п.4): пользователь сам выбрал «План» для Make-чата — ему нужен ответ, а не план.
    const makeQuestion = !testOnly && workspaceMode && conv?.assistantKind === 'make' && permissionMode === 'plan' && !makeAutoPlan
    const promptQ = makeQuestion ? `${promptBase}\n\n## Режим вопроса\nФайлы проекта менять нельзя (инструменты записи недоступны). ${builtins.text('builtin.mode.question')}` : promptBase
    let prompt = workspaceMode && makeAutoPlan
      ? `${promptBase}\n\n## Режим плана (большая переделка)\n${builtins.text('builtin.mode.plan')} Файлы в этом ходе менять нельзя. Закончи вопросом, подтверждает ли пользователь план — после «да» он пришлёт следующий запрос, и ты выполнишь его целиком.`
      : promptQ
    const afterPlan = prompt.length
    if (!makeChat && !executionDisabled && !target && role !== 'admin') {
      broadcast({ t: 'claude.error', conversationId, message: 'Нет доступной online-машины: remote-команды заблокированы' }, userId)
    }
    const requestedTarget = target
    // Проектный ход с Git-репозиторием стартует только после системного refresh
    // общей базовой ветки. Task-workspace уже содержит feature-ветку и управляется
    // CI lifecycle: переключать его на main означало бы потерять контекст задачи.
    if (!isolation && !stand && conv?.projectId && projectContext?.gitUrl && target && deps.ensureProjectMainCurrent
      && conv.assistantKind !== 'make' && conv.workspace?.mode !== 'task_workspace') {
      const projectMachine = await prepare('машина проекта', deps.db.machines.getProjectMachine(conv.projectId, target))
      const projectPath = projectMachine?.directories?.projectWorkdir.path || projectMachine?.path || ''
      // Машина хода унаследована чатом, но к проекту не привязана (свежий проект,
      // машина по умолчанию пользователя): проверять нечего — на ней нет общей копии
      // проекта. Блокировать такой чат нельзя, иначе Git-проект без привязок вообще
      // не отвечает; модель лишь предупреждается, что копия не проверялась.
      if (!projectPath) {
        prompt = `${prompt}\n\nМашина «${deps.agents?.nameOf(target) ?? target}» не привязана к проекту: общая копия репозитория на ней не проверялась, актуальность относительно origin/${projectContext.ciBaseBranch || 'main'} не подтверждена.`
      } else if (req.skipProjectSync) {
        // Это и есть ход-исправление: preflight пропускаем намеренно, но модель
        // обязана знать, что копия не сверена с origin и чинит её именно она.
        prompt = `${prompt}\n\nСистемный preflight общей копии проекта пропущен для этого хода: копия ${projectPath} не сверена с origin/${projectContext.ciBaseBranch || 'main'}. Приведи её в порядок сам и не считай базовую ветку актуальной.`
      } else {
        try {
          const snapshot = await prepare('синхронизация проекта', deps.ensureProjectMainCurrent({
            userId, projectId: conv.projectId, conversationId, agentId: target,
            path: projectPath, branch: projectContext.ciBaseBranch || 'main', gitUrl: projectContext.gitUrl
          }))
          prompt = `${prompt}\n\nАктуальная базовая ветка: ${projectContext.ciBaseBranch || 'main'} @ ${snapshot.baseSha}. Системный preflight подтвердил совпадение с origin.`
          // Модель обязана знать, что копию перед ходом чинили: спрятанный stash
          // и смена ветки объясняют, почему прежние правки в файлах исчезли.
          if (snapshot.autoHealed) prompt = `${prompt} Копию пришлось привести в порядок: ${snapshot.autoHealed}. Не восстанавливай спрятанное сам — сообщи пользователю, если это похоже на его незавершённую работу.`
        } catch (error) {
          if (error instanceof TurnStartTimeout) throw error
          starting.delete(conversationId)
          const detail = error instanceof Error ? error.message : String(error)
          const base = projectContext.ciBaseBranch || 'main'
          // К отказу сразу прикладываем готовое исправление: пользователю
          // остаётся нажать кнопку, а разбираться будет модель в этом же чате.
          const dirty = dirtyProjectPattern.test(detail)
          const message = projectSyncMessage(detail)
          stages.close('error', undefined, undefined, 'tool_failed', undefined, 'stop', message)
          broadcast({
            t: 'claude.error',
            conversationId,
            message,
            fix: dirty
              ? {
                  label: 'Исправить копию',
                  skipProjectSync: true,
                  prompt: [
                    `Синхронизация общей копии проекта с origin/${base} остановлена: в рабочей копии ${projectPath} есть локальные изменения.`,
                    message,
                    'Разберись с копией на этой машине по шагам:',
                    `1) покажи \`git -C ${projectPath} status --porcelain --untracked-files=all\` и \`git -C ${projectPath} stash list\`;`,
                    '2) нужное сохрани — отдельной ветке или коммитом, ничего не выбрасывая молча;',
                    '3) лишнее убери (`git restore`, `git clean -fd` только по конкретным путям, которые назовёшь);',
                    `4) верни копию на ${base} и обнови её fast-forward до origin/${base};`,
                    '5) в конце покажи, что дерево чистое и SHA совпал с origin.',
                    'Если что-то выглядит как чужая незавершённая работа — останови на этом и скажи, что нашёл, вместо удаления.'
                  ].join('\n')
                }
              : {
                  label: 'Разобраться в чате',
                  skipProjectSync: true,
                  prompt: [
                    message,
                    `Копия: ${projectPath}, базовая ветка: ${base}.`,
                    'Выясни причину на машине, покажи диагностику и предложи, что делать. Ничего необратимого без моего подтверждения.'
                  ].join('\n')
                }
          }, userId)
          return
        }
      }
    }
    // Клиент рисует шапку ответа сразу: движок/модель/машина известны уже здесь.
    // Шлём до подготовки контекста БЗ и вложений (они занимают секунды), иначе
    // до этого момента в шапке стоят догадки клиента без наследования от проекта.
    broadcast({ t: 'claude.start', conversationId, provider, model, execTarget: requestedTarget }, userId)
    // Инструменты БЗ — ВНЕ ветки `remote`: база знаний read-only и нужна модели
    // и в ходе без машины (там она вообще единственный источник контекста).
    const afterPreflight = prompt.length
    const kbToolAvailable = async (): Promise<boolean> => {
      if (!deps.kb || !deps.kbMcpBaseUrl || kbMode === 'off' || deps.kbToolEnabled === false) return false
      try {
        return (await deps.kb.status()).available
      } catch {
        return false // сломанный индекс = инструмента нет, ход продолжается
      }
    }
    const loadedSkills = new Map<string, string>()
    let kbMcpUrl: string | undefined
    let pageCheck: StageToolHandle | undefined
    let research: StageToolHandle | undefined
    if (!req.delegation && await prepare('статус базы знаний', kbToolAvailable())) {
      if (!makeChat && !staged) {
        prompt += '\n\n' + MACHINE_STAND_HINT
        if (stand) prompt += '\nПодключённый стенд: ' + JSON.stringify(stand) +
          (executionDisabled ? ' Машина недоступна. Можно вызвать stand_detach.' : '')
      }
      kbToolToken = randomUUID()
      kbMcpUrl = `${deps.kbMcpBaseUrl}&turn=${encodeURIComponent(kbToolToken)}`
      deps.kbTool?.register(kbToolToken, {
        pageCheck: () => pageCheck?.run,
        research: () => research?.run,
        onSkillLoaded: (id, text) => loadedSkills.set(instructionContextId('mode-skill-' + id), sourceRevision(text.trim())),
        userId,
        conversationId,
        projectId: conv?.projectId ?? null,
        turnId,
        disabledTools: [
          ...(disabledContext.has('mcp-kb-search') ? ['search' as const] : []),
          ...(disabledContext.has('mcp-kb-document') ? ['document' as const] : []),
          ...(disabledContext.has('mcp-kb-topics') ? ['topics' as const] : [])
        ],
        runtimeContext: {
          ...(projectContext ? { projectName: projectContext.name, projectGitUrl: projectContext.gitUrl } : {}),
          llm: {
            provider,
            model,
            engineId: resolvedEngine.engine?.id ?? null,
            source: projectLlm ? 'project' : (conv?.llmProvider ? 'conversation' : 'user')
          },
          // Снимок не содержит учётных данных: Settings хранит только безопасные
          // UI-предпочтения. Рядом даём фактические значения чата после наследования.
          userSettings: {
            ...settings,
            conversation: conv ? {
              id: conv.id, execTarget: conv.execTarget, workdir: conv.workdir,
              skillNames: conv.skillNames, llmEngineId: conv.llmEngineId ?? settings.llmEngineId,
              llmProvider: conv.llmProvider ?? settings.llmProvider,
              llmModel: conv.llmModel ?? (settings.llmProvider === 'claude' ? settings.model : settings.codexModel),
              reasoningEffort,
              deepThinking,
              permissionMode: conv.permissionMode ?? settings.permissionMode,
              kbContextMode: conv.kbContextMode ?? 'auto', projectId: conv.projectId ?? null
            } : null
          }
        }
      })
    }
    let historyMcpUrl: string | undefined
    const chatOutput: ChatOutput = {
      files: [],
      generate: async (prompt, chatSize, source) => {
        if (!activeTurn || activeTurn.done || budget.limit()) throw Error('Turn stopped')
        if (chatOutput.cancel) throw Error('Дождитесь завершения генерации.')
        try {
          return await llmImageStudioGenerator({ client, userId, model, chatSize })({
            prompt, onCancel: cancel => { chatOutput.cancel = cancel },
            ...(source ? { source: source.data, ...(source.preview ? { chatPreview: source.preview } : {}) } : {})
          })
        } finally { chatOutput.cancel = undefined }
      }
    }
    const mediaEnabled = (chatFilesEnabled || (workspaceMedia && historyEnabled)) && !disabledContext.has(VIDEO_INSTRUCTION_CONTEXT_ID)
      && (mediaPaths.length > 0 || disabledContext.has(VIDEO_MODE_CONTEXT_ID))
    const cancelMedia = new AbortController()
    if (historyEnabled || chatFilesEnabled) {
      historyToolGrantId = randomUUID()
      historyMcpUrl = `${deps.historyMcpBaseUrl}&turn=${encodeURIComponent(historyToolGrantId)}`
      deps.historyTool!.register(historyToolGrantId, { userId, conversationId,
        ...(mediaEnabled && { mediaPaths, cancelMedia, output: chatOutput }), ...(chatFilesEnabled ? { filesOnly: true, output: chatOutput, computer,
          ...(computer && cameraRequest && { cameraRecord: { text: dispatchText, selected: cameraReply ?? selectedComputer } }) }
        : conv?.assistantMode === 'operator' ? { look: true, output: chatOutput } : {}) })
    }
    // Инструменты веб-превью (mcp__browser__*) — вне ветки `remote`: действия
    // выполняет браузер пользователя, машина-агент для них не нужна. Токен подписан
    // секретом MCP и снимать его не нужно (см. `reader/turnToken.ts`).
    const afterEnvironment = prompt.length
    let previewMcpUrl: string | undefined
    let previewSurface: 'panel' | 'chromium' | 'make-preview' | undefined
    // External Web Reader (web-reader=https://…) serves `/mcp/preview` with a core MCP token for the conversation.
    const previewAllowed = browserToolsEnabled && workspaceMode && conv && conv.assistantKind !== 'make' && entitlements.capabilities.some(capability => capability === 'web-reader.use' || capability === 'playwright-reader.use')
    const externalPreview = previewAllowed ? externalTools('web-reader') : undefined
    if (externalPreview) previewMcpUrl = externalPreview
    else if (!req.delegation && previewAllowed && deps.previewMcpBaseUrl && deps.previewTurns) {
      previewMcpUrl = `${deps.previewMcpBaseUrl}&turn=${encodeURIComponent(deps.previewTurns.issue({ userId, conversationId }))}`
    }
    if (browserToolsEnabled && workspaceMode && !req.delegation && conv?.assistantKind === 'make' && !makeBrowser && deps.previewMcpBaseUrl && deps.previewTurns) {
      previewMcpUrl = `${deps.previewMcpBaseUrl}&turn=${encodeURIComponent(deps.previewTurns.issue({ userId, conversationId }))}`
      previewSurface = 'make-preview'
      const previewHint = [
        '## Превью Make (make-preview)',
        ...(makeStandBrowser ? [`Текущий тестовый стенд: «${makeStandBrowser.name}»${makeStandBrowser.url ? ` (${makeStandBrowser.url})` : ''}. Смена роли test через stand_roles переключает следующие браузерные действия.`] : []),
        builtins.text('builtin.mode.preview'),
        'Сначала вызови browser_capabilities и используй только поддерживаемые действия. Для визуальной проверки используй screenshot, если он поддерживается, иначе read.',
        builtins.text('builtin.mode.preview-closed'),
        'Ошибка make_stand_proxy_off означает, что у стенда выключен серверный прокси и действия в его превью недоступны: включи его через stand_update с proxy: true (или попроси пользователя включить прокси в настройках стенда) и повтори действие.',
        'Файлы проекта меняй только инструментами make_*.'
      ].join('\n')
      if (staged) makeBrowserBlock = previewHint
      else prompt += '\n\n' + previewHint
    }
    // A bound Make browser keeps priority and uses the reader conversation.
    const externalMakeBrowser = browserToolsEnabled && makeBrowser?.available ? externalTools('web-reader', makeBrowser.session.id) : undefined
    if (browserToolsEnabled && workspaceMode && makeBrowser?.available && (externalMakeBrowser || (deps.previewMcpBaseUrl && deps.previewTurns))) {
      previewMcpUrl = externalMakeBrowser
        ?? `${deps.previewMcpBaseUrl}&turn=${encodeURIComponent(deps.previewTurns!.issue({ userId, conversationId: makeBrowser.session.id }))}`
      previewSurface = makeBrowser.surface
    }
    // Консоль с ассистентом: инструменты mcp__console__* пишут в живую PTY-сессию
    // разговора (ptyId `console:<conv>`). Только у чата этого вида.
    let consoleMcpUrl: string | undefined
    if (consoleToolsEnabled && workspaceMode && !req.delegation && conv?.assistantKind === 'console-reader' && deps.consoleMcpBaseUrl) {
      consoleMcpUrl = `${deps.consoleMcpBaseUrl}&conv=${encodeURIComponent(conversationId)}`
    }
    // Make: инструменты mcp__make__* пишут файлы проекта разговора; `turn` нужен,
    // чтобы снимок «до правок ассистента» снимался один раз за ход.
    let makeMcpUrl: string | undefined
    const externalMake = makeToolsEnabled && conv?.assistantKind === 'make' ? externalTools('make') : undefined
    if (makeToolsEnabled && workspaceMode && conv?.assistantKind === 'make' && (externalMake || (!req.delegation && deps.makeMcpBaseUrl))) {
      // Первые слова запроса — подпись снимка «До правок: «…»», чтобы история читалась без открытия чата.
      const userText = req.segments.map((s) => s.text).join(' ').replace(/\s+/g, ' ').trim()
      const note = userText.slice(0, 80)
      makeMcpUrl = `${externalMake ?? deps.makeMcpBaseUrl}&conv=${encodeURIComponent(conversationId)}&turn=${encodeURIComponent(turnId)}${note ? `&note=${encodeURIComponent(note)}` : ''}`

    }
    let imageStudioMcpUrl: string | undefined
    const externalImages = conv?.assistantKind === 'images' ? externalTools('image-studio') : undefined
    if (workspaceMode && conv?.assistantKind === 'images' && (externalImages || (!req.delegation && deps.imageStudioMcpBaseUrl))) {
      imageStudioMcpUrl = `${externalImages ?? deps.imageStudioMcpBaseUrl}&conv=${encodeURIComponent(conversationId)}&user=${encodeURIComponent(userId)}`
    }
    // Канбан: инструменты mcp__kanban__* читают и меняют проект разговора.
    // Снимок «что открыто» приходит вместе с репликой и живёт только на время хода.
    let kanbanMcpUrl: string | undefined
    if (kanbanToolsEnabled && workspaceMode && (externalKanban || (!req.delegation && kanbanTurn && deps.kanbanMcpBaseUrl))) {
      if (req.assistantContext) deps.widgetContexts?.remember(conversationId, turnId, req.assistantContext)
      kanbanMcpUrl = `${externalKanban ?? deps.kanbanMcpBaseUrl}&conv=${encodeURIComponent(conversationId)}&turn=${encodeURIComponent(turnId)}`
      // A laboratory rehearsal: Kanban answers changing tools as accepted and changes nothing.
      if (await deps.db.chat.labRehearsalConversation(conversationId).catch(() => false)) kanbanMcpUrl += '&rehearsal=1'
    }
    let remote: { mcpUrl: string; agentName: string; policySummary?: string } | undefined
    let remoteHint = ''
    const remoteFiles = loadedAttachments.flatMap(({ uploadId, attachment }) => attachment
      ? [{ uploadId, path: attachment.serverPath, name: attachment.runnerName, dataBase64: attachment.dataBase64 }] : [])
    const needsMakeRemote = !flow || ((flow.kind === 'make' || flow.kind === 'sequence') &&
      (!flow.lean || loadedAttachments.length > 0 || /машин|remote|вложен|перенес|скопируй/i.test(flow.tasks.join(' ')) ||
        [...requiredContext].some(id => id.startsWith('mcp-remote-'))))
    if (workspaceMode && makeChat && needsMakeRemote && deps.remoteFileTool && deps.mcpBaseUrl) {
      remoteFileToken = randomUUID()
      deps.remoteFileTool.register(remoteFileToken, remoteFiles, { userId, conversationId })
      remote = {
        mcpUrl: deps.mcpBaseUrl + '&make=1&conv=' + encodeURIComponent(conversationId) +
          '&turn=' + encodeURIComponent(turnId) + '&files=' + encodeURIComponent(remoteFileToken) +
          (target ? '&agent=' + encodeURIComponent(target) : '') +
          (target && conv?.workdir ? '&cwd=' + encodeURIComponent(conv.workdir) : ''),
        agentName: target ? deps.agents?.nameOf(target) ?? target : 'Вложения Make'
      }
      remoteHint = 'Вложения: remote.image {path: uploadId}. Перенос файлов (если Make raw API доступен): attachment_to_make, machine_to_make, make_to_machine. Байты переносит сервер. Файлы проекта изменяй только инструментами Make. Машина ограничена папкой чата; bash поддерживает только pwd и ls, grep — буквальный поиск в одном файле.'
      if (!staged) prompt += '\n\n' + remoteHint
    }
    if (!makeChat && target && deps.agents && deps.mcpBaseUrl) {
      if (!deps.agents.isOnline(target)) {
        starting.delete(conversationId)
        const message = saved?.plan.stages.some(stage => stage.access === 'write')
          ? writeDenials.offline : `Выбранная машина «${deps.agents.nameOf(target) ?? target}» offline`
        startError(message, 'machine_offline')
        stages.close('error', undefined, undefined, 'runner_unavailable')
        return
      }
      const policy = deps.agents.policyOf(target)
      // Чат проекта видит и остальные машины проекта: query `project` включает в
      // мосте инструмент machines и параметр machine, а имена уходят в системный
      // хинт CLI. Без других машин (или вне проекта) ход остаётся прежним.
      const projectMachines = conv?.projectId ? await prepare('машины проекта', deps.db.machines.listProjectMachines(conv.projectId)) : []
      const otherMachines = projectMachines.filter((m) => m.agentId !== target).map((m) => m.name)
      remoteFileToken = deps.remoteFileTool ? randomUUID() : null
      if (remoteFileToken) {
        deps.remoteFileTool!.register(remoteFileToken, remoteFiles, { userId, conversationId, screenAgentId: target, ...(conv?.taskId ? { taskId: conv.taskId } : {}) })
      }
      const remoteCwd = stand?.folder ?? conv?.workdir ?? projectMachines.find(m => m.agentId === target)?.path
      snapshotRoot = remoteCwd
      // The operator works in several checkouts of the project at once; everyone else stays in the chat folder.
      const repos = conv?.assistantMode === 'operator' && conv.projectId && !req.delegation
        ? repositoryAccount((await prepare('репозиторий проекта', deps.db.projects.getProject(userId, conv.projectId)))?.gitUrl) : null
      remote = {
        mcpUrl:
          `${deps.mcpBaseUrl}&agent=${encodeURIComponent(target)}&conv=${encodeURIComponent(conversationId)}` +
          `${remoteFileToken ? `&files=${encodeURIComponent(remoteFileToken)}` : ''}` +
          `${remoteCwd ? `&cwd=${encodeURIComponent(remoteCwd)}` : ''}` +
          `${conv?.projectId && otherMachines.length ? `&project=${encodeURIComponent(conv.projectId)}` : ''}` +
          `${repos ? `&repos=${encodeURIComponent(repos)}` : ''}`,
        agentName: deps.agents.nameOf(target) ?? target,
        policySummary: policy ? policySummary(policy, effectiveSkills, permissionMode === 'plan') : undefined,
        ...(otherMachines.length ? { projectMachines: otherMachines } : {})
      }
    }
    // `cwd` здесь только желаемый: локальный spawn или удалённый runner уже сами
    // решают, можно ли в него перейти, и при невозможности просто пропускают chdir.
    const cwd = isolation?.files.root ?? desiredCwd
    // Роль user не имеет прав что-либо делать на сервере: без своей машины ход
    // идёт «на сервере» → форсим режим «план» (только текст/план, без изменений и
    // выполнения). На своей машине действия регулирует политика машины.
    // Make (roadmap-3 п.2): инструменты make_* не требуют машины. Неплановый ход
    // любого провайдера сохраняет выбранный режим, но получает запрет всех встроенных
    // инструментов (shell/файлы сервера) — остаются только MCP. Роль здесь не важна:
    // админ в Make-чате раньше получал встроенные Bash/Write и мог править
    // репозиторий сервера — для мастерской это лишние права, а не удобство.
    const makeOnlyExecution = workspaceMode && makeChat && permissionMode !== 'plan'
    // Канбан-ассистент: «План» для его инструментов — только явный выбор
    // пользователя в этом разговоре. Ход панели идёт без машины, и принудительный
    // plan ниже раньше делал канбан read-only (ro=1): ассистент не мог ни создать
    // карточку, ни запустить план, хотя политику изменений держит сам MCP
    // (автопилот / подтверждения). Инцидент 2026-09-02.
    const kanbanExplicitPlan = conv?.permissionMode === 'plan'
    if (executionDisabled || (role !== 'admin' && !remote && !makeOnlyExecution)) permissionMode = 'plan'
    // Встроенные инструменты Make запрещены всегда, а не только в MCP-режиме:
    // мастерская правится через make_*, и ни shell, ни файлы сервера ей не нужны.
    if (makeChat || makeOnlyExecution) disallowedTools.push(...MAKE_ONLY_DISALLOWED_TOOLS.filter((t) => !disallowedTools.includes(t)))
    // Claude в нативном plan глушит MCP, поэтому ход канбан-ассистента без машины
    // идёт в default с запретом встроенных инструментов — как Make без машины.
    // Codex остаётся в plan (read-only sandbox): его MCP работает благодаря
    // default_tools_approval_mode в раннере.
    const kanbanMcpOnly = Boolean(kanbanMcpUrl) && provider === 'claude' && !remote && !kanbanExplicitPlan && permissionMode === 'plan'
    if (kanbanMcpOnly) disallowedTools.push(...MAKE_ONLY_DISALLOWED_TOOLS.filter((t) => !disallowedTools.includes(t)))
    // Store history references, never duplicate the transcript in every reply.
    const historySummary = await prepare('история беседы', deps.db.chat.historySummary(userId, conversationId))
    const initialTitle = conv.title
    const ordinaryChat = !replay && !req.delegation && !conv.assistantKind && conv.scope !== 'kanban' && !conv.taskId
    const requestTitle = ordinaryChat && initialTitle.trim().toLowerCase() === 'новый разговор'
      && historySummary.messageCount > 0 && historySummary.messageCount <= Math.max(1, req.segments.length)
      && (!req.messageId || historySummary.lastMessageId === req.messageId)
    if (requestTitle) prompt += '\n\n' + CHAT_TITLE_INSTRUCTION
    // History before the rules: say once more, as the last words of the prompt, which message is the task.
    const beforeTail = prompt.length
    if (!textOnlyTurn && coldHistory && (coldHistory.count > 1 || prompt.length - conversationEnd > RULES_BEFORE_TAIL_CHARS)) {
      const tail = currentMessageTail(dispatchText, dispatchCapabilitiesOf?.scenarios.find(item => item.id === capabilitySelection?.scenarioId)?.title)
      if (tail) prompt += '\n\n' + tail
    }
    if (capabilitySelection?.outline) prompt += '\n\n' + outlineText(capabilitySelection.outline)
    const fixed = fixedSources(requiredContext, instructions, dispatchCapabilitiesOf)
    const layout = replay || req.delegation ? undefined : requestLayout({
      prompt, conversation: conversationPrompt, textOnly: !!textOnlyTurn, marker: messageMark,
      history: useSegments ? '' : coldHistory?.history ?? '', conversationEnd, base: basePrompt, prefixEnd,
      knowledgeStart, compiled, fixed, webRule, afterFiles: filesBase.length,
      afterMakeRules: makeRulesBase.length, beforePlan: promptBase.length, afterPlan, afterPreflight, afterEnvironment, beforeTail, order: turnSharedMode?.blockOrder
    })
    if (layout && turnSharedMode?.blockOrder) {
      prompt = textOnlyTurn ? layout.system : layout.prompt
      if (textOnlyTurn) conversationPrompt = layout.prompt
    }
    const requestSessionId = chatFilesEnabled ? null : sessionId
    // Separate system fields are not persisted by the provider. Only ordinary
    // message prompts can inherit a successful turn's manifest.
    const canReuse = layout && !textOnlyTurn && !isolation && !staged && !flow && !command && !useRoles && !chatFilesEnabled
    const threadKey = (sid: string) => sourceRevision([provider, sid, conv?.assistantMode, conv?.sharedModeId, turnSharedMode?.orderRevision])
    const last = canReuse && requestSessionId
      ? (await prepare('контекст треда', deps.db.chat.lastMessageRequest(userId, conversationId, true)))?.request : undefined
    const previous = requestSessionId && last?.threadContext?.key === threadKey(requestSessionId) ? last : undefined
    const thread = canReuse && layout ? threadPrompt({
      prompt, parts: layout.parts, previous, required: requiredContext, capabilities: dispatchCapabilitiesOf, files: makeToolFiles
    }) : undefined
    if (thread) prompt = thread.prompt
    if (consoleMcpUrl && deps.remoteFileTool) {
      if (!remoteFileToken) {
        remoteFileToken = randomUUID()
        deps.remoteFileTool.register(remoteFileToken, [], { userId, conversationId })
      }
      consoleMcpUrl += '&files=' + encodeURIComponent(remoteFileToken)
    }
    prompt = variables.mask(prompt)
    conversationPrompt = variables.mask(conversationPrompt)
    // A resumed model may repeat the service prefix even after the first turn.
    const titleStream = ordinaryChat ? chatTitleStream() : undefined
    // Детали запроса для панели «Подробнее» (всё, что мы отправили модели).
    const sourceVersions: NonNullable<TurnRequestInfo['sourceVersions']> = {
      knowledge: sourceRevision([kbMode, knowledgeRevision ?? null])
    }
    const requestInfo: TurnRequestInfo = {
      sourceVersions,
      provider,
      model,
      prompt: replay ? replay.prompt + replay.system : textOnlyTurn ? conversationPrompt + prompt : prompt,
      promptChars: replay ? replay.prompt.length + replay.system.length : prompt.length + (textOnlyTurn ? conversationPrompt.length : 0),
      resumed: Boolean(sessionId),
      reasoningEffort,
      deepThinking,
      // A tool-free turn has nothing to permit: the runner drops the mode for Claude and uses it only
      // as the Codex sandbox, so «plan» in the turn details would describe a mode the user never chose.
      ...(permissionMode && !textOnlyTurn ? { permissionMode } : {}),
      ...(cwd ? { cwd } : {}),
      ...(attachmentPaths.length ? { attachments: attachmentPaths } : {}),
      ...(executionDisabled ? { execTarget: 'Без машины (команды запрещены)' } : remote ? { execTarget: remote.agentName } : {}),
      ...historySummary,
      ...(kbContext ? { kbContext } : {})
    }
    // Окружение хода из system/init (инструменты/навыки/mcp) — только claude.
    let initInfo: ClaudeInitInfo | undefined
    const startedAt = now()
    if (budget.stopped) throw new TurnStartTimeout('cancelled')
    requestInfo.prompt = variables.mask(requestInfo.prompt)
    if (isolation) requestInfo.prompt = redact(requestInfo.prompt)
    const turn: TurnState = {
      handle: { cancel: () => {} },
      partial: '',
      verbose: Boolean(req.verbose),
      userId,
      activity: [...variables.missing].map(name => ({
        kind: 'system' as const, raw: '', summary: variables.mask('переменная не задана: ' + name)
      })),
      done: false,
      provider,
      model,
      startedAt,
      lastActivityAt: startedAt,
      requestInfo,
      execTarget: requestedTarget,
      stages,
      turnId,
      kbToolToken,
      historyToolGrantId,
      remoteFileToken,
      source: { ...req, segments: originalRequest.segments },
      backgroundStop
    }
    starting.delete(conversationId)
    activeTurn = turn
    admittedAt.set(turn.source, admittedAt.get(lockOwner) ?? startedAt)
    turns.set(conversationId, turn)
    if (finishPreparation) {
      preparing.delete(conversationId)
      finishPreparation()
      finishPreparation = undefined
    }
    progress.changed(userId, conversationId, turnId)
    const finish = (): void => {
      if (deps.siteTariffs && !req.servicePaid) settleSiteTurn(userId, turnId, budget.siteCost())
      turn.done = true
      releaseTurnTools(turn)
      if (turns.get(conversationId) === turn) turns.delete(conversationId)
      if (!saving.has(conversationId)) progress.changed(userId, conversationId, turnId)
    }
    // Нативный CLI-режим plan глушит MCP-инструменты. Если есть машина,
    // запускаем CLI в default, но remote-мост получает ro=1 и отклоняет любые
    // изменения; так в план-фазе доступны только чтение файлов и БЗ.
    const readOnlyRemote = permissionMode === 'plan' && Boolean(remote)
    // A tool-only turn (chat files, Web tools in Chat) has no local execution tools to guard, while
    // native plan rejects every MCP call («Cannot call mcp__web__web_fetch while in plan mode»).
    // A Studio project turn works only through studio_read / studio_submit of the history server.
    const studioProjectTurn = Boolean(workspaceFor(deps.db, userId, conversationId))
    const toolOnlyTurn = chatFilesEnabled || (webEnabled && textOnlyTurn) || studioProjectTurn || !!isolation?.demo
    const executionPermissionMode = readOnlyRemote || kanbanMcpOnly ? 'default'
      : toolOnlyPermissionMode(permissionMode, toolOnlyTurn, (conv?.permissionMode ?? settings.permissionMode) === 'plan')
    const executionRemote = readOnlyRemote && remote
      ? { ...remote, mcpUrl: `${remote.mcpUrl}&ro=1` }
      : remote
    const linkedTask = !req.delegation && conv?.taskId && conv.projectId ? await prepare('задача проекта', deps.db.tasks.getCiTask(userId, conv.projectId, conv.taskId)) : null
    const makeSources = workspaceMode && !disabledContext.has('mcp-make-design') && linkedTask && conv?.projectId
      ? deps.make?.taskSources({ designs: linkedTask.designs ?? [], userId, projectId: conv.projectId, taskId: linkedTask.id }) ?? []
      : []
    // Codex reports the cumulative totals of the whole thread in
    // `turn.completed`, so the turn's own spend is the difference from the
    // previous priced reply of this thread. The baseline is read before the
    // turn starts: the live counter and the saved meta then share it.
    const previousThreadUsage = provider === 'codex' && requestSessionId
      ? await prepare('статистика Codex', deps.db.chat.lastCodexThreadUsage(conversationId)) : null
    const codexPrices = provider === 'codex' || ((useRoles || directChange) && deps.codex) ? await prepare('тарифы Codex', deps.db.llm.listModelPrices()) : []
    const resumedClaude = provider === 'claude' && !chatFilesEnabled ? sessionId : null
    const previousCost = resumedClaude
      ? await prepare('Claude session cost', deps.db.chat.lastClaudeSessionCost(conversationId, resumedClaude))
      : null
    let threadId: string | null = requestSessionId
    if (resumedClaude) turn.claudeSessionId = resumedClaude
    const asTurnSpend = (usage: TurnMeta): TurnMeta => {
      if (provider === 'claude' && !staged) return claudeTurnCost(usage, resumedClaude, threadId, previousCost)
      if (provider !== 'codex' || !usage.codexThreadUsage) return usage
      const sid = usage.codexThreadUsage.sessionId || usage.sessionId || threadId
      const thread = { ...usage.codexThreadUsage, ...(sid ? { sessionId: sid } : {}) }
      const baseline = sid === requestSessionId && previousThreadUsage?.sessionId === sid ? previousThreadUsage : null
      const spend = { ...usage, ...codexTurnUsage(thread, baseline), codexThreadUsage: thread }
      const costUsd = usage.costUsd ?? codexTurnCostUsd(usage.model || model, spend, codexPrices)
      return costUsd == null ? spend : { ...spend, costUsd }
    }
    if (turn.done) return
    if (req.delegation) {
      try { await prepare('проверка доступа', deps.delegation!.authorize(req.delegation, 'execute', conversationId)) }
      catch (error) {
        if (turn.done) return
        if (error instanceof TurnStartTimeout) throw error
        stages.close('error', undefined, undefined, 'tool_failed', undefined, 'stop', preparationErrors.delegationDenied)
        finish()
        await deps.db.chat.setTurnQueuePaused(userId, conversationId, true)
        broadcast({ t: 'claude.error', conversationId, message: 'delegation_denied' }, userId)
        return
      }
    }
    if (turn.done) return
    // Identity-delegated turns stay tool-free. A shared service's ticket delegation keeps that
    // service's MCP tools (B21) and loses only shell execution: the Codex runner has no tool-free mode.
    const ticketDelegated = Boolean(req.delegation && deps.delegation!.referenceTicket(req.delegation))
    const qaInstruction = flow && !disabledContext.has(instructionContextId('make-ui-qa'))
      ? instructionsForMakeTesting([], { assistantMode: 'make', assistantKind: 'make', disabledContext: ['make-ui-test'] }, null, null, null, builtins.text)[0]?.text ?? ''
      : ''
    let forcedReason: import('@voicechat/shared').TurnErrorReason | undefined
    let cancelOnReturn = false
    const interrupt = (reason: 'timeout' | 'limit_reached' | 'budget_exhausted', message: string = reason) => {
      if (turn.done) return
      forcedReason = reason
      cancelOnReturn = true
      track(Promise.resolve(handlers.onError(message)))
      try { turn.handle.cancel() } catch { /* The runner may have disconnected. */ }
    }
    const blockedCall = () => {
      if (turn.done) return true
      const reason = budget.limit()
      if (reason) interrupt(reason)
      return !!reason
    }
    // A Make flow only forwards diagnostic entries. Observe real tool events at its child transport.
    let childId = 0
    const flowClient: LlmClient = {
      send(request, output) {
        if (blockedCall()) throw Error('Turn stopped')
        const key = 'flow-' + ++childId
        const observeChild = contextCalls.child(request.model)
        const handle = client.send({ ...request, prompt: variables.mask(request.prompt), systemPrompt: variables.mask(request.systemPrompt) }, {
          ...output,
          onActivity(entry) {
            entry = variables.mask(entry)
            if (blockedCall()) return
            if (entry.kind === 'tool_use' || entry.kind === 'tool_result') stages.activity(entry)
            if (!blockedCall()) output.onActivity?.(entry)
          },
          onUsage(usage) {
            observeChild(usage)
            budget.record(key, usage, request.model)
            if (!blockedCall()) output.onUsage?.(usage)
          },
          onDone(text, meta) {
            observeChild(meta)
            budget.record(key, meta, request.model)
            if (!blockedCall()) output.onDone(variables.mask(text), variables.mask(meta))
          }
        })
        if (cancelOnReturn) handle.cancel()
        return handle
      }
    }
    const stageClient = staged
      ? makeFlowClient(flowClient, staged, qaInstruction, permissionMode === 'plan', { builtin: builtins.text, conversationId, comparisonImage, comparisonImageError, browser: makeBrowserBlock, remote: remoteHint, runId:turnId,
          beforeTool: () => {
            if (blockedCall()) return false
            budget.tool()
            return true
          },
          canRetry: () => !turn.done && !isolation?.preventsRetry && !budget.hasTools && !budget.limit() &&
            budget.attempt < budget.snapshot().configured.maxAttempts,
          catalog:(provider==='claude'?CLAUDE_MODELS:CODEX_MODELS).map(m=>provider+':'+m.id),
          selectModel: key => {
            const [kind,id]=key.split(':')
            if (!id || kind!==provider || !isProviderAllowed(access,provider) ||
              !(provider==='claude'?CLAUDE_MODELS:CODEX_MODELS).some(m=>m.id===id) ||
              deploymentModel(access,provider,id,deps.chatModels)!==id) return
            return provider==='claude'?claudeModelAlias(id):id
          },
          onDispatch(stage) {
            const stages = requestInfo.contextStages ??= []
            stages.push(variables.mask(stage))
            if (stage.resultRevision) sourceVersions.review = sourceRevision(
              [...new Set(stages.map(item => item.resultRevision).filter(Boolean))].sort()
            )
          },
          reviews:deps.db.reviewRuns(userId,conversationId,conv?.projectId), policy:JSON.stringify([provider,permissionMode,[...disabledContext].sort(),[...requiredContext].sort()]), sources:layout?.blocks ?? compiled.blocks, required:requiredContext })
      : client
    let webCost = 0
    const webClient = countRun(webEnabled && deps.webGrant && accountedTurn ? deps.accounting!.wrap(deps.claude, {
      login: userId, session: req.billingSession, originModuleId: billingOriginForConversation(conv)
    }) : deps.claude)
    const webRequest = webEnabled && deps.webGrant && !isolation && !req.labRun
      ? webApprovals.turn(userId, conversationId, req.messageId
        ? await prepare('сообщение для Web', deps.db.chat.getMessage(userId, conversationId, req.messageId))
        : undefined, answeredQuestion, () => deps.db.chat.userMessageTexts(userId, conversationId))
      : undefined
    const web = webEnabled && deps.webGrant ? deps.webGrant({
      webRequest,
      userId, conversationId, model: model ?? '',
      client: {
        send(request, output) {
          if (turn.done || budget.limit()) throw Error('Turn stopped')
          return webClient.send(request, output)
        }
      },
      onCost: usd => {
        webCost += usd
        budget.record('web', { costUsd: webCost })
        if (turn.limitTimer) blockedCall()
      }
    }) : undefined
    turn.closeWeb = () => {
      cancelMedia.abort()
      try { chatOutput.cancel?.() } catch { /* Already closed. */ }
      web?.close()
    }
    if (web?.nativeWebSearch) {
      const index = disallowedTools.indexOf('WebSearch')
      if (index >= 0) disallowedTools.splice(index, 1)
    }
    // Allow only the tool-free lab transport. Never inherit MCP URLs, files, sessions or a working directory.
    const outbound: Parameters<typeof stageClient.send>[0] = replay ? {
      userId, model, reasoningEffort, deepThinking, prompt: replay.prompt, systemPrompt: replay.system,
      ...(provider === 'claude' ? { systemPromptMode: 'replace' as const } : {}),
      sessionId: null, textOnly: true, executionDisabled: true, permissionMode: 'plan'
    } : {
        ...(req.delegation ? { application: deps.delegation!.attribution(req.delegation), ...(ticketDelegated ? {} : { textOnly: true }) } : {}),
        ...(web ? { webMcpUrl: web.webMcpUrl, nativeWebSearch: web.nativeWebSearch } :
          webEnabled && deps.modelApiWeb ? { webConversationId: conversationId } : {}),
        ...(chatFilesEnabled || (web && textOnlyTurn) ? { toolOnly: true } : !workspaceMode || deps.chatTextOnly ? { textOnly: true } : {}),
        ...(workspaceMode && makeChat ? { toolOnly: true } : {}),
        userId, prompt: textOnlyTurn ? conversationPrompt : prompt,
        ...(textOnlyTurn && prompt ? { systemPrompt: prompt } : {}),
        sessionId: requestSessionId, model, reasoningEffort, deepThinking, permissionMode: executionPermissionMode, cwd,
        remote: ticketDelegated ? undefined : executionRemote, readOnlyRemote, executionDisabled: executionDisabled || ticketDelegated,
        ...(inputImages.length ? { attachments: inputImages } : !makeChat && !inlineAttachments && attachments.length ? { attachments } : {}),
        ...(disallowedTools.length ? { disallowedTools } : {}),
        ...(kbMcpUrl ? { kbMcpUrl, kbMode: kbMode === 'manual' ? ('manual' as const) : ('auto' as const) } : {}),
        ...(historyMcpUrl ? { historyMcpUrl } : {}),
        ...(previewMcpUrl ? { previewMcpUrl } : {}),
        ...(previewMcpUrl && previewSurface ? { previewSurface } : {}),
        // В режиме «План» консоль read-only: ввод в терминал блокируется (&ro=1).
        ...(consoleMcpUrl ? { consoleMcpUrl: permissionMode === 'plan' ? `${consoleMcpUrl}&ro=1` : consoleMcpUrl } : {}),
        ...(makeMcpUrl ? { makeMcpUrl: permissionMode === 'plan' ? `${makeMcpUrl}&ro=1` : makeMcpUrl } : {}),
        ...(imageStudioMcpUrl ? { imageStudioMcpUrl: permissionMode === 'plan' ? `${imageStudioMcpUrl}&ro=1` : imageStudioMcpUrl } : {}),
        ...(makeSources.length ? { makeSources } : {}),
        // Канбан read-only (&ro=1) только при явном «Плане» этого разговора; принудительный
        // plan хода без машины инструментов доски не касается — см. kanbanExplicitPlan.
        ...(kanbanMcpUrl ? { kanbanMcpUrl: kanbanExplicitPlan ? `${kanbanMcpUrl}&ro=1` : kanbanMcpUrl } : {})
      }
    if (!replay && !req.delegation) turn.releaseBuiltins = pinBuiltinTools(builtins, outbound)

    isolation?.restrict(outbound, deps.mcpBaseUrl ?? deps.kbMcpBaseUrl)
    // The instructions of a coding CLI cost more than the chat itself on a chat-only installation.
    if ((req.thin === true || deps.chatTextOnly) && provider === 'claude' && outbound.textOnly && !outbound.webConversationId && outbound.systemPrompt?.trim()) {
      outbound.systemPromptMode = 'replace'
    }
    sourceVersions.environment = sourceRevision({
      target, cwd, mode: conv?.assistantMode, policy: outbound.remote?.policySummary,
      skills: [...effectiveSkills].sort(), disabled: [...disallowedTools].sort(),
      permission: outbound.permissionMode, readOnlyRemote, executionDisabled: outbound.executionDisabled,
      surface: outbound.previewSurface, textOnly: outbound.textOnly, toolOnly: outbound.toolOnly
    })
    let schemas: import('@voicechat/shared').SnapshotToolSchema[] = []
    let catalog: Promise<void> | undefined
    let catalogComplete = !staged && !req.delegation
    if (((deps.measureToolCatalog && !staged) || builtins.hasTools) && !req.delegation) {
      const endpoints = [outbound.remote?.mcpUrl, outbound.kbMcpUrl, outbound.historyMcpUrl, outbound.webMcpUrl,
        outbound.previewMcpUrl, outbound.consoleMcpUrl, outbound.makeMcpUrl,
        outbound.imageStudioMcpUrl, outbound.kanbanMcpUrl]
      const urls = endpoints.filter((url): url is string => !!url)
      if (urls.length) {
        catalogComplete = false
        turn.releaseCatalog = registerSnapshotCatalog(userId, conversationId, async () => {
          let current: import('@voicechat/shared').SnapshotToolSchema[] | undefined
          await catalogSize(urls, fetch, definitions => { current = redact(definitions) })
          return current
        })
        const activeChannels = channels.filter((_, i) => !!endpoints[i])
        const context = { userId, tenantId: conv?.tenantId, mode: conv?.assistantMode ?? 'workspace' as const,
          sharedModeId: conv?.sharedModeId, projectId: conv?.projectId }
        catalog = catalogSize(urls, fetch, definitions => { schemas = definitions }, (index, definitions) => {
          const channel = activeChannels[index]
          if (channel && !isolation && !replay && !staged) observeCatalog(context, channel, definitions)
        }).then(size => {
          if (!size) return
          const { chars, count, complete, methods, outputs } = size
          catalogComplete = complete
          if (complete && schemas.length) {
            void deps.db.freshness?.observeSchemas(schemaDependencies(redact(schemas))).catch(() => undefined)
          }
          requestInfo.toolCatalog = {
            chars, count, complete, provider, bytes: size.bytes,
            bytesByServer: Object.fromEntries(size.bytesByEndpoint.map(({ index, bytes }) => [activeChannels[index]!, bytes]))
          }
          if (methods && outputs) {
            const slots = endpoints.map(Boolean)
            sourceVersions.methods = sourceRevision([slots, methods])
            sourceVersions.outputs = sourceRevision([slots, outputs])
          }
        }).catch(() => {})
      }
    }
    // Only the ordinary client receives this prompt unchanged. A staged run
    // can rewrite it independently for each node.
    if (thread) requestInfo.contextDelivery = thread.delivery
    if (!replay && !staged && !req.delegation && (thread || turnSharedMode?.blockOrder || (outbound.systemPrompt ?? outbound.prompt).startsWith(compiled.text))) {
      requestInfo.contextManifest = (layout?.blocks ?? compiled.blocks).map(({ itemIds, title, revision }) => ({
        itemIds, title, revision: revision!
      }))
    }
    const started = () => {
      turn.lastActivityAt = now()
      if (!turn.startupTimer) return
      clearTimeout(turn.startupTimer)
      turn.startupTimer = undefined
    }
    if (resumedClaude && previousCost === null) budget.unknownCost('model')
    const recordModelSpend = (usage: TurnMeta) => {
      if (staged) return
      if (resumedClaude && previousCost === null && usage.costUsd == null) budget.unknownCost('model')
      else budget.record('model', usage, modelStage.row.model)
    }
    // Before anything is written: the laboratory can later repeat this request on the same files. A failure costs only that repeat.
    const editable = conv?.assistantKind === 'make' && deps.standCode && outbound.makeMcpUrl && permissionMode !== 'plan' && !outbound.readOnlyRemote && (!isolation || isolation.copy) && !replay
      // The request names the stand by its number, while the library of an attempt numbers its only stand, the copy, anew.
      ? editableStands(outbound.makeMcpUrl).then(stands => isolation?.copy ? stands.map(stand => ({ ...stand, number: isolation.copy!.number })) : stands).catch(() => []) : undefined
    const keep = (key: string) => editable!.then(stands => Promise.all(stands.map(stand => deps.standCode!.code(userId, stand, { op: 'keep', turn: key })))).catch(() => undefined)
    const kept = editable && !isolation ? keep(turnId) : undefined
    if (kept) turn.keepFiles = () => { void kept.then(() => keep(afterTurn(turnId))) }
    let routing: RoleRoute | undefined
    let planForecast: PlanForecast | undefined
    const handlers: LlmStreamHandlers = {
        onSession: async (sid) => {
          if (turn.done) return
          started()
          // A thread with a chosen part of the conversation must not continue as if it held all of it.
          if (isolation || replay || flow || command || choice) return
          threadId = sid
          if (provider === 'claude') turn.claudeSessionId = sid
          if (conv?.claudeSessionId && conv.claudeSessionId !== `${provider}:${sid}`) {
            await deps.db.chat.setConversationContextUsage(userId, conversationId, null)
            if (turn.done) return
          }
          await deps.db.chat.setClaudeSession(userId, conversationId, `${provider}:${sid}`)
        },
        onInit: (info) => {
          info = variables.mask(info)
          if (turn.done) return
          started()
          initInfo = isolation ? redact(info) : info
          if (info.model) turn.resolvedModel = info.model
          if (info.model) {
            modelStage.row.model = info.model
            resolveAssembly(info.model)
          }
          if (info.tools) modelStage.snapshot.tools = info.tools
        },
        onDelta: async (delta) => {
          if (turn.done) return
          started()
          delta = maskDelta(delta)
          if (titleStream) delta = titleStream.push(delta)
          if (!delta) return
          turn.partial += delta
          progress.changed(userId, conversationId, turnId)
          const visible = makeText ? makeText.live(delta) : delta
          if (visible) broadcast({ t: 'claude.token', conversationId, delta: visible }, userId)
        },
        // Живой счётчик токенов: рассылается всем клиентам всегда (в отличие от
        // claude.log, который зависит от verbose) и попадает в снапшот active().
        onCalls: calls => { if (!turn.done && !staged) modelStage.row.calls = calls },
        onUsage: (rawUsage) => {
          if (turn.done) return
          started()
          const usage = asTurnSpend(variables.mask(rawUsage))
          turn.usage = usage
          contextCalls.observe(usage, provider === 'claude' && !staged)
          modelStage.usage(usage)
          recordModelSpend(usage)
          if (blockedCall()) return
          broadcast({ t: 'claude.usage', conversationId, usage: withRoleSpend(usage, turn.roleUsage) }, userId)
        },
        onDone: async (text, rawMeta) => {
          if (turn.done) return
          turn.modelAttempt?.('success')
          const rest = maskDelta('', true)
          if (rest) turn.partial += titleStream ? titleStream.push(rest) : rest
          text = variables.mask(text)
          rawMeta = variables.mask(rawMeta)
          const meta = rawMeta ? asTurnSpend(rawMeta) : rawMeta
          if ((isolation || pinnedClaude) && meta?.resolvedModel) modelStage.row.model = meta.resolvedModel
          if (!staged && meta) {
            turn.usage = { ...turn.usage, ...meta }
            recordModelSpend(meta)
            contextCalls.observe(meta, provider === 'claude', true)
            modelStage.usage(meta)
          }
          if (!routing?.planRun && blockedCall()) return
          const originalText = text
          if (isolation) {
            text = redact(text)
            turn.partial = redact(turn.partial)
          }
          turn.lastActivityAt = now()
          saving.set(conversationId, { ...turn.source, turn })
          finish()
          const roleAnswer = routing?.answer
          const answerProvider = roleAnswer?.request.provider ?? provider
          const parsedTitle = roleAnswer ? undefined : titleStream?.finish(text)
          if (parsedTitle) text = parsedTitle.body
          // Итоговая модель: из потока CLI → из настроек → у Codex с пустой
          // настройкой модель берётся из его config.toml и наружу не видна.
          const resolvedModel =
            meta?.model || model || (provider === 'codex' ? 'по умолчанию (Codex)' : model)
          // Смещения `at` считались относительно turn.partial. Если CLI вернул
          // финальный текст, отличный от накопленного (край: часть Codex), —
          // чередование невалидно, снимаем `at` (fallback к «действия над текстом»).
          // Перекладка картинок меняет длину только в хвосте ответа (после всех
          // действий), поэтому более ранние смещения не съезжают.
          const canInterleave = !text.trim() || text === turn.partial
          const activity = canInterleave
            ? turn.activity
            : turn.activity.map(({ at: _at, ...e }) => e)
          let merged: TurnMeta = {
            // Codex отдаёт usage только в самом конце. Сохраняем и последний
            // live-снапшот: так счётчики не теряются при различиях форматов CLI.
            ...turn.usage,
            ...meta,
            ...(meta?.claudeSessionCostUsd != null && meta.costUsd == null ? { costUsd: undefined }
              : webCost ? { costUsd: (meta?.costUsd ?? 0) + webCost } : {}),
            turnId,
            ...(threadId ? { sessionId: threadId } : {}),
            ...(meta?.codexThreadUsage?.sessionId ? { sessionId: meta.codexThreadUsage.sessionId } : {}),
            ...(deps.make?.turnSnapshot(turnId) ? { makeSnapshotId: deps.make.turnSnapshot(turnId) } : {}),
            // Длительность из CLI, а если её нет — измеряем по стенным часам.
            durationMs: req.labRun && useRoles ? now() - startedAt : meta?.durationMs ?? now() - startedAt,
            model: pinnedClaude ? model : resolvedModel,
            // The alias above is what the user picked; this is the model that really answered.
            // `modelUsage` of the result wins over `system/init` (set by the stream parser).
            ...(provider === 'claude' && (meta?.resolvedModel ?? turn.resolvedModel)
              ? { resolvedModel: meta?.resolvedModel ?? turn.resolvedModel } : {}),
            request: {
              ...requestInfo,
              ...(thread && threadId && (!requestSessionId || requestSessionId === threadId) ? {
                threadContext: {
                  key: threadKey(threadId), skills: Object.fromEntries([...thread.skills, ...loadedSkills]),
                  files: thread.fileRevision
                }
              } : {}),
              model: pinnedClaude ? model : resolvedModel,
              ...(initInfo?.tools ? { tools: initInfo.tools } : {}),
              ...(initInfo?.slashCommands ? { slashCommands: initInfo.slashCommands } : {}),
              ...(initInfo?.mcpServers ? { mcpServers: initInfo.mcpServers } : {})
            },
            // Активность хода — для подробного вида сообщения (персистится в meta).
            ...(activity.length ? { activity } : {})
          }
          if (routing) Object.assign(merged, roleMeta(routing, req.messageId))
          if (planForecast) merged.planForecast = planForecast
          if (dispatch) merged.dispatch = dispatch
          if (req.messageId) merged.sourceMessageId = req.messageId
          merged = variables.mask(merged)
          stages.close(routing?.planRun?.status === 'cancelled' ? 'cancelled' : 'completed', originalText, merged, undefined, text.trim() ? text : turn.partial)
          // Keep the main stage and its snapshot exclusive of the role calls.
          if (routing && !roleAnswer) merged = withRoleSpend(merged, routing.usage)
          // Ответ сохраняет сервер: клиент мог обновить страницу или уйти.
          const answerText = text.trim() ? text : turn.partial
          // A request for user input is a queue barrier even when optional widget hints are disabled.
          const inputForm = parseQuestions(answerText)
          const filteredText = stripDisabledInstructionBlocks(inputForm?.body ?? answerText, instructions)
          const allowedText = inputForm
            ? filteredText + '\n\n' + formatQuestionsBlock(inputForm.questions)
            : ensureUserInputForm(filteredText)
          const actual = merged.resolvedModel
          const expected = model.replace(/\[1m\]$/, '')
          const mismatch = pinnedClaude && actual?.startsWith('claude-') && actual !== expected && actual !== model &&
            !(actual.startsWith(expected + '-') && /^\d{8}$/.test(actual.slice(expected.length + 1)))
          const notice = mismatch
            ? [engineNotice, `⚠️ Запрошена модель «${model}», исполнитель сообщил «${actual}».`].filter(Boolean).join('\n')
            : engineNotice
          let rawText = notice && !roleAnswer ? `${notice}\n\n${allowedText}` : allowedText
          const form = conv?.assistantKind === 'make' && parseQuestions(rawText)
          if (form) {
            if (form.questions.length === 1) {
              const options = form.questions[0]!.options
              if (!options.includes(CLOSE_FORM)) options.push(CLOSE_FORM)
            } else {
              form.body += '\n\nЧтобы закрыть форму без ответа, отправьте `/dismiss` в чат.'
            }
            rawText = [form.body, formatQuestionsBlock(form.questions)].filter(Boolean).join('\n\n')
          }
          // Модель явно запрашивает выбор через структурированный блок. Сам блок
          // служебный: в историю и видимый ответ он не попадает.
          const taskLaunch = parseTaskLaunchRequest(rawText)
          if (chatOutput.warning && !taskLaunch.text.includes(chatOutput.warning)) {
            taskLaunch.text = [taskLaunch.text, chatOutput.warning].filter(Boolean).join('\n\n')
          }
          if (chatOutput.files.length && !taskLaunch.text.trim()) taskLaunch.text = 'Файлы сохранены.'
          // An unreachable Make prompt section means the model was never told about file blocks.
          if (!roleAnswer && makeText && makeTextBlock) taskLaunch.text = await applyMakeFileBlocks(makeText.call, taskLaunch.text, makeText.readOnly)
          taskLaunch.text = webRequest?.form() ?? variables.mask(taskLaunch.text)
          if (taskLaunch.request) merged.taskLaunch = taskLaunch.request
          if (taskLaunch.requests) merged.taskLaunches = taskLaunch.requests

          // Картинки, созданные CLI, лежат на сервере — перекладываем их на
          // машину разговора, откуда браузер возьмёт их напрямую. Шаг сетевой,
          // поэтому сохранение и claude.done ждут его; осечка не критична —
          // relocate вернёт исходный текст, и картинка покажется через сервер.
          //
          // Ход уже убран из `turns` (finish), а запись в БД идёт ПОСЛЕ этого
          // сетевого шага — есть окно, где ответа нет ни в реестре, ни в БД.
          // Если сервер остановится в этом окне (пересборка контейнера),
          // flushInterrupted не найдёт ход и последнее сообщение пропадёт.
          // Поэтому регистрируем отложенное сохранение: оно выполнится РОВНО
          // один раз (guard `saved`) — либо здесь после перекладки, либо из
          // flushInterrupted готовым текстом, если сервер останавливается раньше.
          let saved = false
          const persist = async (finalText: string): Promise<Message | undefined> => {
            if (saved) return undefined
            saved = true
            pendingSaves.delete(finalize)
            if (!finalText.trim()) return undefined
            if (parseQuestions(finalText)) {
              merged.userInput = { continuation: {
                provider, model: permittedModel,
                ...(command && conv ? { temporaryMode: {
                  assistantMode: conv.assistantMode ?? 'workspace', disabledContext: conv.disabledContext ?? [],
                  startId: temporary ? temporary.startId ?? answeredQuestion?.id : req.messageId
                } } : {})
              } }
            }
            const message = await deps.db.chat.addMessage(
              userId,
              conversationId,
              'ai',
              finalText,
              timeHHMM(),
              answerProvider,
              merged,
              requestedTarget,
              chatOutput.files.length ? chatOutput.files : undefined,
              turn.journal?.messageId,
              // The thread of the conversation did not take part in such a turn and keeps its size.
              roleAnswer && directChange ? undefined : conversationContextUsage(answerProvider, merged.model ?? resolvedModel, merged, now()) ?? null,
              req.messageId
            )
            webRequest?.published(message)
            if (direct && !disabledContext.has('personalization')) {
              await rememberPreferences(deps.db, userId, conversationId, req.messageId,
                req.segments.map(segment => segment.text).join('\n'))
                .catch(() => console.warn('[memory] Could not record preferences'))
            }
            if (requestTitle && parsedTitle?.title) {
              try {
                const conversation = await deps.db.chat.setInitialChatTitle(userId, conversationId, initialTitle, parsedTitle.title)
                if (conversation) {
                  broadcast(await clientEvent(deps.db, userId, { t: 'chat.conversation', conversation }), userId)
                  if (deps.chatFileStorage) await renameChatSpaces(deps.chatFileStorage, userId, conversationId, conversation.title)
                    .catch(() => console.warn('[chat] Could not update file label', conversationId))
                }
              } catch {
                console.warn('[chat] Could not save initial title', conversationId)
              }
            }
            // Итоги хода — в его обращения к БЗ: id сообщения (панель ведёт на
            // ход) и размеры промпта/входа (доля БЗ в промпте).
            await deps.kbUsage?.attachTurn({
              turnId,
              messageId: message.id,
              promptChars: requestInfo.promptChars,
              turnInputTokens: turnInputTokens(merged)
            })
            deps.conversationSummary?.consider(userId, conversationId, stages)
            if (!isolation && !replay && !req.labRun && !req.delegation) deps.onAnswerSaved?.(userId, conversationId, turnId)
            return message
          }
          // Чат студии картинок: всё нарисованное в ходе попадает в галерею.
          // Fire-and-forget: галерея — побочный продукт хода, а не его условие.
          if (!isolation && !req.delegation && conv?.assistantKind === 'images' && deps.captureStudioImages) {
            void deps.captureStudioImages(userId, conversationId, taskLaunch.text)
          }
          const emitDone = async (finalText: string, message?: Message): Promise<void> => {
            broadcast(
              await clientEvent(deps.db, userId, {
                t: 'claude.done',
                conversationId,
                text: finalText,
                meta: merged,
                engine: answerProvider,
                ...(message ? { message } : {})
              }),
              userId
            )
          }
          // Аварийное сохранение из flushInterrupted: ответ уже полный (модель
          // завершила ход), поэтому пишем как есть — без пометки interrupted и
          // без перекладки (картинки останутся серверными, но покажутся).
          async function finalize(): Promise<void> {
            if (saved) return
            await emitDone(taskLaunch.text, await persist(taskLaunch.text))
          }
          pendingSaves.add(finalize)

          const prepared = (async (): Promise<string> => {
            if (roleAnswer || isolation || replay || chatFilesEnabled || !hasImagesToRelocate(taskLaunch.text)) return taskLaunch.text
            const a = deps.agents
            // Чат без привязки к хранилищу: перед первой записью файла привязываем его к Sislexa машины по умолчанию.
            const binding = await deps.db.machines.getChatStorageBinding(userId, conversationId)
              ?? (target && deps.ensureChatStorage ? await deps.ensureChatStorage(userId, conversationId, target) : null)
            const destinationAgentId = binding?.machineId ?? target
            if (!destinationAgentId || !a?.fsList || !a.fsMkdir || !a.fsWrite || !deps.readServerFile) {
              if (binding) return `${parseImages(taskLaunch.text).body}\n\nНе удалось сохранить изображение: файловый доступ к MachineStorage недоступен.`
              return taskLaunch.text
            }
            try {
              const managed = await resolveManagedChatStorage(userId, conversationId, {
                getBinding: async (uid, id) => await deps.db.machines.getChatStorageBinding(uid, id),
                listStorages: async (uid, machineId) => await deps.db.machines.listMachineStorages(uid, machineId),
                ownsMachine: async (uid, machineId) => (await deps.db.machines.listAgents(uid)).some((agent) => agent.id === machineId),
                isOnline: (machineId) => a.isOnline(machineId),
                waitOnline: a.waitOnline ? (machineId) => a.waitOnline!(machineId) : undefined,
                verifyRoot: async (machineId, rootPath) => {
                  await a.fsList!(machineId, rootPath)
                  if (!a.fsRead) throw new Error('Проверка marker MachineStorage недоступна')
                  const separator = rootPath.includes('\\') && !rootPath.includes('/') ? '\\' : '/'
                  const marker = await a.fsRead(machineId, `${rootPath.replace(/[/\\]$/, '')}${separator}.voicechat${separator}storage.json`)
                  const parsed = JSON.parse(Buffer.from(marker.dataBase64 ?? '', 'base64').toString('utf8')) as { id?: string }
                  if (parsed.id !== binding?.storageId) throw new Error('Marker привязанного хранилища отсутствует или конфликтует')
                }
              })
              return await relocateImagesToMachine(taskLaunch.text, destinationAgentId, {
                readFile: (path) => deps.readServerFile!(userId, path),
                fsList: (id, path) => a.fsList!(id, path),
                ...(managed ? { destinationDir: managed.generated } : {}),
                fsMkdir: (id, path) => a.fsMkdir!(id, path),
                fsWrite: (id, path, data) => a.fsWrite!(id, path, data)
              })
            } catch (error) {
              if (!binding) return taskLaunch.text
              const detail = error instanceof Error ? error.message : String(error)
              return `${parseImages(taskLaunch.text).body}\n\nНе удалось сохранить изображение в MachineStorage: ${detail}`
            }
          })()

          track(prepared.then(async (finalText) => {
            if (saved) return // flushInterrupted уже сохранил (сервер останавливается)
            finalText = variables.mask(finalText)
            await emitDone(finalText, await persist(finalText))
          }).finally(async () => {
            saving.delete(conversationId)
            progress.changed(userId, conversationId, turnId)
            await dispatchNext(userId, conversationId)
          }))
        },
        onError: async (message) => {
          message = variables.mask(message)
          if (isolation) {
            message = redact(message)
            turn.partial = redact(turn.partial)
          }
          if (turn.done) return
          message = redact(message)
          const sizeFailure = promptSizeFailure(message)
          if (sizeFailure) {
            const limit = sizeFailure === 'E2BIG' ? 'предел одного аргумента Linux — 128 КБ' : 'предел системного промпта — 100 000 символов'
            message = `Запрос к модели ${model} слишком велик: ${Math.ceil(requestBytes / 1024)} КБ (${requestBytes} байт), ${limit}. Сократите набор мода.`
          }
          if (errorReason(message) === 'model_unavailable') message = modelUnavailableMessage(model)
          if (turn.startupTimer) {
            console.warn('[turns] startup failed', JSON.stringify({
              conversationId, turnId, provider, model, promptBytes: requestBytes, stage: 'runner', elapsedMs: now() - startedAt
            }))
          }
          const busy = message === THREAD_BUSY_MESSAGE
          const lostThread = !!sessionId && ((provider === 'codex' && isLostCodexThread(message))
            || (!!deps.chatModelApi && provider === 'claude' && isLostClaudeSession(message)))
          const reason = budget.limit() ?? forcedReason ?? (lostThread || busy ? 'runner_unavailable' : errorReason(message))
          turn.modelAttempt?.(reason === 'model_unavailable' ? reason : 'unknown')
          if (reason === 'model_unavailable') message = modelUnavailableMessage(model)
          const limits = budget.snapshot()
          // Only durable requests can replay the original, unconsumed mode prefix.
          const retryMode = command && req.messageId && (req.fromQueue || makeChat) && !turn.partial
          const recovery = (command && !retryMode) || sizeFailure || replay || isolation?.preventsRetry || budget.hasTools || message === ACCOUNTING_PENDING_MESSAGE
            ? 'stop' : recoveryDecision(reason, budget.attempt, limits)
          const retry = recovery === 'retry'
          const resumeTurn: ResumeTurn = { turnId, startedAt: budget.startedAt, limits, selection: capabilitySelection, ...(changeNote ? { note: changeNote } : {}) }
          stages.close(reason === 'cancelled' ? 'cancelled' : 'error', turn.partial, turn.usage, reason,
            undefined, recovery, message)
          const pauseMs = reason === 'provider_busy' ? deps.busyPauseMs ?? BUSY_PAUSE_MS : 500
          const delayRetry = retry && !isolation && !!req.messageId && (req.fromQueue || makeChat || reason === 'provider_busy')
          finish()
          deps.onAuthError?.(userId, provider, message)
          if (!retry && !isolation) deps.onTurnError?.(userId, conversationId, message)
          // A conversation deleted while its turn was failing rejects every queue write below. This
          // handler is called without an awaiting caller, so an escaping rejection would terminate
          // the whole server process: report the failure and keep the other conversations running.
          if (delayRetry) saving.set(conversationId, turn.source)
          try {
          if (lostThread || (retry && threadId && !busy)) await deps.db.chat.setClaudeSession(userId, conversationId, null)
          if (retry && (isolation || !req.messageId)) {
            if (reason === 'provider_busy') await new Promise(resolve => setTimeout(resolve, pauseMs))
            await start({ ...req, fromQueue: true, resumeTurn })
            return
          }
          if (!isolation && req.messageId) {
            const pendingAdmission = backgroundStop && message === ACCOUNTING_PENDING_MESSAGE
            if (pendingAdmission && req.fromQueue) await restoreQueuedTurn(originalRequest)
            else {
              await deps.db.chat.enqueueTurn(userId, conversationId, req.messageId, {
                ...queueIdentity(req), segments: originalRequest.segments,
                attachments: req.attachments,
                verbose: req.verbose, thin: req.thin,
                execTarget: req.execTarget,
                assistantContext: req.assistantContext,
                delegation: req.delegation,
                billingSession: req.billingSession,
                ...(retry ? { resumeTurn } : {})
              }, false)
            }
            if (!retry) {
              if (!pendingAdmission) await deps.db.chat.markQueuedTurnFailed(userId, conversationId, req.messageId, message)
              await deps.db.chat.setTurnQueuePaused(userId, conversationId, accountedTurn)
            }
            await emitQueue(userId, conversationId)
          }
          if (!retry) broadcast({ t: 'claude.error', conversationId, message }, userId)
          if (delayRetry) {
            await new Promise(resolve => setTimeout(resolve, pauseMs))
            // Without the tool channel the second attempt would start as a turn without tools and could only refuse.
            for (let left = message === TOOL_TRANSIT_UNAVAILABLE_MESSAGE ? TOOL_CHANNEL_WAIT_MS : 0; left > 0 && deps.modelApiTools?.() === false; left -= 250) await new Promise(resolve => setTimeout(resolve, 250))
            saving.delete(conversationId)
          }
          await dispatchNext(userId, conversationId)
          } catch (error) {
            if (delayRetry) saving.delete(conversationId)
            console.warn('[turns] failed turn could not be queued', JSON.stringify({ conversationId, error: error instanceof Error ? error.message : String(error) }))
            broadcast({ t: 'claude.error', conversationId, message }, userId)
          }
        },
        // Активность собираем всегда (для подробного вида сообщения); в глобальную
        // консоль (событие claude.log) шлём только если ход запрошен с verbose.
        onActivity: (entry) => {
          entry = variables.mask(entry)
          if (isolation) entry = redact(entry)
          if (turn.done) return
          started()
          // Смещение действия в тексте = длина уже накопленного ответа. Клиент
          // применяет токены и лог в том же порядке, поэтому по `at` UI чередует
          // действия с абзацами (и в живом потоке, и в сохранённом сообщении).
          const stamped: ClaudeLogEntry = { ...entry, at: turn.partial.length, ts: now() }
          if (blockedCall()) return
          stages.activity(stamped)
          if (blockedCall()) return
          // Kept as it will be stored: raw tool output is repeated in every browser snapshot of this turn.
          turn.activity.push(boundedActivity(stamped))
          if (turn.activity.length > ACTIVITY_CAP) turn.activity.shift()
          if (req.verbose) broadcast({ t: 'claude.log', conversationId, entry: stamped }, userId)
        }
      }
    let requestBytes = Buffer.byteLength(outbound.prompt) + (bytes(outbound.systemPrompt) ?? 0)
    if (changeNote) {
      outbound.prompt += '\n\n' + changeNote
      requestBytes += Buffer.byteLength(changeNote) + 2
    }
    if (choice) routing = { usage: dispatchUsage }
    if (directAnswer) {
      const { provider: by, model: own } = dispatchTarget!
      routing!.answer = { text: directAnswer, role: 'dispatcher', request: { provider: by, model: own, prompt: dispatchText, promptChars: dispatchText.length, resumed: false } }
      assemblyStage.finish('completed')
      await handlers.onDone(directAnswer)
      return
    }
    // A worker of the dispatcher reads with the cheap model as the roles do, only without their planner.
    const dispatched = choice?.path === 'worker' && !useRoles
    if (useRoles || directChange || dispatched) {
      const raw = originalRequest.segments.map(segment => segment.text).join(' ')
      const planner = { provider, model, client } as const
      const accounted = (runner: LlmClient) =>
        countRun(accountedTurn ? deps.accounting!.wrap(runner, { login: userId, session: req.billingSession,
          originModuleId: billingOriginForConversation(conv!) }) : runner)
      const dispatcher = roleDispatcher(deps, dispatchCapabilitiesOf?.dispatcher.model, usable, accounted)
      const common = {
        userId, stages, budget, prices: codexPrices, text: variables.mask(raw), builtin: builtins.text, reasoningEffort,
        onSpend: (usage: TurnMeta) => {
          if (turn.done) return
          turn.roleUsage = usage
          broadcast({ t: 'claude.usage', conversationId, usage }, userId)
        }
      }
      const skip = saved || directChange ? undefined : skipDispatcher(req, raw, !!stand || !!await deps.db.chat.machineStand(userId, conversationId))
      if (blockedCall()) return
      assemblyStage.finish('completed')
      // Only these conversations have a browser panel; elsewhere the tool could never connect.
      const planBrowser = !!outbound.previewMcpUrl && ['web-recorder', 'playwright-reader', 'make'].includes(conv?.assistantKind ?? '')
      const resolveWrite = () => planWriteAccess(deps, userId, conv, target,
        conv?.workspace?.path ?? snapshotRoot, outbound)
      const openPage = (makeBrowser?.available ? makeBrowser.session : conv?.assistantKind === 'make' ? null : conv)?.previewUrl ?? undefined
      // The dispatcher shows a plan only when it changes something or similar work used to be expensive.
      const waitAsked = !req.labRun && asksToWait(raw)
      const approval = choice && planApproval !== false ? async (plan: TurnPlan) => {
        const { ask, forecast } = forecastPlan(plan, await deps.db.chat.pastPlanStages(userId).catch(() => []),
          { read: (readTarget(deps, planner, usable, accounted) ?? planner).model, write: planner.model }, settings.planApprovalUsd ?? DEFAULT_SETTINGS.planApprovalUsd!)
        planForecast = forecast
        return ask || waitAsked
      } : waitAsked || planApproval
      if (!saved && !directChange && !dispatched) routing = await routeRoles({ ...common, skip, dispatched: !!dispatchStage || !!choice, needsPlan: choice?.path === 'plan', planner, dispatcher, page: openPage && variables.mask(openPage),
        browser: planBrowser, clean: !!deps.rolesExecute && planBrowser && !outbound.textOnly && cleanCandidate(req, raw, openPage), history: variables.mask(plannerContext(plannerHistory || raw, raw)), approval,
        write: async () => {
          if (req.labRun || !deps.rolesWrite || !deps.rolesExecute) return false
          const access = await resolveWrite()
          return access.allowed || access
        } })
      const source = saved ?? (deps.rolesExecute && routing?.plan && !routing.answer
        ? { plan: routing.plan, sourceMessageId: randomUUID() } : undefined)
      if (source && !turn.done) {
        const writes = source.plan.stages.some(stage => stage.access === 'write')
        const writeAccess = writes ? await resolveWrite() : undefined
        if (turn.done) return
        if (saved && writeAccess && !writeAccess.allowed) {
          // A denied plan must not enqueue the original request for ordinary model recovery.
          stages.close('error', undefined, undefined, 'unknown', undefined, 'stop', writeAccess.message)
          finish()
          return rejectStart(writeAccess.message)
        }
        const sourceText = saved ? raw : roleSource?.text
        let material
        if (sourceText !== undefined && source.plan.stages.some(stage => stage.material)) {
          // The history grant and storedFilesText cover the entire chat. Workers get only this message.
          let files = outbound.attachments
          let inline = inlineAttachmentText
          if (chatFilesEnabled) {
            const context = { userId, conversationId }
            const stored = attachments.filter(file => file.serverPath.startsWith('storage:'))
            const extra = await storageMaterial(stored.filter(file => !file.dataBase64).map(file => file.serverPath),
              (path, offset) => readChatFile({ db: deps.db, storage: deps.chatFileStorage! }, context, path, offset))
            files = extra.images
            inline = [inlineAttachmentsPrompt(attachments.filter(file => file.dataBase64), 'server-no-tools'),
              extra.text].filter(Boolean).join('\n\n')
          }
          const paths = files?.map(file => file.serverPath) ?? []
          material = requestMaterial(variables.mask([sourceText, buildPrompt([], paths), inline].filter(Boolean).join('\n\n')), files)
        }
        turn.journal = new PlanJournal(deps.db.chat, userId, conversationId, turnId,
          req.runPlan ? randomUUID() : source.sourceMessageId, turn.execTarget)
        const wantsMedia = mediaRequest || source.plan.stages.some(stage => asksForMedia(stage.task))
          || attachments.some(file => isChatMedia(file.serverPath))
        const stageToken = mediaEnabled && wantsMedia ? randomUUID() : undefined
        const current = mediaPaths.filter(path => attachmentPaths.includes(path))
        const paths = current.length ? current : mediaPaths
        if (stageToken) {
          const stageCancel = new AbortController()
          if (cancelMedia.signal.aborted) stageCancel.abort()
          else cancelMedia.signal.addEventListener('abort', () => stageCancel.abort(), { signal: stageCancel.signal })
          deps.historyTool!.register(stageToken, { userId, conversationId, mediaOnly: true, filesOnly: true,
            mediaPaths: [...paths], output: chatOutput, cancelMedia: stageCancel })
        }
        turn.planWork = runPlanTurn({ material,
          media: stageToken ? { url: deps.historyMcpBaseUrl + '&turn=' + stageToken, paths } : undefined, hasUploads: attachments.length > 0,
          writeAccess, browser: planBrowser,
          workerIdleMs: TURN_START_TIMEOUT_MS, ...common, ...source, journal: turn.journal,
          target: planner, readTarget: readTarget(deps, planner, usable, accounted), base: outbound, usage: routing?.usage ?? {}, parallel: deps.rolesParallel,
          mode: dispatcher && dispatchCapabilitiesOf ? { capabilities: dispatchCapabilitiesOf, dispatcher, allowed: usable } : undefined,
          skip: req.runPlan?.skip, mask: value => variables.mask(value),
          progress: run => {
            if (turn.done) return
            turn.planRun = run
            broadcast({ t: 'claude.plan', conversationId, turnId, run }, userId)
          }
        })
        try { routing = await turn.planWork }
        finally { if (stageToken) deps.historyTool!.unregister(stageToken) }
        // Without the conversation the request was unclear: answer it the ordinary way, with the history.
        if (!saved && source.plan.stages[0].clean && routing.planRun?.stages[0]?.status === 'needs_input' && !turn.done && !budget.stopped) {
          await turn.journal.drop()
          turn.journal = turn.planWork = turn.planRun = undefined
          routing = { usage: routing.usage }
        }
      }
      if (!routing?.planRun && blockedCall()) return
      if (routing?.answer) {
        if (req.labRun && req.onLabRoles) {
          const plan = routing.planRun
          const costs = plan?.stages.flatMap(stage => stage.costUsd == null ? [] : [stage.costUsd])
          req.onLabRoles({
            answeredBy: routing.answer.role, stages: plan?.stages.length ?? 0, runs: budget.roleRuns.count(),
            planStatus: plan?.status, planCostUsd: plannerCost,
            stageCostUsd: costs?.length ? costs.reduce((sum, cost) => sum + cost, 0) : undefined
          }, routing.usage.costUsd)
        }
        await handlers.onDone(routing.answer.text)
        return
      }
      // The main model decides and edits; separate read-only stages search, read and check pages and return only the conclusion.
      if (deps.rolesExecute && !outbound.textOnly && outbound.kbMcpUrl && !turn.done) {
        const reader = readTarget(deps, planner, usable, accounted) ?? planner
        const usage = (routing ??= { usage: {} }).usage
        const tool = (kind: string, plan: Parameters<typeof createStageTool>[0]['plan'], more: Partial<Pick<Parameters<typeof createStageTool>[0], 'finish' | 'trials' | 'waitForTrials' | 'mode' | 'base' | 'prepare'>> = {}) => createStageTool({ ...common, kind, plan,
          base: { ...outbound, userId, model: reader.model }, provider: reader.provider,
          client: reader.client, wrap: client => client, idleMs: TURN_START_TIMEOUT_MS, mask: value => variables.mask(value),
          onSpend: spent => { addSpend(usage, spent); common.onSpend({ ...usage }) },
          mode: dispatcher && dispatchCapabilitiesOf ? { capabilities: dispatchCapabilitiesOf, dispatcher, allowed: usable } : undefined, ...more })
        const hints: string[] = []
        if (makeChat && dispatched && choice?.format === 'code_change') {
          hints.push('Если пользователь сообщает о неверной работе страницы или данных проекта беседы, исправь дефект и проверь результат. Соблюдай ограничения пользователя. На вопрос о смысле или назначении, просьбу лишь объяснить, проверить без правок или составить план отвечай без изменений.')
        }
        let pageTool: StageToolHandle | undefined
        if (planBrowser) {
          pageTool = tool('check', pageCheckStage(openPage && variables.mask(openPage), variables.mask(limits)),
            // Without the panel a check only finds that out, after half a minute and a model call.
            conv?.assistantKind === 'make' && !makeBrowser?.available && deps.previewState
              ? { prepare: () => deps.previewState!(userId, conversationId) } : {})
          if (!directChange) {
            pageCheck = pageTool
            hints.push(pageCheckHint)
          }
        }
        // Off by default until measured (docs/kb/server-internals.md): the first version, which described the places
        // in words, cost the same as a search by the main model and took twice as long.
        if (!directChange && process.env.VC_ROLES_RESEARCH === '1' && (outbound.makeMcpUrl || outbound.remote)) {
          const makeUrl = outbound.makeMcpUrl
          // A search needs no skills of the mode: choosing them took five seconds of every call.
          research = tool('research', researchStage, { mode: undefined, base: searchBase({ ...outbound, userId, model: reader.model }), trials: stageTrials(deps, usable, accounted), waitForTrials: process.env.VC_STAGE_TRIALS_WAIT === '1',
            ...(makeUrl ? { finish: text => withSource(text, makeLineReader(makeUrl)) } : {}) })
          hints.push(researchHint)
        }
        turn.closeStageTools = () => { pageTool?.close(); research?.close() }
        // One question with one kind of source needs no tool loop: a cheap model looks, the chosen one answers in one call.
        const only = (...sources: string[]) => choice!.data.length > 0 && choice!.data.every(item => sources.includes(item))
        if (!mediaRequest && dispatched && !directChange && !choice!.scenario && choice!.format !== 'code_change' && !attachments.length && process.env.VC_CODE_ANSWER !== '0') {
          const said = [...(limits.length ? ['Ограничения и разрешения пользователя, более поздние отменяют ранние:\n' + limits.map(item => '- ' + item).join('\n')] : []),
            ...(chosen?.length ? [(choice!.history === 'search' ? 'Отрывки переписки, найденные поиском (это не вся переписка: если решения, причины или правила из просьбы в них нет, не утверждай, что его не было, — нужны данные), и последние сообщения:' : 'Из переписки:') + '\n' + chosen.map(item => (item.role === 'ai' ? 'Ассистент: ' : 'Пользователь: ') + item.text).join('\n\n')] : [])].join('\n\n')
          const shared = { ...common, history: variables.mask(said), style: variables.mask(ownWishes), stands: outbound.makeMcpUrl ? await (editable || editableStands(outbound.makeMcpUrl)).catch(() => []) : [], editor: planner,
            mask: <T>(value: T) => variables.mask(value), progress: (summary: string) => handlers.onActivity?.({ kind: 'system', summary, raw: '' }),
            onSpend: (spent: TurnMeta) => { const total = { ...usage }; addSpend(total, spent); common.onSpend(total) } }
          const answer = !choice!.data.length && !choice!.skills.length ? await answerFromTalk(shared)
            // A report over several places never fits the few fragments of the short answer.
            : choice!.format !== 'report' && only('project_code', 'stand') && choice!.data.includes('project_code') && deps.standCode && shared.stands.length ? await answerFromCode({ ...shared, access: deps.standCode, reader })
            : only('open_page', 'stand') && choice!.data.includes('open_page') && pageTool ? await answerFromPage({ ...shared, page: pageTool.run, skills: capabilitySelection?.skillIds,
              ...(outbound.makeMcpUrl && !outbound.readOnlyRemote && outbound.permissionMode !== 'plan' && { chromium: stand => openStandWindow(outbound.makeMcpUrl!, stand.number) }),
              said: async () => before.filter(item => item.role !== 'ai').map(item => variables.mask(item.text)).reverse() }) : undefined
          if (answer) addSpend(usage, answer.usage)
          if (turn.done) return
          if (answer?.done) {
            const text = redact(answer.text)
            routing.answer = { text, role: 'worker', request: { provider, model, prompt: raw, promptChars: raw.length, resumed: false } }
            await handlers.onDone(text)
            return
          }
          if (answer && !answer.done && answer.note) hints.push(redact(answer.note))
          if (answer) console.info('[turns] answer without tools declined', JSON.stringify({ conversationId, turnId, reason: answer.reason }))
        }
        // The ordinary route follows whenever it declines or fails.
        if ((!dispatched || directChange) && process.env.VC_ROLES_CODE_CHANGE !== '0' && writesWholeEdits(planner.model) && deps.standCode && dispatcher && outbound.makeMcpUrl && !outbound.readOnlyRemote
          && outbound.permissionMode !== 'plan' && (!req.labRun || !!isolation?.copy) && attachments.length === loadedAttachments.length && attachments.length <= 4 && req.assistantContext?.selection == null && raw.length <= 6_000) {
          const stands = await (editable ?? editableStands(outbound.makeMcpUrl).catch(() => []))
          if (stands.length && !turn.done) {
            const change = await changeCode({ ...common, conversationId, stands, sure: !!choice && !!directChange,
              images: attachments.length ? async () => {
                // The accounting wrapper of `reader.client` only sends.
                if (!await (reader.provider === 'codex' ? deps.codex : deps.claude)?.supportsInputImages?.(userId).catch(() => false)) return undefined
                const images = await chatInputImages(attachments, SCREENSHOT_SIDES)
                return images.length === attachments.length ? images : undefined
              } : undefined,
              kept, access: deps.standCode, dispatcher, reader, editor: planner,
              // The application of a laboratory copy does not run.
              page: isolation?.copy ? undefined : pageTool?.run,
              // A resumed thread sends only the new message, while the change is judged by the latest messages.
              history: variables.mask(directChange && !coldHistory ? (await conversationHistory(deps.db.chat, userId, conversationId, conv, req.messageId, [], ROLES_HISTORY_CHARS)).text : plannerHistory), mask: value => variables.mask(value),
              said: async () => (await deps.db.chat.historyText(userId, conversationId, req.messageId)).filter(item => item.role !== 'ai').map(item => variables.mask(item.text)).reverse(),
              progress: summary => handlers.onActivity?.({ kind: 'system', summary, raw: '' }),
              onSpend: spent => { const total = { ...usage }; addSpend(total, spent); common.onSpend(total) } })
            addSpend(usage, change.usage)
            if (turn.done) return
            if (change.done) {
              const text = redact(change.text)
              routing.answer = { text, role: 'worker', request: { provider, model, prompt: raw, promptChars: raw.length, resumed: false } }
              await handlers.onDone(text)
              return
            }
            if (change.note) hints.push(changeNote = redact(change.note))
          }
        }
        const hint = hints.map(text => '\n\n' + text).join('')
        outbound.prompt += hint
        requestBytes += Buffer.byteLength(hint)
      }
    }
    // Make flows manage child deadlines internally and suppress Codex session events.
    if (!staged) turn.startupTimer = setTimeout(() => {
      if (turn.done) return
      console.warn('[turns] startup timeout', JSON.stringify({
        conversationId, turnId, provider, model, stage: 'first_model_event', timeoutMs: TURN_START_TIMEOUT_MS
      }))
      started()
      interrupt('timeout', `Исполнитель не прислал первое событие модели за ${TURN_START_TIMEOUT_MS / 1000} с. Повторите запрос.`)
    }, TURN_START_TIMEOUT_MS)
    turn.startupTimer?.unref?.()
    assemblyStage.row.outputBytes = requestBytes
    const attached = new Set((replay?.blocks ?? compiled.blocks).flatMap(block => block.itemIds))
    if (!replay) {
      for (const instruction of instructions) attached.add(instructionContextId(instruction.id))
      for (const name of effectiveSkills) attached.add('skill-' + encodeURIComponent(name))
      const attachCapability = (key: string) => {
        const id = instructionContextId(key)
        if (!disabledContext.has(id)) attached.add(id)
      }
      for (const item of dispatchCapabilitiesOf?.instructions ?? []) attachCapability('mode-instruction-' + item.id)
      for (const skill of dispatchCapabilitiesOf?.skills ?? []) attachCapability('mode-skill-' + skill.id)
      for (const scenario of dispatchCapabilitiesOf?.scenarios ?? []) attachCapability('mode-scenario-' + scenario.id)
      const addTool = (id: string, enabled: unknown) => {
        const tool = toolNameForContextId(id)
        if (enabled && !(tool && disallowedTools.includes(tool))) attached.add(id)
      }
      for (const name of ['machines', 'read', 'edit', 'bash']) {
        addTool('mcp-remote-' + name, outbound.remote && !(outbound.readOnlyRemote && ['edit', 'bash'].includes(name)))
      }
      for (const name of ['search', 'document', 'topics']) addTool('mcp-kb-' + name, outbound.kbMcpUrl)
      addTool('mcp-history', outbound.historyMcpUrl)
      addTool('mcp-web', outbound.webMcpUrl || outbound.nativeWebSearch || outbound.webConversationId)
      addTool('mcp-browser-preview', outbound.previewMcpUrl)
      addTool('mcp-console-pty', outbound.consoleMcpUrl)
      addTool('mcp-make-files', outbound.makeMcpUrl)
      addTool('mcp-make-design', outbound.makeSources?.length)
      addTool('mcp-kanban-board', outbound.kanbanMcpUrl)
    }
    if (!replay && !req.delegation) {
      if (builtins.hasTools && catalog) {
        await catalog
        if (blockedCall()) return
      }
      if (staged?.kind === 'sequence') builtins.text('builtin.mode.sequence')
      if (staged?.kind === 'make') builtins.text('builtin.mode.make')
      if (staged?.kind === 'parallel' && !staged.graph) builtins.text('builtin.mode.parallel')
      const sentIds = new Set(thread ? thread.parts.flatMap(part => part.block?.itemIds ?? []) : compiled.blocks.flatMap(block => block.itemIds))
      builtins.recordOperator(dispatchCapabilitiesOf, sentIds)
      if (!sentIds.has(instructionContextId('mode-catalog'))) builtins.applied.delete('builtin.mode.catalog')
      if (!sentIds.has(instructionContextId('make-ui-qa')) && !(qaInstruction && staged && staged.kind !== 'make')) {
        for (const id of builtins.applied.keys()) if (id.startsWith('builtin.mode.qa')) builtins.applied.delete(id)
        builtins.applied.delete('builtin.mode.report')
      }
      for (const id of builtins.applied.keys()) attached.add(id)
    }
    assemblyStage.row.attachedItemIds = [...attached]
    assemblyStage.finish('completed')
    const modelStage = stages.main('model')
    modelStage.row.inputBytes = requestBytes
    modelStage.row.provider = provider
    modelStage.row.model = model
    // These are the same strings used for requestInfo.prompt, split at the transport boundary.
    modelStage.snapshot.system = outbound.systemPrompt ?? ''
    modelStage.snapshot.input = outbound.prompt
    if (!replay && !outbound.systemPrompt && outbound.prompt.includes(compiled.text)) modelStage.snapshot.rules = compiled.text
    modelStage.row.request = { history: !replay && (!!outbound.sessionId || !!coldHistory?.history), userMessage: true, answerFormat: false, continued: !!outbound.sessionId }
    modelStage.snapshot.composite = Boolean(staged)
    modelStage.snapshot.blockOrder = replay?.blockOrder ?? turnSharedMode?.blockOrder
    modelStage.snapshot.orderRevision = replay?.orderRevision ?? turnSharedMode?.orderRevision ?? 'legacy'
    try {
      const selectedScenario = dispatchCapabilitiesOf?.scenarios.find(item => item.id === capabilitySelection?.scenarioId)
      const sentSkills = thread?.scenarioSkills ?? selectedScenario?.skills ?? []
      const skillBytes = sentSkills.map(id => {
        const skill = dispatchCapabilitiesOf?.skills.find(item => item.id === id)
        return skill ? Buffer.byteLength(skillText(skill)) : 0
      })
      modelStage.snapshot.blocks = replay?.blocks ?? requestBlocks(outbound.systemPrompt ?? '', outbound.prompt, compiled,
        selectedScenario && { ...selectedScenario, skills: sentSkills, skillBytes }, thread?.parts ?? layout?.parts)
    } catch { modelStage.snapshot.composite = true }
    if (blockedCall()) return
    recording = (async () => {
      const root = snapshotRoot
      if (isolation) {
        workspace = () => sandboxInventory(isolation.files.root)
      } else if (root && target && deps.agents?.fsList && outbound.remote) {
        const agents = deps.agents
        workspace = () => inventory(root, path => agents.fsList!(target, path))
      }
      const files = await Promise.all(loadedAttachments.map(async ({ uploadId, attachment }) => {
        let file = attachment
        if (file?.preserveServerPath && !file.dataBase64 && chatFilesEnabled) {
          file = await loadAttachment(deps.resolveUpload?.(uploadId, userId, { conversationId, storageTools: false })).catch(() => null)
        }
        return fileInfo(uploadId, file ? Buffer.from(file.dataBase64, 'base64') : null)
      }))
      const [history, initial] = await Promise.all([historyAtStart(), workspace?.() ?? null, catalog])
      baseline = initial
      const machineSkills = target ? deps.agents?.policyOf(target)?.skills ?? [] : []
      const items = snapshotItems(instructions, dispatchCapabilitiesOf, machineSkills)
      for (const [id, item] of builtins.applied) if (attached.has(id)) items.set(id, item)
      const input = prepareAttempt({ provider, model, parameters: { reasoningEffort, deepThinking,
          sharedModeId: conv?.sharedModeId ?? null,
          historyTruncated: !!coldHistory?.truncated && !useSegments,
          requiredItemIds: replay ? [] : (dispatchCapabilitiesOf?.instructions ?? [])
            .filter(item => item.required).map(item => instructionContextId('mode-instruction-' + item.id)),
          sharedModeVersion: turnSharedMode?.sharedModeVersion, studioInputHash,
          studioSynthetic: !!(isolation || replay || req.delegation),
          permissionMode: outbound.permissionMode, systemPromptMode: outbound.systemPromptMode,
          textOnly: outbound.textOnly, toolOnly: outbound.toolOnly, catalogComplete,
          historyMessages: replay ? undefined : Math.max(0, (coldHistory?.retained ?? 0) - 1),
          workspaceExpected: Boolean(root || isolation || (cwd && !outbound.executionDisabled)) },
        coreVersion: version, history, files, tools: schemas, knowledgeRevision,
        attachedItemIds: [...attached], blocks: modelStage.snapshot.blocks ?? [],
        blockOrder: modelStage.snapshot.blockOrder, orderRevision: modelStage.snapshot.orderRevision ?? 'legacy'
      }, items, modelStage.snapshot, !!inlineAttachmentText || !!storedFilesText || !!makeTextContext)
      await deps.db.chat.beginTurnSnapshot(conversationId, turnId, budget.attempt, variables.mask(input))
    })().catch(() => {
      // Snapshot storage is optional and must not prevent model dispatch.
      recording = undefined
    })
    await recording
    if (blockedCall()) return
    turn.limitTimer = setTimeout(() => interrupt('limit_reached'), Math.max(0, budget.remaining))
    turn.limitTimer.unref?.()
    budget.beginModel()
    try {
      if (isolation?.abort.signal.aborted) throw Error('Lab run stopped')
      const request = replay || req.delegation || isolation || disabledContext.has('personalization')
        ? outbound : await withUserMemory(outbound, deps.db, {
          userId, conversationId, turnId, projectId: disabledContext.has('project-binding') ? null : conv?.projectId,
          taskId: disabledContext.has('task-context') ? null : conv?.taskId
        })
      if (blockedCall()) return
      if (enforceSafety) {
        await checkSafety()
        if (blockedCall()) return
        if (!isolation && !replay && !req.delegation) monitoredMode = turnSharedMode?.sharedModeVersion
      }
      // Memory is appended after the assembly snapshot.
      if (request !== outbound) {
        requestBytes = Buffer.byteLength(request.prompt) + Buffer.byteLength(request.systemPrompt ?? '')
        modelStage.row.inputBytes = requestBytes
      }
      request.prompt = variables.mask(request.prompt)
      if (request.systemPrompt) request.systemPrompt = variables.mask(request.systemPrompt)
      const attempt = availability.begin(provider, model, runnerUrl)
      if (attempt === false) {
        await handlers.onError('model_unavailable')
        return
      }
      turn.modelAttempt = attempt
      turn.handle = stageClient.send(request, handlers)
      if (conv?.assistantMode === 'operator' && !isolation && !req.delegation && !replay && !staged && !deps.chatModelApi && !backgroundStop) {
        turn.operatorResume = () => {
          const limits = budget.snapshot()
          if (budget.limit() || limits.used.attempts >= limits.configured.maxAttempts) return
          return { turnId, startedAt: budget.startedAt, limits, selection: capabilitySelection }
        }
      }
      try { req.onHistorySent?.(Math.max(0, (coldHistory?.retained ?? 0) - 1)) } catch { /* Optional observer. */ }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (errorReason(message) === 'unknown') forcedReason = 'runner_unavailable'
      track(Promise.resolve(handlers.onError(message)))
      return
    }
    if (cancelOnReturn) turn.handle.cancel()
    // Мгновенно завершившийся ход (мок/ошибка спавна) уже убран из реестра.
    if (turn.done) turn.handle = { cancel: () => {} }
    } catch (error) {
      if (activeTurn?.done) return
      const cancelled = budget.stopped
      const limit = budget.limit()
      if (cancelled || limit || req.reservedTurnId) stages.ensureCurrent()
      stages.close(cancelled ? 'cancelled' : 'error', activeTurn?.partial, activeTurn?.usage,
        cancelled ? 'cancelled' : limit ?? (error instanceof TurnStartTimeout ? 'timeout' : 'unknown'),
        undefined, undefined, !cancelled && !limit && error instanceof TurnStartTimeout && error.message === 'синхронизация проекта'
          ? projectSyncMessage('timeout') : undefined)
      if (activeTurn) {
        activeTurn.done = true
        releaseTurnTools(activeTurn)
        turns.delete(conversationId)
      } else {
        starting.delete(conversationId)
        releaseTurnTools({ kbToolToken, historyToolGrantId, remoteFileToken })
      }
      if (cancelled || limit) {
        broadcast({ t: 'claude.error', conversationId, message: limit ?? 'cancelled' }, userId)
        if (!cancelled || !req.reservedTurnId) await retainFailedQueuedTurn(originalRequest, limit ?? 'cancelled')
        return
      }
      const timeout = error instanceof TurnStartTimeout
      console.warn('[turns] startup failed', JSON.stringify({
        conversationId, turnId, stage: timeout ? error.message : 'preparation', timeoutMs: timeout ? TURN_START_TIMEOUT_MS : undefined
      }))
      const message = timeout
        ? `Подготовка хода превысила ${TURN_START_TIMEOUT_MS / 1000} с (этап: ${error.message}). Повторите запрос.`
        : 'Не удалось подготовить ход. Повторите запрос.'
      startError(message)
      await retainFailedQueuedTurn(originalRequest, message)
    } finally {
      if (finishPreparation) {
        await stages.checkpointSaved()
        if (preparing.get(conversationId)?.stages === stages) preparing.delete(conversationId)
        finishPreparation()
        progress.changed(userId, conversationId, turnId)
      }
    }
  }

  /**
   * Снять токены инструментов хода (БЗ, истории и файлов). Обязателен во всех выходах
   * хода (готово, ошибка, отмена, остановка сервера) — иначе каждый отменённый
   * ход оставляет живые токены, по которым можно действовать от его имени.
   */
  function releaseTurnTools(turn: Pick<TurnState, 'modelAttempt' | 'releaseBuiltins' | 'releaseCatalog' | 'limitTimer' | 'startupTimer' | 'closeWeb' | 'closeStageTools' | 'keepFiles' | 'kbToolToken' | 'historyToolGrantId' | 'remoteFileToken'>): void {
    turn.modelAttempt?.('unknown')
    turn.keepFiles?.()
    turn.keepFiles = undefined
    turn.releaseBuiltins?.()
    turn.releaseBuiltins = undefined
    turn.releaseCatalog?.()
    turn.releaseCatalog = undefined
    clearTimeout(turn.startupTimer)
    clearTimeout(turn.limitTimer)
    turn.closeWeb?.()
    turn.closeWeb = undefined
    turn.closeStageTools?.()
    turn.closeStageTools = undefined
    if (turn.kbToolToken) {
      deps.kbTool?.unregister(turn.kbToolToken)
      turn.kbToolToken = null
    }
    if (turn.historyToolGrantId) {
      deps.historyTool?.unregister(turn.historyToolGrantId)
      turn.historyToolGrantId = null
    }
    if (turn.remoteFileToken) {
      deps.remoteFileTool?.unregister(turn.remoteFileToken)
      turn.remoteFileToken = null
    }
  }

  async function restoreQueuedTurn(req: StartTurnRequest): Promise<void> {
    if (req.labRun || !req.messageId) return
    const queue = await deps.db.chat.enqueueTurn(req.userId, req.conversationId, req.messageId, {
      ...queueIdentity(req), segments: req.segments, attachments: req.attachments, verbose: req.verbose, thin: req.thin,
      execTarget: req.execTarget, assistantContext: req.assistantContext,
      ...(req.resumeTurn ? { resumeTurn: req.resumeTurn } : {}),
      delegation: req.delegation, billingSession: req.billingSession
    })
    const restored = queue.find(item => item.messageId === req.messageId)
    if (restored) await deps.db.chat.prioritizeQueuedTurn(req.userId, req.conversationId, restored.id)
  }

  async function retainFailedQueuedTurn(req: StartTurnRequest, reason: string): Promise<void> {
    if (req.labRun) return
    if (!req.fromQueue || !req.messageId ||
        !await deps.db.chat.hasMessage(req.userId, req.conversationId, req.messageId)) return
    const queue = await deps.db.chat.enqueueTurn(req.userId, req.conversationId, req.messageId, {
      ...queueIdentity(req), segments: req.segments, attachments: req.attachments, verbose: req.verbose, thin: req.thin,
      execTarget: req.execTarget, assistantContext: req.assistantContext,
      delegation: req.delegation, billingSession: req.billingSession
    }, false)
    const restored = queue.find(item => item.messageId === req.messageId)
    if (restored) await deps.db.chat.prioritizeQueuedTurn(req.userId, req.conversationId, restored.id)
    await deps.db.chat.markQueuedTurnFailed(req.userId, req.conversationId, req.messageId, reason)
    await deps.db.chat.setTurnQueuePaused(req.userId, req.conversationId, true)
    await emitQueue(req.userId, req.conversationId)
  }

  async function accountingSubject(userId: string, conversationId: string): Promise<string | undefined> {
    const conversation = await deps.db.chat.getConversation(userId, conversationId)
    if (!conversation) return undefined
    return (await deps.db.identity.getAccountAccess(userId, conversation.tenantId))?.userId ?? undefined
  }

  async function pendingPublicAccounting(userId: string, conversationId: string, delegated = false): Promise<boolean> {
    if (!deps.chatTextOnly || !deps.accounting || delegated) return false
    const conversation = await deps.db.chat.getConversation(userId, conversationId)
    if (!conversation || !deps.accounting.stopsInBackground(billingOriginForConversation(conversation), false)) return false
    const account = await deps.db.identity.getAccountAccess(userId, conversation.tenantId)
    return !account?.userId || deps.accounting.hasPendingUser(account.userId)
  }

  const dispatching = new Set<string>()
  const dispatchAgain = new Set<string>()
  const queueStarting = new Map<string, TurnIdentity>()
  const stoppedReservations = new WeakSet<TurnIdentity>()
  type DispatchOptions = { approvedId?: string; answerQuestion?: boolean; recovering?: boolean }
  async function dispatchNext(userId: string, conversationId: string, options: DispatchOptions = {}): Promise<void> {
    if (queueStarting.has(conversationId)) return
    if (dispatching.has(conversationId)) {
      if (!options.approvedId && !options.recovering) dispatchAgain.add(conversationId)
      return
    }
    dispatching.add(conversationId)
    try { await dispatchNextLocked(userId, conversationId, options) }
    catch (error) {
      // Background callers do not await this: an escaped error would stop the whole server.
      console.error('[queue] dispatch failed', conversationId, error)
      broadcast({ t: 'claude.error', conversationId, message: 'Не удалось запустить сообщение из очереди. Отправьте его ещё раз.' }, userId)
    }
    finally {
      dispatching.delete(conversationId)
      if (dispatchAgain.delete(conversationId)) track(dispatchNext(userId, conversationId))
    }
  }

  async function dispatchNextLocked(userId: string, conversationId: string, options: DispatchOptions): Promise<void> {
    const { approvedId, answerQuestion, recovering } = options
    // Recovery sends its own private snapshot. Only actual changes should reach other tabs.
    const unchanged = () => recovering ? undefined : emitQueue(userId, conversationId)
    const question = await deps.db.chat.pendingUserInput(userId, conversationId)
    if (question && !(answerQuestion && approvedId)) {
      const first = (await deps.db.chat.listQueuedTurns(userId, conversationId))[0]
      if (!first) return unchanged()
      const deferred = await deps.db.chat.queuedTurnPayload(userId, conversationId, first.id)
      if (!deferred || !('answerQuestionId' in deferred) || deferred.answerQuestionId !== question.id) return unchanged()
    }
    if (await deps.db.chat.isTurnQueuePaused(userId, conversationId) || turns.has(conversationId) || starting.has(conversationId) || saving.has(conversationId)) {
      return unchanged()
    }
    const queued = deps.chatTextOnly && deps.accounting
      ? (await deps.db.chat.listQueuedTurns(userId, conversationId)).find(item => item.status === 'queued' && (!approvedId || item.id === approvedId)) : undefined
    const payload = queued ? await deps.db.chat.queuedTurnPayload(userId, conversationId, queued.id) : undefined
    if (queued && await pendingPublicAccounting(userId, conversationId, !!payload?.delegation)) {
      await deps.db.chat.setTurnQueuePaused(userId, conversationId, true)
      const subject = await accountingSubject(userId, conversationId)
      if (subject) accountingPaused.set(conversationId, { userId, subject })
      await emitQueue(userId, conversationId)
      return
    }
    const preferences = await deps.db.chat.queuePreferences(userId, conversationId)
    if (!approvedId && (preferences.waiting || !preferences.autoSend)) {
      return unchanged()
    }
    if (deploymentHolds) return unchanged()
    // Reserve before the destructive read, so a deploy cannot slip between take and start.
    const reservation: TurnIdentity = { userId, conversationId }
    admittedAt.set(reservation, now())
    queueStarting.set(conversationId, reservation)
    let next
    try { next = await deps.db.chat.takeQueuedTurn(userId, conversationId, approvedId) }
    finally { if (!next) queueStarting.delete(conversationId) }
    if (!next) return unchanged()
    reservation.messageId = next.messageId
    queueMicrotask(() => track((async () => {
      try {
        if (preferences.waiting) await deps.db.chat.setQueuePreferences(userId, conversationId, preferences.autoSend, false)
        await emitQueue(userId, conversationId, next.message)
        await start({ userId, conversationId, messageId: next.messageId, ...next.payload, fromQueue: true,
          ...(question && answerQuestion ? { answerQuestionId: question.id } : {}) })
      } catch (error) {
        await retainFailedQueuedTurn({ userId, conversationId, messageId: next.messageId, ...next.payload, fromQueue: true }, 'Не удалось запустить ход из очереди.')
        broadcast({ t: 'claude.error', conversationId, message: error instanceof Error ? error.message : String(error) }, userId)
      } finally {
        queueStarting.delete(conversationId)
        await dispatchNext(userId, conversationId)
      }
    })()))

  }

  /** Stop preserves partial output; public paid chat requires an explicit queue resume. */
  async function cancelTurn(conversationId: string, notify: boolean): Promise<TurnState | undefined> {
    const turn = turns.get(conversationId)
    if (!turn) return undefined
    if (turn.planWork) {
      turn.stages.budget?.cancellation.abort()
      await turn.planWork
      return turn
    }
    if (deps.siteTariffs && !turn.source.servicePaid) {
      if (deps.chatModelApi && turn.handle.outcome && !deps.siteTariffs.isLocal(turn.model)) {
        stoppedSiteTurns.set(turn.userId, turn.turnId)
      } else settleSiteTurn(turn.userId, turn.turnId, turn.stages.budget?.siteCost() ?? null)
    }
    turns.delete(conversationId)
    if (deps.chatModelApi && turn.handle.outcome) {
      turn.stages.budget?.unknownCost('model')
      if (turn.usage) {
        const pending: TurnMeta = { ...turn.usage }
        delete pending.costUsd
        turn.usage = pending
      }
    }
    if (turn.source.labRun) turn.partial = redact(turn.partial)
    turn.stages.close('cancelled', turn.partial, turn.usage)
    turn.done = true
    releaseTurnTools(turn)
    turn.handle.cancel()
    await deps.db.chat.setTurnQueuePaused(turn.userId, conversationId, turn.backgroundStop === true)
    // A model API run, and a public chat run stopped in the background, keep finishing after Stop and
    // hold their thread until then. Forget the thread so the next message starts on a fresh one with
    // the history as its context: Codex reports thread-cumulative usage, and resuming the stopped
    // thread charged the rest of the stopped answer to the next one.
    if (deps.chatModelApi || turn.backgroundStop) await deps.db.chat.setClaudeSession(turn.userId, conversationId, null)
    const meta: TurnMeta = {
      ...withRoleSpend(turn.usage ?? {}, turn.roleUsage),
      ...(turn.claudeSessionId ? { sessionId: turn.claudeSessionId } : {}),
      turnId: turn.turnId,
      durationMs: now() - turn.startedAt,
      model: turn.model,
      ...(turn.resolvedModel ? { resolvedModel: turn.resolvedModel } : {}),
      interrupted: true,
      stopped: true,
      ...(deps.chatModelApi || turn.backgroundStop ? { costPending: true } : {}),
      request: turn.requestInfo,
      ...(turn.activity.length ? { activity: turn.activity } : {})
    }
    // Stop often comes before any text: a model API answer may arrive in one piece, Codex prints
    // nothing while it reasons, and a CLI needs seconds to start. The stopped answer is kept even
    // when empty, otherwise the question stays in the conversation with no trace of the turn.
    const message = await deps.db.chat.addMessage(turn.userId, conversationId, 'ai', turn.partial.trim() ? turn.partial : '', timeHHMM(), turn.provider, meta, turn.execTarget)
    if (message && turn.partial.trim()) deps.conversationSummary?.consider(turn.userId, conversationId, turn.stages)
    if (!message && stoppedSiteTurns.get(turn.userId) === turn.turnId) {
      settleSiteTurn(turn.userId, turn.turnId, null)
      stoppedSiteTurns.delete(turn.userId)
    }
    if (message && deps.chatModelApi && turn.handle.outcome) followStoppedCost(turn.userId, conversationId, turn.turnId, message.id, turn.handle.outcome.bind(turn.handle), turn.stages.budget, turn.stages.checkpointSaved())
    progress.changed(turn.userId, conversationId)
    if (notify) broadcast(await clientEvent(deps.db, turn.userId, { t: 'claude.done', conversationId, text: turn.partial, meta, engine: turn.provider, ...(message ? { message } : {}) }), turn.userId)
    await dispatchNext(turn.userId, conversationId)
    return turn
  }

  /**
   * A stopped model API run keeps finishing in the background and is charged by actual usage. Ask the
   * provider until the cost is known, then replace the «cost pending» note of the stopped answer with it.
   * A run the provider does not know (stopped before admission) clears the note without a cost.
   * In-memory only: after a restart the note stays pending.
   */
  function followStoppedCost(userId: string, conversationId: string, turnId: string, messageId: string, outcome: NonNullable<LlmHandle['outcome']>,
    budget: TurnBudget | undefined, saved: Promise<void>): void {
    const interval = deps.stoppedCostPollMs ?? 30_000
    const deadline = now() + (deps.stoppedCostWaitMs ?? 60 * 60_000)
    const step = async (): Promise<void> => {
      let status: Awaited<ReturnType<typeof outcome>>
      try { status = await outcome() } catch { status = { state: 'settling' } }
      // A provider without a record of the run stopped it before admission: nothing is charged, so the
      // note must not stay «cost pending» forever. The same applies to a provider without this endpoint.
      if (!status || status.state === 'done') {
        if (stoppedSiteTurns.get(userId) === turnId) {
          if (status?.costUsd !== undefined) budget?.record('model', { costUsd: status.costUsd })
          settleSiteTurn(userId, turnId, status?.costUsd == null ? null : budget ? budget.siteCost() : status.costUsd)
          stoppedSiteTurns.delete(userId)
        }
        try {
          const message = await deps.db.chat.updateMessageMeta(userId, conversationId, messageId,
            { costPending: false, ...(status?.costUsd !== undefined ? { costUsd: status.costUsd } : {}) })
          if (status?.costUsd !== undefined) {
            await saved
            budget?.record('model', { costUsd: status.costUsd })
            const settled = budget ? budget.snapshot().used.costUsd : status.costUsd
            track(deps.db.chat.settleTurnLimits(conversationId, turnId, settled))
            track(deps.db.chat.captureStudioUsage(userId, turnId, Date.now(), { costUsd: status.costUsd }))
          }
          broadcast(await clientEvent(deps.db, userId, { t: 'chat.message', conversationId, message }), userId)
        } catch { /* the message was deleted meanwhile */ }
        return
      }
      if (now() < deadline) schedule()
      else if (stoppedSiteTurns.get(userId) === turnId) {
        settleSiteTurn(userId, turnId, null)
        stoppedSiteTurns.delete(userId)
      }
    }
    const schedule = () => { setTimeout(() => { void step() }, interval).unref?.() }
    schedule()
  }

  async function cancel(conversationId?: string): Promise<void> {
    const ids = conversationId ? [conversationId] : new Set([...turns.keys(), ...starting.keys()])
    for (const id of ids) {
      starting.get(id)?.abort()
      await cancelTurn(id, true)
    }
  }

  async function queueControl(userId: string, request: import('@voicechat/shared').QueueControlRequest): Promise<void> {
    const { conversationId, action } = request
    await deps.db.chat.queuePreferences(userId, conversationId)
    if (action === 'auto' && typeof request.autoSend === 'boolean') {
      await deps.db.chat.setQueuePreferences(userId, conversationId, request.autoSend, false)
      await dispatchNext(userId, conversationId)
    } else if (action === 'wait') {
      await deps.db.chat.setQueuePreferences(userId, conversationId, false, true)
    } else if (action === 'approve' && typeof request.id === 'string') {
      // Approval never interrupts an active turn or falls back to another queue item.
      await dispatchNext(userId, conversationId, { approvedId: request.id })
    }
    await emitQueue(userId, conversationId)
  }

  async function queueSnapshot(userId: string, conversationId: string, send: QueueSink): Promise<void> {
    if (!labEffects(conversationId)?.liveReads) send(await readQueue(userId, conversationId))
  }

  async function editQueued(userId: string, conversationId: string, id: string, text: string, segments: SttSegmentWire[]): Promise<void> {
    const current = await deps.db.chat.queuedTurnPayload(userId, conversationId, id)
    if (!current) return
    await deps.db.chat.updateQueuedTurn(userId, conversationId, id, text, { ...current, segments })
    await emitQueue(userId, conversationId)
  }

  async function deleteQueued(userId: string, conversationId: string, id: string): Promise<void> {
    await deps.db.chat.deleteQueuedTurn(userId, conversationId, id)
    await emitQueue(userId, conversationId)
  }

  async function reorderQueued(userId: string, conversationId: string, ids: string[]): Promise<void> {
    await deps.db.chat.reorderQueuedTurns(userId, conversationId, ids)
    // И успех, и конфликт возвращают авторитетный снимок: клиент либо подтверждает
    // оптимистичный порядок, либо откатывается без потери элементов.
    await emitQueue(userId, conversationId)
  }

  async function sendQueuedNow(userId: string, conversationId: string, id: string): Promise<void> {
    const queued = await deps.db.chat.queuedTurnPayload(userId, conversationId, id)
    // A stale button must not unpause or reprioritize unrelated work.
    if (!queued || deploymentHolds) {
      await emitQueue(userId, conversationId)
      return
    }
    const turn = turns.get(conversationId)
    if (await pendingPublicAccounting(userId, conversationId, !!queued?.delegation)) {
      await deps.db.chat.setTurnQueuePaused(userId, conversationId, true)
      await emitQueue(userId, conversationId)
      broadcast({ t: 'claude.error', conversationId, message: ACCOUNTING_PENDING_MESSAGE }, userId)
      return
    }
    if (restarting.has(conversationId)) {
      await emitQueue(userId, conversationId)
      return
    }
    if (!turn || turn.source.labRun || turn.userId !== userId || !turn.source.messageId) {
      // Без активного хода выбранный элемент становится первым и запускается
      // сразу, если очередь не удерживает ошибка. Упавший элемент явной
      // командой возвращается в очередь — иначе dispatch его не возьмёт.
      await deps.db.chat.retryQueuedTurn(userId, conversationId, id)
      await deps.db.chat.prioritizeQueuedTurn(userId, conversationId, id)
      await deps.db.chat.setTurnQueuePaused(userId, conversationId, false)
      await dispatchNext(userId, conversationId, { approvedId: id, answerQuestion: true })
      return
    }

    if(await deps.db.chat.studioBudget(userId,conversationId)){
      await emitQueue(userId,conversationId)
      return
    }
    const merged = await deps.db.chat.mergeQueuedTurnIntoMessage(
      userId,
      conversationId,
      id,
      turn.source.messageId,
      {
        segments: turn.source.segments,
        attachments: turn.source.attachments,
        verbose: turn.source.verbose, thin: turn.source.thin,
        execTarget: turn.source.execTarget,
        assistantContext: turn.source.assistantContext,
        delegation: turn.source.delegation,
        billingSession: turn.source.billingSession
      }
    )
    if (!merged) {
      await emitQueue(userId, conversationId)
      return
    }

    // Замена текущего запроса: partial намеренно не сохраняем как ответ. Старые
    // callbacks обезвреживает done, а новый ход стартует с объединённым payload.
    turns.delete(conversationId)
    if (turn.source.labRun) turn.partial = redact(turn.partial)
    turn.stages.close('cancelled', turn.partial, turn.usage)
    turn.done = true
    releaseTurnTools(turn)
    try {
      turn.handle.cancel()
    } catch {
      // Не запускаем второй процесс, если отмену даже не удалось инициировать.
      // Объединённая реплика уже атомарно сохранена и остаётся recoverable.
      await deps.db.chat.enqueueTurn(userId, conversationId, merged.message.id, merged.payload, false)
      await deps.db.chat.markQueuedTurnFailed(userId, conversationId, merged.message.id, 'Не удалось остановить предыдущий запрос.')
      await deps.db.chat.setTurnQueuePaused(userId, conversationId, true)
      await emitQueue(userId, conversationId, merged.message, merged.replacedMessageIds)
      broadcast({ t: 'claude.error', conversationId, message: 'Не удалось остановить предыдущий запрос.' }, userId)
      return
    }
    await deps.db.chat.setTurnQueuePaused(userId, conversationId, false)
    // Send now grants this replacement only; ask again after it completes.
    const preferences = await deps.db.chat.queuePreferences(userId, conversationId)
    if (preferences.waiting) await deps.db.chat.setQueuePreferences(userId, conversationId, preferences.autoSend, false)
    restarting.add(conversationId)
    await emitQueue(userId, conversationId, merged.message, merged.replacedMessageIds)
    queueMicrotask(() => {
      restarting.delete(conversationId)
      track(start({
        userId,
        conversationId,
        messageId: merged.message.id,
        ...merged.payload,
        fromQueue: true
      }).catch(async (error: unknown) => {
        await deps.db.chat.enqueueTurn(userId, conversationId, merged.message.id, merged.payload, false)
        await deps.db.chat.markQueuedTurnFailed(userId, conversationId, merged.message.id, 'Не удалось запустить объединённый запрос.')
        await deps.db.chat.setTurnQueuePaused(userId, conversationId, true)
        await emitQueue(userId, conversationId)
        broadcast({ t: 'claude.error', conversationId, message: error instanceof Error ? error.message : String(error) }, userId)
      }))
    })
  }

  /** The previous turn is settled: release the queues held only by its pending accounting. */
  async function resumeAfterAccounting(subject: string): Promise<void> {
    for (const [conversationId, { userId, subject: owner }] of [...accountingPaused]) {
      if (owner !== subject) continue
      accountingPaused.delete(conversationId)
      if (!await deps.db.chat.isTurnQueuePaused(userId, conversationId)) continue
      await deps.db.chat.setTurnQueuePaused(userId, conversationId, false)
      await dispatchNext(userId, conversationId)
    }
  }

  const recoveringQueues = new Map<string, Promise<QueueFrame[]>>()

  async function recoverQueues(userId: string): Promise<QueueFrame[]> {
    const snapshots = new Map<string, QueueFrame>()
    // Live changes win over in-flight reads. Never replay publication or removal side effects.
    const capture = (message: ServerMessage, owner: string) => {
      if (owner !== userId || message.t !== 'claude.queue') return
      const { published, removedMessageIds, ...state } = message
      snapshots.set(state.conversationId, state)
    }
    listeners.add(capture)
    try {
      const queued = await deps.db.chat.listTurnQueueConversationIds(userId)
      for (const id of queued) await dispatchNext(userId, id, { recovering: true })
      const ids = new Set([...queued, ...await deps.db.chat.listQueueControlConversationIds(userId)])
      for (const id of ids) {
        if (snapshots.has(id) || labEffects(id)?.liveReads) continue
        const frame = await readQueue(userId, id)
        if (!snapshots.has(id)) snapshots.set(id, frame)
      }
      return [...snapshots.values()].filter(frame => frame.items.length || frame.paused || frame.control?.waiting)
    } finally {
      listeners.delete(capture)
    }
  }

  async function resumeQueues(userId: string, send?: QueueSink): Promise<void> {
    let recovery = recoveringQueues.get(userId)
    if (!recovery) {
      recovery = recoverQueues(userId).finally(() => recoveringQueues.delete(userId))
      recoveringQueues.set(userId, recovery)
    }
    const frames = await recovery
    if (send) frames.forEach(frame => send(frame))
  }

  /**
   * Плановая остановка сервера: каждый активный ход отменяется, а накопленный
   * частичный текст сохраняется в БД как ответ с пометкой interrupted (вместе с
   * активностью) — после рестарта пользователь видит уже набранную часть.
   */
  async function flushInterrupted(): Promise<void> {
    for (const controller of starting.values()) controller?.abort()
    // Сперва — ходы, которые уже завершились, но не успели записаться в БД
    // (перекладка картинок в полёте): сохраняем готовый ответ целиком.
    for (const finalize of [...pendingSaves]) {
      pendingSaves.delete(finalize)
      finalize()
    }
    for (const [conversationId, turn] of [...turns]) {
      turns.delete(conversationId)
      const checkpoint = turn.journal?.interrupt()
      if (turn.journal) turn.stages.budget?.cancellation.abort()
      if (turn.source.labRun) turn.partial = redact(turn.partial)
      turn.stages.close('cancelled', turn.partial, turn.usage)
      turn.done = true
      releaseTurnTools(turn)
      turn.handle.cancel()
      // После restart очередь не должна неожиданно продолжиться вслед за
      // прерванным ответом: пользователь явно выберет дальнейшее действие.
      await deps.db.chat.setTurnQueuePaused(turn.userId, conversationId, true)
      const plan = await checkpoint
      if (plan) turn.partial = plan.text
      if (!turn.partial.trim()) {
        if (turn.source.labRun) continue
        // A long turn may only have called tools so far. Without a message the question looks ignored.
        turn.partial = INTERRUPTED_BY_RESTART
      }
      const meta: TurnMeta = {
        // Usage до обрыва — result-событие CLI с итогами уже не придёт.
        ...turn.usage,
        ...plan?.meta,
        ...(turn.claudeSessionId ? { sessionId: turn.claudeSessionId } : {}),
        turnId: turn.turnId,
        durationMs: now() - turn.startedAt,
        model: turn.model,
        ...(turn.resolvedModel ? { resolvedModel: turn.resolvedModel } : {}),
        interrupted: true,
        request: turn.requestInfo,
        ...(turn.activity.length ? { activity: turn.activity } : {})
      }
      const message = await deps.db.chat.addMessage(
        turn.userId,
        conversationId,
        'ai',
        turn.partial,
        timeHHMM(),
        turn.provider,
        meta,
        turn.execTarget,
        undefined,
        turn.journal?.messageId
      )
      await deps.kbUsage?.attachTurn({
        turnId: turn.turnId,
        messageId: message.id,
        promptChars: turn.requestInfo.promptChars,
        turnInputTokens: turnInputTokens(meta)
      })
      broadcast(
        await clientEvent(deps.db, turn.userId, { t: 'claude.done', conversationId, text: turn.partial, meta, engine: turn.provider, message }),
        turn.userId
      )
    }
  }

  return {
    progress,
    labRolesEnabled: !!(deps.rolesMode && deps.rolesExecute),
    start,
    resetThread,
    cancel,
    interruptOperator(userId, conversationId, turnId) {
      const turn = turns.get(conversationId)
      if (!turn || turn.userId !== userId || turn.turnId !== turnId || turn.done ||
          deploymentHolds || queueStarting.has(conversationId) || restarting.has(conversationId)) return
      const resumeTurn = turn.operatorResume?.()
      if (!resumeTurn) return
      // Claim the slot synchronously. Late runner callbacks must never finish the replacement.
      turn.done = true
      try {
        turn.handle.cancel()
      } catch (error) {
        turn.done = false
        throw error
      }
      turns.delete(conversationId)
      turn.stages.close('cancelled', turn.partial, turn.usage)
      releaseTurnTools(turn)
      queueStarting.set(conversationId, turn.source)
      return { resumeTurn, execTarget: turn.execTarget, release() {
        queueStarting.delete(conversationId)
        track(dispatchNext(userId, conversationId))
      } }
    },
    async cancelActive(userId, conversationId, turnId) {
      const current = turns.get(conversationId)
      // No await between checking the identity and capturing the turn in cancelTurn.
      if (current?.userId === userId && current.turnId === turnId) await cancelTurn(conversationId, true)
      else {
        const pending = preparing.get(conversationId)
        if (pending?.userId !== userId || pending.turnId !== turnId) return
        pending.stages.budget?.cancellation.abort()
        await pending.done
        await dispatchNext(userId, conversationId)
      }
    },
    editQueued,
    deleteQueued,
    reorderQueued,
    sendQueuedNow,
    queueControl,
    queueSnapshot,
    resumeQueues,
    resumeAfterAccounting,
    flushInterrupted,
    idle: async () => { while (inflight.size) await Promise.all([...inflight]) },
    publishPlan(userId, conversationId, turnId, run) {
      broadcast({ t: 'claude.plan', conversationId, turnId, run }, userId)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    userTurns,
    countUserTurns: operatorId => userTurns(operatorId).length,
    notifyShip,
    dispatchNext,
    async cancelOperatorChat(id, messageId) {
      const reservation = queueStarting.get(id)
      if (reservation && messageId && reservation.messageId === messageId) stoppedReservations.add(reservation)
      await cancel(id)
    },
    busy: id => turns.has(id) || starting.has(id) || saving.has(id) || queueStarting.has(id) || preparing.has(id),
    resumeDeploymentQueue,
    holdStarts() {
      deploymentHolds++
      return () => {
        if (--deploymentHolds === 0) track(resumeDeploymentQueue())
      }
    },
    active(userId) {
      const pending = new Set<string>()
      for (const request of [...admitting, ...queueStarting.values(), ...saving.values()]) {
        if (request.userId === userId && !turns.has(request.conversationId)) pending.add(request.conversationId)
      }
      const running: ActiveTurn[] = [...turns]
        .filter(([, t]) => t.userId === userId)
        .map(([conversationId, t]) => ({
          conversationId,
          partial: t.partial,
          ...(t.planRun ? { planRun: t.planRun, turnId: t.turnId, usage: t.roleUsage } : {}),
          provider: t.provider,
          model: t.model,
          execTarget: t.execTarget,
          ...(t.activity.length ? { activity: liveActivity(t.activity) } : {}),
          ...(t.usage ? { usage: t.usage } : {})
        }))
      return running.concat([...pending].map(conversationId => ({ conversationId, partial: '' })))
    }
  }
}

export interface MakeBrowserSession {
  session: Conversation
  surface: 'panel' | 'chromium'
  available: boolean
  reason: string | null
}

/** Resolve the bound browser session of a Make chat with the caller's user id. */
export async function makeBrowserSession(db: VoiceChatDb, userId: string, conv: Conversation, capabilities: readonly string[]): Promise<MakeBrowserSession | null> {
  if (!conv.makeBrowserSessionId) return null
  const session = await db.chat.getConversation(userId, conv.makeBrowserSessionId)
  if (!session || (session.assistantKind !== 'web-recorder' && session.assistantKind !== 'playwright-reader')) return null
  const surface = isChromiumReaderConversation(session) ? 'chromium' : 'panel'
  const capability = session.assistantKind === 'playwright-reader' ? 'playwright-reader.use' : 'web-reader.use'
  const available = capabilities.includes(capability)
  return { session, surface, available, reason: available ? null : `нет доступа к возможности ${capability}` }
}

/** Tell the model which browser it has, where it runs and what stays forbidden. */
export function makeBrowserPromptBlock(browser: MakeBrowserSession, builtin?: (id: string) => string): string {
  const title = browser.session.title || browser.session.id
  const engine = browser.surface === 'chromium'
    ? 'Playwright Chromium на сервере (browser-runner): доступны скриншот, консоль, сеть и размер окна'
    : 'Web Reader в панели пользователя через серверный прокси: действия выполняются, только пока у пользователя открыт этот чат Web Reader'
  const url = browser.session.previewUrl ? ` Текущий адрес: ${browser.session.previewUrl}.` : ''
  if (!browser.available) return `## Браузер Make\nК чату привязан браузер чата «${title}», но он недоступен: ${browser.reason}. Скажи пользователю об этом и не пытайся открывать сайты другими способами.`
  return [
    '## Браузер Make',
    `Для просмотра сайтов у тебя есть браузер чата «${title}»: ${engine}.${url}`,
    'Перед работой вызови browser_capabilities: он скажет, доступен ли браузер сейчас и какие действия в нём работают. Не обещай действий, которых там нет.',
    (builtin?.('builtin.mode.browser-tools') ?? 'Используй инструменты mcp__browser__*, чтобы открыть адрес, прочитать страницу и ссылки, найти элемент, нажать, ввести текст, прокрутить и получить ошибки.'),
    (builtin?.('builtin.mode.browser-site') ?? 'Чтобы посмотреть созданный сайт, получи ссылку make_preview_link, открой её в браузере, сделай скриншот, если он доступен, и прочитай страницу.'),
    builtin?.('builtin.mode.browser') ?? 'Для чтения содержимого достаточно read; для проверки интерфейса используй скриншот, консоль и ошибки. Если действие упало по технической причине, скажи об этом и предложи переключить движок в чате Web Reader.',
    (builtin?.('builtin.mode.browser-route') ?? 'Каждый раз коротко называй пользователю маршрут: исполнитель (ты), браузер, чат-сессию, адрес и где выполняется действие (панель пользователя, серверный прокси или browser-runner). Машину или IP называй, только если они известны, иначе пиши «неизвестно».'),
    (builtin?.('builtin.mode.browser-switch') ?? 'Если пользователь просит другой браузер, скажи, что его переключают в настройках чата Make, и не подменяй браузер молча.'),
    MAKE_BROWSER_LOCK,
  ].join('\n')
}
