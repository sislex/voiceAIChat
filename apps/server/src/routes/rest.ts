import { registerStudioExperience } from './studioExperience.js'
import { registerStudioSkills } from './studioSkills.js'
import { registerStudioKnowledge } from './studioKnowledge.js'
import { registerStudioVariables } from './studioVariables.js'
import { studioDispatch } from '../studio/routing.js'
import { modelAttemptMetrics } from '../lab/stageReplay.js'
import { labEffects } from '../lab/effects.js'
import { applyRequiredOnly, compileModeContext, fixedSources, previewAssembly, routeSelection, studioDefaults } from '../prompt/modeAssembly.js'
import { registerStudioModePreview } from './studioModePreview.js'
import { registerStudioRouting } from './studioRouting.js'
import { registerStudioPlan } from './studioPlan.js'
import { registerStudioItems } from './studioItems.js'
import { registerStudioLearning } from './studioLearning.js'
import { registerStudioCart } from './studioCart.js'
import { registerBuiltinItems } from './studioBuiltinItems.js'
import { loadBuiltins } from '../prompt/builtinItems.js'
import { recheckDispatch, validDispatchRequest } from '../prompt/dispatchRanking.js'
import { deploymentModel, deploymentModelAccess, type ChatModelPolicy } from '../chatModelPolicy.js'
import { CONVERSATION_GONE } from '../accountAccess.js'
import { effectiveCapabilities } from '../deploymentApplications.js'
import { SAVED_CONVERSATIONS } from '@voicechat/shared/fileStorage'
import { savedConversationRequest, storageError } from '../fileStorage/routes.js'
import { deleteChatSpaces, orphanChatSpaces, renameChatSpaces } from '../fileStorage/chatSpace.js'
import { conversationHistory } from '../prompt/coldStart.js'
import { INVALID_HISTORY_CURSOR, normalizeClaudeModel, modelWindowTokens } from '@voicechat/shared'
import { instructionsForMakeTesting, turnChatInstructions } from '../prompt/chatInstructionFilter.js'
import { withVideoMode } from '../prompt/videoMode.js'
import { withComputerMode } from '../prompt/computerMode.js'
import { COMPUTER_INSTRUCTION_CONTEXT_ID, COMPUTER_MODE_CONTEXT_ID } from '@voicechat/shared'
import { applyChatModes, withChatModes } from '../prompt/webMode.js'
import { needsWebSearchTool } from '../mcp/webMcp.js'
import { requestDiff } from '../requestDiff.js'
import { readContextQuality } from '../contextQuality.js'
import { activeSchemas, digest, diffAttempt, snapshotItems } from '../turnSnapshots.js'
import { turnMode } from '../prompt/capabilitySource.js'
import { clientMessages, loadsServiceData } from '../serviceData.js'
// REST-роуты поверх VoiceChatDb (Ф3): разговоры, сообщения, настройки.

import { join } from 'node:path'
import { isCliWorkdir } from '../mcp/cliFolder.js'
import { answerPreferences, ageFromBirth, agentsChainDirs, approxTokens, compareContextBlocks, promptCostUsd, personalizationLabels, personalizationPromptBlock, projectContextBlock, promptBlock, taskContextBlock } from '../prompt/contextBlocks.js'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { VIDEO_MODE_CONTEXT_ID, VIDEO_INSTRUCTION_CONTEXT_ID, IMAGE_INSTRUCTION_CONTEXT_ID, IMAGE_MODE_CONTEXT_ID, WEB_INSTRUCTION_CONTEXT_ID, WEB_MODE_CONTEXT_ID, REST, CONVERSATION_STATUSES, type ConversationStatus, ccResumeMessages, ccResumeTitle, ccTimeLabel, cxResumeMessages, cxResumeTitle, cxTimeLabel, type AddMessageArgs, type DesktopMigrationBundle, type Settings, type UsageUnit, type UserProfileInfo, type SecurityEvent, effectiveChatInstructions, designPromptLines, taskMakeSources, makeDesignPreviewUrl, instructionContextId, instructionText, resumeSessionIdFor, resolveModeGraph, contextLockReason, isContextDisabled, isContextToggleable, effectiveDisabledContext, toolNameForContextId, REQUIRED_ONLY_CONTEXT_ID, sanitizeSettingsPatch, kbToolHint, MAKE_ASSISTANT_HINT, KANBAN_ASSISTANT_HINT, allowedModels, firstAllowedProvider, isProviderAllowed, CLAUDE_MODELS, CODEX_MODELS, filterSecurityGroup, isWorkspaceAssistantMode, sharedModeAvailable, type SharedMode } from '@voicechat/shared'
import { type AgentInfo } from '@sislexa/agent-contracts'
import { previewToolHint } from '@voicechat/browser-contracts/previewActions'
import { registerTurnDiagnosis } from './turnDiagnosis.js'
import { StudioVariables } from '../studio/variables.js'
import { TurnVariables } from '../studio/turnVariables.js'
import type { VoiceChatDb } from '../db/database.js'
import { registerFreshness } from '../studio/freshnessRoutes.js'
import { uid } from "@sislexa/identity/server/users/auth"
import { readCoreUserFile } from '../userFiles.js'
import { RUNNER_NOT_CONFIGURED, unconfiguredLoginStatus } from '../llm/unconfigured.js'
import type { RunnerFsClient } from '../llm/runnerFsClient.js'
import { conversationThreadCost, ThreadResetError } from '../conversationThread.js'
import type { ConversationSummaryService } from '../conversationSummary.js'
import type { AgentsChainFile, AgentsChainResult, AssistantKind, ContextDiff, KbStatus, ContextKbPreview, ContextLastTurn, ContextTurnSize, ContextWarning, ConversationAssistantMode, ConversationContextSnapshot, ContextSnapshotGroup, ContextSnapshotItem, KbContextMode, LlmProvider, PermissionMode } from '@voicechat/shared'
import { buildKbAutoContext, kbAutoContextEnabled } from '../kb/autoContext.js'
import { kbViewOf } from '../kb/access.js'
import { MAKE_ONLY_DISALLOWED_TOOLS, makeBrowserSession } from '../turns.js'
import { InvalidChatSettings } from '../chatSettingsValidation.js'
import type { KnowledgeBaseService } from '../kb/types.js'
import { stageSnapshotLimits } from '../config.js'
import { memorySupplement, userMemoryEnabled } from '../userMemory.js'
import { registerUserMemoryRoutes } from './userMemory.js'
import { registerChatSettingsRoutes } from './chatSettings.js'
import { registerTurnActionRoutes } from './turnActions.js'
import { registerStudioModeRoutes } from './studioModes.js'
import { registerSharedModeRoutes } from './sharedModes.js'
import { activeSharedMode, conversationOperatorAllowed, operatorModeAllowed, sharedModeViewer } from '../sharedModes/access.js'
import { redact } from '../util/redact.js'
import { operatorUnavailableReason } from '../operator/operatorMcp.js'

/**
 * Порог замечания о размере постоянной части промпта (в приблизительных
 * токенах). Взят с запасом: обычный набор инструкций чата даёт ~600, поэтому
 * 4000 — это уже «кто-то дописал слишком много», а не штатная работа.
 */
const CONTEXT_PREVIEW_TOKENS_NOTICE = 4000
/**
 * Во сколько раз постоянная часть должна превысить средний размер прошлых
 * ходов, чтобы это стоило назвать ростом. Полтора — рост, который человек уже
 * замечает по счёту и по «модель забыла начало»; меньше — обычные колебания
 * от длины сообщения.
 */
const CONTEXT_GROWTH_RATIO_NOTICE = 1.5
/**
 * С какого размера историю стоит называть главным потребителем контекста.
 * Ниже тысячи токенов совет «начните новый разговор» бессмыслен: там ещё
 * ничего не мешает.
 */
const CONTEXT_HISTORY_TOKENS_NOTICE = 1000
/** Меньше трёх ходов — среднее не среднее, а случайная величина. */
const CONTEXT_GROWTH_MIN_TURNS = 3

/**
 * Публичная часть правил платформы. Это не скрытый базовый system prompt
 * провайдера: Claude/Codex не возвращают его Core. Текст объясняет человеку
 * обязательную политику Sislexa, которую представляет пункт снимка.
 */
const PLATFORM_RULES_PUBLIC_TEXT = [
  'Соблюдай безопасность, конфиденциальность и границы разрешённых действий.',
  'Не раскрывай секреты, персональные данные других пользователей и внутренние данные без разрешения.',
  'Не выполняй опасные, необратимые или внешние действия без необходимого подтверждения пользователя.',
  'Следуй ограничениям ролей, доступных инструментов и среды выполнения; не пытайся обходить их.'
].join('\n')

/**
 * Временная политика видимости: публичный текст открыт всем ролям. Когда
 * продукт переключит доступ на admin-only, меняется только эта функция.
 */
function canViewPlatformRules(_role: ConversationContextSnapshot['viewerRole']): boolean {
  return true
}

/**
 * Публичный текст прикладных правил VoiceChat. В отличие от скрытого system
 * prompt провайдера этот блок принадлежит приложению и объясняет фактическую
 * маршрутизацию контекста и инструментов следующего хода.
 */
const VOICECHAT_RULES_PUBLIC_TEXT = [
  'Используй выбранный режим разговора и только те источники контекста, которые доступны в нём.',
  'Вызывай только подключённые и разрешённые инструменты, навыки и MCP; учитывай режим прав и ограничения среды.',
  'Не выдавай недоступный инструмент, машину, проект, базу знаний или браузер за доступные — прямо сообщай об ограничении.',
  'Соблюдай правила работы с проектом, подтверждениями и внешними действиями, которые переданы в инструкции текущего разговора.'
].join('\n')

const permissionDisplay: Record<PermissionMode, { displayName: string; explanation: string }> = {
  plan: { displayName: 'Только планирование', explanation: 'Изменение данных отключено.' },
  acceptEdits: { displayName: 'Авто-правки файлов', explanation: 'Правки разрешены в пределах политики машины.' },
  bypassPermissions: { displayName: 'Полный доступ', explanation: 'Действия ограничены системными правилами и политикой машины.' }
}
const kbDisplay: Record<KbContextMode, { displayName: string; explanation: string }> = {
  auto: { displayName: 'Автоматически', explanation: 'Документы выбираются по отправляемому сообщению; поиск также доступен.' },
  manual: { displayName: 'По запросу', explanation: 'Автоматической вставки нет, инструменты поиска доступны.' },
  off: { displayName: 'Отключено', explanation: 'Автоматический контекст и инструменты БЗ не подключаются.' }
}
/**
 * Снимок контекста разговора. `userId` — владелец, чьим scope читаются данные;
 * `viewer` — кто смотрит. Они различаются, когда админ открывает чужой чат:
 * данные берутся у владельца (иначе снимок был бы пустым), но роль и пометка
 * «чужой разговор» считаются по смотрящему.
 */
/**
 * Необязательные входы снимка. Раньше это были пять позиционных аргументов
 * подряд, и на вызове было не понять, что означает шестой; новый вход (текст
 * Make-контекста) сделал бы это окончательно нечитаемым.
 */
const STUDIO_PREVIEW_ID = 'studio-preview'

interface ContextSnapshotOptions {
  accountPreview?: boolean
  editorText?: string
  editorMode?: SharedMode
  editorModel?: { llmProvider: LlmProvider; llmModel: string }
  webEnabled?: boolean
  chatTextOnly?: boolean
  chatModels?: ChatModelPolicy
  isOnline?: (id: string) => boolean
  kbStatus?: KbStatus | null
  cliMcpServers?: Array<{ name: string; detail: string; status: string }>
  /** Кто смотрит: у админа это может быть не владелец разговора. */
  viewer?: string
  /** Текст контекста Make-проекта, если чат Make: читается вне снимка (async). */
  makeContext?: string | null
  /** Эффективные права аккаунта — те же, которыми ход допускает MCP-поверхности. */
  capabilities?: string[]
  /** Настроен ли транспорт Web Reader/preview в этом Core. */
  browserMcpEnabled?: boolean
  /** Независимый read-only предпросмотр мода: сохранённый разговор не меняется. */
  preview?: {
    assistantMode: ConversationAssistantMode
    assistantKind: AssistantKind | null
    disabledContext: string[]
  }
}

async function contextSnapshot(db: VoiceChatDb, userId: string, conversationId: string, options: ContextSnapshotOptions = {}): Promise<ConversationContextSnapshot | null> {
  const {
    isOnline, kbStatus, cliMcpServers = [], viewer = userId, makeContext = null, preview,
    capabilities = ['web-reader.use'], browserMcpEnabled = true
  } = options
  // This transient input is never inserted into the conversation store.
  const accountPreview = options.accountPreview === true
  const storedConversation: import('@voicechat/shared').Conversation | null | undefined = accountPreview ? {
    id: STUDIO_PREVIEW_ID, processing: 'normal', title: '', createdAt: 0, updatedAt: 0, messageCount: 0,
    scope: 'chat', execTarget: null, lastExecTarget: null, workdir: null, skillNames: [],
    claudeSessionId: null, llmProvider: null, llmModel: null, permissionMode: null,
    reasoningEffort: 'medium', deepThinking: false, assistantMode: 'workspace'
  } : await db.chat.getConversation(userId, conversationId)
  if (!storedConversation) return null
  const conversation = preview
    ? { ...storedConversation, ...options.editorModel, ...(options.editorMode ? { sharedModeId: options.editorMode.id } : {}), assistantMode: preview.assistantMode, assistantKind: preview.assistantKind, disabledContext: preview.disabledContext }
    : storedConversation
  const workspaceMode = isWorkspaceAssistantMode(conversation.assistantMode)
  const chatModeItemIds = new Set(['personalization', 'studio-variables', 'mcp-web', 'platform-instructions', 'application-instructions', 'assistant-mode', 'conversation-history', 'current-message'])
  // Тумблеры: пункт можно выключить (кроме безопасности/информации); выключенный
  // не считается включённым в следующий ход (includedInNextTurn=false).
  const settings = await db.settings.getSettings(userId)
  const builtins = await loadBuiltins(db)
  const variables = viewer === userId && !labEffects(conversationId)
    ? await new StudioVariables(db).resolveStudioVariables(userId, conversation) : undefined
  const templates = new TurnVariables(variables)
  const mode = templates.template(turnMode(conversation, options.editorMode ?? await activeSharedMode(db, userId, storedConversation), builtins))
  const requiredContext = new Set(settings.requiredContextItems ?? [])
  const disabled = effectiveDisabledContext(conversation.disabledContext ?? [], requiredContext)
  const requiredMode = disabled.has(REQUIRED_ONLY_CONTEXT_ID)
  applyRequiredOnly(disabled, requiredContext, settings.chatInstructions)
  applyChatModes(disabled, requiredMode, requiredContext)
  /**
   * Что делает тумблер этого пункта. Считается по id — там же, где живёт само
   * правило выключения: инструменты уходят в `--disallowedTools`, навыки не
   * передаются исполнителю, остальное убирает блок промпта.
   */
  const effectOf = (id: string): 'prompt-block' | 'tool' | 'skill' => {
    if (toolNameForContextId(id) !== null) return 'tool'
    if (id.startsWith('skill-')) return 'skill'
    // База знаний статического блока не даёт: автоконтекст зависит от текста
    // сообщения, а выключение гасит инструменты mcp__kb__*. Объявлять здесь
    // «блок промпта» значило бы проверять инвариантом не то, что происходит.
    if (id === 'knowledge-mode') return 'tool'
    return 'prompt-block'
  }
  const contextItem = (value: Omit<ContextSnapshotItem, 'configurable' | 'toggleable' | 'enabled' | 'lockReason' | 'effect'>): ContextSnapshotItem => {
    const configurable = isContextToggleable(value.id)
    const inheritedRequired = configurable && requiredContext.has(value.id)
    const lockedByMode = requiredMode && value.id !== 'mcp-web'
    const toggleable = configurable && !inheritedRequired && !lockedByMode
    const enabled = configurable ? !isContextDisabled(disabled, value.id, requiredContext) : true
    // Унаследованные из Required источники и сам базовый мод правятся только
    // через редактор Required, а не тумблером отдельного разговора.
    const lockReason = configurable && (inheritedRequired || lockedByMode) ? 'required' : toggleable ? null : contextLockReason(value.id)
    // Required — база каждого мода. Если источник выбран в ней, фильтр
    // наполнения конкретного режима не должен второй раз исключить его из
    // предпросмотра; физическая доступность по виду чата остаётся в `available`.
    const allowedByMode = inheritedRequired || workspaceMode || chatModeItemIds.has(value.id) || value.id.startsWith('instruction-')
    return { ...value, configurable, toggleable, enabled, lockReason, effect: configurable ? effectOf(value.id) : null, includedInNextTurn: value.includedInNextTurn && enabled && allowedByMode }
  }
  // Роль — у смотрящего: админ, открывший чужой чат, видит его как админ.
  const role = (await db.identity.getUser(viewer))?.role ?? 'developer'
  // Match turn execution: Make uses the explicitly configured machine only.
  const makeChat = conversation.assistantKind === 'make'
  const resolution = accountPreview || !workspaceMode || (makeChat && (!conversation.execTarget || conversation.execTarget === 'none')) ? null : await db.chat.resolveConversationMachine(userId, conversationId, { isOnline })
  const agent = resolution?.agentId ? (await db.machines.listUsableAgents(userId, conversation.projectId)).find((a) => a.id === resolution.agentId) : undefined
  const machineAvailable = Boolean(resolution?.agentId && !resolution.error)
  const project = conversation.projectId ? await db.projects.getProject(userId, conversation.projectId) : null
  const projectLlm = project && conversation.llmProvider === null
    ? await db.ci.getCiLlmConfig('project', project.id)
    : null
  /**
   * Движок — с учётом прав пользователя, как в ходе (`turns.ts`): если
   * выбранный провайдер ему не разрешён, ход молча берёт первый доступный.
   * Пока снимок показывал сохранённое значение как есть, инспектор обещал
   * codex человеку, у которого он закрыт, — а отвечал claude.
   */
  const wantedProvider = conversation.llmProvider ?? projectLlm?.provider ?? settings.llmProvider
  const llmAccess = deploymentModelAccess(await db.identity.getUserLlmAccess(userId), options.chatModels)
  const message = options.editorText
  const caps = mode?.capabilities
  const routing = message !== undefined && mode && caps?.dispatcher.enabled && caps.dispatcher.fastRouting
    ? (await studioDispatch(db, userId, { id: conversation.sharedModeId ?? null, name: mode.name }, caps, message)).routing
    : undefined
  const selection = routing && caps ? routeSelection(caps, routing, value => {
    const [engine, ...rest] = value.split(':')
    const name = rest.join(':')
    return (engine === 'claude' || engine === 'codex') && isProviderAllowed(llmAccess, engine)
      && deploymentModel(llmAccess, engine, name, options.chatModels) === name
  }) : null
  const chatInstructions = withVideoMode(withComputerMode(withChatModes(instructionsForMakeTesting(templates.template(settings.chatInstructions), conversation, mode, await operatorUnavailableReason(db, userId, conversation), selection, builtins.text), conversation, !!options.webEnabled, disabled, builtins.text), conversation, builtins.text), conversation, builtins.text)
  const fallbackProvider = firstAllowedProvider(llmAccess)
  const provider: LlmProvider = isProviderAllowed(llmAccess, wantedProvider) || !fallbackProvider ? wantedProvider : fallbackProvider
  const selectedModel = conversation.llmProvider === provider
    ? conversation.llmModel
    : (projectLlm && projectLlm.provider === provider ? projectLlm.model : null)
  /**
   * Движок-исполнитель — по правилам хода (`turns.ts`): закреплённый в
   * разговоре/проекте движок, недоступный роли пользователя, молча заменяется
   * дефолтным. Пока снимок об этом молчал, «какой раннер исполнит ход» было
   * видно только по факту исполнения.
   */
  const wantedEngineId = conversation.llmEngineId ?? projectLlm?.llmEngineId ?? settings.llmEngineId ?? null
  const engineResolution = await db.llm.resolveLlmEngine(wantedEngineId, provider, role)
  // Clients match this ID against the menu, so return the catalog ID and not the exact runner version.
  const rawModel = selectedModel ?? (provider === 'codex' ? settings.codexModel : settings.model)
  const permittedModel = options.chatModels ? deploymentModel(llmAccess, provider, rawModel, options.chatModels) ?? '' : rawModel
  const model = provider === 'claude' && permittedModel ? normalizeClaudeModel(permittedModel) : permittedModel
  const llmSource = conversation.llmProvider ? 'Разговор' : projectLlm ? 'Проект' : 'Настройки пользователя'
  const llmExplanation = conversation.llmProvider
    ? 'Явное переопределение.'
    : projectLlm
      ? 'Унаследовано из настроек проекта.'
      : 'Унаследовано из настроек пользователя.'
  /**
   * Режим доступа — по правилам хода (`turns.ts`), включая исключение для Make.
   * Там ход НЕ понижает режим до «плана» без машины: инструменты `make_*`
   * машины не требуют, а нативный plan-режим CLI их глушит. Вместо понижения
   * запрещаются встроенные инструменты (`MAKE_ONLY_DISALLOWED_TOOLS`) — при
   * любой роли, включая админа. Пока снимок этого не знал, обычный пользователь
   * в Make-чате видел «Только планирование», а ход шёл с правкой файлов проекта.
   */
  const makeOnlyExecution = makeChat
    && (conversation.permissionMode ?? settings.permissionMode) !== 'plan'
  const permissionMode: PermissionMode = (!makeChat && conversation.execTarget === 'none')
    || (role !== 'admin' && !machineAvailable && !makeOnlyExecution)
    ? 'plan'
    : (conversation.permissionMode ?? settings.permissionMode)
  // Тумблер сильнее настройки — ровно как в ходе (`turns.ts`: kbMode). Пока
  // снимок считал режим только по разговору, выключенная тумблером база знаний
  // показывалась работающей: пункты `mcp-kb-*` оставались «доступны», хотя ход
  // их не подключает.
  const kbMode: KbContextMode = workspaceMode && !disabled.has('knowledge-mode') ? (conversation.kbContextMode ?? 'auto') : 'off'
  const projectMachine = project?.machines.find((entry) => entry.agentId === resolution?.agentId)
  const workdir = makeChat ? conversation.workdir : conversation.workdir ?? projectMachine?.path ?? settings.workdir
  const history = accountPreview ? { text: '', count: 0 } : await conversationHistory(db.chat,userId,conversationId,conversation)
  // Тот же разбор resume-id, что и у хода модели (`turns.ts`), и тот же билдер
  // истории: иначе размер в панели не совпадёт с отправленным.
  const resumeId = provider==='claude' && (options.chatTextOnly || !workspaceMode)
    ? null : resumeSessionIdFor(conversation.claudeSessionId ?? null, provider)
  const historyText = history.text
  const measured=conversation.contextUsage
  const sessionTokens=resumeId && measured?.provider===provider && measured.model===model ? measured.usedTokens : undefined
  // Контекст задачи — тот же блок, что уходит в ход: раньше предпросмотр про
  // него не знал, и в чате задачи инспектор обещал заметно меньше, чем уходило.
  const linkedTask = conversation.taskId && conversation.projectId ? await db.tasks.getCiTask(userId, conversation.projectId, conversation.taskId) : null
  const makeSources = taskMakeSources(linkedTask?.designs ?? [])
  /** Связи макета задачи: по ним ход подключает read-only Make-источники. */
  const taskDesigns = conversation.taskId && conversation.projectId
    ? ((await db.tasks.getCiTask(userId, conversation.projectId, conversation.taskId))?.designs ?? [])
    : []
  const taskContext = await (async () => {
    if (!workspaceMode || !conversation.taskId || disabled.has('project-binding') || disabled.has('task-context')) return null
    const tc = await db.tasks.getTaskChatContext(userId, conversationId, isOnline)
    if (!tc) return null
    return taskContextBlock({
      context: tc,
      description: linkedTask?.description ?? null,
      acceptanceCriteria: linkedTask?.acceptanceCriteria ?? null,
      designLines: linkedTask?.designs?.length ? designPromptLines(linkedTask.designs, makeDesignPreviewUrl) : []
    })
  })()

  const selectedSkills = new Set(conversation.skillNames)

  // Полная детализация для drill-in: те же данные и тот же текст, что реально
  // уходят в промпт (см. turns.ts) — чтобы «провалиться» и увидеть всё.
  const chatPreferences = accountPreview || viewer !== userId ? undefined : (await db.settings.getChatSettings(userId, conversationId))?.conversation
  const p = answerPreferences(settings.personalization, workspaceMode && !(options.chatTextOnly && options.webEnabled), chatPreferences)
  const now = new Date()
  const labels = personalizationLabels(p)
  const personalizationText = personalizationPromptBlock(p, now)
  const personalizationDetails: Record<string, string | number | boolean | string[] | null> = {
    'Режим персонализации': settings.personalization.contextMode === 'advanced' ? 'Продвинутый'
      : settings.personalization.contextMode === 'economy' ? 'Эконом'
      : settings.personalization.contextMode === 'normal' ? 'Нормальный' : 'Не выбран',
    'Обращение': p.preferredName || '—',
    'Язык ответа': p.responseLanguage || '—',
    'Стиль': labels.style,
    'Тон': labels.tone,
    'Возраст в промпте': ageFromBirth(p, now) === null ? '—' : `${ageFromBirth(p, now)} лет`,
    'Текст в промпте': personalizationText ?? '(персонализация пуста — в промпт ничего не добавляется)'
  }
  // Тот же билдер, что у хода модели: иначе панель показывает не то, что ушло.
  // Сводка персонализации для карточки: перечисляем заданное, а не поле подряд.
  const personalizationSummary = [
    p.fieldOfWork ? 'сфера деятельности' : '',
    p.expertise ? 'уровень знаний' : '',
    p.learningGoal ? 'цель' : '',
    p.preferredName ? `обращение «${p.preferredName}»` : '',
    p.responseLanguage ? `язык ${p.responseLanguage}` : '',
    p.responseStyle !== 'normal' ? `стиль ${labels.style}` : '',
    p.tone !== 'neutral' ? `тон ${labels.tone}` : '',
    ageFromBirth(p, now) === null ? '' : 'учитывается возраст'
  ].filter(Boolean).join(', ') || 'Предпочтения не заданы — в промпт ничего не добавляется.'

  const projectText = projectContextBlock(project, conversation.projectId ?? null)
  const projectDetails: Record<string, string | number | boolean | string[] | null> = project
    ? {
        'ID проекта': project.id,
        'Git': project.gitUrl || '—',
        'Технологии': project.technologies.join(', ') || '—',
        'Навыки/области': project.skills.join(', ') || '—',
        'Описание': project.description || '—',
        'Тип проекта': project.typeChain?.label || '—',
        'Текст в промпте': projectText ?? '—'
      }
    : { 'Проект': 'Не выбран — проектный контекст в промпт не добавляется.' }
  // Конфиг/описание каждого MCP-инструмента для drill-in.
  /**
   * Инструменты вида чата: их подключает `turns.ts` по `assistantKind`, а не
   * настройки разговора. Условия здесь повторяют условия хода — если там
   * появится новое семейство, оно обязано появиться и тут, иначе список «что
   * сможет модель» снова станет неполным.
   */
  const autonomy = conversation.assistantAutonomy ?? 'auto'
  const browserMcpAvailable = browserMcpEnabled && (
    conversation.assistantKind === 'make'
    || capabilities.some((capability) => capability === 'web-reader.use' || capability === 'playwright-reader.use')
  )
  const kindTools = [
    {
      id: 'mcp-browser-preview', title: 'browser:* (веб-превью)', source: 'Вид чата: превью страницы', readOnlyInPlan: false,
      scope: 'Браузер пользователя', tools: ['mcp__browser__*'],
      description: 'Клики, ввод и чтение страницы в браузере пользователя.',
      available: browserMcpAvailable,
      whenAvailable: conversation.assistantKind === 'make'
        ? 'Подключается к тестовому стенду Make: действия выполняет браузер превью пользователя.'
        : 'Подключается в чатах с доступом к Web Reader: действия выполняет браузер пользователя, машина-агент для них не нужна.',
      whenUnavailable: browserMcpEnabled
        ? 'Web Reader не разрешён тарифом или ролью текущего пользователя.'
        : 'Транспорт Web Reader отключён в этом Core.'
    },
    {
      id: 'mcp-console-pty', title: 'console:* (живой терминал)', source: 'Вид чата: консоль с ассистентом', readOnlyInPlan: true,
      scope: 'PTY-сессия чата', tools: ['mcp__console__*'],
      description: 'Пишет команды в открытую справа PTY-сессию.',
      available: conversation.assistantKind === 'console-reader',
      whenAvailable: 'Подключается в «Консоли с ассистентом»: терминал уже открыт, модель работает прямо в нём.',
      whenUnavailable: 'Появится только в чате «Консоль с ассистентом».'
    },
    {
      id: 'mcp-make-files', title: 'make:* (файлы проекта)', source: 'Вид чата: Make', readOnlyInPlan: true,
      scope: 'Проект Make этого чата', tools: ['mcp__make__*'],
      description: 'Читает и пишет файлы проекта Make.',
      available: conversation.assistantKind === 'make',
      whenAvailable: 'Подключается в Make-чате: правка файлов проекта и есть задача такого чата.',
      whenUnavailable: 'Появится только в чате Make.'
    },
    {
      // Read-only источники макета в чате задачи (turns.ts: buildTaskMakeSources
      // по task_designs связанной задачи). Появились отдельно от Make-чата:
      // модель читает файлы макета, не будучи Make-ассистентом.
      id: 'mcp-make-design', title: 'make_design:* (макет задачи, только чтение)', source: 'Привязка задачи к макету Make', readOnlyInPlan: false,
      scope: taskDesigns.length ? `${taskDesigns.length} связь(и) с Make` : 'Задача без макета', tools: ['mcp__make_design_*__make_list_files', 'mcp__make_design_*__make_read_file'],
      description: 'Чтение файлов Make-проекта, привязанного к задаче этого чата.',
      available: taskDesigns.length > 0,
      whenAvailable: 'Подключается в чате задачи с привязанным макетом: инструменты только читают файлы, записи нет ни в каком режиме.',
      whenUnavailable: conversation.taskId ? 'У задачи этого чата нет привязанного Make-макета.' : 'Появится в чате задачи с привязанным Make-макетом.'
    },
    {
      id: 'mcp-kanban-board', title: 'kanban:* (доска проекта)', source: 'Панель ассистента проекта', readOnlyInPlan: true,
      scope: project?.name ?? 'Проект чата', tools: ['mcp__kanban__*'],
      description: 'Читает доску, задачи и открытый экран пользователя.',
      available: Boolean(conversation.projectId),
      whenAvailable: 'Подключается, когда сообщение отправлено из панели ассистента проекта: обычный ход чата их не получает.',
      whenUnavailable: 'Чат не привязан к проекту — доски у него нет.'
    }
  ]

  const mcpToolDetails: Record<string, Record<string, string | number | boolean | string[] | null>> = {
    'mcp-remote-machines': { 'Инструмент': 'mcp__remote__machines', 'Назначение': 'Список машин проекта и их онлайн-статус.', 'Параметры': ['machine'], 'Изменяет данные': false },
    'mcp-remote-read': { 'Инструмент': 'mcp__remote__read', 'Назначение': 'Читает окно строк файла в рабочей директории машины.', 'Параметры': ['path', 'offset', 'limit', 'machine'], 'Изменяет данные': false },
    'mcp-remote-edit': { 'Инструмент': 'mcp__remote__edit', 'Назначение': 'Точная замена текста в файле на машине.', 'Параметры': ['path', 'oldString', 'newString', 'machine'], 'Изменяет данные': true, 'Ограничение': 'Режим прав и политика машины.' },
    'mcp-remote-bash': { 'Инструмент': 'mcp__remote__bash', 'Назначение': 'Выполняет shell-команду в рабочем каталоге машины.', 'Параметры': ['command', 'timeout_ms', 'machine'], 'Изменяет данные': true, 'Ограничение': 'Потенциально опасно; политика машины и режим прав.' },
    'mcp-kb-search': { 'Инструмент': 'mcp__kb__search', 'Назначение': 'Поиск по доступным разделам базы знаний.', 'Параметры': ['query', 'limit'], 'Изменяет данные': false, 'Ограничение': 'Результаты фильтруются по пользователю и проекту.' },
    'mcp-kb-document': { 'Инструмент': 'mcp__kb__document', 'Назначение': 'Чтение раздела БЗ по устойчивому id.', 'Параметры': ['documentId', 'anchor'], 'Изменяет данные': false },
    'mcp-kb-topics': { 'Инструмент': 'mcp__kb__topics', 'Назначение': 'Список модулей с числом документов или оглавление модуля по 100 документов.', 'Параметры': ['module', 'offset'], 'Изменяет данные': false },
    'mcp-history': { 'Инструменты': ['mcp__history__history_search', 'mcp__history__history_get'], 'Назначение': 'Поиск и чтение опубликованной истории текущего разговора.', 'Изменяет данные': false, 'Ограничение': 'Только текущий разговор и только во время хода.' }
  }
  const groups: ContextSnapshotGroup[] = [
    { id: 'instructions', order: 1, title: 'Системные и прикладные инструкции', description: 'Закрытые тексты представлены безопасными метаданными.', items: [
      contextItem({ id: 'assistant-mode', type: 'Режим ассистента', source: 'Настройки разговора', scope: 'Следующий ход', priority: '0 · режим', title: conversation.assistantMode === 'make' ? 'Make' : conversation.assistantMode === 'console' ? 'Console' : workspaceMode ? 'Workspace' : 'Chat', description: conversation.assistantMode === 'make' ? 'Полный Workspace-контекст и специализированные инструкции, проект, превью и MCP-инструменты Make.' : conversation.assistantMode === 'console' ? 'Полный Workspace-контекст и специализированные инструкции для работы в видимой консоли.' : workspaceMode ? 'Полный контекст, инструменты и MCP доступны модели.' : 'Только история, сообщение и инструкции; дополнительный контекст и инструменты отключены.', explanation: conversation.assistantMode === 'make' ? 'Make использует все источники Workspace и добавляет возможности, привязанные к Make-разговору.' : conversation.assistantMode === 'console' ? 'Console использует все источники Workspace и добавляет возможности живой консоли, привязанные к console-reader.' : workspaceMode ? 'Workspace использует все настроенные источники.' : 'Chat принудительно запускается без машин, навыков, БЗ, MCP и инструментов.', configured: true, available: true, includedInNextTurn: true, details: { value: conversation.assistantMode ?? 'workspace' } }),
      contextItem({ id: 'platform-instructions', type: 'Системная инструкция', source: 'Платформа', scope: 'Все ходы', priority: '1 · системный', title: 'Правила платформы', description: 'Безопасность, конфиденциальность и границы действий.', explanation: canViewPlatformRules(role) ? 'Применяются всегда; публичный текст правил открыт для текущей роли.' : 'Применяются всегда; текст доступен только администратору.', configured: true, available: true, includedInNextTurn: true, details: canViewPlatformRules(role) ? { 'Публичный текст правил': PLATFORM_RULES_PUBLIC_TEXT } : undefined }),
      contextItem({ id: 'application-instructions', type: 'Инструкция приложения', source: 'VoiceChat', scope: 'Текущий разговор', priority: '2 · приложение', title: 'Правила VoiceChat', description: 'Маршрутизация инструментов, машин и БЗ.', explanation: 'Сервер добавляет их к каждому ходу; публичный текст открыт для просмотра.', configured: true, available: true, includedInNextTurn: true, details: { 'Публичный текст правил': VOICECHAT_RULES_PUBLIC_TEXT } }),
      // Описание — человеческая сводка, а не сырое значение поля: раньше здесь
      // стояло `responseLanguage || responseStyle`, и в карточке было просто «normal».
      contextItem({ id: 'personalization', type: 'Персонализация', source: 'Настройки пользователя и чата', scope: 'Ответы пользователю', priority: '3 · пользователь', title: 'Предпочтения ответа', description: personalizationSummary, explanation: 'Учитываются при сборке прикладных инструкций.', configured: !!personalizationText, available: true, includedInNextTurn: !!personalizationText, details: personalizationDetails })
    ] },
    { id: 'chat-instructions', order: 2, title: 'Инструкции чата', description: accountPreview ? 'Инструкции аккаунта для выбранного мода.' : 'Подсказки из «Настройки → Инструкции»; здесь их можно выключить только для этого разговора.', items: chatInstructions.map((item) => contextItem({
      id: instructionContextId(item.id), type: item.id === 'operator-mode' || item.id === 'make-ui-qa' || item.kind ? 'Встроенная инструкция' : 'Своя инструкция', source: item.id === 'operator-mode' ? 'Мод «Оператор»' : item.id === 'make-ui-qa' ? 'Мод «Тестирование UI»' : 'Настройки пользователя', scope: 'Каждый ход', priority: '3 · инструкция чата',
      title: item.title, description: item.description || (item.kind ? 'Стандартная подсказка.' : 'Текст пользователя.'),
      explanation: item.id === 'operator-mode' ? 'Инструкция для выпуска и эксплуатации проекта в режиме «Оператор».' : item.id === 'make-ui-qa' ? 'Добавляется при выборе мода «Тестирование UI» в Make.' : accountPreview ? (item.enabled ? 'Включена в настройках аккаунта. Состав инструкций можно изменить в редакторе мода.' : 'Выключена в настройках аккаунта.') : item.enabled ? 'Включена в настройках; тумблер справа выключает её только в этом разговоре.' : 'Выключена в настройках пользователя — в ход не попадает независимо от тумблера.',
      configured: item.enabled, available: true, includedInNextTurn: item.enabled,
      details: {
        'Вид': item.id === 'operator-mode' || item.id === 'make-ui-qa' ? 'инструкция мода' : item.kind ?? 'своя',
        // Где выключено: в общих настройках (тогда её нет во всех чатах) или
        // тумблером этого разговора. Раньше оба случая выглядели одинаково.
        'Где выключена': item.enabled ? (disabled.has(instructionContextId(item.id)) ? (accountPreview ? 'в выбранном моде' : 'только в этом разговоре') : '—') : 'в общих настройках (во всех чатах)',
        'Порядок в промпте': `${chatInstructions.indexOf(item) + 1} из ${chatInstructions.length}`,
        'Символов в тексте': instructionText(item).length,
        'Текст': instructionText(item)
      }
    })) },
    { id: 'project', order: 3, title: 'Проект, директория и AGENTS.md', description: 'Эффективная рабочая область следующего хода.', items: [
      contextItem({ id: 'project-binding', type: 'Проект', source: 'Настройки разговора', scope: project?.name ?? 'Без проекта', priority: '4 · проект', title: project?.name ?? 'Проект не выбран', description: project ? 'Проект доступен пользователю.' : 'Привязка отсутствует.', explanation: project ? 'Явная привязка разговора.' : 'Проектный контекст не включён.', configured: Boolean(conversation.projectId), available: Boolean(project), includedInNextTurn: Boolean(project), details: projectDetails }),
      // Контекст Make-проекта: токены темы и открытые комментарии. Уходит в
      // каждом ходе Make-чата и до этого в предпросмотре отсутствовал.
      ...(conversation.assistantKind === 'make' ? [contextItem({ id: 'make-context', type: 'Make', source: 'Мастерская проекта', scope: 'Следующий ход', priority: '4 · проект Make',
        title: 'Контекст проекта Make',
        description: makeContext ? 'Токены темы и открытые комментарии к макету' : 'Пока пусто: нет токенов темы и открытых комментариев',
        explanation: 'Собирается из файлов проекта Make в момент хода. Выключается тумблером — тогда модель работает без темы и замечаний.',
        configured: true, available: Boolean(makeContext), includedInNextTurn: Boolean(makeContext) && !disabled.has('make-context'),
        size: makeContext ? { chars: makeContext.length, approxTokens: approxTokens(makeContext.length) } : null })] : []),
      // Контекст задачи — отдельный пункт: в чате задачи это самый большой блок
      // после истории, а до этого он прятался внутри «проекта» и в предпросмотр
      // не попадал вовсе.
      contextItem({ id: 'task-context', type: 'Задача', source: 'Карточка задачи', scope: conversation.taskId ?? 'Не привязан', priority: '4 · задача',
        title: 'Контекст задачи',
        description: conversation.taskId ? 'Иерархия, этап, описание и критерии приёмки' : 'Чат не привязан к задаче',
        explanation: conversation.taskId
          ? 'Уходит в каждом ходе чата задачи. Выключается отдельно от проекта: постановка бывает длинной, а привязка к проекту нужна и без неё.'
          : 'Появится, если чат создан из карточки задачи.',
        configured: Boolean(conversation.taskId), available: Boolean(conversation.taskId), includedInNextTurn: Boolean(taskContext),
        details: makeSources.length ? {
          'Make-источники': makeSources.map((source) => `${source.name}: ${source.title} (${source.conversationId}) — ${source.paths.includes('') ? 'проект целиком' : source.paths.join(', ')}`)
        } : undefined }),
      contextItem({ id: 'working-directory', type: 'Рабочая директория', source: conversation.workdir ? 'Разговор' : projectMachine ? 'Проект' : 'Настройки пользователя', scope: workdir ?? 'Не задана', priority: '5 · рабочая область', title: 'Рабочая директория', description: workdir ?? 'Каталог не настроен.', explanation: workdir && machineAvailable ? 'Передаётся исполнителю как cwd.' : 'Каталог нельзя проверить без доступной машины.', configured: Boolean(workdir), available: Boolean(workdir && machineAvailable), includedInNextTurn: Boolean(workdir) }),
      contextItem({ id: 'agents-chain', type: 'AGENTS.md', source: 'Рабочая директория', scope: workdir ?? 'Не определена', priority: '6 · от общей к конкретной', title: 'Цепочка AGENTS.md', description: workdir ? 'Фактическую цепочку разрешает исполнитель в рабочей директории.' : 'Без директории цепочка не определяется.', explanation: workdir && machineAvailable ? 'Текст скрыт: снимок не раскрывает файл без отдельного подтверждённого чтения.' : 'Директория или машина недоступна.', configured: Boolean(workdir), available: Boolean(workdir && machineAvailable), includedInNextTurn: Boolean(workdir && machineAvailable), details: { hiddenReason: 'Содержимое не читалось сервером инспектора.' } })
    ] },
    { id: 'conversation', order: 4, title: 'Настройки разговора', description: 'Эффективные значения с учётом наследования.', items: [
      contextItem({ id: 'llm', type: 'Настройка разговора', source: llmSource, scope: 'Следующий ход', priority: '7 · конфигурация', title: 'Модель и провайдер', description: `${provider} · ${model || 'модель из конфигурации CLI'}`, explanation: llmExplanation, configured: true, available: true, includedInNextTurn: true, inheritance: {
        effective: `${provider} · ${model || 'модель из конфигурации CLI'}`,
        // «Источник» отвечает откуда взято; наследование — что переопределено и
        // чем было бы без переопределения. Без второго не понять, что даст сброс.
        ...(conversation.llmProvider
          ? { overriddenFrom: `${projectLlm?.provider ?? settings.llmProvider} · ${projectLlm?.model ?? ((settings.llmProvider === 'codex' ? settings.codexModel : settings.model) || 'модель из конфигурации CLI')}` }
          : { inheritedFrom: projectLlm ? 'настройки проекта' : 'общие настройки пользователя' })
      },
        details: {
          'Исполнитель': engineResolution.engine ? engineResolution.engine.name : 'встроенный запуск CLI на сервере',
          ...(engineResolution.substituted ? { 'Замена движка': 'закреплённый исполнитель недоступен вашей роли или выключен — взят доступный по умолчанию' } : {})
        } }),
      // Политика машины — часть ответа «что модель сможет сделать»: каталоги и
      // запрещённые команды ограничивают её сильнее, чем режим прав.
      contextItem({ id: 'machine', type: 'Настройка разговора', source: resolution?.source === 'explicit' ? 'Разговор' : 'Резолвер сервера', scope: agent?.name ?? resolution?.agentId ?? 'Сервер', priority: '7 · конфигурация', title: 'Машина выполнения', description: agent?.name ?? 'Доступной машины нет', explanation: resolution?.error ? `Недоступна: ${resolution.error}.` : `Источник: ${resolution?.source ?? 'none'}.`, configured: conversation.execTarget !== null, available: machineAvailable, includedInNextTurn: machineAvailable, details: agent
        ? {
            'Разрешённые каталоги': agent.policy.allowedDirs.length ? agent.policy.allowedDirs.join(', ') : 'любой каталог',
            'Запрещённые паттерны команд': agent.policy.denyPatterns.length ? agent.policy.denyPatterns.join(', ') : 'нет',
            'Разрешены только команды': agent.policy.allowPatterns.length ? agent.policy.allowPatterns.join(', ') : 'ограничений нет',
            'Правка файлов': agent.policy.allowWrite ? 'разрешена' : 'запрещена',
            'Сеть': agent.policy.allowNetwork ? 'разрешена' : 'запрещена',
            'Навыков в политике': agent.policy.skills.length
          }
        : { 'Машина': 'не выбрана или недоступна' } }),
      // Автопилот панели ассистента: решает, применяет ли модель изменения
      // доски сама или спрашивает каждое. Это не «что ей уйдёт», а «что она
      // сможет сделать», и до этого экран об этом молчал — хотя переключатель
      // живёт в шапке ассистента и о нём легко забыть.
      ...(conversation.projectId ? [contextItem({ id: 'assistant-autonomy', type: 'Панель ассистента', source: 'Настройки разговора', scope: project?.name ?? 'Проект чата', priority: '8 · права ассистента',
        title: autonomy === 'auto' ? 'Автопилот: изменения без подтверждения' : 'Автопилот выключен: каждое изменение спрашивается',
        description: autonomy === 'auto'
          ? 'Ассистент меняет доску сам; необратимое (деплой, удаление) спрашивается всегда.'
          : 'Ассистент спрашивает любое изменение доски.',
        explanation: 'Действует только для ходов из панели ассистента проекта. Обычный чат доску не меняет.',
        configured: true, available: true, includedInNextTurn: true,
        details: { 'Значение': autonomy, 'Спрашивается всегда': ['деплой', 'удаление'] } })] : []),
      contextItem({ id: 'permission-mode', type: 'Режим разрешений', source: conversation.permissionMode ? 'Разговор' : 'Эффективная политика сервера', scope: 'Инструменты и изменения', priority: '7 · конфигурация', title: permissionDisplay[permissionMode].displayName, description: permissionDisplay[permissionMode].explanation, explanation: permissionMode === 'plan' && conversation.permissionMode !== 'plan' ? 'Сервер безопасно форсировал режим.' : 'Выбранное или унаследованное значение.', configured: true, available: true, includedInNextTurn: true, inheritance: {
        effective: permissionDisplay[permissionMode].displayName,
        ...(conversation.permissionMode && conversation.permissionMode !== permissionMode
          ? { overriddenFrom: `${permissionDisplay[conversation.permissionMode].displayName} — сервер снизил режим` }
          : conversation.permissionMode ? {} : { inheritedFrom: `общие настройки: ${permissionDisplay[settings.permissionMode].displayName}` })
      }, details: { value: permissionMode } })
    ] },
    { id: 'skills', order: 5, title: 'Навыки', description: 'Выбор отделён от доступности и активации.', items: (agent?.policy.skills ?? []).map((skill) => contextItem({ id: `skill-${encodeURIComponent(skill.name)}`, type: 'Навык', source: 'Политика машины', scope: agent?.name ?? 'Машина', priority: '8 · навык', title: skill.name, description: skill.description || 'Инструкция навыка', explanation: selectedSkills.has(skill.name) ? 'Выбран; активация определяется текстом сообщения при отправке.' : 'Доступен, но не выбран.', configured: selectedSkills.has(skill.name), available: machineAvailable, includedInNextTurn: false, details: { activationReason: 'Текущее сообщение ещё не отправлено.', ...(skill.command ? { 'Команда навыка': skill.command } : {}) } })) },
    { id: 'capabilities', order: 6, title: 'MCP, приложения и плагины', description: 'Активный каталог вычислен сервером для текущего окружения.', items: [
      ...(['machines', 'read', 'edit', 'bash'] as const).map((name) => contextItem({ id: `mcp-remote-${name}`, type: 'MCP-инструмент', source: 'MCP remote', scope: agent?.name ?? 'Удалённая машина', priority: 'Возможность', title: `remote:${name}`, description: String(mcpToolDetails[`mcp-remote-${name}`]?.['Назначение'] ?? 'Инструмент удалённой машины.'), explanation: machineAvailable ? 'Подключается для эффективной машины.' : 'Машина недоступна.', configured: Boolean(resolution?.agentId), available: machineAvailable, includedInNextTurn: machineAvailable, details: { ...mcpToolDetails[`mcp-remote-${name}`], 'Виден движку CLI': cliMcpServers.some((server) => server.name.includes('remote')) ? 'да' : 'нет данных' } })),
      // Инструменты, которые даёт сам вид чата. Их набор решает `turns.ts` по
      // `assistantKind`, тумблера у них нет — отсюда замок с причиной `kind`.
      // Без них список «что сможет модель» отвечал только за remote и kb, хотя
      // в чате с превью модель ходит браузером, а в Make правит файлы проекта.
      ...kindTools.map((tool) => contextItem({ id: tool.id, type: 'MCP-инструмент', source: tool.source, scope: tool.scope, priority: 'Возможность',
        title: tool.title, description: tool.description,
        // Режим «Только планирование» подключает консоль, Make и канбан с
        // &ro=1 (`turns.ts`): чтение работает, запись отклоняется. Без этой
        // фразы пункт обещал полноценный инструмент, которого в плане нет.
        explanation: (tool.available ? tool.whenAvailable : tool.whenUnavailable)
          + (tool.available && tool.readOnlyInPlan && permissionMode === 'plan' ? ' Режим «Только планирование»: инструмент подключается только на чтение — запись отклоняется.' : ''),
        configured: true, available: tool.available, includedInNextTurn: tool.available,
        details: { 'Инструменты': tool.tools, 'Подключает': tool.source, ...(tool.readOnlyInPlan ? { 'В режиме планирования': 'только чтение' } : {}) } })),
      ...(['search', 'document', 'topics'] as const).map((name) => contextItem({ id: `mcp-kb-${name}`, type: 'MCP-инструмент', source: 'MCP kb', scope: 'База знаний', priority: 'Возможность', title: `kb:${name}`, description: String(mcpToolDetails[`mcp-kb-${name}`]?.['Назначение'] ?? 'Инструмент базы знаний.'), explanation: kbMode === 'off' ? 'БЗ отключена.' : 'Подключается для выбранного режима.', configured: kbMode !== 'off', available: kbMode !== 'off', includedInNextTurn: kbMode !== 'off', details: { ...mcpToolDetails[`mcp-kb-${name}`], 'Виден движку CLI': cliMcpServers.some((server) => server.name.includes('kb')) ? 'да' : 'нет данных' } })),
      ...(options.webEnabled ? [contextItem({ id: 'mcp-web', type: 'MCP-инструмент', source: 'MCP web',
        scope: 'Текущий разговор', priority: 'Возможность', title: 'Web',
        description: 'Чтение одной или нескольких веб-страниц, открытие в браузере и поиск.', explanation: 'Доступен без подключения машины.',
        configured: true, available: true, includedInNextTurn: true,
        details: { 'Инструменты': ['mcp__web__web_fetch', 'mcp__web__web_open', 'mcp__web__web_request', ...(needsWebSearchTool(model) ? ['mcp__web__web_search'] : [])] }
      })] : []),
      contextItem({ id: 'mcp-history', type: 'MCP-инструмент', source: 'MCP history', scope: 'Текущий разговор', priority: 'Возможность', title: 'history:search/get', description: 'Находит и читает прежние опубликованные сообщения этого разговора.', explanation: 'Подключается к обычному ходу; delegated/text-only ходы его не получают.', configured: true, available: true, includedInNextTurn: true, details: { ...mcpToolDetails['mcp-history'], 'Виден движку CLI': cliMcpServers.some((server) => server.name.includes('history')) ? 'да' : 'нет данных' } })
    ] },
    { id: 'knowledge', order: 7, title: 'База знаний', description: 'Режим и фактически подготовленный автоматический контекст.', items: [
      ...(variables?.size ? [contextItem({ id: 'studio-variables', type: 'Студия ИИ', source: 'Студия ИИ',
        scope: 'Следующий ход', priority: 'Дополнительный контекст', title: 'Переменные и секреты',
        description: 'Значения переменных и имена секретов', explanation: 'Включает перечень в промпт.',
        configured: true, available: true, includedInNextTurn: true, details: { names: [...variables.keys()] }
      })] : []),
      // Доступность индекса — отдельный вопрос от режима: «авто» при сломанном
      // индексе не добавит ничего, и человек должен видеть это до отправки.
      contextItem({ id: 'knowledge-mode', type: 'База знаний', source: 'Настройки разговора', scope: 'Следующий ход', priority: '9 · дополнительный контекст', title: kbDisplay[kbMode].displayName, description: kbDisplay[kbMode].explanation, explanation: kbStatus && !kbStatus.available ? `Индекс базы знаний недоступен${kbStatus.error ? `: ${kbStatus.error}` : ''}.` : kbMode === 'auto' ? 'Документы ещё не выбраны: текущее сообщение не отправлено.' : kbDisplay[kbMode].explanation, configured: kbMode !== 'off', available: kbMode !== 'off' && kbStatus?.available !== false, includedInNextTurn: kbMode !== 'off' && kbStatus?.available !== false, details: {
        value: kbMode,
        autoContextDocuments: [],
        ...(kbStatus
          ? {
              'Индекс': kbStatus.available ? 'доступен' : 'недоступен',
              'Документов': kbStatus.documents,
              'Разделов (chunks)': kbStatus.chunks,
              'Режим поиска': kbStatus.searchMode,
              ...(kbStatus.staleDocuments ? { 'Устаревших документов': kbStatus.staleDocuments } : {}),
              ...(kbStatus.error ? { 'Ошибка индекса': kbStatus.error } : {})
            }
          : {})
      } })
    ] },
    { id: 'history', order: 8, title: 'История и текущее сообщение', description: 'Серверные метаданные пользовательского контекста.', items: [
      // Правда про resume: при живой сессии CLI история заново НЕ пересобирается —
      // модель помнит её сама, а серверу уходит только новое сообщение. Пока
      // инспектор писал «сохранённая история передаётся», он обещал не то.
      contextItem({ id: 'conversation-history', type: 'История', source: 'Текущий разговор', scope: 'Следующий ход', priority: '10 · история',
        title: 'История разговора',
        description: resumeId
          ? `${history.count} сообщений уже в сессии движка`
          : `${history.count} сообщений, ≈${approxTokens(historyText.length)} токенов`,
        explanation: resumeId
          ? 'Ход продолжает сессию движка (resume): история в промпт не пересобирается, уходит только новое сообщение — но все блоки настроек ниже отправляются заново каждым ходом. Сессия сбрасывается при смене движка и правке или удалении сообщений.'
          : history.count > 0
            ? 'Сессии движка нет — в промпт включается свежая часть истории в пределах лимита символов.'
            : 'Истории пока нет: в ход уйдёт только ваше сообщение.',
        configured: history.count > 0, available: true, includedInNextTurn: history.count > 0,
        size: resumeId ? null : { chars: historyText.length, approxTokens: approxTokens(historyText.length) },
        details: { messageCount: history.count, ...(!resumeId ? { prompt: historyText } : {}), 'Сессия движка': resumeId ? 'есть (resume)' : 'нет', 'Символов при пересборке': historyText.length } }),
      contextItem({ id: 'current-message', type: 'Текущее сообщение', source: 'Поле ввода', scope: 'Следующий ход', priority: '11 · текущая задача', title: 'Текущее сообщение', description: 'Сообщение ещё не отправлено серверу.', explanation: 'Preview не считает будущий текст включённым.', configured: false, available: false, includedInNextTurn: false })
    ] }
  ]
  // Рост контекста: размеры промптов последних ходов. Отвечает на «почему стало
  // дороже» — из meta.request, без досчёта.
  const prices = await db.llm.listModelPrices()
  const lastRequest = accountPreview ? null : await db.chat.lastMessageRequest(userId, conversation.id)
  function catalogBytes(info: Pick<import('@voicechat/shared').TurnRequestInfo, 'provider' | 'toolCatalog'>) {
    const catalog = info.toolCatalog
    if (catalog?.bytes == null || !catalog.bytesByServer) return undefined
    return { provider: info.provider, bytes: catalog.bytes, bytesByServer: catalog.bytesByServer, complete: catalog.complete }
  }
  const turnSizes: ContextTurnSize[] = accountPreview ? [] : (await db.chat.recentRequestSizes(userId, conversation.id))
    .map((info) => {
      return {
        at: info.time,
        toolCatalog: catalogBytes(info),
        ...(info.sourceVersions ? {sourceVersions:info.sourceVersions} : {}),
        model: info.model,
        chars: info.promptChars,
        approxTokens: approxTokens(info.promptChars),
        resumed: info.resumed,
        costUsd: promptCostUsd(info.provider, info.model, approxTokens(info.promptChars), prices)
      }
    })

  // Несогласованности: настройки формально верны, но вместе дают не то, чего
  // человек ждёт. Считает сервер, а не UI: правила про машину, БЗ и проект живут
  // здесь же, где считается снимок.
  const warnings: ContextWarning[] = []
  if (conversation.projectId && disabled.has('project-binding')) {
    warnings.push({ itemId: 'project-binding', level: 'problem', text: `Чат привязан к проекту${project ? ` «${project.name}»` : ''}, но проектный контекст выключен: модель не узнает о проекте.` })
  }
  if (conversation.projectId && !project) {
    warnings.push({ itemId: 'project-binding', level: 'problem', text: 'Проект чата недоступен: он удалён или доступ к нему потерян.' })
  }
  if (machineAvailable === false && conversation.execTarget && conversation.execTarget !== 'none') {
    warnings.push({ itemId: 'machine', level: 'problem', text: 'Выбранная машина недоступна: команды и файловые инструменты в ход не попадут.' })
  }
  if (disabled.has('knowledge-mode') && conversation.kbContextMode !== 'off') {
    warnings.push({ itemId: 'knowledge-mode', level: 'notice', text: 'База знаний выключена тумблером инспектора, хотя в настройках разговора режим другой: тумблер сильнее.' })
  }
  // Одинаковый текст в двух инструкциях модель получает дважды: это не ошибка
  // конфигурации, но и не то, чего человек хотел — чаще след копирования.
  const instructionTexts = new Map<string, string[]>()
  for (const entry of chatInstructions.filter((item) => item.enabled)) {
    const text = instructionText(entry).trim()
    if (!text) continue
    instructionTexts.set(text, [...(instructionTexts.get(text) ?? []), entry.title])
  }
  for (const [, titles] of instructionTexts) {
    if (titles.length > 1) {
      warnings.push({ itemId: null, level: 'notice', text: `Одинаковый текст в инструкциях: ${titles.join(', ')}. Модель получит его дважды.` })
    }
  }
  // Навык выбран, но машины нет: он не активируется ни при каком сообщении.
  const selectedWithoutMachine = [...selectedSkills].length > 0 && !machineAvailable
  if (selectedWithoutMachine) {
    warnings.push({ itemId: 'machine', level: 'notice', text: `Навыки выбраны (${[...selectedSkills].join(', ')}), но машина недоступна: они не активируются.` })
  }
  // Инструкция обещает терминал или проводник, а инструменты машины выключены:
  // модель предложит открыть их, а выполнить не сможет.
  const toolInstructionActive = chatInstructions.some((entry) =>
    entry.enabled && !disabled.has(instructionContextId(entry.id)) && (entry.kind === 'console' || entry.kind === 'explorer'))
  const remoteOff = ['mcp-remote-bash', 'mcp-remote-read', 'mcp-remote-edit'].every((id) => disabled.has(id))
  if (toolInstructionActive && remoteOff) {
    warnings.push({ itemId: null, level: 'notice', text: 'Инструкции про терминал и проводник включены, а инструменты машины выключены: модель предложит их открыть, но выполнить не сможет.' })
  }
  // Все источники знаний выключены: модель отвечает только по истории и тексту
  // сообщения. Иногда это и нужно, но чаще так выходит случайно.
  const knowledgeSources = ['personalization', 'project-binding', 'knowledge-mode'] as const
  if (knowledgeSources.every((id) => disabled.has(id)) && conversation.projectId) {
    warnings.push({
      itemId: null,
      level: 'problem',
      text: 'Выключены и проект, и база знаний, и персонализация: модель не знает ни о проекте, ни о ваших предпочтениях — только история разговора.'
    })
  }
  // Много постоянных подсказок — это не ошибка, но каждая уходит в каждом ходе,
  // и десяток заметно съедает и место, и внимание модели.
  const activeInstructions = chatInstructions.filter((entry) => entry.enabled && !disabled.has(instructionContextId(entry.id)))
  if (activeInstructions.length > 10) {
    warnings.push({ itemId: null, level: 'notice', text: `Инструкций чата включено ${activeInstructions.length}: все они уходят в каждом ходе. Проверьте, нужны ли редкие из них постоянно.` })
  }
  const disabledInstructions = chatInstructions.filter((entry) => entry.enabled && disabled.has(instructionContextId(entry.id)))
  if (disabledInstructions.length) {
    warnings.push({ itemId: null, level: 'notice', text: `Инструкций чата выключено для этого разговора: ${disabledInstructions.length}. Их ответные блоки (терминал, вопросы, картинки) в ответе тоже не появятся.` })
  }
  if (permissionMode === 'plan' && conversation.permissionMode && conversation.permissionMode !== 'plan') {
    warnings.push({ itemId: 'permission-mode', level: 'notice', text: 'Сервер понизил режим до «Только планирование»: без доступной машины изменения выполнять негде.' })
  }
  warnings.sort((a, b) => (a.level === b.level ? 0 : a.level === 'problem' ? -1 : 1))

  // Факт последнего хода: `meta.request` сохранённого ответа. Ничего не
  // досчитываем — это ответ на вопрос «что было отправлено», а не прогноз.
  const request = lastRequest?.request
  const stages = Array.isArray(request?.contextStages) ? request.contextStages.filter(stage =>
    stage && typeof stage.title === 'string' && typeof stage.model === 'string' &&
    Number.isSafeInteger(stage.attempt) && stage.attempt > 0 && Number.isSafeInteger(stage.chars) && stage.chars >= 0
  ) : []
  const lastTurn: ContextLastTurn | null = request
    ? {
        at: lastRequest!.time,
        ...(request.contextDelivery ? { contextDelivery: request.contextDelivery } : {}),
        provider: request.provider,
        model: request.model,
        prompt: request.prompt,
        chars: request.promptChars,
        approxTokens: approxTokens(request.promptChars),
        resumed: request.resumed,
        ...(request.permissionMode ? { permissionMode: request.permissionMode } : {}),
        attachments: request.attachments?.length ?? 0,
        // Имена, а не только количество: «2 вложения» не отвечает на вопрос,
        // какие именно файлы получила модель. Путь на диске не раскрываем.
        attachmentNames: (request.attachments ?? []).map((path) => path.split('/').pop() ?? path),
        kbSections: (request.kbContext?.sections ?? []).map((section) => section.title)
      }
    : null

  // Предпросмотр «что именно уйдёт»: тот же билдер, что у хода модели, поэтому
  // выключенный пункт исчезает и здесь. История и автоконтекст БЗ в него не
  // входят — им нужен текст ещё не отправленного сообщения.
  const instructions = turnChatInstructions(effectiveChatInstructions(chatInstructions, disabled), conversation,
    conversation.assistantKind === 'kanban' || conversation.assistantMode === 'operator', !!options.chatTextOnly)
  const defaults = message === undefined || labEffects(conversationId) ? ''
    : (await studioDefaults(db, userId, conversation.projectId ?? null, disabled, message, kbMode)) ?? ''
  const compiled = compileModeContext({
    builtin: builtins.text,
    personalization: disabled.has('personalization') || (requiredMode && !requiredContext.has('personalization')) ? null : p,
    // Фильтр по виду чата общий с ходом: в «Консоли с ассистентом» не уходит
    // подсказка про терминал, в Make — про терминал и заведение задачи, у
    // канбан-ассистента с «Автопилотом» — task-launch.
    instructions,
    project: !workspaceMode || disabled.has('project-binding') ? null : project,
    projectId: !workspaceMode || disabled.has('project-binding') ? null : conversation.projectId ?? null,
    taskContext: workspaceMode ? await taskContext : null,
    // Тумблер `make-context` настоящий: ход его тоже проверяет.
    makeContext: !workspaceMode || disabled.has('make-context') ? null : makeContext,
    now
  }, defaults, routing, undefined, disabled.has('studio-variables') ? '' : templates.prompt())
  const { blocks: previewBlocks, text: previewText } = previewAssembly(compiled.blocks,
    fixedSources(requiredContext, instructions, mode?.capabilities), mode?.blockOrder)
  // Всё выключено: модель получит только историю и сообщение. Это законный
  // режим (отладка «а что она сама умеет»), но случайно в него попадают чаще.
  if (!previewBlocks.length && [...disabled].some((id) => isContextToggleable(id))) {
    warnings.push({
      itemId: null,
      level: 'notice',
      text: 'Своих блоков сервер не добавит: выключено всё, что можно. Модель получит только историю разговора и ваше сообщение.'
    })
    warnings.sort((a, b) => (a.level === b.level ? 0 : a.level === 'problem' ? -1 : 1))
  }
  // Размер: у движков контекст не бесконечный, и «почему модель забыла начало
  // разговора» чаще всего про объём. Порог мягкий — это замечание, не запрет.
  if (approxTokens(previewText.length) > CONTEXT_PREVIEW_TOKENS_NOTICE) {
    warnings.push({
      itemId: null,
      level: 'notice',
      text: `Свои блоки промпта занимают ≈${approxTokens(previewText.length)} токенов — это много для постоянной части каждого хода. Выключите ненужные источники или сократите инструкции чата.`
    })
    warnings.sort((a, b) => (a.level === b.level ? 0 : a.level === 'problem' ? -1 : 1))
  }
  // Инструкция включена, но в чате этого вида не применяется. Раньше человек
  // видел её в списке «уйдёт» и не понимал, почему модель ведёт себя иначе.
  const skippedByKind = effectiveChatInstructions(chatInstructions, disabled)
    .filter((item) => !turnChatInstructions([item], conversation, conversation.assistantKind === 'kanban', !!options.chatTextOnly).length)
  if (skippedByKind.length) {
    warnings.push({
      itemId: null,
      level: 'notice',
      text: `В чате этого вида не применяются инструкции: ${skippedByKind.map((item) => item.title).join(', ')}. Они включены в настройках, но сюда не уходят.`
    })
    warnings.sort((a, b) => (a.level === b.level ? 0 : a.level === 'problem' ? -1 : 1))
  }
  // Живая сессия движка: история не пересобирается, но блоки настроек уходят
  // снова каждым ходом — модель их уже видела, а платит за них человек. Порог
  // тот же, что у «истории»: ниже тысячи токенов повтор не стоит разговора.
  if (resumeId && approxTokens(previewText.length) > CONTEXT_HISTORY_TOKENS_NOTICE) {
    warnings.push({
      itemId: null,
      level: 'notice',
      text: `Сессия движка живая: история не пересылается, но ≈${approxTokens(previewText.length)} токенов настроек уходят заново в каждом ходе — модель их уже получила. Выключите лишние источники или начните новый разговор.`
    })
    warnings.sort((a, b) => (a.level === b.level ? 0 : a.level === 'problem' ? -1 : 1))
  }
  // Закреплённый движок-исполнитель недоступен: ход пойдёт через другой раннер,
  // и человек должен узнать об этом до отправки, а не по логам исполнения.
  if (engineResolution.substituted) {
    warnings.push({
      itemId: 'llm',
      level: 'notice',
      text: `Закреплённый движок-исполнитель недоступен (роль или выключен) — ход выполнит «${engineResolution.engine?.name ?? 'встроенный запуск CLI'}».`
    })
    warnings.sort((a, b) => (a.level === b.level ? 0 : a.level === 'problem' ? -1 : 1))
  }
  // История больше половины хода: выключать источники в таком чате бессмысленно
  // — место занимают сообщения, а не настройки, и совет должен быть другим.
  if (!resumeId && historyText.length > previewText.length && approxTokens(historyText.length) > CONTEXT_HISTORY_TOKENS_NOTICE) {
    warnings.push({
      itemId: 'conversation-history',
      level: 'notice',
      text: `История разговора занимает ≈${approxTokens(historyText.length)} токенов — больше, чем все настройки вместе (≈${approxTokens(previewText.length)}). Выключение источников тут почти ничего не изменит: помогает новый разговор или продолжение сессии движка.`
    })
    warnings.sort((a, b) => (a.level === b.level ? 0 : a.level === 'problem' ? -1 : 1))
  }
  // Рост: абсолютный порог молчит, пока контекст не станет большим, а «стало
  // вдвое больше, чем в прошлые ходы» — это про сегодняшнюю правку, и заметить
  // её надо сразу. Сравниваем с фактическими размерами ходов из истории.
  if (turnSizes.length >= CONTEXT_GROWTH_MIN_TURNS) {
    const average = turnSizes.reduce((total, turn) => total + turn.approxTokens, 0) / turnSizes.length
    const current = approxTokens(previewText.length)
    if (average > 0 && current > average * CONTEXT_GROWTH_RATIO_NOTICE) {
      warnings.push({
        itemId: null,
        level: 'notice',
        text: `Постоянная часть выросла: ≈${current} токенов против ≈${Math.round(average)} в среднем за последние ${turnSizes.length} ход(ов). Проверьте, что добавилось — журнал изменений ниже.`
      })
      warnings.sort((a, b) => (a.level === b.level ? 0 : a.level === 'problem' ? -1 : 1))
    }
  }
  // Размер вклада: у пункта, за которым стоит блок промпта, — размер его блока.
  // Склеенная подсказка одна на два пункта: размер получают оба — вопрос «что
  // именно занимает место» задают про пункт, а итог берётся из предпросмотра.
  const sizeByItem = new Map(previewBlocks.flatMap((block) => block.itemIds.map((id) => [id, { chars: block.chars, approxTokens: block.approxTokens }] as const)))
  // Размер из предпросмотра, а если пункт посчитал свой сам (история) — его.
  const withSizes = groups.map((group) => {
    const items = group.items.map((item) => ({ ...item, size: sizeByItem.get(item.id) ?? item.size ?? null }))
    // Итог группы считаем по блокам предпросмотра, а не суммой размеров пунктов:
    // склеенная подсказка принадлежит двум пунктам, и сумма её удвоила бы.
    const chars = previewBlocks
      .filter((block) => block.itemIds.some((id) => items.some((item) => item.id === id)))
      .reduce((total, block) => total + block.chars, 0)
    return { ...group, items, size: chars > 0 ? { chars, approxTokens: approxTokens(chars) } : null }
  })
  return {
    schemaVersion: 1,
    conversationId,
    generatedAt: now.toISOString(),
    freshnessWarning: 'Снимок отражает сохранённую конфигурацию на момент формирования. До отправки следующего сообщения настройки, доступность машин и контекст могут измениться.',
    summary: { provider, model, permissionMode: { value: permissionMode, ...permissionDisplay[permissionMode] }, kbMode: { value: kbMode, ...kbDisplay[kbMode] } },
    groups: withSizes,
    viewerRole: role,
    owner: userId,
    foreign: viewer !== userId,
    turnSizes,
    lastTurn,
    changes: accountPreview ? [] : await db.chat.listConversationContextEvents(userId, conversationId, 20),
    // Тот же список, что уйдёт исполнителю (`turns.ts` → LlmRequest.disallowedTools).
    disallowedTools: [
      ...[...disabled].map(toolNameForContextId).filter((tool): tool is string => tool !== null),
      // Make: ход глушит встроенные инструменты вместо понижения режима —
      // значит модель их не получит, и список это обязан показывать.
      ...(makeChat ? MAKE_ONLY_DISALLOWED_TOOLS : [])
    ].sort(),
    cliMcpServers,
    warnings,
    promptPreview: {
      blocks: previewBlocks,
      orderRevision: mode?.orderRevision ?? 'legacy',
      text: previewText,
      chars: previewText.length,
      approxTokens: promptBlock([], '', previewText).approxTokens,
      costUsd: promptCostUsd(provider, model, approxTokens(previewText.length), prices),
      // Итог хода: постоянная часть плюс история. При живой сессии движка
      // история заново не уходит — тогда итог равен постоянной части.
      turnTotal: {
        ...(stages.length ? { stageChecks: stages.map(stage => ({
          title: stage.title, attempt: stage.attempt, model: stage.model, approxTokens: approxTokens(stage.chars),
          blocks: compareContextBlocks(stage.manifest, previewBlocks)
        })) } : request ? { blockCheck: compareContextBlocks(request.contextManifest, previewBlocks, request.contextDelivery) } : {}),
        ...(request && lastRequest && (lastRequest.callInput != null || lastRequest.turnInput != null) ? {
          lastInput: {
            model: request.model, prompt: approxTokens(request.promptChars), resumed: request.resumed,
            ...(request.toolCatalog ? { catalog: approxTokens(request.toolCatalog.chars), partial: !request.toolCatalog.complete } : {}),
            call: lastRequest.callInput, turn: lastRequest.turnInput
          }
        } : {}),
        ...(request?.toolCatalog && request.provider === provider &&
          (provider === 'claude' ? normalizeClaudeModel(request.model) : request.model) === model ? {
          toolCatalog: { ...catalogBytes(request), count: request.toolCatalog.count, complete: request.toolCatalog.complete,
            approxTokens: approxTokens(request.toolCatalog.chars), at: lastRequest!.time }
        } : {}),
        windowTokens: modelWindowTokens(model ?? ''),
        sessionTokens,
        chars: previewText.length + (resumeId ? 0 : historyText.length),
        approxTokens: approxTokens(previewText.length + (resumeId ? 0 : historyText.length)),
        historyChars: resumeId ? 0 : historyText.length,
        historyApproxTokens: resumeId ? 0 : approxTokens(historyText.length),
        resumed: Boolean(resumeId)
      },
      // Те же токены по прайсу других моделей движка: вопрос «а если перейти
      // на модель попроще» задают, глядя ровно на эту цифру.
      costByModel: (provider === 'claude' ? CLAUDE_MODELS.map((entry) => entry.id) : CODEX_MODELS.map((entry) => entry.id))
        .filter((candidate) => candidate !== model)
        .map((candidate) => ({ model: candidate, costUsd: promptCostUsd(provider, candidate, approxTokens(previewText.length + (resumeId ? 0 : historyText.length)), prices) }))
        .filter((entry): entry is { model: string; costUsd: number } => entry.costUsd !== null),
      omitted: workspaceMode ? [
        'Дополнительные системные правила провайдера: их добавляет CLI движка и не возвращает Core.',
        // Системные хинты, которые к промпту приклеивает сам исполнитель CLI.
        // Их условия сервер знает (машина, режим БЗ, вид чата), а тексты для
        // части хинтов лежат в shared — тогда называем и размер. Без этих строк
        // «полный просмотр» молчал о заметной части того, что читает модель.
        ...(machineAvailable
          ? ['Хинт CLI про машину: встроенный Bash отключён, команды и файлы идут через mcp__remote__* (текст живёт в исполнителе).']
          : ['Хинт CLI: машина не выбрана — shell-команды этому ходу запрещены (текст живёт в исполнителе).']),
        ...(kbMode !== 'off'
          ? [`Хинт CLI про инструменты базы знаний (режим «${kbMode}»): ≈${approxTokens(kbToolHint(kbMode).length)} токенов.`]
          : []),
        ...(conversation.assistantKind !== 'make'
          ? [`Хинт CLI про браузер превью: ≈${approxTokens(previewToolHint().length)} токенов (в чатах с поверхностью превью).`]
          : []),
        ...(conversation.assistantKind === 'make'
          ? [`Хинт CLI ассистента Make: ≈${approxTokens(MAKE_ASSISTANT_HINT.length)} токенов.`]
          : []),
        ...(conversation.assistantKind === 'console-reader'
          ? ['Хинт CLI про живую консоль: работа в PTY-сессии пользователя (текст живёт в исполнителе).']
          : []),
        ...(conversation.projectId
          ? [`Хинт CLI канбан-ассистента (только ходы из панели): ≈${approxTokens(KANBAN_ASSISTANT_HINT.length)} токенов.`]
          : []),
        // Эти блоки собираются в момент хода из того, что происходит на экране
        // или из режима запуска: показать их «как будет» снимок не может, но
        // молчать о них тоже нельзя — человек видит их следы в ответах.
        ...(conversation.assistantKind === 'make'
          ? ['Режим Make: при «Только планирование» ход получает блок «Режим вопроса», а на больших переделках — «Режим плана». Оба добавляются в момент отправки.']
          : []),
        ...(conversation.projectId
          ? ['Режим канбан-ассистента: снимок доски и открытого экрана добавляется, только когда сообщение отправлено из панели ассистента.']
          : []),
        resumeId
          ? 'История разговора: ход продолжает сессию движка, история заново не отправляется. Блоки выше — отправляются, каждым ходом.'
          : `История разговора: пересобирается в момент отправки, ≈${approxTokens(historyText.length)} токенов.`,
        'Текущее сообщение: его текст ещё не отправлен серверу.',
        kbMode === 'off' ? 'Автоконтекст базы знаний: режим выключен.' : 'Автоконтекст базы знаний: документы подбираются по тексту отправляемого сообщения.',
        'AGENTS.md: файл читает исполнитель в рабочей директории машины.'
      ] : [
        'Дополнительные системные правила провайдера: их добавляет CLI движка и не возвращает Core.',
        'Режим Chat: машина, навыки, БЗ, MCP, инструменты и дополнительный контекст не подключаются.',
        resumeId
          ? 'История разговора уже находится в сессии движка; сервер отправит только новое сообщение и инструкции.'
          : `История разговора: пересобирается в момент отправки, ≈${approxTokens(historyText.length)} токенов.`,
        'Текущее сообщение: его текст ещё не отправлен серверу.'
      ]
    }
  }
}
import type { AuthStatusState } from '../auth/statusState.js'

/** Флаг из query-строки: `?includeCompleted=1` (или `=true`). */
function queryFlag(v: string | undefined): boolean {
  return v === '1' || v === 'true'
}

const CONVERSATION_SCOPES = ['chat', 'kanban', 'make', 'images', 'console', 'playwright-reader', 'web-reader'] as const
function parseConversationScope(value: string | undefined): (typeof CONVERSATION_SCOPES)[number] | null {
  return CONVERSATION_SCOPES.includes(value as (typeof CONVERSATION_SCOPES)[number])
    ? value as (typeof CONVERSATION_SCOPES)[number]
    : null
}

export async function registerRest(
  app: FastifyInstance,
  db: VoiceChatDb,
  dataDir: string,
  opts: {
    studioRechecks?: import('../studio/freshness.js').RecheckOptions
    studioCart?: import('../studio/cartExecution.js').CartProvider
    siteUsage?: import('../siteUsage.js').SiteUsage
    modelTokenUsage?: (login: string, from?: number, to?: number) => Array<{ sid: string; tenantId: string; actualMicroUsd: number; requests: number }>
    availability?: import('../llm/modelAvailability.js').ModelAvailability
    chatModels?: ChatModelPolicy
    webEnabled?: boolean
    chatTextOnly?: boolean
    /** Mode of new ordinary conversations (not Make/readers); defaults to the schema value `workspace`. */
    defaultAssistantMode?: 'chat' | 'workspace'
    runnerFs?: RunnerFsClient
    authStatus?: AuthStatusState
    isAgentOnline?: (agentId: string) => boolean
    /**
     * База знаний — функцией: сервис создаётся в `server.ts` позже регистрации
     * REST, поэтому передаётся геттер, а не готовый объект.
     */
    kb?: () => KnowledgeBaseService | null
    /** Чтение файла на машине (реестр агентов живёт в server.ts). */
    fsRead?: (agentId: string, path: string, cliRoot?: string) => Promise<{ dataBase64?: string }>
    /** Живой статус машин (online, версия, телеметрия): реестр агентов живёт в server.ts. */
    liveAgents?: (agents: Awaited<ReturnType<VoiceChatDb['machines']['listAgents']>>) => AgentInfo[]
    /**
     * Контекст Make-проекта для предпросмотра: тот же текст, что ход добавляет
     * к промпту. Мастерская живёт в `server.ts`, поэтому приходит функцией.
     */
    makeContext?: (conversationId: string) => Promise<string>
    /**
     * Разовое обновление общей копии проекта до origin/<base>. Единственное, что
     * Make делает с репозиторием: новый Make-чат начинает работу от актуального
     * main, а сами ходы к машине уже не ходят (`turns.ts`: makeChat). Вызов
     * best-effort и без await — создание чата не ждёт сети и не падает из-за
     * offline-машины.
     */
    refreshProjectMain?: (userId: string, projectId: string) => void
    /** Uploads of abandoned drafts (see draftUploads.ts); null while the upload registry is not ready. */
    /** A conversation was deleted for good: drop its upload records and the files stored for them. */
    conversationDeleted?: (userId: string, conversationId: string) => Promise<void>
    snapshotFile?: (owner: string, conversationId: string, id: string) => Promise<import('@voicechat/shared').SnapshotFile | null>
    draftUploads?: (options: { maxAgeMs?: number; apply?: boolean; userId?: string }) => Promise<import('../draftUploads.js').DraftUploadReport | null>
    /** Conversation kind a ticket-delegated application may create (`x-sislexa-delegation`), or undefined to refuse. */
    delegatedAssistantKind?: (grant: string) => string | undefined
    /** Publish a persisted message to every authenticated connection of its owner. */
    publishChatMessage?: (userId: string, conversationId: string, message: import('@voicechat/shared').Message) => void | Promise<void>
    /** Publish a complete active branch after a branch mutation. */
    publishChatHistory?: (userId: string, conversationId: string, messages: import('@voicechat/shared').Message[]) => void | Promise<void>
    fileStorage?: import('../../../../packages/file-storage/src/service.js').FileStorageService
    conversationSummary?: () => ConversationSummaryService | undefined
    rolesMode?: boolean
    resetThread?: import('../turns.js').TurnManager['resetThread']
    /** Manifest нужен снимку для той же фильтрации capabilities, что и ходу. */
    deployment?: import('@voicechat/shared').DeploymentManifest
    /** Настроен ли локальный/удалённый Web Reader MCP. */
    browserMcpEnabled?: boolean
  } = {}
): Promise<void> {
  registerBuiltinItems(app, db)
  registerStudioPlan(app, db)
  registerStudioItems(app, db, opts)
  registerFreshness(app, db, opts.studioRechecks)
  registerStudioLearning(app, db)
  registerStudioKnowledge(app, db)
  registerStudioVariables(app, db)
  registerStudioSkills(app, db)
  registerStudioExperience(app, db)
  registerStudioRouting(app, db)
  registerStudioCart(app, db, opts)
  const runnerFs = opts.runnerFs
  /**
   * Статус индекса БЗ для снимка контекста. Сломанный индекс не должен ронять
   * снимок: он про конфигурацию разговора, а не про здоровье поиска.
   */
  const kbStatusSafe = async (): Promise<KbStatus | null> => {
    try {
      return (await opts.kb?.()?.status()) ?? null
    } catch {
      return null
    }
  }
  const proxyError = (reply: FastifyReply, err: unknown) =>
    reply.code(502).send({ error: 'runner_unavailable', message: err instanceof Error ? err.message : String(err) })
  // Файл с диска сервера (картинки, созданные самим CLI). Своя область — профиль
  // CLI пользователя, его загрузки и заданный им рабочий каталог; всё остальное
  // неотличимо от «нет такого файла». Проверка пути — `serverFiles.ts`.
  app.get<{ Querystring: { path?: string } }>(REST.serverFile, async (req, reply) => {
    const userId = uid(req)
    if (req.query.path?.startsWith('storage:')) {
      const match = /^storage:([^/]+)\/(.+)$/.exec(req.query.path)
      if (!match || !opts.fileStorage) return reply.code(404).send({error: 'not_found'})
      try {
        const file = await opts.fileStorage.readFile(userId, decodeURIComponent(match[1]), match[2])
        return { path: req.query.path, name: match[2].split('/').pop(), mimeType: file.entry.mimeType, size: file.entry.size, dataBase64: Buffer.from(file.bytes).toString('base64') }
      } catch (error) { return storageError(reply, error) }
    }
    if (runnerFs && !opts.chatTextOnly) {
      try {
        const remote = await runnerFs.readFile(userId, req.query.path ?? '')
        if (remote) return remote
      } catch (err) {
        return proxyError(reply, err) as never
      }
    }
    // A public text-only user's saved workdir is not filesystem authority.
    // Shared uploads and runner profiles are outside this output endpoint.
    const workdir = opts.chatTextOnly ? undefined : (await db.settings.getSettings(userId)).workdir
    const roots = opts.chatTextOnly ? [] : [join(dataDir, 'uploads'), ...(workdir ? [workdir] : [])]
    const res = readCoreUserFile(req.query.path ?? '', dataDir, userId, roots)
    if (!res.ok) {
      const code = res.reason === 'too-large' ? 413 : 404
      return reply.code(code).send({ error: res.reason }) as never
    }
    return res.file
  })

  app.post<{ Body: { excluded?: unknown; includeCompleted?: boolean } }>('/api/conversations/project-counts', async (req, reply) => {
    const excluded = req.body?.excluded ?? []
    if (!Array.isArray(excluded) || !excluded.every(id => typeof id === 'string')) {
      return reply.code(400).send({ error: 'invalid excluded ids' })
    }
    const counts = await db.chat.sidebarProjectCounts(uid(req), req.user!.account!.tenantId, req.body?.includeCompleted === true, excluded)
    return { counts }
  })

  app.get<{ Querystring: { includeCompleted?: string; sidebar?: string } }>('/api/conversation-pins', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    const user = uid(req)
    const tenantId = req.user!.account!.tenantId
    const ids = await db.chat.conversationPins(user, tenantId)
    const conversations = ids.length ? await db.chat.listConversations(user, {
      tenantId, pinnedOnly: true, includeCompleted: queryFlag(req.query.includeCompleted)
    }) : []
    if (req.query.sidebar !== '1') return { ids, conversations }
    const options = { tenantId, includeCompleted: queryFlag(req.query.includeCompleted) }
    const groups = await db.chat.listConversationGroups(user, tenantId)
    const archived = await db.chat.sidebarArchive(user, tenantId)
    const archiveRows = archived.length ? await db.chat.listConversations(user, { ...options, groupId: 'archive' }) : []
    const grouped = groups.length ? await db.chat.listConversations(user, { ...options, groupedOnly: true }) : []
    return { ids, conversations, groups, archived, archiveRows, grouped }
  })

  app.patch<{ Body: { ids?: unknown; action?: unknown } }>('/api/conversation-pins', async (req, reply) => {
    const { ids, action } = req.body ?? {}
    if (!Array.isArray(ids) || !ids.length || ids.length > 5000 ||
        ids.some(id => typeof id !== 'string' || !id || id.length > 256) ||
        (action !== 'pin' && action !== 'unpin' && action !== 'import' &&
         action !== 'archive' && action !== 'restore' && action !== 'importArchive')) {
      return reply.code(400).send({ error: 'invalid conversation pins' })
    }
    if (action === 'archive' || action === 'restore' || action === 'importArchive') {
      await db.chat.changeSidebarArchive(uid(req), req.user!.account!.tenantId, ids, action)
      return { ok: true }
    }
    await db.chat.changeConversationPins(uid(req), req.user!.account!.tenantId, ids, action)
    return { ok: true }
  })

  app.get(REST.conversationGroups, async (req) => ({
    groups: await db.chat.listConversationGroups(uid(req), req.user!.account!.tenantId)
  }))

  app.post<{ Body: { name?: string } }>(REST.conversationGroups, async (req, reply) => {
    if (typeof req.body?.name !== 'string' || !req.body.name.trim()) return reply.code(400).send({ error: 'group name is required' })
    return await db.chat.createConversationGroup(uid(req), req.user!.account!.tenantId, req.body.name)
  })

  app.patch<{ Params: { id: string }; Body: { name?: string; position?: unknown; conversationIds?: unknown; move?: boolean } }>('/api/conversation-groups/:id', async (req, reply) => {
    if ((req.body?.name !== undefined && (typeof req.body.name !== 'string' || !req.body.name.trim()))
      || (req.body?.position !== undefined && (!Number.isInteger(req.body.position) || Number(req.body.position) < 0))
      || (req.body?.conversationIds !== undefined && (!Array.isArray(req.body.conversationIds) || req.body.conversationIds.some((id) => typeof id !== 'string')))) {
      return reply.code(400).send({ error: 'invalid group update' })
    }
    try {
      const group = await db.chat.updateConversationGroup(uid(req), req.user!.account!.tenantId, req.params.id, {
        ...(req.body?.name !== undefined ? { name: req.body.name } : {}),
        ...(req.body?.position !== undefined ? { position: Number(req.body.position) } : {}),
        ...(Array.isArray(req.body?.conversationIds) ? { conversationIds: req.body.conversationIds as string[], move: req.body.move === true } : {})
      })
      return group ?? reply.code(404).send({ error: 'group not found' })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return reply.code(message.includes('archived') ? 409 : message.includes('not found') ? 404 : 400).send({ error: message })
    }
  })

  app.delete<{ Params: { id: string } }>('/api/conversation-groups/:id', async (req, reply) => {
    if (!await db.chat.deleteConversationGroup(uid(req), req.user!.account!.tenantId, req.params.id)) return reply.code(404).send({ error: 'group not found' })
    return { ok: true }
  })

  app.put<{ Params: { id: string }; Body: { groupIds?: unknown; archived?: unknown } }>('/api/conversations/:id/membership', async (req, reply) => {
    if (!Array.isArray(req.body?.groupIds) || req.body.groupIds.some((id) => typeof id !== 'string') || typeof req.body?.archived !== 'boolean') {
      return reply.code(400).send({ error: 'groupIds and archived are required' })
    }
    try {
      const conversation = await db.chat.setConversationMembership(uid(req), req.user!.account!.tenantId, req.params.id, {
        groupIds: req.body.groupIds as string[], archived: req.body.archived
      })
      return conversation ?? reply.code(404).send({ error: 'conversation not found' })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return reply.code(message.includes('archived') ? 409 : message.includes('not found') ? 404 : 400).send({ error: message })
    }
  })

  // includeCompleted=1 — вместе с чатами задач, лежащих в колонке «Готово»
  // (по умолчанию их в списке нет, см. `listConversations`).
  // since — окно «свежие беседы» (сайдбар грузит текущую неделю), beforeAt+beforeId
  // с limit — курсорная догрузка секции «Более старые» порциями.
  app.get<{ Querystring: { scope?: string; projectId?: string; groupId?: string; includeCompleted?: string; since?: string; beforeAt?: string; beforeId?: string; limit?: string } }>(
    REST.conversations,
    async (req, reply) => {
      if (req.query.scope === SAVED_CONVERSATIONS.scope) return savedConversationRequest(opts.fileStorage, req, reply)
      const scope = req.query.scope === undefined ? 'chat' : parseConversationScope(req.query.scope)
      if (!scope || (scope === 'kanban' && !req.query.projectId)) return reply.code(400).send({ error: 'valid scope and kanban projectId are required' })
      const num = (value: string | undefined): number | undefined => {
        const parsed = Number(value)
        return value !== undefined && Number.isFinite(parsed) ? parsed : undefined
      }
      const beforeAt = num(req.query.beforeAt)
      const groupId = req.query.groupId ?? 'all'
      if (groupId !== 'all' && groupId !== 'archive' && !(await db.chat.listConversationGroups(uid(req), req.user!.account!.tenantId)).some((group) => group.id === groupId)) {
        return reply.code(404).send({ error: 'group not found' })
      }
      return await db.chat.listConversations(uid(req), {
        tenantId: req.user!.account!.tenantId,
        scope,
        projectId: req.query.projectId,
        groupId,
        includeCompleted: queryFlag(req.query.includeCompleted),
        ...(num(req.query.since) !== undefined ? { since: num(req.query.since)! } : {}),
        ...(beforeAt !== undefined && req.query.beforeId ? { before: { updatedAt: beforeAt, id: req.query.beforeId } } : {}),
        ...(num(req.query.limit) !== undefined ? { limit: num(req.query.limit)! } : {})
      })
    }
  )
   app.post<{ Body: DesktopMigrationBundle }>(REST.desktopMigration, async (req, reply) => {
    if (!req.body || !Array.isArray(req.body.conversations)) return reply.code(400).send({ error: 'invalid migration bundle' })
    return await db.chat.importDesktopData(uid(req), req.body)
  })

  app.post<{ Body: { title?: string; scope?: string; projectId?: string | null; assistantKind?: 'web-recorder' | 'playwright-reader' | 'console-reader' | 'make' | 'images' } }>(REST.conversations, async (req, reply) => {
    const kind = req.body?.assistantKind
    const delegated = req.headers['x-sislexa-delegation']
    if (delegated !== undefined && (typeof delegated !== 'string' || !kind || req.body?.scope !== undefined
      || opts.delegatedAssistantKind?.(delegated) !== kind)) return reply.code(403).send({ error: 'delegation_denied' })
    const scope = req.body?.scope === undefined
      ? kind === 'web-recorder' ? 'web-reader' : kind === 'playwright-reader' ? 'playwright-reader' : kind === 'console-reader' ? 'console' : kind === 'make' ? 'make' : kind === 'images' ? 'images' : 'chat'
      : parseConversationScope(req.body.scope)
    if (!scope || (scope === 'kanban' && !req.body?.projectId)) return reply.code(400).send({ error: 'valid scope and kanban projectId are required' })
    if (req.body?.projectId && !await db.projects.getProject(uid(req), req.body.projectId, req.user!.account!.tenantId, req.user!.account!.tenantKind)) {
      return reply.code(404).send({ error: 'project not found' })
    }
    try {
      const conversation = await db.chat.createConversation(uid(req), req.body?.title, kind === 'web-recorder' || kind === 'playwright-reader' || kind === 'console-reader' || kind === 'make' || kind === 'images' ? kind : null, req.body?.projectId ?? null, scope, req.user!.account!.tenantId)
      if (conversation && !kind && opts.defaultAssistantMode === 'chat') {
        return await db.chat.setConversationAssistantMode(uid(req), conversation.id, 'chat') ?? conversation
      }
      // Новый Make-чат стартует от актуального main: копию обновляет сервер один
      // раз здесь, потому что сама модель Make к репозиторию доступа не имеет.
      if (kind === 'make' && conversation?.projectId) opts.refreshProjectMain?.(uid(req), conversation.projectId)
      return conversation
    } catch (error) {
      if (error instanceof Error && error.message === 'project not found') return reply.code(404).send({ error: error.message })
      throw error
    }
  })

  app.get<{ Params: { projectId: string }; Querystring: { conversationId?: string } }>('/api/projects/:projectId/kanban-assistant', async (req, reply) => {
    const userId = uid(req)
    if (!await db.projects.getProject(userId, req.params.projectId, req.user!.account!.tenantId, req.user!.account!.tenantKind)) return reply.code(404).send({ error: 'not found' })
    const privateConversation = await db.chat.ensureKanbanAssistantConversation(userId, req.params.projectId, req.user!.account!.tenantId)
    const requested = req.query.conversationId ? await db.chat.getConversation(userId, req.query.conversationId, { scope: 'kanban', projectId: req.params.projectId, tenantId: req.user!.account!.tenantId }) : null
    const conversation = requested?.projectId === req.params.projectId && requested.scope === 'kanban'
      ? requested
      : privateConversation
    if (!conversation) return reply.code(404).send({ error: 'not found' })
    const project = await db.ci.getCiLlmConfig('project', req.params.projectId) ?? await db.ci.ciLlmDefaultsForUser(userId)
    const settings = await db.settings.getSettings(userId)
    const provider = conversation.llmProvider ?? project.provider
    const model = conversation.llmProvider
      ? (conversation.llmModel ?? (provider === 'codex' ? settings.codexModel : settings.model))
      : project.model
    return {
      conversation,
      messages: await clientMessages(db, userId, conversation.id),
      effectiveLlm: {
        llmEngineId: conversation.llmEngineId ?? project.llmEngineId ?? settings.llmEngineId,
        provider,
        model,
        inherited: conversation.llmProvider === null && conversation.llmEngineId === null
      }
    }
  })

  // Автономия канбан-ассистента живёт на разговоре: у одного пользователя может
  // быть «делай сам» в одном проекте и «спрашивай» в другом.
  app.post<{ Params: { id: string }; Body: { autonomy?: string } }>('/api/conversations/:id/assistant-autonomy', async (req, reply) => {
    const autonomy = req.body?.autonomy === 'confirm' ? 'confirm' : 'auto'
    const updated = await db.chat.setConversationAutonomy(uid(req), req.params.id, autonomy)
    return updated ?? reply.code(404).send({ error: 'not found' })
  })

  app.post<{
    Body: { idempotencyKey?: string; title?: string; projectId?: string | null; assistantKind?: 'make'; message?: Omit<AddMessageArgs, 'conversationId'> }
  }>(REST.conversationDraft, async (req, reply) => {
    const { idempotencyKey, title, projectId, assistantKind, message } = req.body ?? {}
    if (!idempotencyKey?.trim() || !title?.trim() || !message) {
      return reply.code(400).send({ error: 'idempotencyKey, title and message are required' })
    }
    if (assistantKind !== undefined && assistantKind !== 'make') {
      return reply.code(400).send({ error: 'assistantKind must be make' })
    }
    if (projectId && !await db.projects.getProject(uid(req), projectId, req.user!.account!.tenantId, req.user!.account!.tenantKind)) {
      return reply.code(404).send({ error: 'project not found' })
    }
    try {
      const userId = uid(req)
      const result = await db.chat.createConversationDraft(userId, idempotencyKey, title, projectId ?? null, message, req.user!.account!.tenantId, assistantKind ?? null)
      if (result.created && !assistantKind && opts.defaultAssistantMode === 'chat') {
        result.conversation = await db.chat.setConversationAssistantMode(userId, result.conversation.id, 'chat') ?? result.conversation
      }
      const persisted = result.messages[0]
      if (persisted) await opts.publishChatMessage?.(userId, result.conversation.id, persisted)
      if (result.created && assistantKind === 'make' && result.conversation.projectId) {
        opts.refreshProjectMain?.(uid(req), result.conversation.projectId)
      }
      return { ...result, messages: await clientMessages(db, userId, result.conversation.id, result.messages) }
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  app.get<{ Querystring: { q?: string; scope?: string; projectId?: string; groupId?: string; includeCompleted?: string } }>(REST.conversationsSearch, async (req, reply) => {
    const scope = req.query.scope === undefined ? 'chat' : parseConversationScope(req.query.scope)
    if (!scope || (scope === 'kanban' && !req.query.projectId)) return reply.code(400).send({ error: 'valid scope and kanban projectId are required' })
    const groupId = req.query.groupId ?? 'all'
    if (groupId !== 'all' && groupId !== 'archive' && !(await db.chat.listConversationGroups(uid(req), req.user!.account!.tenantId)).some((group) => group.id === groupId)) return reply.code(404).send({ error: 'group not found' })
    return await db.chat.searchConversations(uid(req), req.query.q ?? '', { scope, projectId: req.query.projectId, groupId, includeCompleted: queryFlag(req.query.includeCompleted), tenantId: req.user!.account!.tenantId })
  })

  /**
   * Полнотекстовый поиск по сообщениям (FTS5). `projectId` со значением `none`
   * (или пустым) — только беседы без проекта, параметра нет — по всем.
   * Владельца подставляет `uid(req)`: чужие сообщения не выдаются никогда.
   */
  app.get<{
    Querystring: { q?: string; projectId?: string; conversationId?: string; limit?: string; cursor?: string }
  }>(REST.messagesSearch, async (req) => {
    const { q, projectId, conversationId, limit, cursor } = req.query
    return await db.chat.searchMessages(uid(req), {
      q: q ?? '',
      projectId: projectId === undefined ? undefined : projectId === '' || projectId === 'none' ? null : projectId,
      ...(conversationId ? { conversationId } : {}),
      ...(limit ? { limit: Number(limit) } : {}),
      cursor: cursor ?? null
    })
  })

  app.get<{ Params: { id: string }; Querystring: { scope?: string; projectId?: string; limit?: string; before?: string } }>('/api/conversations/:id', async (req, reply) => {
    const scope = req.query.scope === undefined ? 'chat' : parseConversationScope(req.query.scope)
    if (!scope || (scope === 'kanban' && !req.query.projectId)) return reply.code(400).send({ error: 'valid scope and kanban projectId are required' })
    const conversation = await db.chat.getConversation(uid(req), req.params.id, { scope, projectId: req.query.projectId })
    if (!conversation) return reply.code(404).send({ error: 'not found' })
    if (req.query.limit !== undefined) {
      const { limit, before } = req.query
      if (typeof limit !== 'string' || !/^[0-9]+$/.test(limit) || Number(limit) < 1 || Number(limit) > 200 ||
          (before !== undefined && (typeof before !== 'string' || !before.length))) {
        return reply.code(400).send({ code: 'invalid_history_query', error: 'limit must be an integer in 1..200 and before a message id' })
      }
      const page = await db.chat.pageMessages(uid(req), conversation.id, Number(limit), before)
      if (!page) return reply.code(400).send({ code: INVALID_HISTORY_CURSOR, error: 'Unknown history cursor' })
      return { conversation, messages: await clientMessages(db, uid(req), conversation.id, page.messages), history: page.history }
    }
    return { conversation, messages: await clientMessages(db, uid(req), req.params.id) }
  })

  // Published clients still use this path and expect a Conversation, not { ok, summary }.
  app.post<{ Params: { id: string } }>(REST.conversationThreadResetLegacy(':id').replace('%3Aid', ':id'), async (req, reply) => {
    if (!await db.chat.getConversation(uid(req), req.params.id)) return reply.code(404).send({ error: 'not found' })
    if (!opts.resetThread) return reply.code(503).send({ code: 'thread_reset_unavailable' })
    try {
      const result = await opts.resetThread(uid(req), req.params.id, false)
      if (!result) return reply.code(404).send({ error: 'not found' })
      return await db.chat.getConversation(uid(req), req.params.id)
    } catch (error) {
      if (error instanceof ThreadResetError) return reply.code(error.statusCode).send({ code: error.code, error: error.code })
      throw error
    }
  })

  app.get<{ Params: { id: string } }>(REST.conversationThreadCost(':id').replace('%3Aid', ':id'), async (req, reply) => {
    const conversation = await db.chat.getConversation(uid(req), req.params.id)
    if (!conversation) return reply.code(404).send({ error: 'not found' })
    return conversationThreadCost(db, uid(req), conversation)
  })

  app.post<{ Params: { id: string }; Body: import('@voicechat/shared').ConversationThreadResetRequest }>(
    REST.conversationThreadReset(':id').replace('%3Aid', ':id'), async (req, reply) => {
      const body = req.body
      if (body !== undefined && (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).some(key => key !== 'summarize') || (body.summarize !== undefined && typeof body.summarize !== 'boolean'))) {
        return reply.code(400).send({ code: 'invalid_thread_reset' })
      }
      if (!await db.chat.getConversation(uid(req), req.params.id)) return reply.code(404).send({ error: 'not found' })
      if (!opts.resetThread) return reply.code(503).send({ code: 'thread_reset_unavailable' })
      try {
        const result = await opts.resetThread(uid(req), req.params.id, body?.summarize ?? true)
        return result ?? reply.code(404).send({ error: 'not found' })
      } catch (error) {
        if (error instanceof ThreadResetError) return reply.code(error.statusCode).send({ code: error.code, error: error.code })
        throw error
      }
    })

  app.get<{ Params: { id: string } }>(REST.conversationSummary(':id').replace('%3Aid', ':id'), async (req, reply) => {
    const conversation = await db.chat.getConversation(uid(req), req.params.id)
    if (!conversation) return reply.code(404).send({ error: 'not found' })
    return conversation.summary ?? null
  })

  app.post<{ Params: { id: string } }>(REST.conversationSummaryRefresh(':id').replace('%3Aid', ':id'), async (req, reply) => {
    const service = opts.conversationSummary?.()
    if (!service) return reply.code(503).send({ error: 'summary runner unavailable' })
    const conversation = await service.refresh(uid(req), req.params.id)
    if (!conversation) return reply.code(404).send({ error: 'not found' })
    return conversation.summary ?? null
  })

  app.get<{ Params: { id: string; messageId: string }; Querystring: { scope?: string; projectId?: string } }>(
    REST.messageServiceData(':id', ':messageId').replace('%3Aid', ':id').replace('%3AmessageId', ':messageId'), async (req, reply) => {
      const scope = req.query.scope === undefined ? 'chat' : parseConversationScope(req.query.scope)
      if (!scope || (scope === 'kanban' && !req.query.projectId)) return reply.code(400).send({ error: 'valid scope and kanban projectId are required' })
      const userId = uid(req)
      const conversation = await db.chat.getConversation(userId, req.params.id, { scope, projectId: req.query.projectId })
      if (!conversation) return reply.code(404).send({ error: 'not found' })
      if (!await loadsServiceData(db, userId, conversation.id)) return reply.code(409).send({ error: 'service_data_disabled' })
      const data = await db.chat.messageServiceData(userId, conversation.id, req.params.messageId)
      return data ?? reply.code(404).send({ error: 'not found' })
    }
  )

  /**
   * Владелец разговора для чтения снимка. Свой чат — сам пользователь. Чужой
   * открывается **только администратору**: «почему этот чат отвечает иначе» —
   * его рабочий вопрос, а данные читаются scope владельца, иначе снимок пуст.
   * Остальным чужой разговор по-прежнему неотличим от несуществующего.
   */
  const contextOwnerFor = async (req: Parameters<typeof uid>[0], conversationId: string): Promise<string | null> => {
    const viewer = uid(req)
    if (await db.chat.getConversation(viewer, conversationId)) return viewer
    if (((await db.identity.getUser(viewer))?.role ?? 'developer') !== 'admin') return null
    return await db.chat.conversationOwner(conversationId)
  }

  app.get<{ Params: { id: string; turnId: string; stageId: string }; Querystring: { attempt?: string } }>(
    '/api/conversations/:id/turns/:turnId/stages/:stageId/snapshot', async (req, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      const { id, turnId, stageId } = req.params
      const attempt = req.query.attempt === undefined ? undefined : Number(req.query.attempt)
      if (attempt !== undefined && (!Number.isSafeInteger(attempt) || attempt < 1)) {
        return reply.code(400).send({ error: 'Invalid attempt' })
      }
      const snapshot = await db.chat.stageSnapshot(uid(req), id, turnId, stageId, attempt)
      if (!snapshot) return reply.code(404).send({ error: 'Not found' })
      // Enrich only the owner's inspector response. Keep the supplement out of replay input.
      if (snapshot.kind === 'model' && userMemoryEnabled() && !snapshot.prompt.truncated) {
        const facts = await db.memory.forTurn(uid(req), id, turnId)
        if (facts.length) {
          const supplement = memorySupplement(facts)
          const safe = redact(supplement)
          const prompt = snapshot.prompt.value + safe
          if (Buffer.byteLength(prompt) <= stageSnapshotLimits().fieldBytes) snapshot.prompt.value = prompt
          else snapshot.truncated = snapshot.prompt.truncated = true
          if (safe !== supplement) snapshot.redacted = snapshot.prompt.redacted = true
        }
      }
      return { snapshot } satisfies import('@voicechat/shared').TurnStageSnapshotResponse
    })

  registerTurnDiagnosis(app, db)

  app.post<{ Params: { id: string; turnId: string } }>('/api/conversations/:id/turns/:turnId/dispatch/recheck', async (req, reply) => {
    const { id, turnId } = req.params
    const turn = await db.chat.turnStages(uid(req), id, turnId)
    if (!turn?.stages.length) return reply.code(404).send({ error: 'Not found' })
    const options = req.body === undefined ? {} : req.body
    if (!validDispatchRequest(options)) return reply.code(422).send({ error: 'invalid_dispatch_options' })
    const original = turn.stages.find(stage => stage.kind === 'dispatcher' && stage.decision)?.decision
    if (!original || original.method === 'skipped') return reply.code(409).send({ error: 'dispatch_unavailable' })
    return { original, recalculated: recheckDispatch(original, options) } satisfies import('@voicechat/shared').DispatchRecheckResponse
  })

  for (const route of ['snapshot', 'snapshot/diff', 'request-diff']) {
    app.get<{ Params: { id: string; turnId: string }; Querystring: { attempt?: string } }>(
      '/api/conversations/:id/turns/:turnId/' + route, async (req, reply) => {
        const { id, turnId } = req.params
        const owner = uid(req)
        if (!await db.chat.ownsConversation(owner, id)) return reply.code(404).send({ error: 'Not found' })
        const raw = req.query.attempt
        if (raw !== undefined && (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))))
          return reply.code(400).send({ error: 'Invalid attempt' })
        const saved = await db.chat.turnSnapshot(owner, id, turnId, raw === undefined ? undefined : Number(raw))
        if (!saved) return reply.code(404).send({ error: 'snapshot_not_recorded' })
        reply.header('Cache-Control', 'private, no-store')
        if (route === 'snapshot') return saved
        const conv = await db.chat.getConversation(owner, id)
        if (!conv) return reply.code(404).send({ error: 'Not found' })
        const builtins = await loadBuiltins(db)
        const sharedMode = await activeSharedMode(db, owner, conv)
        const mode = turnMode(conv, sharedMode, builtins)
        const settings = await db.settings.getSettings(owner)
        const instructions = withVideoMode(withComputerMode(withChatModes(instructionsForMakeTesting(settings.chatInstructions, conv, mode,
          await operatorUnavailableReason(db, owner, conv), null, builtins.text), conv, !!opts.webEnabled, new Set(conv.disabledContext ?? []), builtins.text), conv, builtins.text), conv, builtins.text)
        const current = await contextSnapshot(db, owner, id, { webEnabled: opts.webEnabled,
          chatTextOnly: opts.chatTextOnly, chatModels: opts.chatModels, isOnline: opts.isAgentOnline,
          makeContext: conv.assistantKind === 'make' ? await opts.makeContext?.(id).catch(() => '') : null })
        if (!current) return reply.code(404).send({ error: 'Not found' })
        const items = snapshotItems(instructions, mode?.capabilities)
        for (const item of saved.before.items ?? []) {
          if (item.source === 'builtin' && builtins.has(item.id)) items.set(item.id, builtins.item(item.id))
        }
        for (const block of current.promptPreview.blocks) {
          for (const key of block.itemIds) if (!items.has(key) && block.revision)
            items.set(key, { id: key, source: 'block', revision: block.revision, hash: digest(block.text), text: block.text })
        }
        const skills = current.groups.find(group => group.id === 'skills')
        for (const skill of skills?.items ?? []) {
          const key = skill.id
          const text = JSON.stringify([skill.title, skill.details?.['Команда навыка'] ?? '',
            skill.description === 'Инструкция навыка' ? '' : skill.description])
          items.set(key, { id: key, source: 'skill', text, revision: digest(text), hash: digest(text) })
        }
        const live = await activeSchemas(owner, id).catch(() => undefined)
        const latest = live ?? await db.chat.latestSnapshotSchemas(owner, id)
        if (route === 'request-diff') return requestDiff(saved, current, {
          accessRevoked: !!(conv.sharedModeId && !sharedMode && await db.settings.getSharedMode(conv.sharedModeId)),
          items, mode, instructions, required: settings.requiredContextItems ?? [], disabled: conv.disabledContext ?? [],
          tools: latest, toolsBasis: live ? 'live' : latest ? 'last_observed' : 'unavailable'
        })
        const files = new Map<string, import('@voicechat/shared').SnapshotFile | null>()
        for (const file of saved.before.files) {
          if (!opts.snapshotFile) continue
          try { files.set(file.id, await opts.snapshotFile(owner, id, file.id)) }
          catch { /* Leave unavailable files distinct from deletions. */ }
        }
        const result = diffAttempt(saved.attempt, saved.before, { items, files,
          provider: current.summary.provider, model: current.summary.model,
          tools: saved.before.parameters.catalogComplete === false ? undefined : latest,
          orderRevision: mode?.orderRevision ?? 'legacy', blockOrder: mode?.blockOrder })
        const disabled = new Set(conv.disabledContext ?? [])
        if (saved.before.attachedItemIds.some(key => toolNameForContextId(key) && disabled.has(key))) result.toolsChanged = true
        return { ...result, toolsBasis: live ? 'live' : latest ? 'last_observed' : 'unavailable' }
      })
  }

  app.get<{ Params: { id: string; turnId: string } }>('/api/conversations/:id/turns/:turnId/context-quality', async (req, reply) => {
    const { id, turnId } = req.params
    const result = await readContextQuality(db.chat, uid(req), id, turnId)
    return result ?? reply.code(404).send({ error: 'Not found' })
  })

  app.get<{ Params: { id: string; turnId: string } }>('/api/conversations/:id/turns/:turnId/stages', async (req, reply) => {
    const { id, turnId } = req.params
    const result = await db.chat.turnStages(uid(req), id, turnId === 'latest' ? undefined : turnId)
    if (!result || (turnId !== 'latest' && !result.stages.length && !result.attempts?.length)) return reply.code(404).send({ error: 'Not found' })
    const models = result.stages.filter(s => s.kind === 'model' && s.status !== 'skipped')
    if (result.turnId && models.length) {
      const replays = await db.chat.turnReplayMetrics(uid(req), id, result.turnId)
      result.metrics = modelAttemptMetrics(models, replays)
    }
    return result
  })

  registerStudioModePreview(app, db, opts.chatModels, async (user, conversation, mode, editorModel, editorText) => {
    const access = await db.identity.getAccountAccess(user, conversation?.tenantId)
    const assistantMode = mode.assistantMode
    const assistantKind = conversation ? conversation.assistantKind ?? null :
      assistantMode === 'make' ? 'make' : assistantMode === 'console' ? 'console-reader' : null
    return contextSnapshot(db, user, conversation?.id ?? STUDIO_PREVIEW_ID, {
      accountPreview: !conversation, editorMode: mode, editorModel, editorText,
      preview: { assistantMode, assistantKind, disabledContext: mode.disabled },
      webEnabled: opts.webEnabled, chatTextOnly: opts.chatTextOnly, chatModels: opts.chatModels,
      isOnline: opts.isAgentOnline, kbStatus: await kbStatusSafe(), browserMcpEnabled: opts.browserMcpEnabled ?? false,
      capabilities: access && opts.deployment ? effectiveCapabilities(access.capabilities, opts.deployment) : access?.capabilities ?? [],
      makeContext: conversation && assistantKind === 'make' && opts.makeContext ? await opts.makeContext(conversation.id).catch(() => '') : null
    })
  })

  app.get<{ Params: { id: string }; Querystring: { assistantMode?: string; disabledContext?: string } }>('/api/conversations/:id/context-snapshot', async (req, reply) => {
    // Список MCP-серверов спрашиваем у самого движка: он показывает, что видит
    // CLI, а не что подключает приложение. Ошибка или отсутствие движка не
    // должны ломать снимок — тогда список просто пуст.
    const cliMcp = await runnerFs?.listMcpServers(uid(req)).catch(() => []) ?? []
    const accountPreview = req.params.id === STUDIO_PREVIEW_ID
    const owner = accountPreview ? uid(req) : await contextOwnerFor(req, req.params.id)
    // Контекст Make-проекта (токены темы и открытые комментарии) уходит в ход
    // отдельным блоком. Читается с диска, поэтому здесь, а не внутри снимка:
    // сам снимок синхронный. Ошибка чтения не должна ломать экран — тогда
    // блока просто не будет, как и в ходе (там та же `.catch`).
    const makeConv = owner && !accountPreview ? await db.chat.getConversation(owner, req.params.id) : null
    const accountAccess = owner ? await db.identity.getAccountAccess(owner, makeConv?.tenantId) : null
    if (accountAccess && opts.deployment) {
      accountAccess.capabilities = effectiveCapabilities(accountAccess.capabilities, opts.deployment)
    }
    if (req.query.assistantMode === 'operator' && !await operatorModeAllowed(db, null, await sharedModeViewer(db, uid(req))) &&
        !(makeConv?.assistantMode === 'operator' && owner && await conversationOperatorAllowed(db, owner, makeConv)))
      return reply.code(403).send({ error: 'Operator mode is available to admins' })
    const previewMode: ConversationAssistantMode | null = req.query.assistantMode === 'workspace' || req.query.assistantMode === 'chat' || req.query.assistantMode === 'make' || req.query.assistantMode === 'console' || req.query.assistantMode === 'operator'
      ? req.query.assistantMode as ConversationAssistantMode
      : null
    const preview = previewMode
      ? {
          assistantMode: previewMode,
          assistantKind: previewMode === 'make' ? 'make' as const : previewMode === 'console' ? 'console-reader' as const : null,
          disabledContext: req.query.disabledContext ? req.query.disabledContext.split(',').filter(Boolean) : []
        }
      : undefined
    const makeContextText = !accountPreview && (preview?.assistantKind === 'make' || makeConv?.assistantKind === 'make') && opts.makeContext
      ? await opts.makeContext(req.params.id).catch(() => '')
      : null
    const snapshot = await (owner ? contextSnapshot(db, owner, req.params.id, {
      accountPreview,
      webEnabled: opts.webEnabled, chatTextOnly: opts.chatTextOnly,
      chatModels: opts.chatModels,
      isOnline: opts.isAgentOnline,
      kbStatus: await kbStatusSafe(),
      cliMcpServers: cliMcp,
      viewer: uid(req),
      makeContext: makeContextText,
      capabilities: accountAccess?.capabilities ?? [],
      browserMcpEnabled: opts.browserMcpEnabled ?? false,
      ...(preview ? { preview } : {})
    }) : null)
    if (!snapshot) return reply.code(404).send({ error: 'not found' })
    return snapshot
  })
  // Включить/выключить пункт контекста: выключенный не попадает ассистенту в
  // следующих ходах (turns.ts). Правила безопасности сервер выключить не даёт.
  app.post<{ Params: { id: string; itemId: string }; Body: { enabled?: boolean } }>('/api/conversations/:id/context/:itemId', async (req, reply) => {
    if (!isContextToggleable(req.params.itemId)) return reply.code(400).send({ error: 'Этот пункт нельзя выключить' })
    // Владелец — чей scope правим; actor — кто правит. Для админа это разные
    // люди, и журнал должен показать именно того, кто нажал.
    const owner = await contextOwnerFor(req, req.params.id)
    if (!owner) return reply.code(404).send({ error: 'not found' })
    const conversation = await db.chat.getConversation(owner, req.params.id)
    if (!conversation) return reply.code(404).send({ error: 'not found' })
    if (conversation.disabledContext?.includes(REQUIRED_ONLY_CONTEXT_ID) && req.params.itemId !== REQUIRED_ONLY_CONTEXT_ID && req.params.itemId !== 'mcp-web') {
      // Turning off what Required already keeps off changes nothing: a client that applies a mode
      // item by item, or repeats its last request, gets the snapshot instead of an error toast.
      const settings = await db.settings.getSettings(owner)
      if (req.body?.enabled === false && !(settings.requiredContextItems ?? []).includes(req.params.itemId)) {
        const snapshot = await contextSnapshot(db, owner, req.params.id, { webEnabled: opts.webEnabled, chatTextOnly: opts.chatTextOnly, chatModels: opts.chatModels, isOnline: opts.isAgentOnline, kbStatus: await kbStatusSafe(), viewer: uid(req) })
        return snapshot ?? reply.code(404).send({ error: 'not found' })
      }
      return reply.code(400).send({ error: 'Источники базового мода Required меняются в редакторе мода' })
    }
    const settings = await db.settings.getSettings(owner)
    if (req.body?.enabled === false && (settings.requiredContextItems ?? []).includes(req.params.itemId)) {
      return reply.code(400).send({ error: 'Источник унаследован из Required и не может быть выключен' })
    }
    const updated = await db.chat.setConversationContextEnabled(owner, req.params.id, req.params.itemId, req.body?.enabled !== false, uid(req))
    if (!updated) return reply.code(404).send({ error: 'not found' })
    const snapshot = await contextSnapshot(db, owner, req.params.id, { webEnabled: opts.webEnabled, chatTextOnly: opts.chatTextOnly, chatModels: opts.chatModels, isOnline: opts.isAgentOnline, kbStatus: await kbStatusSafe(), viewer: uid(req) })
    return snapshot ?? reply.code(404).send({ error: 'not found' })
  })

  /**
   * Applies an assistant mode or a context preset in one request: the assistant mode and the whole
   * disabled list are written together, so the last request wins and a quick second switch cannot
   * interleave with the first. `requiredOnly` builds the Required list on the server (the marker
   * plus every configurable item outside the base mode), `disabled` is a preset's own list.
   */
  app.post<{ Params: { id: string }; Body: { presetId?: string; presetVersion?: number; sharedModeId?: string; sharedModeVersion?: number; assistantMode?: string; requiredOnly?: boolean; web?: boolean; image?: boolean; video?: boolean; computer?: boolean; disabled?: string[] } }>('/api/conversations/:id/context-configuration', async (req, reply) => {
    const owner = await contextOwnerFor(req, req.params.id)
    if (!owner) return reply.code(404).send({ error: 'not found' })
    const conversation = await db.chat.getConversation(owner, req.params.id)
    if (!conversation) return reply.code(404).send({ error: 'not found' })
    const requiredOnly = req.body?.requiredOnly === true
    const settings = await db.settings.getSettings(owner)
    const required = new Set(settings.requiredContextItems ?? [])
    const preset = settings.contextPresets.find(item=>item.id===req.body?.presetId)
    let selected: {provider:'claude'|'codex'; model:string} | undefined
    let resolved: string[] | undefined
    let effectiveModel:string|undefined
    if (req.body?.presetId !== undefined) {
      if (!preset || requiredOnly || (preset.version ?? 1) !== req.body.presetVersion)
        return reply.code(409).send({error:'Мод изменён. Откройте актуальную версию.'})
      try {
        const graph=resolveModeGraph(settings.contextPresets,[...required])
        resolved = [...graph.get(preset.id)!.keys()]
        effectiveModel=graph.models.get(preset.id)
      } catch {
        return reply.code(422).send({error:'Проверьте зависимости мода'})
      }
    }
    let sharedMode: SharedMode | null = null
    if (req.body?.sharedModeId !== undefined && req.body?.presetId === undefined && !requiredOnly) {
      sharedMode = typeof req.body.sharedModeId === 'string' ? await db.settings.getSharedMode(req.body.sharedModeId) : null
      if (!sharedMode || !sharedModeAvailable(sharedMode, await sharedModeViewer(db, owner))) return reply.code(404).send({ error: 'Мод недоступен' })
      if (sharedMode.version !== req.body.sharedModeVersion) return reply.code(409).send({error:'Мод изменён. Откройте актуальную версию.'})
      resolved = sharedMode.disabled.filter(isContextToggleable)
      effectiveModel = sharedMode.model || undefined
    }
    {
      if (effectiveModel) {
        const [provider,...parts] = effectiveModel.split(':')
        const model = parts.join(':')
        const access = deploymentModelAccess(await db.identity.getUserLlmAccess(owner),opts.chatModels)
        if ((provider !== 'claude' && provider !== 'codex') || !model || !isProviderAllowed(access,provider) ||
            !(provider === 'claude' ? CLAUDE_MODELS : CODEX_MODELS).some(m=>m.id===model) ||
            deploymentModel(access,provider,model,opts.chatModels)!==model)
          return reply.code(422).send({error:'Модель мода недоступна для этого аккаунта'})
        selected = {provider,model}
      }
    }
    const mode = requiredOnly ? 'chat' : preset ? preset.assistantMode ?? 'workspace' : sharedMode ? sharedMode.assistantMode : req.body?.assistantMode
    if (mode !== 'chat' && mode !== 'workspace' && mode !== 'make' && mode !== 'console' && mode !== 'operator') return reply.code(400).send({ error: 'Неизвестный режим ассистента' })
    if (mode === 'operator' && !await operatorModeAllowed(db, sharedMode, await sharedModeViewer(db, owner))) return reply.code(403).send({ error: 'Режим оператора выдаёт администратор' })
    if (mode === 'make' && conversation.assistantKind !== 'make') return reply.code(400).send({ error: 'Make mode belongs to a Make conversation' })
    if (mode === 'console' && conversation.assistantKind !== 'console-reader') return reply.code(400).send({ error: 'Console mode belongs to a Console Assistant conversation' })
    const requested = resolved ?? (Array.isArray(req.body?.disabled) ? req.body.disabled.filter((item): item is string => typeof item === 'string') : [])
    if (requested.some((item) => !isContextToggleable(item))) return reply.code(400).send({ error: 'Этот пункт нельзя выключить' })
    const snapshotOptions = { webEnabled: opts.webEnabled, chatTextOnly: opts.chatTextOnly, chatModels: opts.chatModels, isOnline: opts.isAgentOnline, kbStatus: await kbStatusSafe(), viewer: uid(req) }
    // The operator works on the production machine until the user picks another one.
    const prodAgentId = process.env.VC_OPERATOR_PROD_AGENT_ID?.trim()
    const execTarget = mode === 'operator' && !conversation.execTarget && prodAgentId && await db.machines.canUseAgent(owner, prodAgentId, conversation.projectId ?? null)
      ? prodAgentId : conversation.execTarget
    const reasoningEffort = sharedMode?.options.reasoningEffort
    if (selected || reasoningEffort !== undefined || execTarget !== conversation.execTarget) {
      await db.chat.setConversationExecTarget(
        owner, req.params.id, execTarget, undefined, undefined, selected?.provider, selected?.model,
        undefined, undefined, reasoningEffort
      )
    }
    await db.chat.setConversationAssistantMode(owner, req.params.id, mode, sharedMode?.id ?? null)
    let disabled = requested.filter((item) => item !== REQUIRED_ONLY_CONTEXT_ID && item !== WEB_MODE_CONTEXT_ID && item !== IMAGE_MODE_CONTEXT_ID && item !== VIDEO_MODE_CONTEXT_ID && item !== COMPUTER_MODE_CONTEXT_ID && !required.has(item))
    if (requiredOnly) {
      // The list of the target mode with nothing disabled: the same items a client used to turn off one by one.
      const clean = await contextSnapshot(db, owner, req.params.id, {
        ...snapshotOptions, preview: { assistantMode: 'chat', assistantKind: conversation.assistantKind ?? null, disabledContext: [] }
      })
      disabled = [
        REQUIRED_ONLY_CONTEXT_ID,
        ...(req.body?.image === true ? [IMAGE_MODE_CONTEXT_ID] : []),
        ...(req.body?.web === true ? [WEB_MODE_CONTEXT_ID] : []),
        ...(req.body?.video === true ? [VIDEO_MODE_CONTEXT_ID] : []),
        ...(req.body?.computer === true ? [COMPUTER_MODE_CONTEXT_ID] : []),
        ...(clean?.groups.flatMap((group) => group.items) ?? []).filter((item) => item.id !== 'mcp-web' &&
          !(req.body?.web === true && item.id === WEB_INSTRUCTION_CONTEXT_ID) &&
          !(req.body?.computer === true && item.id === COMPUTER_INSTRUCTION_CONTEXT_ID) &&
          !(req.body?.video === true && item.id === VIDEO_INSTRUCTION_CONTEXT_ID) &&
          !(req.body?.image === true && item.id === IMAGE_INSTRUCTION_CONTEXT_ID) && (item.configurable ?? item.toggleable) && !required.has(item.id)).map((item) => item.id)
      ]
    }
    const updated = await db.chat.replaceConversationDisabledContext(owner, req.params.id, disabled, uid(req))
    if (!updated) return reply.code(404).send({ error: 'not found' })
    const snapshot = await contextSnapshot(db, owner, req.params.id, snapshotOptions)
    return snapshot ?? reply.code(404).send({ error: 'not found' })
  })

  /**
   * Чем контекст этого разговора отличается от другого. Только чтение: вопрос
   * «почему там работает, а здесь нет» задают до того, как что-то перезаписать
   * копированием. Оба снимка строятся тем же `contextSnapshot`, поэтому
   * сравниваются ровно те значения, которые видит человек.
   */
  app.get<{ Params: { id: string; otherId: string } }>('/api/conversations/:id/context-diff/:otherId', async (req, reply) => {
    const userId = uid(req)
    const here = await contextSnapshot(db, userId, req.params.id, { webEnabled: opts.webEnabled, chatTextOnly: opts.chatTextOnly, chatModels: opts.chatModels, isOnline: opts.isAgentOnline, kbStatus: await kbStatusSafe() })
    const there = await contextSnapshot(db, userId, req.params.otherId, { webEnabled: opts.webEnabled, chatTextOnly: opts.chatTextOnly, chatModels: opts.chatModels, isOnline: opts.isAgentOnline, kbStatus: await kbStatusSafe() })
    const otherConversation = await db.chat.getConversation(userId, req.params.otherId)
    if (!here || !there || !otherConversation) return reply.code(404).send({ error: 'not found' })
    const itemsOf = (snapshot: ConversationContextSnapshot): Map<string, ContextSnapshotItem> =>
      new Map(snapshot.groups.flatMap((group) => group.items).map((item) => [item.id, item]))
    const hereItems = itemsOf(here)
    const thereItems = itemsOf(there)
    const disabledOnly = (from: Map<string, ContextSnapshotItem>, other: Map<string, ContextSnapshotItem>) =>
      [...from.values()]
        .filter((item) => item.toggleable && !item.enabled && other.get(item.id)?.enabled !== false)
        .map((item) => ({ itemId: item.id, title: item.title }))
    const settings: ContextDiff['settings'] = []
    const compare = (label: string, hereValue: string, thereValue: string): void => {
      if (hereValue !== thereValue) settings.push({ label, here: hereValue, there: thereValue })
    }
    compare('Движок', here.summary.provider, there.summary.provider)
    compare('Модель', here.summary.model || 'из конфигурации CLI', there.summary.model || 'из конфигурации CLI')
    compare('Режим доступа', here.summary.permissionMode.displayName, there.summary.permissionMode.displayName)
    compare('База знаний', here.summary.kbMode.displayName, there.summary.kbMode.displayName)
    return {
      otherId: otherConversation.id,
      otherTitle: otherConversation.title,
      onlyThere: disabledOnly(thereItems, hereItems),
      onlyHere: disabledOnly(hereItems, thereItems),
      settings
    } satisfies ContextDiff
  })

  /**
   * Скопировать выключения контекста из другого разговора. Оба разговора
   * читаются через scope пользователя, поэтому чужой источник просто не
   * найдётся. Копируются только выключаемые пункты: безопасность и информация
   * тумблера не имеют, и «скопировать» их нечего.
   */
  app.post<{ Params: { id: string }; Body: { fromConversationId?: string } }>('/api/conversations/:id/context-copy', async (req, reply) => {
    const userId = uid(req)
    const target = await db.chat.getConversation(userId, req.params.id)
    const source = req.body?.fromConversationId ? await db.chat.getConversation(userId, req.body.fromConversationId) : null
    if (!target || !source) return reply.code(404).send({ error: 'not found' })
    if (source.id === target.id) return reply.code(400).send({ error: 'Разговор-источник совпадает с текущим' })
    const wanted = new Set((source.disabledContext ?? []).filter(isContextToggleable))
    // Removing the Required marker clears every other disabled item of the target, so it is
    // applied first and the remaining items are compared with the list left after it.
    const leftRequired = !wanted.has(REQUIRED_ONLY_CONTEXT_ID) && target.disabledContext?.includes(REQUIRED_ONLY_CONTEXT_ID)
      ? await db.chat.setConversationContextEnabled(userId, target.id, REQUIRED_ONLY_CONTEXT_ID, true, userId)
      : null
    const current = new Set(((leftRequired ?? target).disabledContext ?? []).filter(isContextToggleable))
    for (const itemId of new Set([...wanted, ...current])) {
      const shouldBeEnabled = !wanted.has(itemId)
      const enabledNow = !current.has(itemId)
      if (enabledNow === shouldBeEnabled) continue // уже как надо
      await db.chat.setConversationContextEnabled(userId, target.id, itemId, shouldBeEnabled, userId)
    }
    const snapshot = await contextSnapshot(db, userId, target.id, { webEnabled: opts.webEnabled, chatTextOnly: opts.chatTextOnly, chatModels: opts.chatModels, isOnline: opts.isAgentOnline, kbStatus: await kbStatusSafe() })
    return snapshot ?? reply.code(404).send({ error: 'not found' })
  })

  /**
   * Что подберёт база знаний для этого черновика. Снимок описывает сохранённое
   * состояние и на вопрос «а что придёт из БЗ» ответить не может: подбор зависит
   * от текста, который ещё не отправлен. Считает тот же `buildKbAutoContext`,
   * что и ход модели, и с тем же правом просмотра (`kbViewOf`), поэтому чужие
   * разделы в предпросмотр не попадают.
   */
  app.post<{ Params: { id: string }; Body: { draft?: string } }>('/api/conversations/:id/context-kb-preview', async (req, reply) => {
    const userId = uid(req)
    const conversation = await db.chat.getConversation(userId, req.params.id)
    if (!conversation) return reply.code(404).send({ error: 'not found' })
    const disabled = new Set(conversation.disabledContext ?? [])
    const mode = disabled.has('knowledge-mode') ? 'off' : (conversation.kbContextMode ?? 'auto')
    const draft = (req.body?.draft ?? '').trim()
    const empty = (emptyReason: string): ContextKbPreview =>
      ({ mode, text: '', chars: 0, approxTokens: 0, confidence: null, sections: [], emptyReason })
    if (mode !== 'auto') return empty('mode')
    if (!draft) return empty('empty-query')
    if (!kbAutoContextEnabled()) return empty('auto-disabled')
    const kb = opts.kb?.()
    if (!kb) return empty('kb-unavailable')
    const auto = await buildKbAutoContext(kb, draft, {
      ...(await kbViewOf(db, userId)),
      ...(conversation.projectId ? { projectId: conversation.projectId } : {})
    })
    return {
      mode,
      text: auto.text,
      chars: auto.text.length,
      approxTokens: approxTokens(auto.text.length),
      confidence: auto.bundle.confidence,
      // `sections` (а не `contextSections`) — там точная длина блока каждого
      // раздела: человек видит, сколько места займёт именно этот документ.
      sections: auto.sections.map((section) => ({
        documentId: section.documentId,
        title: section.title ?? section.documentId,
        ...(section.anchor ? { anchor: section.anchor } : {}),
        chars: section.chars
      })),
      emptyReason: auto.text ? null : (auto.emptyReason ?? 'no-match')
    } satisfies ContextKbPreview
  })

  /**
   * Цепочка AGENTS.md рабочей директории — по явной просьбе человека, а не в
   * снимке: файл лежит на чужой машине, и молча читать его сервер не должен.
   * Порядок — от общей к конкретной, как её применяет CLI; каталоги выше
   * рабочей директории проверяются вверх до корня.
   */
  app.get<{ Params: { id: string } }>('/api/conversations/:id/agents-chain', async (req, reply) => {
    const userId = uid(req)
    const conversation = await db.chat.getConversation(userId, req.params.id)
    if (!conversation) return reply.code(404).send({ error: 'not found' })
    const resolution = await db.chat.resolveConversationMachine(userId, req.params.id, { ...(opts.isAgentOnline ? { isOnline: opts.isAgentOnline } : {}) })
    const project = conversation.projectId ? await db.projects.getProject(userId, conversation.projectId) : null
    const projectMachine = project?.machines.find((entry) => entry.agentId === resolution?.agentId)
    const workdir = conversation.workdir ?? projectMachine?.path ?? (await db.settings.getSettings(userId)).workdir ?? null
    const agent = resolution?.agentId ? (await db.machines.listUsableAgents(userId, conversation.projectId)).find((a) => a.id === resolution.agentId) : undefined
    const machineName = agent?.name ?? null
    if (!workdir) return { machineName, workdir: null, files: [], unavailable: 'Рабочая директория не задана: цепочку читать негде.' } satisfies AgentsChainResult
    if (!resolution?.agentId || resolution.error || !opts.fsRead) {
      return { machineName, workdir, files: [], unavailable: 'Машина недоступна: прочитать файлы её директории нельзя.' } satisfies AgentsChainResult
    }
    const files: AgentsChainFile[] = []
    if (conversation.cliFolder && (!conversation.workdir || !isCliWorkdir(conversation.workdir) || conversation.execTarget !== resolution.agentId)) {
      return { machineName, workdir, files, unavailable: 'CLI folder machine unavailable' }
    }
    for (const dir of conversation.cliFolder ? [workdir] : agentsChainDirs(workdir)) {
      const path = `${dir.replace(/\/+$/, '')}/AGENTS.md`
      try {
        const result = await opts.fsRead(resolution.agentId, path, conversation.cliFolder ? workdir : undefined)
        const dataBase64 = (result as { dataBase64?: string }).dataBase64
        if (!dataBase64) continue // файла нет — обычный случай, в цепочку не попадает
        const text = Buffer.from(dataBase64, 'base64').toString('utf8')
        files.push({ path, text, chars: text.length })
      } catch (error) {
        // «Файла нет» — обычное дело для предков рабочей директории, и строкой
        // об ошибке это показывать нельзя: цепочка утонет в шуме. Всё остальное
        // (отказ политики, таймаут) человек увидеть должен.
        const message = error instanceof Error ? error.message : String(error)
        if (/ENOENT|not found|No such file/i.test(message)) continue
        files.push({ path, text: null, chars: 0, error: message })
      }
    }
    return { machineName, workdir, files } satisfies AgentsChainResult
  })

  app.patch<{
    Params: { id: string }
    Querystring: { scope?: string }
    Body: {
      title?: string
      execTarget?: string | null
      workdir?: string | null
      cliFolder?: boolean
      skillNames?: string[]
      llmEngineId?: string | null
      llmProvider?: string | null
      llmModel?: string | null
      reasoningEffort?: string
      deepThinking?: boolean
      permissionMode?: string | null
      kbContextMode?: string
      processing?: unknown
      assistantMode?: string
    }
  }>(
    '/api/conversations/:id',
    async (req, reply) => {
      if (req.query.scope === SAVED_CONVERSATIONS.scope) return savedConversationRequest(opts.fileStorage, req, reply)
      const userId = uid(req)
      const current = await db.chat.getConversation(userId, req.params.id)
      if (!current) return reply.code(404).send({ error: 'not found' })
      const processing = req.body.processing
      if (processing !== undefined && processing !== 'normal' && processing !== 'roles' && processing !== 'dispatcher') {
        return reply.code(400).send({ error: 'invalid_processing' })
      }
      if (processing !== undefined && processing !== 'normal' && !opts.rolesMode) {
        return reply.code(403).send({ error: 'roles_mode_disabled' })
      }
      const { cliFolder } = req.body
      if (cliFolder !== undefined && typeof cliFolder !== 'boolean') {
        return reply.code(400).send({ error: 'invalid_cli_folder' })
      }
      const scoped = cliFolder ?? current.cliFolder
      const target = req.body.execTarget === undefined ? current.execTarget : req.body.execTarget
      const workdir = req.body.workdir === undefined ? current.workdir : req.body.workdir
      if (scoped && (typeof target !== 'string' || !target || target === 'none' ||
          typeof workdir !== 'string' || !isCliWorkdir(workdir))) {
        return reply.code(400).send({ error: 'CLI folder requires a machine and an absolute workdir' })
      }
      if (
        (scoped || req.body.execTarget !== undefined) &&
        target !== null &&
        target !== 'none' &&
        !await db.machines.canUseAgent(userId, target, current.projectId)
      ) {
        return reply.code(403).send({ error: 'machine is not available for this conversation' })
      }
      if (typeof req.body.title === 'string') {
        await db.chat.renameConversation(userId, req.params.id, req.body.title)
        if (opts.fileStorage) await renameChatSpaces(opts.fileStorage, userId, req.params.id, req.body.title)
          .catch(error => req.log.warn({ err: error, conversationId: req.params.id }, 'chat storage space was not renamed'))
      }
      if (req.body.kbContextMode === 'auto' || req.body.kbContextMode === 'manual' || req.body.kbContextMode === 'off') await db.chat.setConversationKbContextMode(uid(req), req.params.id, req.body.kbContextMode)
      if (req.body.assistantMode === 'make' && current.assistantKind !== 'make') {
        return reply.code(400).send({ error: 'Make mode belongs to a Make conversation' })
      }
      if (req.body.assistantMode === 'console' && current.assistantKind !== 'console-reader') {
        return reply.code(400).send({ error: 'Console mode belongs to a Console Assistant conversation' })
      }
      // Re-sending the current mode keeps the applied shared mode; another mode drops it.
      const keepShared = req.body.assistantMode === current.assistantMode && !!current.sharedModeId
      if (req.body.assistantMode === 'operator' && !(keepShared ? await conversationOperatorAllowed(db, uid(req), current) : await operatorModeAllowed(db, null, await sharedModeViewer(db, uid(req))))) {
        return reply.code(403).send({ error: 'Operator mode is available to admins' })
      }
      if (req.body.assistantMode === 'chat' || req.body.assistantMode === 'workspace' || req.body.assistantMode === 'make' || req.body.assistantMode === 'console' || req.body.assistantMode === 'operator') {
        await db.chat.setConversationAssistantMode(uid(req), req.params.id, req.body.assistantMode, keepShared ? current.sharedModeId ?? null : null)
      }
      if (cliFolder !== undefined || (scoped && req.body.workdir !== undefined) || req.body.execTarget !== undefined || req.body.llmEngineId !== undefined || req.body.llmProvider !== undefined || req.body.llmModel !== undefined || req.body.permissionMode !== undefined || req.body.reasoningEffort !== undefined || req.body.deepThinking !== undefined) {
        const role = (await db.identity.getUser(uid(req)))?.role ?? 'developer'
        if (req.body.llmEngineId && !(await db.llm.listLlmEnginesForRole(role)).some((engine) => engine.id === req.body.llmEngineId)) {
          return reply.code(403).send({ error: 'llm engine is not available for role' })
        }
        // Неизвестное значение движка приравниваем к «из общих настроек».
        const llmProvider =
          req.body.llmProvider === undefined
            ? undefined
            : req.body.llmProvider === 'claude' || req.body.llmProvider === 'codex'
              ? req.body.llmProvider
              : null
        // Неизвестный режим прав приравниваем к «из общих настроек».
        const permissionMode =
          req.body.permissionMode === undefined
            ? undefined
            : req.body.permissionMode === 'plan' || req.body.permissionMode === 'acceptEdits' || req.body.permissionMode === 'bypassPermissions'
              ? req.body.permissionMode
              : null
        const reasoningEffort = req.body.reasoningEffort === 'low' || req.body.reasoningEffort === 'medium' || req.body.reasoningEffort === 'high' || req.body.reasoningEffort === 'xhigh' || req.body.reasoningEffort === 'max'
          ? req.body.reasoningEffort
          : undefined
        await db.chat.setConversationExecTarget(
          uid(req),
          req.params.id,
          req.body.execTarget ?? current.execTarget,
          req.body.workdir,
          req.body.skillNames,
          llmProvider,
          req.body.llmModel,
          permissionMode,
          req.body.llmEngineId,
          reasoningEffort,
          typeof req.body.deepThinking === 'boolean' ? req.body.deepThinking : undefined,
          cliFolder
        )
      }
      if (processing !== undefined) await db.chat.setConversationProcessing(userId, req.params.id, processing)
      const conversation = await db.chat.getConversation(uid(req), req.params.id)
      if (!conversation) return reply.code(404).send({ error: 'not found' })
      // Журнал контекста: смена настроек разговора — такое же изменение того,
      // что получит модель, как и тумблер источника. Раньше «кто понизил режим
      // доступа» не отвечал никто: писались только тумблеры.
      // Пишем только то, что пришло в запросе. Иначе переименование чата давало
      // четыре записи «изменил → из общих настроек»: у настройки не было
      // прежнего значения, и первая запись выглядела изменением. Журнал из-за
      // такого шума перестаёт отвечать на вопрос «кто менял контекст».
      const settingEvents: Array<[string, string | null | undefined]> = [
        ...(req.body.permissionMode !== undefined ? [['permission-mode', conversation.permissionMode ?? 'из общих настроек'] as [string, string]] : []),
        ...(req.body.kbContextMode !== undefined ? [['knowledge-mode', conversation.kbContextMode ?? 'auto'] as [string, string]] : []),
        ...(req.body.llmProvider !== undefined || req.body.llmModel !== undefined
          ? [['llm', conversation.llmProvider ? `${conversation.llmProvider}${conversation.llmModel ? ` · ${conversation.llmModel}` : ''}` : 'из общих настроек'] as [string, string]]
          : []),
        ...(req.body.reasoningEffort !== undefined ? [['reasoning-effort', conversation.reasoningEffort] as [string, string]] : []),
        ...(req.body.deepThinking !== undefined ? [['deep-thinking', conversation.deepThinking ? 'on' : 'off'] as [string, string]] : []),
        ...(req.body.execTarget !== undefined ? [['machine', conversation.execTarget ?? 'резолвер сервера'] as [string, string]] : [])
      ]
      for (const [itemId, value] of settingEvents) {
        if (typeof value === 'string') await db.chat.recordConversationSettingEvent(uid(req), req.params.id, itemId, value, uid(req))
      }
      return conversation
    }
  )

  // Метки чатов задач для списка бесед: ключ, тип и последний ран. Статический
  // путь объявлен до `/api/conversations/:id`, но Fastify и так предпочитает его
  // параметрическому — «task-chats» не будет прочитан как id беседы.
  app.get<{ Querystring: { withRuns?: string } }>(
    REST.conversationTaskChats(),
    async (req) => await db.tasks.taskChatBadges(uid(req), { withRuns: req.query.withRuns === '1' || req.query.withRuns === 'true' })
  )

  // Контекст задачи для шапки связанного чата (проект/эпик/стори/этап/машина/ран).
  app.get<{ Params: { id: string } }>('/api/conversations/:id/task-context', async (req, reply) => {
    if (!await db.chat.getConversation(uid(req), req.params.id)) return reply.code(404).send({ error: 'not found' })
    return await db.tasks.getTaskChatContext(uid(req), req.params.id, opts.isAgentOnline)
  })

  app.post<{ Params: { id: string }; Body: { projectId?: string | null } }>(
    '/api/conversations/:id/project',
    async (req, reply) => {
      const conversation = await db.chat.setConversationProject(uid(req), req.params.id, req.body?.projectId ?? null)
      if (!conversation) return reply.code(404).send({ error: 'not found' })
      return conversation
    }
  )

  app.post<{ Params: { id: string }; Body: { previewUrl?: string | null; previewEngine?: 'proxy' | 'chromium' } }>(
    '/api/conversations/:id/preview-url',
    async (req, reply) => {
      const raw = req.body?.previewUrl
      const previewEngine = req.body?.previewEngine
      if (previewEngine !== undefined && previewEngine !== 'proxy' && previewEngine !== 'chromium') return reply.code(400).send({ error: 'invalid previewEngine' })
      if (raw !== undefined && raw !== null && typeof raw !== 'string') return reply.code(400).send({ error: 'previewUrl must be a string or null' })
      if (previewEngine !== undefined) {
        const current = await db.chat.getConversation(uid(req), req.params.id)
        if (!current) return reply.code(404).send({ error: 'not found' })
        if (current.assistantKind !== 'web-recorder') return reply.code(403).send({ error: 'Browser engine belongs to a Web Reader conversation' })
      }
      let previewUrl: string | null = null
      if (raw) {
        try {
          const url = new URL(raw.trim())
          if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol')
          previewUrl = url.toString()
        } catch {
          return reply.code(400).send({ error: 'previewUrl must be an http/https URL' })
        }
      }
      const conversation = await db.chat.setConversationPreviewUrl(uid(req), req.params.id, previewUrl, previewEngine)
      if (!conversation) return reply.code(404).send({ error: 'not found' })
      return conversation
    }
  )

  // A bookmarked run may no longer be among the 20 most recent entries.
  app.get<{ Params: { id: string; runId: string } }>('/api/conversations/:id/review-runs/:runId', async (req, reply) => {
    const userId = uid(req)
    const account = req.user?.account
    if (account && !account.capabilities.includes('make.use')) return reply.code(403).send({ error: 'forbidden' })
    const conversation = await db.chat.getConversation(userId, req.params.id, { tenantId: account?.tenantId, scope: 'make' })
    if (!conversation || conversation.assistantKind !== 'make') return reply.code(404).send({ error: 'not found' })
    const runs = await db.reviewRuns(userId, conversation.id, conversation.projectId).recent(req.params.runId)
    return { runs }
  })

  // Make: which browser the assistant uses. The session is one of the same user's Web
  // Reader or Playwright Reader conversations; its engine decides where pages open.
  app.get<{ Params: { id: string } }>(
    '/api/conversations/:id/make-browser',
    async (req, reply) => {
      const userId = uid(req)
      const conversation = await db.chat.getConversation(userId, req.params.id)
      if (!conversation || conversation.assistantKind !== 'make') return reply.code(404).send({ error: 'not found' })
      const access = await db.identity.getAccountAccess(userId, conversation.tenantId)
      const readers = [
        ...await db.chat.listConversations(userId, { scope: 'web-reader', ...(conversation.tenantId ? { tenantId: conversation.tenantId } : {}), limit: 50 }),
        ...await db.chat.listConversations(userId, { scope: 'playwright-reader', ...(conversation.tenantId ? { tenantId: conversation.tenantId } : {}), limit: 50 })
      ]
      const sessions = await Promise.all(readers.map(async (item) => {
        const session = await makeBrowserSession(db, userId, { ...conversation, makeBrowserSessionId: item.id }, access?.capabilities ?? [])
        return session ? {
          id: item.id, title: item.title, kind: item.assistantKind, engine: session.surface,
          place: session.surface === 'chromium' ? 'browser_runner' : 'user_panel',
          previewUrl: item.previewUrl ?? null, available: session.available, reason: session.reason, updatedAt: item.updatedAt
        } : null
      }))
      return { sessionId: conversation.makeBrowserSessionId ?? null, sessions: sessions.filter(Boolean) }
    }
  )

  app.post<{ Params: { id: string }; Body: { sessionId?: string | null } }>(
    '/api/conversations/:id/make-browser',
    async (req, reply) => {
      const sessionId = req.body?.sessionId ?? null
      if (sessionId !== null && typeof sessionId !== 'string') return reply.code(400).send({ error: 'sessionId must be a string or null' })
      try {
        const conversation = await db.chat.setConversationMakeBrowserSession(uid(req), req.params.id, sessionId)
        if (!conversation) return reply.code(404).send({ error: 'not found' })
        return conversation
      } catch (error) {
        if (error instanceof InvalidChatSettings) return reply.code(error.message === 'Conversation not found' ? 404 : 400).send({ error: error.message })
        throw error
      }
    }
  )

  app.post<{ Params: { id: string }; Body: { status?: string } }>(
    '/api/conversations/:id/status',
    async (req, reply) => {
      const status = req.body?.status
      if (!CONVERSATION_STATUSES.some((s) => s.id === status)) {
        return reply.code(400).send({ error: 'invalid status' })
      }
      const conversation = await db.chat.setConversationStatus(uid(req), req.params.id, status as ConversationStatus)
      if (!conversation) return reply.code(404).send({ error: 'not found' })
      return conversation
    }
  )

  // The tool transit right of a model API token (sid of its Identity session). Identity knows only
  // the access class of a token, so the right lives in Core and is granted explicitly by an admin.
  app.get<{ Params: { sid: string } }>('/api/admin/model-tokens/:sid/tool-transit', async (req, reply) => {
    if (req.user?.role !== 'admin') return reply.code(403).send({ error: 'forbidden' })
    return { sid: req.params.sid, enabled: await db.llm.modelTokenToolTransit(req.params.sid) }
  })
  app.put<{ Params: { sid: string }; Body: { enabled?: unknown } }>('/api/admin/model-tokens/:sid/tool-transit', async (req, reply) => {
    if (req.user?.role !== 'admin') return reply.code(403).send({ error: 'forbidden' })
    const sid = req.params.sid
    if (!/^[A-Za-z0-9_.:-]{6,128}$/.test(sid) || typeof req.body?.enabled !== 'boolean') return reply.code(400).send({ error: 'invalid_request' })
    await db.llm.setModelTokenToolTransit(sid, req.body.enabled, uid(req))
    return { sid, enabled: req.body.enabled }
  })

  // Admin maintenance: chat spaces of conversations that no longer exist. A dry run unless `apply`.
  app.post<{ Body: { userId?: string; apply?: boolean; draftMaxAgeMs?: number } }>('/api/admin/storage/orphan-chat-spaces', async (req, reply) => {
    if (req.user?.role !== 'admin') return reply.code(403).send({ error: 'forbidden' })
    if (!opts.fileStorage) return reply.code(404).send({ error: 'storage_disabled' })
    const body = req.body ?? {}
    if ((body.userId !== undefined && typeof body.userId !== 'string') || (body.apply !== undefined && typeof body.apply !== 'boolean')
      || (body.draftMaxAgeMs !== undefined && (typeof body.draftMaxAgeMs !== 'number' || !Number.isFinite(body.draftMaxAgeMs) || body.draftMaxAgeMs < 0))) return reply.code(400).send({ error: 'invalid request' })
    const owner = body.userId?.trim() || uid(req)
    try {
      const orphans = await orphanChatSpaces(opts.fileStorage, owner, async id => Boolean(await db.chat.getConversation(owner, id)))
      const removed: string[] = []
      if (body.apply === true) for (const space of orphans) { await opts.fileStorage.deleteSpace(owner, space.id); removed.push(space.id) }
      // Attachments of abandoned drafts: uploaded, never sent. `draftMaxAgeMs` overrides the age threshold.
      const drafts = await opts.draftUploads?.({ userId: owner, apply: body.apply === true, ...(body.draftMaxAgeMs !== undefined ? { maxAgeMs: body.draftMaxAgeMs } : {}) }) ?? null
      return {
        userId: owner, applied: body.apply === true, removed: removed.length,
        freedBytes: body.apply === true ? orphans.reduce((sum, space) => sum + space.usedBytes, 0) : 0,
        spaces: orphans.map(space => ({ id: space.id, title: space.title, conversationId: space.ref, usedBytes: space.usedBytes, fileCount: space.fileCount })),
        ...(drafts ? { draftUploads: { maxAgeMs: drafts.maxAgeMs, removed: drafts.removed, freedBytes: drafts.freedBytes, failed: drafts.failed, uploads: drafts.drafts } } : {})
      }
    } catch (error) { return storageError(reply, error) }
  })

  app.delete<{ Params: { id: string }; Querystring: { scope?: string } }>('/api/conversations/:id', async (req, reply) => {
    if (req.query.scope === SAVED_CONVERSATIONS.scope) return savedConversationRequest(opts.fileStorage, req, reply)
    try {
      const userId = uid(req)
      const existed = opts.fileStorage ? await db.chat.getConversation(userId, req.params.id) : null
      await db.chat.deleteConversation(userId, req.params.id)
      // Upload records and the attachment files Core stored for them go with the conversation.
      await opts.conversationDeleted?.(userId, req.params.id)
        .catch(error => req.log.warn({ err: error, conversationId: req.params.id }, 'uploads of a deleted conversation were not removed'))
      // The conversation is gone for good, so its files must stop counting against the quota.
      // A storage outage must not undo the deletion; the leftover space stays visible in «Файлы».
      if (existed && opts.fileStorage) {
        await deleteChatSpaces(opts.fileStorage, userId, req.params.id)
          .catch(error => req.log.warn({ err: error, conversationId: req.params.id }, 'chat storage space was not removed with its conversation'))
      }
      return { ok: true }
    } catch (err) {
      return reply.code(409).send({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  app.post<{ Params: { id: string }; Body: AddMessageArgs }>(
    '/api/conversations/:id/messages',
    async (req, reply) => {
      const { messageId, role, text, time, engine, meta, execTarget, attachments } = req.body
      const userId = uid(req)
      // The conversation may have been deleted in another tab: say so instead of a bare 500.
      if (!(await db.chat.getConversation(userId, req.params.id))) {
        // `error` carries the text: clients pinned to older contracts print `error` as it is.
        return reply.code(404).send({ error: CONVERSATION_GONE, code: 'conversation_not_found', message: CONVERSATION_GONE }) as never
      }
      // Ответ без движка/машины (самодиагностика пишет текст сама) получает
      // эффективные значения разговора: проектное наследование знает только сервер.
      let effectiveEngine = engine
      let effectiveTarget = execTarget
      if (role === 'ai' && (engine === undefined || execTarget === undefined)) {
        const conversation = await db.chat.getConversation(userId, req.params.id)
        if (engine === undefined) {
          const settings = await db.settings.getSettings(userId)
          const projectLlm = conversation?.projectId && conversation.llmProvider === null
            ? await db.ci.getCiLlmConfig('project', conversation.projectId) ?? await db.ci.ciLlmDefaultsForUser(userId)
            : null
          effectiveEngine = conversation?.llmProvider ?? projectLlm?.provider ?? settings.llmProvider
        }
        if (execTarget === undefined) {
          const machine = await db.chat.resolveConversationMachine(userId, req.params.id)
          effectiveTarget = machine?.source === 'disabled' ? 'none' : machine?.agentId ?? null
        }
      }
      const message = await db.chat.addMessage(userId, req.params.id, role, text, time, effectiveEngine, meta, effectiveTarget, attachments, messageId)
      await opts.publishChatMessage?.(userId, req.params.id, message)
      opts.conversationSummary?.()?.consider(userId, req.params.id)
      return (await clientMessages(db, userId, req.params.id, [message]))[0]
    }
  )

  app.patch<{ Params: { id: string; messageId: string }; Body: { meta?: import('@voicechat/shared').TurnMeta } }>(
    '/api/conversations/:id/messages/:messageId',
    async (req, reply) => {
      if (!req.body?.meta) return reply.code(400).send({ error: 'meta required' })
      try {
        const userId = uid(req)
        const message = await db.chat.updateMessageMeta(userId, req.params.id, req.params.messageId, req.body.meta)
        await opts.publishChatMessage?.(userId, req.params.id, message)
        return (await clientMessages(db, userId, req.params.id, [message]))[0]
      } catch {
        return reply.code(404).send({ error: 'not found' })
      }
    }
  )

  app.post<{
    Params: { id: string; messageId: string }
    Body: { action: 'edit' | 'retry' | 'select'; text?: string }
  }>(REST.messageBranch(':id', ':messageId').replace('%3Aid', ':id').replace('%3AmessageId', ':messageId'), async (req, reply) => {
    if (!req.body || !['edit', 'retry', 'select'].includes(req.body.action)) {
      return reply.code(400).send({ error: 'invalid branch action' })
    }
    try {
      const userId = uid(req)
      // A refused start has no model branch. Hide its notice during retry, but
      // retain it durably until the answer is committed (including on disconnect).
      if (req.body.action === 'retry') {
        const rejected = await db.chat.startRejections(userId, req.params.id)
        if ([...rejected.values()].some(reply => reply.id === req.params.messageId)) {
          return (await clientMessages(db, userId, req.params.id)).filter(message => message.id !== req.params.messageId)
        }
      }
      const messages = await db.chat.branchMessage(userId, req.params.id, req.params.messageId, req.body.action, req.body.text)
      const projected = await clientMessages(db, userId, req.params.id, messages)
      await opts.publishChatHistory?.(userId, req.params.id, projected)
      opts.conversationSummary?.()?.consider(userId, req.params.id)
      return projected
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) })
    }
  })

  app.delete<{ Params: { id: string; messageId: string } }>(
    '/api/conversations/:id/messages/:messageId',
    async (req) => {
      await db.chat.deleteMessage(uid(req), req.params.id, req.params.messageId)
      // История изменилась — сбрасываем сессию Claude, чтобы следующий запрос
      // пересобрал контекст из БД (модель «забудет» удалённое).
      await db.chat.setClaudeSession(uid(req), req.params.id, null)
      const history = await db.chat.listMessages(uid(req), req.params.id)
      await opts.publishChatHistory?.(uid(req), req.params.id, await clientMessages(db, uid(req), req.params.id, history))
      return { ok: true }
    }
  )

  app.get(REST.mcpServers, async (req, reply) => {
    if (!runnerFs) return reply.code(503).send({ error: 'runner_not_configured', message: RUNNER_NOT_CONFIGURED })
    try { return await runnerFs.listMcpServers(uid(req)) }
    catch (err) { return proxyError(reply, err) }
  })

  app.get(REST.authStatus, async (req, reply) => {
    if (opts.authStatus) {
      try { return await opts.authStatus.get(uid(req)) }
      catch (err) { return proxyError(reply, err) }
    }
    if (!runnerFs) return unconfiguredLoginStatus()
    try { return await runnerFs.authStatus(uid(req)) }
    catch (err) { return proxyError(reply, err) }
  })

  app.get(REST.ccProjects, async (req, reply) => {
    if (!runnerFs) return reply.code(503).send({ error: 'runner_not_configured', message: RUNNER_NOT_CONFIGURED })
    try {
      return await runnerFs.listCcProjects(uid(req))
    } catch (err) {
      return proxyError(reply, err)
    }
  })
  app.get<{ Params: { slug: string } }>(
    '/api/cc/projects/:slug/sessions',
    async (req, reply) => {
      if (!runnerFs) return reply.code(503).send({ error: 'runner_not_configured', message: RUNNER_NOT_CONFIGURED })
      try {
        return await runnerFs.listCcSessions(uid(req), req.params.slug)
      } catch (err) {
        return proxyError(reply, err)
      }
    }
  )
  app.get<{ Params: { slug: string; id: string }; Querystring: { limit?: string } }>(
    '/api/cc/projects/:slug/sessions/:id',
    async (req, reply) => {
      if (!runnerFs) return reply.code(503).send({ error: 'runner_not_configured', message: RUNNER_NOT_CONFIGURED })
      try {
        return await runnerFs.readCcTranscript(uid(req), req.params.slug, req.params.id, req.query.limit ? Number(req.query.limit) : undefined)
      } catch (err) {
        return proxyError(reply, err)
      }
    }
  )

  app.post<{ Body: { slug: string; id: string } }>(REST.ccResume, async (req, reply) => {
    const u = uid(req)
    const { slug, id } = req.body ?? {}
    if (!slug || !id) return reply.code(400).send({ error: 'slug и id обязательны' })
    let items
    try {
      if (!runnerFs) return reply.code(503).send({ error: 'runner_not_configured', message: RUNNER_NOT_CONFIGURED })
      items = (await runnerFs.readCcTranscript(u, slug, id)).items
    } catch (err) {
      return proxyError(reply, err)
    }
    const conv = await db.chat.createConversation(u, ccResumeTitle(items), null, null, undefined, req.user!.account!.tenantId)
    const now = Date.now()
    for (const m of ccResumeMessages(items)) {
      await db.chat.addMessage(u, conv.id, m.role, m.text, ccTimeLabel(m.ts, now))
    }
    // Привязка к session-id CC → следующий ход пойдёт через `claude --resume <id>`.
    await db.chat.setClaudeSession(u, conv.id, id)
    return { conversation: await db.chat.getConversation(u, conv.id), messages: await clientMessages(db, u, conv.id) }
  })

  // --- Проводник Codex ---------------------------------------------------
  app.get(REST.cxProjects, async (req, reply) => {
    if (!runnerFs) return reply.code(503).send({ error: 'runner_not_configured', message: RUNNER_NOT_CONFIGURED })
    try {
      return await runnerFs.listCxProjects(uid(req))
    } catch (err) {
      return proxyError(reply, err)
    }
  })
  app.get<{ Querystring: { cwd?: string } }>(REST.cxSessions, async (req, reply) => {
    if (!runnerFs) return reply.code(503).send({ error: 'runner_not_configured', message: RUNNER_NOT_CONFIGURED })
    try {
      return await runnerFs.listCxSessions(uid(req), req.query.cwd ?? '')
    } catch (err) {
      return proxyError(reply, err)
    }
  })
  app.get<{ Querystring: { id?: string; limit?: string } }>(REST.cxTranscript, async (req, reply) => {
    if (!runnerFs) return reply.code(503).send({ error: 'runner_not_configured', message: RUNNER_NOT_CONFIGURED })
    try {
      return await runnerFs.readCxTranscript(uid(req), req.query.id ?? '', req.query.limit ? Number(req.query.limit) : undefined)
    } catch (err) {
      return proxyError(reply, err)
    }
  })

  app.post<{ Body: { id: string } }>(REST.cxResume, async (req, reply) => {
    const u = uid(req)
    const { id } = req.body ?? {}
    if (!id) return reply.code(400).send({ error: 'id обязателен' })
    let items
    try {
      if (!runnerFs) return reply.code(503).send({ error: 'runner_not_configured', message: RUNNER_NOT_CONFIGURED })
      items = (await runnerFs.readCxTranscript(u, id)).items
    } catch (err) {
      return proxyError(reply, err)
    }
    const conv = await db.chat.createConversation(u, cxResumeTitle(items), null, null, undefined, req.user!.account!.tenantId)
    const now = Date.now()
    for (const m of cxResumeMessages(items)) {
      await db.chat.addMessage(u, conv.id, m.role, m.text, cxTimeLabel(m.ts, now), m.role === 'ai' ? 'codex' : undefined)
    }
    // Привязка к session-id Codex (префикс провайдера) → следующий ход пойдёт
    // через `codex exec resume <id>` (см. resumeIdFor в session.ts).
    await db.chat.setClaudeSession(u, conv.id, `codex:${id}`)
    return { conversation: await db.chat.getConversation(u, conv.id), messages: await clientMessages(db, u, conv.id) }
  })

  app.get(REST.llmEngines, async (req) => await db.llm.listLlmEnginesForRole((await db.identity.getUser(uid(req)))?.role ?? 'developer'))

  /**
   * Ссылки на машины живут в чужой таблице и могут исчезнуть мимо UI (удаление
   * другим сеансом, чистка). Отдавать висячий id нельзя: чат берёт его целью
   * выполнения и получает «машина не найдена», а в настройках он выглядит как
   * выбранная машина по умолчанию. Чиним лениво — на первом же чтении.
   */
  const settingsWithLiveAgents = async (userId: string): Promise<Settings> => {
    const settings = await db.settings.getSettings(userId)
    const alive = new Set((await db.machines.listAgents(userId)).map((agent) => agent.id))
    const execTarget = settings.execTarget && !alive.has(settings.execTarget) ? null : settings.execTarget
    const defaultAgentId = settings.defaultAgentId && !alive.has(settings.defaultAgentId) ? null : settings.defaultAgentId
    const repaired = { ...settings, execTarget, defaultAgentId }
    if (execTarget !== settings.execTarget || defaultAgentId !== settings.defaultAgentId) {
      await db.settings.saveSettings(userId, repaired)
    }
    if (!opts.chatModels) return repaired
    // Project the deployment's effective default without persisting a fallback
    // over the user's preference. Engine IDs select transport, not model policy.
    const access = deploymentModelAccess(await db.identity.getUserLlmAccess(userId), opts.chatModels)
    const fallback = firstAllowedProvider(access)
    if (!fallback) return repaired
    const provider = isProviderAllowed(access, repaired.llmProvider) ? repaired.llmProvider : fallback
    const model = deploymentModel(access, provider, provider === 'codex' ? repaired.codexModel : repaired.model, opts.chatModels)
    if (!model) return repaired
    return { ...repaired, llmProvider: provider,
      ...(provider === 'codex' ? { codexModel: model } : { model: normalizeClaudeModel(model) }) }
  }
  registerUserMemoryRoutes(app, db)
  registerChatSettingsRoutes(app, db)
  registerSharedModeRoutes(app, db)
  registerTurnActionRoutes(app, db)
  registerStudioModeRoutes(app, db)
  app.get(REST.settings, async (req) => settingsWithLiveAgents(uid(req)))
  const myLlmAccess = async (req: Parameters<typeof uid>[0]) => deploymentModelAccess(await db.identity.getUserLlmAccess(uid(req)), opts.chatModels)
  app.get(REST.chatModels, async req => {
    const access = await myLlmAccess(req)
    const models = (['claude', 'codex'] as const).flatMap(kind => allowedModels(access, kind).map(m => ({ ...m, kind })))
    const settings = await db.settings.getSettings(uid(req))
    const { engine } = await db.llm.resolveLlmEngine(settings.llmEngineId, 'claude', req.user!.role)
    return { models: await opts.availability?.catalog(models, engine?.baseUrl) ?? models }
  })
  app.get(REST.llmAccess, myLlmAccess)
  app.get(REST.meLlmAccess, myLlmAccess)

  // Личный отчёт строится всегда от uid сессии: query не содержит userId и не
  // может открыть расход другого пользователя.
  const usageForMe = async (userId: string, query: { unit?: string; from?: string; to?: string; conversationId?: string }, reply: FastifyReply) => {
    const unit = query.unit ?? 'day'
    if (unit !== 'hour' && unit !== 'day' && unit !== 'week') return reply.code(400).send({ error: 'unit must be hour, day or week' })
    const number = (value: string | undefined): number | undefined => {
      if (value === undefined || value === '') return undefined
      const parsed = Number(value)
      return Number.isFinite(parsed) ? parsed : undefined
    }
    const from = number(query.from)
    const to = number(query.to)
    if ((query.from && from === undefined) || (query.to && to === undefined)) return reply.code(400).send({ error: 'from and to must be timestamps' })
    const [report, sites] = await Promise.all([
      db.chat.usageReport(userId, unit as UsageUnit, from, to, query.conversationId || undefined),
      query.conversationId ? undefined : opts.siteUsage?.forUser(userId, from, to)
    ])
    return { ...report, ...(sites ? { sites } : {}),
      tokens: query.conversationId ? [] : opts.modelTokenUsage?.(userId, from, to) ?? [] }
  }
  app.get<{ Querystring: { unit?: string; from?: string; to?: string; conversationId?: string } }>(REST.usage, async (req, reply) => usageForMe(uid(req), req.query, reply))
  app.get<{ Querystring: { unit?: string; from?: string; to?: string; conversationId?: string } }>(REST.meUsage, async (req, reply) => usageForMe(uid(req), req.query, reply))

  // Свой профиль и свой журнал безопасности. Те же сведения, что админ видит о
  // человеке, но только о себе: имени в пути нет, оно берётся из сессии, поэтому
  // подставить чужое некуда. Роуты живут вне /api/admin/ — тот префикс целиком
  // закрыт привилегией users:manage.
  app.get(REST.meProfile, async (req): Promise<UserProfileInfo> => {
    const name = uid(req)
    const [user, storedAgents, activity, conversationCount] = await Promise.all([
      db.identity.getUser(name),
      db.machines.listAgents(name),
      db.identity.sessionActivityForUser(name),
      db.chat.conversationCount(name)
    ])
    const agents = opts.liveAgents ? opts.liveAgents(storedAgents) : storedAgents.map((agent) => ({ ...agent, online: opts.isAgentOnline?.(agent.id) ?? false }))
    return {
      name,
      role: user?.role ?? 'observer',
      blocked: Boolean(user?.blocked),
      createdAt: user?.createdAt ?? 0,
      mustChangePassword: Boolean(user?.mustChangePassword),
      email: user?.email ?? null,
      lastLogin: user?.lastLogin ?? null,
      llmLimitUsd: user?.llmLimitUsd ?? null,
      conversationCount,
      // The account shell needs counts immediately; full telemetry is fetched
      // through the existing agents route only after the Machines tab opens.
      machinesTotal: agents.length,
      machinesOnline: agents.filter((agent) => agent.online).length,
      lastSeenAt: activity?.lastSeen ?? null,
      liveSessions: activity?.live ?? 0
    }
  })
  app.get<{ Querystring: { limit?: string; group?: string } }>(REST.meSecurity, async (req): Promise<SecurityEvent[]> => {
    const limit = Number(req.query.limit)
    const events = await db.identity.listSecurityEvents({
      user: uid(req),
      limit: Number.isFinite(limit) && limit > 0 ? Math.min(limit, 500) : 200,
      loginsOnly: req.query.group === 'login'
    })
    return filterSecurityGroup(events, req.query.group)
  })

  // Тело — патч, а не полная замена: неизвестные серверу поля не приходят, а
  // отсутствующие сохраняют прежнее значение. Это граница сохранности настроек —
  // клиент со старой сборкой (или не догрузивший настройки) больше не в силах
  // стереть чужие поля записи.
  app.put<{ Body: Partial<Settings> }>(REST.settings, async (req, reply) => {
    const role = (await db.identity.getUser(uid(req)))?.role ?? 'developer'
    // Патч сначала приводится к контракту: значение не того типа или не из
    // набора не должно осесть в записи (она мержится, и мусор остался бы навсегда).
    const patch = sanitizeSettingsPatch(req.body)
    if (patch.llmEngineId && !(await db.llm.listLlmEnginesForRole(role)).some((engine) => engine.id === patch.llmEngineId)) {
      return reply.code(403).send({ error: 'llm engine is not available for role' })
    }
    if (patch.chatFilesBackend !== undefined && !['machine', 'storage'].includes(patch.chatFilesBackend)) {
      return reply.code(400).send({ error: 'Invalid chatFilesBackend' })
    }
    const generatedFilesTtlDays = patch.generatedFilesTtlDays ?? (await db.settings.getSettings(uid(req))).generatedFilesTtlDays
    if (!Number.isInteger(generatedFilesTtlDays) || generatedFilesTtlDays < 1 || generatedFilesTtlDays > 3650) {
      return reply.code(400).send({ error: 'generatedFilesTtlDays must be an integer from 1 to 3650' })
    }
    const raw = patch.personalization ?? (await db.settings.getSettings(uid(req))).personalization
    const preferredName = raw.preferredName?.trim().replace(/\s+/g, ' ') || null
    const currentYear = new Date().getUTCFullYear()
    const validParts =
      (raw.birthDay === null || (Number.isInteger(raw.birthDay) && raw.birthDay >= 1 && raw.birthDay <= 31)) &&
      (raw.birthMonth === null || (Number.isInteger(raw.birthMonth) && raw.birthMonth >= 1 && raw.birthMonth <= 12)) &&
      (raw.birthYear === null || (Number.isInteger(raw.birthYear) && raw.birthYear >= 1900 && raw.birthYear <= currentYear))
    const validDate = raw.birthDay === null || raw.birthMonth === null || raw.birthDay <= new Date(Date.UTC(raw.birthYear ?? 2000, raw.birthMonth, 0)).getUTCDate()
    for (const [value, limit] of [[raw.fieldOfWork, 80], [raw.learningGoal, 160]] as const) {
      if (value !== undefined && (typeof value !== 'string' || value.length > limit)) {
        return reply.code(400).send({ error: 'invalid personalization' })
      }
    }
    const validAdvanced =
      (raw.expertise === undefined || ['beginner','intermediate','expert'].includes(raw.expertise)) &&
      (raw.examples === undefined || ['include','avoid'].includes(raw.examples)) &&
      (raw.addressForm === undefined || ['informal','formal'].includes(raw.addressForm))
    const validEnums = validAdvanced && (raw.contextMode === undefined || ['economy','normal','advanced'].includes(raw.contextMode)) &&
      (raw.responseLanguage === null || /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(raw.responseLanguage)) &&
      ['brief', 'normal', 'detailed', 'step-by-step'].includes(raw.responseStyle) &&
      ['neutral', 'friendly', 'business', 'plain'].includes(raw.tone)
    if (preferredName && preferredName.length > 80) return reply.code(400).send({ error: 'preferredName is too long' })
    if (!validParts || !validDate || !validEnums) return reply.code(400).send({ error: 'invalid personalization' })
    // Only the fields of this patch are written over the locked current record; validated
    // fallbacks read above must not overwrite a concurrent change of those fields.
    await db.settings.patchSettings(uid(req), (current) => ({ ...current, ...patch,
      ...(patch.generatedFilesTtlDays !== undefined ? { generatedFilesTtlDays } : {}),
      ...(patch.personalization !== undefined ? { personalization: { ...raw, preferredName } } : {}) }))
    return settingsWithLiveAgents(uid(req))
  })
}
