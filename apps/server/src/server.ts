import { randomUUID } from 'node:crypto'
import { cancelRunJobs } from './mcp/commandQueue.js'
import { registerCoreOAuth } from "./auth/oauth.js"
import { effectiveUser, enabledMcp, localApplication, readApplicationRepositories, registerDeploymentApplications } from './deploymentApplications.js'
import { disabledMake, disabledImageStudio, disabledPlaywrightReader } from './disabledApplications.js'
import { standProxyKanban } from './standProxyKanban.js'
import { StandProxy, proxyPorts, registerStandProxy } from './standProxy.js'
import { clientEvent } from './serviceData.js'
import { Maintenance } from './maintenance.js'
import { registerSignupAvailability, signupFetch } from './auth/signupAvailability.js'
import { registerHttpCompression } from './httpCompression.js'
import { BrowserChatSessions, browserOriginAllowed } from './auth/browserChat.js'
import { integrationBearer, registerIntegrationTokenGuard } from './auth/integrationTokens.js'
import { registerIntegrationTokenRoutes } from './routes/integrationTokens.js'
import { registerProjectStandPreviewRoutes } from './routes/projectStandPreview.js'
import { ProjectPreviews } from './makeBridge/projectPreview.js'
import { UserStands, parseUserStandId } from './makeBridge/userStand.js'
import { WindowPreparation } from './makeBridge/windowPreparation.js'
import { StandResearch, type StandResearchRunner } from './makeBridge/standResearch.js'
import { ApplicationTickets, applicationTicketOptions, registerApplicationTickets, type ApplicationTicketOptions } from './routes/applicationTickets.js'
import { registerIntegrationIngress } from './routes/integrationIngress.js'
import { createVerifiedChatApplicationContext, CHAT_PERMISSIONS, APPLICATION_ASSISTANT_KIND, isTicketDelegationToken, type ApplicationId } from '@voicechat/shared'
import { createDelegationIntrospectionClient } from '@sislexa/identity/client/delegation'
import type { DelegationIntrospectionClient } from '@sislexa/identity/contracts/index'
import { ChatDelegation, DELEGATION_HEADER, DelegationDenied, registerChatDelegation, rejectsAttribution } from './auth/delegation.js'
import type { UserStandCheckResult, ChatDelegationReference, LabExperimentSpec } from '@voicechat/shared'
import { registerBrowserUi } from './browserUi/routes.js'
import { registerAccountAccess, commandAccessError, CONVERSATION_GONE, TARIFF_DENIED, userHasCapability } from './accountAccess.js'
import { registerHttpDiagnostics, requestIdOf, REQUEST_ID_HEADER } from './httpDiagnostics.js'
import { sameAccountContext, accountContext } from '@sislexa/identity/server/users/productPolicy'
import { exhaustedPeriod, type LocalSpend } from './billing/periodLimits.js'
import { registerSiteTariffs, siteRules } from './billing/siteTariffs.js'
import { registerTestTariffs } from './billing/testTariffs.js'
import { registerBillingProxy } from './billingBridge.js'
import { registerAnalyticsProxy } from './analyticsBridge.js'
import { AccountingStore } from './billing/accountingStore.js'
import { BillingSessions } from './billing/sessions.js'
import { ChatAccounting } from './billing/chatAccounting.js'
import { registerSpeechRunner, speechProxyCapabilities } from './routes/speechRunner.js'
import { registerModelProvider, runnerProviderProxy } from './routes/modelProvider.js'
import { modelTokenAuthority } from './auth/modelTokens.js'
import { ModelAvailability } from './llm/modelAvailability.js'
import { registerModelRunner } from './routes/modelRunner.js'
import { hasProductCapability } from '@sislexa/identity/contracts/accountAccess'
import {createIdentityStoreClient} from '@sislexa/identity/client/rpc'
import {registerRemoteIdentity} from '@sislexa/identity/client/server'
import { IMAGE_STUDIO_GENERATION_TIMEOUT_MS } from '@voicechat/image-studio-contracts/imageStudioInternal'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { createComponentRuntime, verifyCoreMcpTokenWithSecret } from '@sislexa/component-runtime'
import { registerApplicationFrontends } from './routes/applicationFrontends.js'
// Сборка Fastify-приложения (HTTP + WebSocket). Экспортируется отдельно от запуска,
// чтобы тестировать через fastify.inject / ws-клиент.

import { mkdirSync, existsSync } from 'node:fs'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { join, extname, dirname } from 'node:path'
import Fastify, { type FastifyInstance } from 'fastify'
import fastifyWebsocket from '@fastify/websocket'
import { SPEECH_RUNNER_API_PREFIX, SlidingWindowLimiter, applicationRuntimeMetadata, ciToolOutputLimits, REST, imageBlock, parseImages, type MessageAttachment, type HealthResponse, type SttStatus, type WhisperModel } from '@voicechat/shared'
import { type ImageRetouchRequest, type ImageRetouchResult, type ArtifactPublishRequest, type ArtifactPublishResult } from '@voicechat/image-studio-contracts/imageRetouch'
import type { ServerConfig } from './config.js'
import { attachWs, type WsHandlers } from './ws.js'
import { VoiceChatDb } from './db/database.js'
import { readFile } from 'node:fs/promises'
import { fileInfo } from './turnSnapshots.js'
import { isChatHttps, registerHttpTurns } from './routes/httpTurns.js'
import { cliFilePath, readMachineFile } from './mcp/cliFolder.js'
import { registerRest } from './routes/rest.js'
import { registerStudioGraph } from './routes/studioGraph.js'
import { createConversationSummaryService, type ConversationSummaryService } from './conversationSummary.js'
import { registerAdminRoutes } from './routes/admin.js'
import { SiteUsage, siteUsageOptions } from './siteUsage.js'
import { registerTestPlanRoute } from './routes/testPlan.js'
import { registerUiPerformanceRoutes } from './routes/uiPerformance.js'










import { shellQuote } from './util/shell.js'

import { sweepBrowserShots } from './browser/checkShots.js'

import { syncProjectWithRetry } from './projectSync.js'






import { registerAuth, registerAuthGuard, type AuthenticateFn, requireAdmin, uid } from "@sislexa/identity/server/users/auth"
import { createManagedChatStorage } from './chatStorage.js'
import { chatFilesUseStorage } from './fileStorage/chatSpace.js'
import { ChatLayout } from './fileStorage/chatLayout.js'
import { chatFileTarget, readChatImageBytes } from './fileStorage/chatRead.js'
import { MAKE_FILE_MAX_BYTES } from './mcp/makeFiles.js'
import { GitWorkspaceService } from './git/workspaceService.js'
import { registerProjectGitRoutes } from './routes/projectGit.js'
import { registerProjectComponentsRoutes } from './routes/projectComponents.js'
import { StorybookSessions } from './components/storybookSessions.js'
import { ComponentTicketService } from './components/componentTicket.js'
import { createMailer, type Mailer } from "@sislexa/identity/server/users/mailer"
import type { GeoResolver } from '@sislexa/identity/sessions-core/index'
import { SessionHub } from "@sislexa/identity/server/users/sessionHub"

/**
 * Токен сессии из заголовка Cookie при WS-upgrade (auth-roadmap п.5).
 * Имён два: по https cookie называется `__Secure-vc_session` (см. разведение
 * имён по схеме в `users/auth.ts`), по http — `vc_session`. Защищённое имя
 * приоритетнее: если в браузере лежат оба, актуально то, что поставил https.
 */
const sameSecret = (value: string | undefined, expected: string) =>
  timingSafeEqual(createHash('sha256').update(value ?? '').digest(), createHash('sha256').update(expected).digest())
function cookieToken(header: string | undefined): string | undefined {
  if (!header) return undefined
  let plain: string | undefined
  for (const item of header.split(';')) {
    const [k, ...rest] = item.trim().split('=')
    if (k === '__Secure-vc_session') return rest.join('=')
    if (k === 'vc_session') plain = rest.join('=')
  }
  return plain
}
import { loadOrCreateSecret, verifyToken } from "@sislexa/identity/server/users/accounts"
import type { SessionUser } from '@voicechat/shared'
import type { AgentRegistry } from './agents/registry.js'
import { createDbCommandGate, createMachinesModule } from './machines/module.js'
import { HttpMachines } from './machinesBridge/httpMachines.js'
import { registerAgentWsProxy, registerMachinesProxy } from './machinesBridge/proxy.js'
import { registerMachinesInternalApi } from './machines/internalApi.js'
import { registerServiceProxy } from './makeBridge/proxy.js'
import type { MachinesService } from './machines/service.js'
import { applyAgentPolicy, updateOwnedAgent } from './routes/agents.js'
import { registerRemoteBashMcp, RemoteFileBroker, REMOTE_BASH_MCP_PATH } from './mcp/remoteBashMcp.js'
import { labMcpProbe } from './lab/mcpProbe.js'
import { registerConsoleMcp, CONSOLE_MCP_PATH } from './mcp/consoleMcp.js'
import { createImageStudioModule, IMAGE_STUDIO_MCP_PATH } from '@sislexa/image-studio/image-studio/index'
import { LocalImageStudioCore } from './imageStudioBridge/localCore.js'
import { createRemoteImageStudio } from './imageStudioBridge/remote.js'
import { registerImageStudioProxy } from './imageStudioBridge/proxy.js'

import { WidgetContextStore } from './mcp/widgetContext.js'
import { WidgetUiRelay } from './mcp/widgetUiRelay.js'

import { createOfflineKanban } from './kanbanBridge/offline.js'
import { createLocalKanbanCore } from './kanbanBridge/localCore.js'
import type { KanbanCore } from './kanban/core.js'
import { createRemoteKanban } from './kanbanBridge/remote.js'
import { KANBAN_MCP_PATH, registerKanbanProxy } from './kanbanBridge/proxy.js'
import { machinesSnapshot } from './kanbanBridge/internal.js'
import type { KanbanService } from './kanban/service.js'
import { UserFrameHub } from './frameHub.js'
import { createMakeModule, MAKE_MCP_PATH, type MakeHub, type MakeService } from '@sislexa/make'
import { GithubService, type GithubOptions } from './github/service.js'
import { registerGithubRoutes } from './github/routes.js'
import { registerCliInstallRoutes } from './routes/cliInstall.js'
import { registerMakeDesktopRoutes, type MakeDesktopOptions } from './routes/makeDesktop.js'
import { LocalMakeCore } from './makeBridge/localCore.js'
import { MakeProjectAdapters, projectModeError } from './makeBridge/projectAdapters.js'
import { StandDeliveries } from './makeBridge/standDeliveries.js'
import { StandDeliveryCoordinator, type StandDeliveryIntegration } from './makeBridge/standDeliveryCoordinator.js'
import { registerStandDeliveryRoutes } from './routes/standDeliveries.js'
import { MakeRequestAuthority } from './makeBridge/requestAuthority.js'
import { createRemoteMake } from './makeBridge/remote.js'
import type { MakeTrialOperation } from '@voicechat/make-contracts'
import { createSharedServiceAuthority } from './auth/sharedServiceCallers.js'
import { AttemptFiles } from './lab/attemptFiles.js'
import { externalMcpUrls, externalServiceFetch, externalTaskMakeSources } from './sharedServices/externalService.js'
import { registerMakeProxy } from './makeBridge/proxy.js'
import { registerStandChat } from './kb/standChat.js'
import { registerInternalRoutes } from './routes/internal.js'
import { registerWebMcp, WEB_PATH } from './mcp/webMcp.js'
import { buildPublicMcpUrl } from './mcp/publicBase.js'
import { createSession } from './session.js'
import { previewFact } from './roles/previewFact.js'
import { recoverPlans } from './roles/journal.js'
import { registerPlanChanges } from './roles/changes.js'
import { createTurnManager, type TurnManager } from './turns.js'
import { MODEL_TOOL_TRANSIT_LIMITS } from '@voicechat/shared'
import { ToolTransitHub } from './llm/toolTransit.js'
import { registerToolTransit } from './llm/toolTransitRoutes.js'
import { ToolTransitClient } from './llm/toolTransitClient.js'
import { RemoteLlmClient, MODEL_API_RUN_BODY_LIMIT_BYTES } from './llm/remoteClient.js'
import { RunnerFsClient } from './llm/runnerFsClient.js'
// CLI spawning and profiles belong to the independent LLM Runner. Core
// requires configured HTTP endpoints instead of silently starting a local CLI.
import { unconfiguredLlmClient, unconfiguredLoginStatus } from './llm/unconfigured.js'
import { readCoreUserFile, userFilesDirectory } from './userFiles.js'
import type { LlmClient } from './claude/types.js'
import type { SttEngine } from './stt/types.js'
import type { SttClient } from './stt/client.js'
import { RemoteSttClient } from './stt/remoteClient.js'
import { ModelDownloadManager } from './stt/downloadManager.js'
import { StubDiarizationEngine } from './diarization/stubDiarization.js'
import { DEFAULT_DRAFT_UPLOAD_MAX_AGE_MS, conversationDraftUploads, removeConversationUploads, startDraftUploadSweep, sweepDraftUploads, type DraftUploadDeps, type DraftUploadReport } from './draftUploads.js'
import { UploadStore, type StoredUpload, attachmentUsesUpload, machineManagedFilePath, machineUploadDir, machineUploadPath } from './uploads.js'
import type { UploadInfo } from '@voicechat/shared'
import { RemoteTtsClient } from './tts/client/remoteTtsClient.js'
import type { TtsClient } from './tts/client/types.js'
import type { TtsVoiceCatalog } from '@voicechat/shared'
import { registerAnthropicGateway } from './anthropic/gateway.js'
import { detectResources } from './system/resources.js'
import { computeCapabilities, speechMemOverrides } from './system/capabilities.js'
import type { SystemCapabilities } from '@voicechat/shared'
import { ModuleKnowledgeBaseService, gitStoreCredentials, readKbSources, type KbCredentials } from './kb/sources.js'
import { registerKbRoutes, registerKbResearchRoutes } from './kb/routes.js'
import { registerUniversalSearch } from './routes/universalSearch.js'
import { ScopedKnowledgeBase } from './kb/scoped.js'
import { createLocalKbRpc } from './kb/rpc.js'
import { kbViewOf } from './kb/access.js'
import { KbResearchManager } from './kb/research.js'
import type { KnowledgeBaseService } from './kb/types.js'
import { createKbUsageTracker, type KbUsageTracker } from './kb/usage.js'
import { ReleaseBridge } from './kb/releaseMcp.js'
import { OperatorChats } from './operator/operatorChats.js'
import { OperatorConfirmations, type OperatorDeps } from './operator/operatorMcp.js'
import { registerKbMcp, kbToolBroker, KB_MCP_PATH } from './kb/kbMcp.js'
import { registerStudioRuns } from './routes/studioRuns.js'
import { checkLabSpec, labExperimentView, registerLabRoutes } from './routes/lab.js'
import { createLab } from './lab/runner.js'
import { ModeTrials } from './lab/modeTrials.js'
import { registerModeTrials } from './routes/modeTrials.js'
import { registerLabMcp } from './lab/effects.js'
import { registerHistoryMcp, historyTurnBroker, HISTORY_MCP_PATH } from './mcp/historyMcp.js'
import { PreviewActionRelay } from '@voicechat/web-reader-contracts'
import { createPreviewTurnTokens } from '@voicechat/web-reader-contracts'
import { createReaderModule } from '@sislexa/web-reader'
import { previewMcpBaseUrlOf } from './reader/mcpBase.js'
import { createLocalReaderCore } from './readerBridge/localCore.js'
import { registerMakePreviewInspector, registerReaderProxy } from './readerBridge/proxy.js'
import { makeStandPreviewAccess, makeUserStandPreviewAccess } from './makeBridge/previewAccess.js'
import { registerBrowserShotRoutes } from './routes/browserShots.js'
import { createPlaywrightReaderModule, createRemotePlaywrightReader, type PlaywrightReaderService } from '@sislexa/playwright-reader'
import { createLocalPlaywrightReaderCore } from './playwrightReaderBridge/localCore.js'
import { registerPlaywrightReaderProxy } from './playwrightReaderBridge/proxy.js'
import { createBrowserRunnerClient, type BrowserRunnerClient } from '@sislexa/playwright-reader/browser-runner/client'
import { MachineWindowRunners } from './makeBridge/machineWindowRunner.js'
import { PreviewRunKeys } from './browser/machinePreview.js'
import { UnixDeployClient, type DeployTrigger } from './routes/admin.js'
import { AuthStatusState } from './auth/statusState.js'
import { processImageRetouch, saveRetouchedImage, type RetouchGenerator } from '@sislexa/image-studio/image-studio/imageRetouch'
import { llmRetouchGenerator } from './llm/imageRetouchGenerator.js'
import { GeneratedCleanupService, withGeneratedFileLease, type GeneratedCleanupCounters } from './generatedCleanup.js'

const VERSION = process.env.VC_RELEASE_VERSION?.trim() || null
const RELEASED_AT = process.env.VC_RELEASED_AT?.trim() || new Date().toISOString()
const RELEASE_COMMIT = process.env.VC_RELEASE_COMMIT?.trim() || null
const RELEASE_TASK = process.env.VC_RELEASE_TASK?.trim() || null

import { HistoricalEvidence, type HistoricalEvidencePort } from './mcp/historicalEvidence.js'

import { createStorageRuntime } from './fileStorage/runtime.js'
import { createRemoteStorageRuntime, withStorageTenant } from './fileStorage/remote.js'
import { registerUploadParsers, readUpload, bufferUpload, declaredUploadTooLarge } from './uploadBody.js'
import { registerFileStorageRoutes, storageError } from './fileStorage/routes.js'
import type { StorageNodeClient } from '../../../packages/file-storage/src/client.js'

export interface BuildOptions {
  studioRechecks?: import('./studio/freshness.js').RecheckOptions
  studioDevShop?: boolean
  studioCart?: import('./studio/cartExecution.js').CartProvider
  makeDesktop?: MakeDesktopOptions
  storageNodes?: StorageNodeClient[]
  /** Trusted existing-run authority and commissioned journal source; absent means fail closed. */
  historicalEvidence?: HistoricalEvidencePort
  applicationTickets?: ApplicationTicketOptions
  /** Embedded hosts supply the same authenticated transport as managed Billing. */
  billingTransport?: { url: string; fetchImpl: typeof fetch; environmentId: string }
  delegationClient?: DelegationIntrospectionClient
  /** Kanban HTTP transport for Make project previews; injectable without a live stand. */
  makeKanbanFetch?: typeof fetch
  standDeliveryFetch?: typeof fetch
  standDeliveryIntegration?: (projectId: string) => StandDeliveryIntegration | undefined
  config: ServerConfig
  /** Готовый экземпляр БД (для тестов, напр. :memory:). Иначе создаётся из config. */
  db?: VoiceChatDb
  /** Read-only база знаний (для тестов — мок). */
  kbService?: KnowledgeBaseService
  kbCredentials?: KbCredentials
  /** Телеметрия обращений к БЗ (для тестов — мок/выключено). */
  kbUsage?: KbUsageTracker
  /**
   * LLM-клиент (для тестов — мок). По умолчанию RemoteLlmClient, если задан адрес
   * исполнителя (config.llmRunnerClaudeUrl), иначе локальный ClaudeCli.
   */
  claude?: LlmClient
  /** Codex-клиент (для тестов — мок). По умолчанию — как claude, но kind='codex'. */
  codex?: LlmClient
  /** Legacy fake engine нужен только существующим unit-тестам сессии. */
  sttEngine?: SttEngine
  /** STT transport; production всегда использует RemoteSttClient. */
  sttClient?: SttClient
  /** TTS-клиент (для тестов — FakeTtsClient). По умолчанию HTTP к TTS Runner. */
  ttsClient?: TtsClient
  /** Переопределение обработчиков WS (для тестов). Иначе — реальная сессия. */
  createWsHandlers?: () => WsHandlers
  /** Секрет подписи токенов сессии (для тестов). Иначе — из dataDir/эфемерный. */
  githubOptions?: GithubOptions
  sessionSecret?: string
  /** Мейлер регистрации (для тестов — фейк). Иначе SMTP из config или консольный. */
  mailer?: Mailer
  /** Определение места входа по IP; в тестах подменяется, по умолчанию офлайн. */
  geo?: GeoResolver
  /** Реестр машин (для маршрутных тестов с фейковыми fs-ответами). */
  agentRegistry?: AgentRegistry
  /** Запуск host-side деплоя (в тестах — мок). */
  deployTrigger?: DeployTrigger
  /** Relay действий веб-превью (в тестах — свой, чтобы дёргать request напрямую). */
  previewRelay?: PreviewActionRelay
  /** Единое auth-состояние (инъекция для WS/HTTP тестов). */
  authStatus?: AuthStatusState
  /** Генератор crop для локальной ретуши; тесты инъектируют детерминированный ответ. */
  imageRetouchGenerator?: RetouchGenerator
  /** Explicit local generation fixture; remote runners choose their own profile directory. */
  imageGenerationWorkdir?: (userId: string) => string
  /** Sink структурированного итога TTL-очистки. */
  generatedCleanupLog?: (result: GeneratedCleanupCounters) => void
  /** Клиент browser-runner (Playwright Reader). По умолчанию — HTTP, если задан config.browserRunnerUrl. */
  browserRunner?: BrowserRunnerClient
}

export interface BuiltServer {
  app: FastifyInstance
  db: VoiceChatDb
}



/**
 * Обновляет общую базовую ветку до origin только fast-forward. Имя переменной
 * worktree_status намеренно не сокращается до status: в zsh status — read-only.
 *
 * Каталог `projectWorkdir` создаётся привязкой машины пустым (`materializeProjectMachine`
 * делает только mkdir), клона в него никто не кладёт — поэтому при известном
 * `gitUrl` пустой или отсутствующий каталог клонируется здесь же, как это делают
 * релизы и preview. Непустой каталог без репозитория остаётся ошибкой: чужие файлы
 * не перезаписываются. Репозиторием считается корень рабочего дерева (в том числе
 * созданный `git worktree add`, где `.git` — файл), а не подкаталог чужого репозитория.
 *
 * Копия общая: её же берут Git-панель проекта и чаты задач, поэтому к началу
 * синхронизации в ней штатно оказываются чужая ветка и незакоммиченные правки.
 * Раньше это останавливало подготовку до ручного разбора, теперь скрипт лечит
 * сам и ничего не выбрасывает: правки уходят в именованный stash
 * (`vc-autosync-<UTC>`), копия возвращается на базовую ветку, а строка
 * `AUTOHEAL=` в выводе рассказывает, что было сделано и как вернуть спрятанное.
 * Остановка остаётся там, где автолечение небезопасно: git отказал в stash
 * (например незавершённый merge с конфликтом), дерево осталось грязным, ветку
 * не удалось переключить или базовая ветка разошлась с origin.
 */
export function projectMainRefreshScript(path: string, branch: string, gitUrl?: string | null): string {
  const repo = shellQuote(path)
  const base = shellQuote(branch)
  const url = shellQuote(gitUrl ?? '')
  return `set -eu
repo=${repo}
base=${base}
url=${url}
if [ ! -d "$repo" ] || [ -z "$(ls -A "$repo" 2>/dev/null)" ]; then
  test -n "$url" || { echo "Рабочая директория проекта не является Git-репозиторием: $repo" >&2; exit 65; }
  mkdir -p "$repo"
  git clone --no-tags --origin origin --branch "$base" -- "$url" "$repo" || { echo "Не удалось клонировать проект (ветка $base) в $repo" >&2; exit 69; }
fi
toplevel="$(git -C "$repo" rev-parse --show-toplevel 2>/dev/null || true)"
test -n "$toplevel" && test "$toplevel" -ef "$repo" || { echo "Рабочая директория проекта не является Git-репозиторием: $repo" >&2; exit 65; }
worktree_status="$(git -C "$repo" status --porcelain --untracked-files=all)"
notice=''
if [ -n "$worktree_status" ]; then
  # Общая копия делится с человеком, Git-панелью проекта и чатами задач, поэтому
  # к началу синхронизации в ней остаются чужие незакоммиченные правки. Прежний
  # отказ блокировал подготовку до ручного разбора; теперь ничего не выбрасывается —
  # правки уезжают в именованный stash, и синхронизация идёт дальше сама.
  dirty_count="$(printf '%s\n' "$worktree_status" | grep -c . || true)"
  dirty_head="$(printf '%s\n' "$worktree_status" | awk 'NR<=5 { sub(/^ */, ""); gsub(/  */, " "); if (shown++) printf "; "; printf "%s", $0 }')"
  stash_name="vc-autosync-$(date -u +%Y%m%d-%H%M%S)"
  # Identity задаётся флагами: stash делает коммит, а на свежей машине агента
  # user.email может быть не настроен — иначе автолечение падало бы на нём.
  stash_log="$(git -C "$repo" -c user.name='voiceAIChat autosync' -c user.email='autosync@voicechat.local' stash push --include-untracked --message "$stash_name" 2>&1)" || {
    echo "Рабочая копия проекта содержит локальные изменения, и спрятать их в stash не удалось; синхронизация с origin/$base остановлена. Копия: $repo. Изменено записей: $dirty_count. Первые: $dirty_head. Ответ git: $stash_log. Закоммитьте нужное или уберите лишнее в этой копии и повторите." >&2
    exit 66
  }
  left="$(git -C "$repo" status --porcelain --untracked-files=all)"
  test -z "$left" || {
    left_head="$(printf '%s\n' "$left" | awk 'NR<=5 { sub(/^ */, ""); gsub(/  */, " "); if (shown++) printf "; "; printf "%s", $0 }')"
    echo "Рабочая копия проекта осталась с локальными изменениями после автоматического stash «\${stash_name}»; синхронизация с origin/$base остановлена. Копия: $repo. Осталось: $left_head. Уберите лишнее в этой копии и повторите." >&2
    exit 66
  }
  notice="незакоммиченные изменения ($dirty_count зап.: $dirty_head) спрятаны в stash «\${stash_name}»; вернуть их: git -C $repo stash apply 'stash^{/$stash_name}'"
fi
# The fetch is the only network step and it runs before every project turn: on a slow link it
# added 8–9 s to each answer. A fetch that succeeded less than two minutes ago is reused; the
# local checks above and below still run on every turn.
fetch_stamp="$(git -C "$repo" rev-parse --absolute-git-dir)/vc-autosync-fetch-$(printf '%s' "$base" | tr -c 'A-Za-z0-9._-' '_')"
if [ -n "$(find "$fetch_stamp" -mmin -2 2>/dev/null)" ] && git -C "$repo" rev-parse -q --verify "refs/remotes/origin/$base" >/dev/null 2>&1; then
  :
else
  git -C "$repo" fetch --quiet --no-tags origin "+refs/heads/\${base}:refs/remotes/origin/\${base}"
  : > "$fetch_stamp"
fi
current="$(git -C "$repo" branch --show-current)"
if [ "$current" != "$base" ]; then
  # Ветку задачи в общей копии оставляет чат задачи или Git-панель. Дерево здесь
  # уже чистое, поэтому возврат на базовую ветку ничего не теряет, а прежний
  # отказ (exit 67) требовал ручного checkout перед каждой следующей подготовкой.
  head_label="$current"
  test -n "$head_label" || head_label='detached HEAD'
  git -C "$repo" checkout "$base" >/dev/null 2>&1 || git -C "$repo" checkout -b "$base" "refs/remotes/origin/$base" >/dev/null 2>&1 || { echo "Копия проекта $repo стоит на «\${head_label}», переключить её на $base не удалось" >&2; exit 67; }
  if [ -z "$notice" ]; then notice="копия возвращена на $base с ветки «\${head_label}»"; else notice="$notice; копия возвращена на $base с ветки «\${head_label}»"; fi
fi
remote="refs/remotes/origin/$base"
# A shallow boundary can hide a fast-forward or a common ancestor.
if ! git -C "$repo" merge-base --is-ancestor HEAD "$remote"; then
  shallow="$(git -C "$repo" rev-parse --is-shallow-repository)"
  if [ "$shallow" = true ]; then
    git -C "$repo" fetch --quiet --no-tags --unshallow origin "+refs/heads/\${base}:refs/remotes/origin/\${base}"
  fi
  if git -C "$repo" merge-base HEAD "$remote" >/dev/null; then
    : # Keep the normal ff-only policy for related branches.
  else
    # Only exit 1 means unrelated histories. Never reset after a failed probe or stash.
    test "$?" = 1 || exit 68
    remaining="$(git -C "$repo" status --porcelain --untracked-files=all)"
    if [ -n "$worktree_status$remaining" ]; then
      echo "В копии были локальные изменения, истории веток не связаны. $notice" >&2
      exit 66
    fi
    if [ -n "$url" ] && [ "$(git -C "$repo" config --get remote.origin.url)" != "$url" ]; then
      echo "Адрес origin не совпадает с репозиторием проекта" >&2
      exit 68
    fi
    test "$(git -C "$repo" symbolic-ref HEAD)" = "refs/heads/$base" || exit 68
    backup="backup/\${base}-$(date -u +%Y%m%d-%H%M%S)"
    git -C "$repo" branch "$backup" HEAD
    git -C "$repo" reset --keep "$remote"
    notice="\${notice:+$notice; }локальные коммиты сохранены в ветке $backup, копия обновлена до origin/$base"
  fi
fi
git -C "$repo" merge --ff-only --no-stat "refs/remotes/origin/$base"
local_sha="$(git -C "$repo" rev-parse HEAD)"
remote_sha="$(git -C "$repo" rev-parse "refs/remotes/origin/$base")"
test "$local_sha" = "$remote_sha" || { echo "Локальная ветка $base не совпадает с origin/$base после fast-forward" >&2; exit 68; }
test -z "$notice" || printf 'AUTOHEAL=%s\\n' "$notice"
printf 'BASE_SHA=%s\\n' "$local_sha"`
}

export async function buildServer(opts: BuildOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    // Signed Make preview links exceed Fastify's 100-character route-parameter default.
    routerOptions: { maxParamLength: 1024 },
    genReqId: request => requestIdOf(request.headers[REQUEST_ID_HEADER])
  })
  const ticketOptions = opts.applicationTickets ?? applicationTicketOptions(process.env, opts.config.publicUrl)
  const deployment = opts.config.deployment ?? ticketOptions.manifest
  const nativeDemo = process.argv.includes('--native-studio-demo') && process.env.NODE_ENV !== 'production'
    && !existsSync('/.dockerenv') && !existsSync('/run/.containerenv')
    && opts.config.host === '127.0.0.1' && !localApplication(deployment, 'projects')
  const applicationVersions = registerDeploymentApplications(app, deployment, undefined, {
    demoProjectList: nativeDemo,
    storageUrl: opts.config.fileStorage?.mode === 'remote' ? opts.config.fileStorage.url : undefined,
    // `db` is created further down; the tracker reads it on the first request.
    installations: { getAppConfig: key => db.settings.getAppConfig(key), setAppConfig: (key, value) => db.settings.setAppConfig(key, value) },
    core: { version: VERSION ?? undefined, commit: RELEASE_COMMIT ?? undefined },
  })
  await registerHttpCompression(app)
  const maintenance = new Maintenance()
  maintenance.register(app)
  const httpDiagnostics = registerHttpDiagnostics(app)
  opts = { ...opts, config: { ...opts.config } }
  const component = opts.config.componentConfigPath ? await createComponentRuntime({
    configFile: opts.config.componentConfigPath,
    contractFile: fileURLToPath(new URL('../component-contract.json', import.meta.url)),
    metadata: applicationRuntimeMetadata('core', process.env),
  }) : undefined
  component?.register(app)
  const configuredDependency = (id: string) => component?.config.dependencies.some(d => d.applicationId === id) ? component.dependency(id) : undefined
  const managedIdentity = configuredDependency('identity')
  const managedBilling = configuredDependency('billing')
  if (opts.config.chatRequireBilling && !managedBilling && !opts.billingTransport) {
    await app.close()
    throw Error('VC_CHAT_REQUIRE_BILLING requires a configured Billing dependency')
  }
  const managedAnalytics = configuredDependency('analytics')
  const managedMake = configuredDependency('make')
  const managedPlaywright = configuredDependency('playwright-reader')
  const managedReader = configuredDependency('web-reader')
  const managedStudio = component?.config.dependencies.some(d => d.applicationId === 'image-studio')
    ? component.dependency('image-studio', { timeoutMs: IMAGE_STUDIO_GENERATION_TIMEOUT_MS }) : undefined
  const managedStt = configuredDependency('stt-runner')
  const managedTts = configuredDependency('tts-runner')
  if (managedStudio && localApplication(deployment, 'image-studio')) { opts.config.imageStudioMode = 'remote'; opts.config.imageStudioUrl = managedStudio.url }
  if (managedStt) { opts.config.sttRunnerUrl = managedStt.url; opts.config.sttRunnerToken = managedStt.token }
  if (managedTts) { opts.config.ttsRunnerUrl = managedTts.url; opts.config.ttsRunnerToken = managedTts.token }
  if (managedMake && localApplication(deployment, 'make')) { opts.config.makeMode = 'remote'; opts.config.makeUrl = managedMake.url }
  if (managedPlaywright && localApplication(deployment, 'playwright-reader')) { opts.config.playwrightReaderMode = 'remote'; opts.config.playwrightReaderUrl = managedPlaywright.url }
  if (managedReader && localApplication(deployment, 'web-reader')) { opts.config.readerMode = 'remote'; opts.config.readerUrl = managedReader.url }
  if (component && ((opts.config.makeMode === 'remote' && !managedMake) || (opts.config.playwrightReaderMode === 'remote' && !managedPlaywright) || (opts.config.readerMode === 'remote' && !managedReader))) {
    component.close()
    throw new Error('Managed remote tools require declared component dependencies')
  }
  registerIntegrationTokenGuard(app)
  const corsOrigins = opts.config.corsOrigins
  const corsMethods = 'GET, POST, PUT, PATCH, DELETE, OPTIONS'
  const corsHeaders = 'Content-Type, Authorization, x-csrf-token, x-vc-csrf, x-vc-client-version, x-sislexa-tenant-id, x-sislexa-delegation, x-request-id, name, conversationid, agentid, mimetype'
  app.decorateRequest('corsAllowed', false)
  // CORS обязан отработать до auth: preflight не несёт ни body, ни credentials.
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin
    // The UI served by this Core is same-origin at every address it answers on. VC_PUBLIC_URL
    // names the canonical address; a direct IP or second host name must not lose mutations.
    const ownOrigins = [...new Set([
      ...(opts.config.publicUrl ? [new URL(opts.config.publicUrl).origin] : []),
      req.protocol + '://' + req.host
    ])]
    const fullyAllowed = origin && browserOriginAllowed(origin, corsOrigins, ownOrigins)
    // Speech-only origins (a third-party demo page) reach just the speech proxy, which requires a models token.
    const speechOnly = !fullyAllowed && !!origin && req.url.startsWith(SPEECH_RUNNER_API_PREFIX)
      && (opts.config.speechCorsOrigins ?? []).includes(origin)
    const allowed = fullyAllowed || speechOnly
    if (req.url.startsWith('/api/') || req.url.split('?')[0] === '/ws') {
      reply.header('vary', 'Origin')
      if (origin && !allowed) {
        // A WebSocket upgrade socket is detached from the HTTP server: a regular reply is
        // written but the connection is never ended, so it leaks and app.close() waits forever.
        if (req.headers.upgrade) {
          reply.hijack()
          const body = JSON.stringify({ error: 'origin_denied' })
          req.raw.socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Type: application/json; charset=utf-8\r\n'
            + 'Vary: Origin\r\nContent-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body)
          return reply
        }
        return reply.code(403).send({ error: 'origin_denied' })
      }
    }
    if (allowed) {
      req.corsAllowed = !ownOrigins.includes(origin)
      reply.header('access-control-allow-origin', origin)
      if (!speechOnly) reply.header('access-control-allow-credentials', 'true')
      reply.header('access-control-expose-headers', REQUEST_ID_HEADER)
      reply.header('vary', 'Origin')
      if (req.method === 'OPTIONS') {
        reply.header('access-control-allow-methods', corsMethods)
        reply.header('access-control-allow-headers', corsHeaders)
      }
    }
    if (req.method === 'OPTIONS' && req.url.startsWith('/api/')) await reply.code(204).send()
  })
  const browserSessions = new BrowserChatSessions()
  browserSessions.register(app)
  app.addHook('onRequest', async (req, reply) => {
    const application = req.headers['x-app-credential']
    if (application === undefined) return
    if (req.url.split('?')[0] !== REST.chatSession || req.method !== 'POST'
      || typeof application !== 'string' || !application || req.headers[DELEGATION_HEADER] !== undefined
      || !req.headers.authorization?.startsWith('Bearer ')) {
      return reply.code(403).send({ error: 'delegation_denied' })
    }
    // E02 backend adapter: validate both the application grant and its paired user session.
    req.headers[DELEGATION_HEADER] = application
    delete req.headers['x-app-credential']
  })
  // Толерантный JSON-парсер: пустое тело (напр. DELETE с Content-Type) → undefined,
  // а не 400. Делает REST устойчивым к любым клиентам.
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string' },
    (_req, body, done) => {
      if (!body || (typeof body === 'string' && body.trim() === '')) {
        done(null, undefined)
        return
      }
      try {
        done(null, JSON.parse(body as string))
      } catch (err) {
        done(err as Error, undefined)
      }
    }
  )
  // fs.read передаёт до 32 MiB как base64 в одном сообщении (~42.7 MiB + JSON).
  // Явный предел делает допустимый размер независимым от дефолта библиотеки ws.
  await app.register(fastifyWebsocket, { options: { maxPayload: 48 * 1024 * 1024 } })

  // Домен «релизы» может жить на встроенном Postgres (VC_DB_RELEASES=pglite): порт
  // подменяется фабрикой, остальные домены — в SQLite как раньше.
  const db = opts.db ?? (() => {
    mkdirSync(opts.config.dataDir, { recursive: true })
    // Движок базы: Postgres по VC_DB_URL, иначе SQLite-файл в каталоге данных.
    return new VoiceChatDb(join(opts.config.dataDir, 'voicechat.db'), { ...(opts.config.dbUrl ? { postgres: { url: opts.config.dbUrl } } : {}), ...(managedIdentity ? { ports: {identity: () => createIdentityStoreClient(managedIdentity)} } : {}) })
  })()
  // Схема и миграции применяются асинхронно; дальше сервер полагается на готовую базу.
  await db.ready
  await recoverPlans(db.chat)
  app.log.info({ engine: db.engine }, 'база данных готова')

  // Аутентификация приложения (многопользовательский режим web): секрет подписи
  // токенов из dataDir (переживает рестарт); в тестах (opts.db) — эфемерный, без диска.
  const sessionSecret =
    opts.sessionSecret ??
    (opts.db ? randomBytes(32).toString('hex') : loadOrCreateSecret(opts.config.dataDir))
  // Preview may request migrations without the default test account.
  // Managed Identity owns account bootstrap; its availability must not gate Core startup.
  if (!managedIdentity && !(process.env.VC_DEVELOPMENT_PREVIEW === 'true' && process.env.VC_PREVIEW_SEED === 'none')) {
    await db.identity.ensureAdmin(opts.config.adminPassword)
  }
  // Мейлер один на приложение: им пользуются и подтверждение регистрации, и
  // приглашения в проект. Без VC_SMTP_URL это «консольный» мейлер — письмо
  // уходит в лог, и оба потока остаются проверяемыми на стенде.
  const mailer = opts.mailer ?? createMailer({ smtpUrl: opts.config.smtpUrl, mailFrom: opts.config.mailFrom }, (m, extra) => app.log.warn(extra ?? {}, m))
  // Хаб сессий один на процесс: его слушают WS-соединения, а публикуют в него
  // и сессионные роуты, и админский отзыв чужой сессии.
  const sessionHub = new SessionHub()
  const billingSessions = new BillingSessions()
  const revokeBillingSession = sessionHub.onChange(event => {
    if (event.revokedSid) billingSessions.revoke(event.user, event.revokedSid)
    if (event.revokedSid) ticketStore.delegations.revoke({ userId: event.user, sid: event.revokedSid })
  })
  app.addHook('onClose', async () => revokeBillingSession())
  // Ключи Chromium к прокси превью: изолированный браузер открывает dev-сервер
  // машины от лица владельца задачи, а Bearer-заголовка у навигации нет.
  const previewRunKeys = new PreviewRunKeys()
  // Адрес сервера, видимый из контейнера browser-runner (в compose — http://voicechat:8787);
  // без него остаёмся на loopback dev-сервера, где раннер и сервер — один хост.
  const runnerFacingBase = opts.config.browserPreviewBase ?? opts.config.mcpPublicBase ?? `http://127.0.0.1:${opts.config.port}`
  const authOptions = { mailer, publicUrl: opts.config.publicUrl, sessions: sessionHub, previewRunKeys, ...(opts.geo ? { geo: opts.geo } : {}) }
  const delegationClient = opts.config.delegatedChatEnabled ? opts.delegationClient ?? (managedIdentity ? createDelegationIntrospectionClient({
    url: managedIdentity.url, token: managedIdentity.token, fetchImpl: managedIdentity.fetchImpl
  }) : undefined) : undefined
  // External applications with a service credential receive Core-issued delegations from redeemed tickets.
  const ticketStore = ticketOptions.tickets ?? new ApplicationTickets()
  const ticketApplications = (id: ApplicationId) => deployment.applications.some(a => a.id === id && a.enabled
    && (a.location === 'external' || id === 'make' && !!ticketOptions.serviceTokens?.make))
    && !!ticketOptions.credentials[id]
  const ticketDelegation = deployment.applications.some(a => ticketApplications(a.id))
    ? { delegations: ticketStore.delegations, enabled: ticketApplications } : undefined
  const externalApplicationUrl = (id: ApplicationId) => {
    const app = deployment.applications.find(a => a.id === id && a.enabled && a.location === 'external')
    return app?.url
  }
  const externalMcpUrl = externalMcpUrls({ coreId: deployment.coreId, url: externalApplicationUrl, secrets: ticketOptions.mcpSecrets ?? {} })
  const externalMake = (url: string, serviceToken: string) => {
    const remote = createRemoteMake({ makeUrl: url, token: serviceToken, mcpSecret: ticketOptions.mcpSecrets?.make ?? '', fetchImpl: externalServiceFetch({
      application: 'make', coreId: deployment.coreId, serviceToken, delegations: ticketStore.delegations,
      userOf: async (method, args) => {
        const trial = method === 'trialFiles' ? args[0] as MakeTrialOperation : undefined
        const id = trial ? trial.op === 'copy' ? trial.to : trial.conversationId : ['promptContext', 'listFiles'].includes(method) ? args[0] : undefined
        if (typeof id !== 'string') return undefined
        const owner = await makeCore.conversationOwner(id)
        if (!owner) return undefined
        const conversation = await db.chat.getConversation(owner, id)
        return { userId: owner, tenantId: conversation?.tenantId ?? null }
      }
    }) })
    // Each task source of an external Make is one core MCP token for its conversation with a read-only task scope.
    remote.service.taskSources = args => externalTaskMakeSources(externalMcpUrl, args)
    return remote
  }
  const delegation = delegationClient || ticketDelegation ? new ChatDelegation(delegationClient, db, Date.now,
    component?.config.environmentId ?? opts.billingTransport?.environmentId ?? 'legacy', ticketDelegation) : undefined
  // Keep Identity session routes encapsulated; Core composes resource admission.
  let oauth: Awaited<ReturnType<typeof registerCoreOAuth>> | undefined
  if (opts.config.oauth) {
    // Reuse the Identity port without exposing legacy login routes in OAuth mode.
    // This host never listens; its lifecycle follows Core.
    const bearerHost = Fastify()
    app.addHook('onClose', async () => { await bearerHost.close() })
    const identity = managedIdentity
      ? await registerRemoteIdentity(bearerHost, db, managedIdentity, sessionSecret, authOptions)
      : await registerAuth(bearerHost, db, sessionSecret, authOptions)
    oauth = await registerCoreOAuth(app, db, opts.config.oauth, identity.authenticate)
  } else {
    // The browser probes this route before login. Only OAuth returns a session.
    app.get('/auth/session', async (_req, reply) => {
      return reply.header('cache-control', 'no-store').code(204).send()
    })
  }
  let sessionAuthenticate: AuthenticateFn
  const makeRequests = new MakeRequestAuthority(async userId => {
    const user = await db.identity.getUser(userId)
    return user && !user.blocked ? { name: user.name, role: user.role } : null
  })
  const authenticateRaw: AuthenticateFn = async req => {
    const makeRequest = await makeRequests.authenticate(req)
    if (makeRequest) return makeRequest
    // MCP has no browser session. Storage admits its verified user with Make's service credential.
    const storageMcp = req.headers['x-sislexa-mcp-token']
    if (storageMcp !== undefined && req.url.split('?')[0]!.startsWith('/api/storage/')) {
      try {
        if (typeof storageMcp !== 'string' || req.headers.cookie || req.headers[DELEGATION_HEADER] !== undefined) throw new DelegationDenied()
        const shared = !!ticketOptions.credentials.make && ticketApplications('make')
          && sameSecret(req.headers.authorization, 'Bearer ' + ticketOptions.credentials.make)
        const service = shared || (component ? component.authorize(req.headers.authorization, 'make.core').ok
          : !!opts.config.internalToken && sameSecret(req.headers.authorization, 'Bearer ' + opts.config.internalToken))
        if (!service) throw new DelegationDenied()
        const claims = verifyCoreMcpTokenWithSecret((shared ? ticketOptions.mcpSecrets?.make : opts.config.mcpSecret) ?? '', storageMcp)
        if (claims.application !== 'make' || claims.coreId !== (shared ? deployment.coreId : 'legacy')) throw new DelegationDenied()
        const owner = await makeCore.conversationOwner(claims.conversationId)
        if (!owner) throw new DelegationDenied()
        // A task source capability cannot become user-wide Storage access.
        if (claims.scope || owner !== claims.userId) throw new DelegationDenied()
        const conversation = await db.chat.getConversation(owner, claims.conversationId)
        const row = await db.identity.getUser(claims.userId)
        const access = await db.identity.getAccountAccess(claims.userId, conversation?.tenantId ?? undefined)
        if (!conversation || !row || row.blocked || row.mustChangePassword || !access
          || (conversation.tenantId && access.tenant.id !== conversation.tenantId)) throw new DelegationDenied()
        const tenant = req.headers['x-sislexa-tenant-id']
        if (tenant !== undefined && tenant !== access.tenant.id) throw new DelegationDenied()
        return { ok: true, user: { name: claims.userId, role: access.systemRole, account: accountContext(access) } }
      } catch { return { ok: false, status: 403, error: 'delegation_denied' } }
    }
    if (integrationBearer(req.headers.authorization)) return { ok: false, status: 403, error: 'integration_access_denied' }
    let grant = req.headers[DELEGATION_HEADER]
    if (grant === undefined) {
      if (!oauth && req.url.split('?')[0] === '/api/chat/session' && req.method === 'POST'
        && req.headers.origin && req.headers.authorization === undefined) {
        // Issuance is read-only; the onRequest origin guard protects this cookie exchange.
        return sessionAuthenticate({ method: 'GET', url: req.url, headers: req.headers })
      }
      const verdict = await sessionAuthenticate(req)
      const bearer = req.headers.authorization?.replace(/^Bearer /, '')
      if (verdict.ok || verdict.status !== 401 || req.url.split('?')[0] !== REST.chatSession || !bearer || !delegation) return verdict
      // E03 public-client access tokens introspect to the same delegated principal.
      // They must never acquire the authority of an ordinary user session.
      grant = bearer
      req.headers[DELEGATION_HEADER] = bearer
      delete req.headers.authorization
    }
    try {
      if (!delegation || typeof grant !== 'string') throw new DelegationDenied()
      // Ticket delegations may also create a conversation of their application's kind (checked by the route).
      const createsConversation = req.method === 'POST' && req.url.split('?')[0] === '/api/conversations' && isTicketDelegationToken(grant)
      const makeApi = isTicketDelegationToken(grant) && delegation.ticketGrant(grant)?.applicationId === 'make'
        && /^\/api\/(?:storage(?:\/|$)|make(?:\/|$)|preview\/make(?:-shared)?(?:\/|$))/.test(req.url)
      if (!createsConversation && !makeApi && !/^\/(?:ws$|api\/chat\/(?:context|session)(?:\?|$)|api\/conversations\/)/.test(req.url)) throw new DelegationDenied()
      if (isTicketDelegationToken(grant)) {
        // Ticket delegations are bearer-bound to the issuing application's own service credential.
        const ticket = delegation.ticketGrant(grant)
        const credential = ticket && ticketOptions.credentials[ticket.applicationId]
        if (!credential || req.headers.cookie || !sameSecret(req.headers.authorization, `Bearer ${credential}`)) throw new DelegationDenied()
      }
      const user = await delegation.user(grant)
      const tenant = req.headers['x-sislexa-tenant-id']
      if (tenant !== undefined && tenant !== user.account?.tenantId) throw new DelegationDenied()
      if (!isTicketDelegationToken(grant) && (req.headers.authorization || req.headers.cookie)) {
        const session = await sessionAuthenticate(req)
        if (!session.ok || !sameAccountContext(user, session.user)) throw new DelegationDenied()
      }
      return { ok: true, user }
    } catch { return { ok: false, status: 403, error: 'delegation_denied' } }
  }
  const modelTokens = modelTokenAuthority(authenticateRaw, async req => {
    const parsed = verifyToken(req.headers.authorization?.replace(/^Bearer /, '') ?? cookieToken(req.headers.cookie), sessionSecret)
    if (!parsed?.sid) return undefined
    const session = await db.identity.getSession(parsed.sid)
    return { sid: parsed.sid, ...(session ? { access: session.access,
      tenantId: (session as typeof session & { tenantId?: string }).tenantId } : {}) }
  }, async (user, tenantId) => {
    const access = await db.identity.getAccountAccess(user.name, tenantId)
    return access && access.tenant.id === tenantId ? { ...user, role: access.systemRole, account: accountContext(access) } : undefined
  })
  modelTokens.register(app)
  const authenticate: AuthenticateFn = async req => {
    const verdict = await modelTokens.authenticate(req)
    return verdict.ok ? { ...verdict, user: effectiveUser(verdict.user, deployment) } : verdict
  }
  registerAuthGuard(app, db, authenticate, req => req.headers[DELEGATION_HEADER] === undefined
    ? verifyToken(req.headers.authorization?.replace(/^Bearer /, '') ?? cookieToken(req.headers.cookie), sessionSecret)?.sid ?? null : null)
  // Model API settles the workspace token upstream, so meter individual chat users here.
  const localSpend: LocalSpend | undefined = opts.config.chatModelApi && opts.config.chatTextOnly && managedBilling
    ? async (login,from,to) => {
        const {totals}=await db.chat.usageReport(login,'day',from,to)
        return Math.round(Math.max(totals.costUsd,totals.costFromPrices ?? 0)*1_000_000)
      } : undefined
  // The plans are an explicit switch: a development stand with Make and modes shows them as the public site does.
  const rules = opts.config.chatModelApi && managedBilling ? siteRules(process.env) : undefined
  if (!rules && process.env.SISLEXA_SITE_TARIFFS === '1') {
    console.warn('[site-tariffs] SISLEXA_SITE_TARIFFS=1 is ignored: it needs VC_CHAT_MODEL_API and a connected Billing')
  }
  const siteTariffs = rules && registerSiteTariffs(app, db, rules, opts.config.chatModels)
  await app.register(async identityApp => {
    if (oauth) { sessionAuthenticate = oauth.authenticate; return }
    if (managedIdentity) registerSignupAvailability(identityApp)
    const identity = managedIdentity
      ? await registerRemoteIdentity(identityApp, db, {
          ...managedIdentity, fetchImpl: signupFetch(managedIdentity.fetchImpl),
        }, sessionSecret, authOptions)
      : await registerAuth(identityApp, db, sessionSecret, authOptions)
    sessionAuthenticate = identity.authenticate
    if (identityApp.hasDecorator('resetLoginLimiters')) app.decorate('resetLoginLimiters', identityApp.getDecorator('resetLoginLimiters'))
  })
  registerChatDelegation(app, delegation, () => !!accounting)
  app.post<{ Querystring: { conversationId?: string } }>(REST.chatSession, async (req, reply) => {
    reply.header('cache-control', 'no-store')
    if (!req.user?.account || req.user.mustChangePassword) return reply.code(403).send({ error: 'chat_session_denied' })
    const grant = req.headers[DELEGATION_HEADER]
    let authorityExpiresAt: number | undefined
    let id = req.query.conversationId
    if (id !== undefined && (typeof id !== 'string' || !id)) throw new DelegationDenied()
    if (grant !== undefined) {
      if (!delegation || typeof grant !== 'string') throw new DelegationDenied()
      const reference = await delegation.bind(grant, req.user.name, req.user.account.tenantId)
      try {
        const principal = await delegation.current(reference)
        authorityExpiresAt = principal.expiresAt
        if (!id) {
          const ids = [...new Set(principal.permissions.filter(permission => permission.resource.type === 'conversation'
            && permission.scopes.includes('read')).map(permission => permission.resource.id))]
          if (ids.length !== 1) throw new DelegationDenied()
          id = ids[0]!
        }
        await delegation.authorize(reference, 'read', id)
      } finally { delegation.release(reference) }
    }
    return browserSessions.issue(req, cookieToken(req.headers.cookie), grant === undefined ? undefined : id, authorityExpiresAt)
  })
  // A public chat-only installation has no operator mode, whoever signs in there.
  if (opts.config.chatTextOnly === true) await db.settings.disableOperatorModes()
  registerAccountAccess(app, db)
  const testLimit = registerTestTariffs(app, db, !siteTariffs && !!localSpend && process.env.SISLEXA_TEST_TARIFFS === '1' &&
    process.env.NODE_ENV !== 'production' && process.env.HOST === '127.0.0.1')
  registerBillingProxy(app, managedBilling, localSpend, testLimit)
  registerAnalyticsProxy(app, managedAnalytics)
  app.get(REST.adminOperationsStatus, { preHandler: requireAdmin }, async (_req, reply) => {
    reply.header('cache-control', 'no-store')
    return httpDiagnostics.snapshot()
  })
  app.get(REST.adminOperationsMetrics, { preHandler: requireAdmin }, async (_req, reply) =>
    reply
      .header('cache-control', 'no-store')
      .type('text/plain; version=0.0.4; charset=utf-8')
      .send(httpDiagnostics.prometheus())
  )

  const healthSnapshot = async (): Promise<HealthResponse & { readOnly: boolean; reason: string }> => ({
      ...maintenance.snapshot(),
      application: applicationRuntimeMetadata('core', process.env),
      ok: true,
      version: VERSION,
      releasedAt: RELEASED_AT,
      commit: RELEASE_COMMIT,
      task: RELEASE_TASK,
      ...await applicationVersions.installedCore().then(core => core?.updatedAt ? { updatedAt: core.updatedAt } : {}, () => ({}))
  })
  app.get(REST.health, async (_req, reply): Promise<HealthResponse & { readOnly: boolean; reason: string }> => {
    reply.header('cache-control', 'no-store')
    return healthSnapshot()
  })

  const runnerFs =
    opts.config.llmRunnerClaudeUrl || opts.config.llmRunnerCodexUrl
      ? new RunnerFsClient({
          mcpFilter: name => enabledMcp(name, deployment),
          claudeBaseUrl: opts.config.llmRunnerClaudeUrl,
          codexBaseUrl: opts.config.llmRunnerCodexUrl,
          ...(opts.config.llmRunnerToken ? { token: opts.config.llmRunnerToken } : {})
        })
      : null

  const authStatus = opts.authStatus ?? new AuthStatusState(async (userId) => {
    if (runnerFs) return runnerFs.authStatus(userId)
    return unconfiguredLoginStatus()
  })
  // Реестр создаётся до REST: task-chat context обязан показывать ту же effective
  // online-машину, которую затем использует фактический ход.
  // Шина кадров ядра для WS-сессий (журнал команд машины, watchdog, снимки проверки).
  const frames = new UserFrameHub()
  // Машины: реестр, WS агентов `/agent`, роуты и установщики, политика команд, журнал команд, watchdog,
  // перенос хранилищ — отдельным модулем; ядро видит только порт `MachinesService` (docs/plans/machines-service.md).
  // В режиме `remote` реестр живёт в отдельном процессе машин: ядро читает зеркало по шине событий, зовёт
  // RPC/потоковый exec и переправляет туда REST машин и WebSocket агентов.
  const machinesRemote = opts.config.machinesMode === 'remote'
  if (machinesRemote && !(opts.config.machinesUrl && opts.config.internalToken)) throw new Error('VC_MACHINES_MODE=remote требует VC_MACHINES_URL и VC_INTERNAL_TOKEN')
  if (machinesRemote && !opts.config.dbUrl && !opts.db) throw new Error('VC_MACHINES_MODE=remote требует общую базу VC_DB_URL (Postgres)')
  const remoteMachines = machinesRemote
    ? new HttpMachines({ machinesUrl: opts.config.machinesUrl!, token: opts.config.internalToken!, publish: (message, userId) => frames.publish(message, userId), log: (level, message, extra) => app.log[level](extra ?? {}, message) })
    : null
  const machinesModule = remoteMachines ? null : await createMachinesModule({
    app, db, config: opts.config,
    publish: (message, userId) => frames.publish(message, userId),
    ...(opts.agentRegistry ? { registry: opts.agentRegistry } : {})
  })
  const agentRegistry: MachinesService = remoteMachines ?? machinesModule!.machines
  const standSession = async (cookie: string, authorization?: string) => {
    // Lease access includes writes and upgrades; read-only API tokens cannot acquire it.
    const verdict = await sessionAuthenticate({ method: authorization ? 'POST' : 'GET', url: '/api/dev-stand-access', headers: authorization ? { authorization } : { cookie } })
    return verdict.ok && !verdict.user.mustChangePassword ? verdict.user.name : null
  }
  const commandGate = machinesModule?.commandGate ?? createDbCommandGate(db)
  const projectPreviews = new ProjectPreviews({ db, machines: agentRegistry, gate: commandGate, reservedPorts: proxyPorts(opts.config.standProxyPorts) })
  // User-scoped Make stands (stands library); the preview lease closes over `standProxy` lazily.
  const github = new GithubService(db, agentRegistry, opts.githubOptions)
  const userStands: UserStands = new UserStands({
    github,
    db, machines: agentRegistry, previews: projectPreviews, reservedPorts: proxyPorts(opts.config.standProxyPorts), gate: commandGate,
    releaseAccess: async (user: string, stand: string) => { await standProxy.release(user, stand) },
    previewAccess: proxyPorts(opts.config.standProxyPorts).length ? (user: string, stand: string): Promise<{ url: string }> => makeUserStandPreviewAccess(
      standProxy, opts.config.standProxyPublicHost || (opts.config.publicUrl ? new URL(opts.config.publicUrl).host : 'localhost'))(user, stand) : undefined,
    // The runner client is created further down; resolve it per call.
    research: new StandResearch({ runner: () => browserRunner as StandResearchRunner | undefined })
  })
  const kanbanStand = standProxyKanban(opts.config.kanbanMode === 'remote' ? opts.config.kanbanUrl : undefined, makeRequests, opts.makeKanbanFetch)
  const standProxy: StandProxy = new StandProxy({
    secret: sessionSecret,
    ports: proxyPorts(opts.config.standProxyPorts), publicHost: opts.config.standProxyPublicHost,
    publicScheme: opts.config.standProxyPublicScheme,
    session: standSession, member: (user, project) => db.projects.isProjectMember(user, project),
    connect: (machine, port) => agentRegistry.connectCoreTunnel(machine, port),
    inspectorScript: async (cookie, authorization) => {
      const reply = await app.inject({ method: 'GET', url: '/api/make/inspector.js', headers: authorization ? { authorization } : { cookie } })
      const header = (name: string, fallback: string) => { const value = reply.headers[name]; return typeof value === 'string' ? value : Array.isArray(value) ? value[0] ?? fallback : fallback }
      return { statusCode: reply.statusCode, headers: { 'content-type': header('content-type', 'application/javascript; charset=utf-8'), 'cache-control': header('cache-control', 'no-store') }, body: Buffer.from(reply.rawPayload) }
    },
    previewInspectorScript: async (parentOrigin, cookie, authorization) => {
      const reply = await app.inject({ method: 'GET', url: '/api/preview/inspector.js?parentOrigin=' + encodeURIComponent(parentOrigin), headers: authorization ? { authorization } : { cookie } })
      return { statusCode: reply.statusCode, headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }, body: Buffer.from(reply.rawPayload) }
    },
    stand: (user, project, stand) => ProjectPreviews.agentOf(stand) ? projectPreviews.target(user, project, stand) : kanbanStand(user, project, stand),
    userStand: (user, stand) => userStands.target(user, stand)
  })
  registerStandProxy(app, standProxy, standSession)
  // Во встроенном режиме ядро само отдаёт машины соседям (админке) тем же внутренним API, что и процесс машин.
  if (machinesModule && opts.config.internalToken) registerMachinesInternalApi(app, { registry: machinesModule.registry, token: opts.config.internalToken })
  if (remoteMachines) {
    remoteMachines.start()
    app.addHook('onClose', async () => remoteMachines.stop())
    registerMachinesProxy(app, { machinesUrl: opts.config.machinesUrl! })
    registerAgentWsProxy(app, { machinesUrl: opts.config.machinesUrl! })
  }
  /**
   * Системная граница актуальности общей копии проекта. Модель не участвует:
   * несвязанная история сохраняется в backup, а посторонние
   * незакоммиченные правки и оставленная чужая ветка лечатся автоматически
   * (stash + возврат на базовую ветку) — `autoHealed` описывает, что сделано,
   * чтобы это попало в лог подготовки и в промпт хода.
   */
  const projectMainRefreshes = new Map<string, Promise<{ baseSha: string; autoHealed?: string }>>()
  const ensureProjectMainCurrent = async (args: { userId: string; projectId: string; conversationId: string | null; agentId: string; path: string; branch: string; gitUrl?: string | null }): Promise<{ baseSha: string; autoHealed?: string }> => {
    const key = [args.projectId, args.agentId, args.path, args.branch].join('\u0000')
    const activeRefresh = await projectMainRefreshes.get(key)
    if (activeRefresh) return activeRefresh
    const script = projectMainRefreshScript(args.path, args.branch, args.gitUrl)
    const operation = syncProjectWithRetry(() =>
      agentRegistry.exec(args.agentId, script, 120_000, undefined, { userId: args.userId, conversationId: args.conversationId, source: 'system' }))
    projectMainRefreshes.set(key, operation)
    void operation.finally(() => { if (projectMainRefreshes.get(key) === operation) projectMainRefreshes.delete(key) }).catch(() => {})
    return operation
  }
  let conversationSummary: ConversationSummaryService | undefined
  const storageRuntime = opts.config.fileStorage?.mode === 'embedded'
    ? await createStorageRuntime(db, opts.config.fileStorage, opts.storageNodes)
    : opts.config.fileStorage?.mode === 'remote' ? await createRemoteStorageRuntime(opts.config.fileStorage, oauth?.storageToken) : undefined
  if (siteTariffs && storageRuntime && 'setTariffQuota' in storageRuntime) siteTariffs.connectStorage(storageRuntime.setTariffQuota)
  const uploads = new UploadStore(join(opts.config.dataDir, 'uploads'), {
    save: upload => db.chat.saveUploadRecord({ id: upload.id, userId: upload.ownerId, conversationId: upload.conversationId, record: JSON.stringify(upload), createdAt: upload.createdAt }),
    remove: id => db.chat.deleteUploadRecord(id)
  })
  // Records of conversation uploads outlive a restart: a draft attachment can still be sent or removed.
  try {
    uploads.hydrate((await db.chat.listUploadRecords()).flatMap(row => {
      try { return [{ ...(JSON.parse(row.record) as StoredUpload), id: row.id, ownerId: row.userId, conversationId: row.conversationId, createdAt: row.createdAt }] } catch { return [] }
    }))
  } catch (error) { console.error('[uploads] stored records not loaded:', error instanceof Error ? error.message : error) }
  const chatLayout = storageRuntime ? new ChatLayout(storageRuntime.service, db.settings,
    (user, id) => db.chat.getConversation(user, id)) : undefined
  const fileStorage = chatLayout?.service
  if (chatLayout) {
    const reportOnly = opts.config.fileStorage?.chatLayoutMigration === 'report'
    const migrateOwner = async (user: string) => {
      try {
        const report = await chatLayout.migrate(user, reportOnly)
        const resolve = await chatLayout.referenceMapper(user)
        const refs = await db.chat.repairStorageReferences(user, resolve, reportOnly)
        if (!reportOnly) uploads.refreshStorageRefs(user, resolve)
        if (refs.uploads || refs.messages || refs.unresolved) console.info('[chat-storage] references', { ...refs, reportOnly })
        // Fastify logging is disabled. Keep report mode observable even for empty owners.
        if (reportOnly || report.spaces.length) console.info('[chat-storage] migration', JSON.stringify(report))
      } catch (error) {
        console.error('[chat-storage] migration paused, journal retained', user, error)
      }
    }
    if (oauth && opts.config.fileStorage?.mode === 'remote') {
      // Identity can exchange a Storage token only inside the owner's authenticated request.
      const migrations = new Map<string, Promise<void>>()
      let queue = Promise.resolve()
      app.addHook('preHandler', async req => {
        if (!req.user || req.authUser?.claims.sub !== req.user.name) return
        const user = req.user.name
        if (!migrations.has(user)) {
          queue = queue.then(() => migrateOwner(user))
          migrations.set(user, queue)
        }
        await migrations.get(user)
      })
    } else {
      for (const user of await db.identity.listUsers()) await migrateOwner(user.name)
    }
    app.addHook('preHandler', async (req, reply) => {
      const match = req.method === 'GET' && /^\/api\/conversations\/([^/?]+)\/storage(?:\?|$)/.exec(req.url)
      if (!match) return
      const user = uid(req)
      if (!chatFilesUseStorage({ storage: true, oauth: Boolean(oauth), setting: (await db.settings.getSettings(user)).chatFilesBackend, capabilities: req.user?.account?.capabilities })) return
      const id = decodeURIComponent(match[1])
      const conversation = await db.chat.getConversation(user, id)
      if (!conversation || conversation.tenantId && conversation.tenantId !== req.user?.account?.tenantId)
        return reply.code(404).send({ error: 'conversation not found' })
      try { return reply.send(await withStorageTenant(req.user?.account?.tenantId, () => chatLayout.panel(user, id), req.user?.role)) }
      catch (error) { return storageError(reply, error) }
    })
  }
  if (storageRuntime) app.addHook('onClose', async () => storageRuntime.close())
  registerFileStorageRoutes(app, fileStorage, async (userId, conversationId) => (await db.chat.getConversation(userId, conversationId))?.title)
  const sharedUsage = siteUsageOptions(process.env)
  const siteUsage = sharedUsage && new SiteUsage(db, { ...sharedUsage, log: error => app.log.warn({ err: error }, 'shared usage statistics are late') })
  if (siteUsage) {
    siteUsage.start()
    app.addHook('onClose', async () => siteUsage.stop())
  }
  app.get<{ Querystring: { from?: string; to?: string } }>(REST.adminSiteUsage, { preHandler: requireAdmin }, async (req, reply) => {
    const [from, to] = [req.query.from, req.query.to].map(value => value ? Number(value) : undefined)
    if ([from, to].some(value => value !== undefined && !Number.isFinite(value))) return reply.code(400).send({ error: 'from and to must be timestamps' })
    try { return { users: await siteUsage?.others(from, to) ?? [] } } catch { return reply.code(503).send({ error: 'dependency_unavailable' }) }
  })
  // The upload registry is created further down; the admin route reaches the sweep through this holder.
  let conversationUploadsRemoved: ((userId: string, conversationId: string) => Promise<void>) | undefined
  let draftUploadSweep: ((options: { maxAgeMs?: number; apply?: boolean; userId?: string }) => Promise<DraftUploadReport>) | undefined
  const demoChecks = nativeDemo ? await (await import('./studio/demoRoutes.js')).registerDemoRoutes(app, db) : undefined
  let studioCart = opts.studioCart
  if (!studioCart && opts.studioDevShop) {
    const { registerDemoShop } = await import('./studio/demoShop.js')
    studioCart = registerDemoShop(app, db, opts.config, demoChecks?.demoProjects)
  }
  const availability = new ModelAvailability(undefined, opts.config.llmRunnerClaudeUrl,
    opts.config.chatModelApi ? async () => claude instanceof RemoteLlmClient ? claude.chatModels() : [] : undefined)
  await registerRest(app, db, opts.config.dataDir, {
    availability,
    rolesMode: opts.config.rolesMode,
    studioRechecks: demoChecks ?? opts.studioRechecks,
    studioCart,
    webEnabled: !!(opts.config.webService || opts.config.modelApiWeb),
    snapshotFile: async (owner, conversationId, id) => {
      const upload = uploads.get(id)
      if (!upload) return null
      if (upload.ownerId !== owner || (upload.conversationId && upload.conversationId !== conversationId))
        return fileInfo(id, null)
      try {
        if (upload.storage) {
          if (!fileStorage) return fileInfo(id, null)
          const target = await chatFileTarget(fileStorage, { userId: owner, conversationId }, upload.storage.spaceId, upload.storage.path)
          if (!target) return fileInfo(id, null)
          const file = await target.storage.readFile(owner, target.spaceId, target.path)
          return fileInfo(id, Buffer.from(file.bytes))
        }
        if (!upload.agentId) return fileInfo(id, await readFile(upload.path))
        const file = await agentRegistry.fsRead(upload.agentId, upload.path)
        return fileInfo(id, file.dataBase64 == null ? null : Buffer.from(file.dataBase64, 'base64'))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        return fileInfo(id, null)
      }
    },
    draftUploads: options => draftUploadSweep ? draftUploadSweep(options) : Promise.resolve(null),
    conversationDeleted: async (userId, conversationId) => { await conversationUploadsRemoved?.(userId, conversationId) },
    siteUsage,
    modelTokenUsage: (login, from, to) => accountingStore?.modelUsage(login, from, to) ?? [],
    fileStorage,
    chatModels: opts.config.chatModels,
    chatTextOnly: opts.config.chatTextOnly,
    defaultAssistantMode: opts.config.defaultAssistantMode,
    deployment,
    browserMcpEnabled: opts.config.readerMode !== 'off',
    runnerFs: runnerFs ?? undefined,
    authStatus,
    isAgentOnline: (agentId) => agentRegistry.isOnline(agentId),
    // Геттером, а не объектом: `kb` создаётся ниже, а нужен только в запросе
    // (предпросмотр автоконтекста БЗ для черновика сообщения).
    kb: () => kb,
    fsRead: async (agentId, path, cliRoot) => readMachineFile(agentRegistry, agentId,
      cliRoot ? await cliFilePath(agentRegistry, agentId, cliRoot, path) : { path }),
    // Свои машины на странице «Мой аккаунт» показываются с тем же живым статусом,
    // что и в разделе «Машины»: реестр знает версию и телеметрию только пока агент подключён.
    // Тот же контекст Make, что уходит в ход: инспектор обязан показывать его,
    // а не «здесь ещё что-то будет».
    makeContext: (id) => make.service.promptContext(id),
    liveAgents: (agents) => agents.map((agent) => ({
      ...agent,
      online: agentRegistry.isOnline(agent.id),
      version: agentRegistry.versionOf(agent.id),
      telemetry: agentRegistry.telemetryOf(agent.id)
    })),
    // Новый Make-чат начинает от актуального main: копию обновляет сервер один
    // раз при создании чата — единственное, что Make делает с репозиторием.
    // Ошибка (нет машины, offline, dirty без возможности stash) не мешает
    // создать чат: мастерская работает и без свежей копии, а причина уходит в лог.
    publishChatMessage: async (userId, conversationId, message) => {
      frames.publish(await clientEvent(db, userId, { t: 'chat.message', conversationId, message }), userId)
    },
    publishChatHistory: async (userId, conversationId, messages) => {
      frames.publish(await clientEvent(db, userId, { t: 'chat.history', conversationId, messages }), userId)
    },
    conversationSummary: () => conversationSummary,
    resetThread: (userId, conversationId, summarize) => turnManager.resetThread(userId, conversationId, summarize),
    delegatedAssistantKind: grant => {
      const ticket = delegation?.ticketGrant(grant)
      return ticket ? APPLICATION_ASSISTANT_KIND[ticket.applicationId] : undefined
    },
    refreshProjectMain: async (userId, projectId) => {
      const project = await db.projects.getProject(userId, projectId)
      if (!project?.gitUrl) return
      const machine = (project.machines ?? []).find((candidate) => candidate.canUse !== false && candidate.path.trim() && agentRegistry.isOnline(candidate.agentId))
      if (!machine) return
      void ensureProjectMainCurrent({
        userId, projectId, conversationId: null, agentId: machine.agentId,
        path: machine.path, branch: project.ciBaseBranch || 'main', gitUrl: project.gitUrl
      }).then(
        (snapshot) => app.log.info({ event: 'make_chat_project_refresh', projectId, baseSha: snapshot.baseSha, ...(snapshot.autoHealed ? { autoHealed: snapshot.autoHealed } : {}) }),
        (error) => app.log.warn({ event: 'make_chat_project_refresh_failed', projectId, error: error instanceof Error ? error.message : String(error) })
      )
    }
  })
  // A model API stand keeps its own tools: the provider relays the runner's MCP calls back over
  // this outgoing connection. An older provider refuses the upgrade and the stand stays text-only.
  const toolTransitClient = opts.config.chatModelApi && opts.config.llmRunnerClaudeUrl && !opts.claude
    ? new ToolTransitClient({
        baseUrl: opts.config.llmRunnerClaudeUrl,
        ...(opts.config.llmRunnerToken ? { token: opts.config.llmRunnerToken } : {}),
        log: (event, detail) => {
          app.log.info({ event, ...detail })
          // The Fastify logger is off on stands; the trace must reach the process log.
          if (process.env.VC_TOOL_TRANSIT_TRACE === '1') console.log('[tool-transit]', JSON.stringify({ event, ...detail }))
        },
        trace: process.env.VC_TOOL_TRANSIT_TRACE === '1'
      })
    : undefined
  if (toolTransitClient) {
    toolTransitClient.start()
    app.addHook('onClose', async () => toolTransitClient.stop())
  }
  // Core orchestrates HTTP clients; CLI profiles and spawning belong to the runner.
  const runner = async (kind: 'claude' | 'codex', baseUrl: string): Promise<LlmClient> =>
    new RemoteLlmClient({
      ...(toolTransitClient ? { transit: toolTransitClient } : {}),
      kind,
      baseUrl,
      ...(opts.config.llmRunnerToken ? { token: opts.config.llmRunnerToken } : {}),
      ...(opts.config.llmRunnerConnectTimeoutMs
        ? { connectTimeoutMs: opts.config.llmRunnerConnectTimeoutMs }
        : {}),
      // A model API stand talks to another Core, whose run route accepts a much smaller body.
      ...(opts.config.chatModelApi ? { maxBodyBytes: MODEL_API_RUN_BODY_LIMIT_BYTES } : {})
    })
  const claude =
    await (opts.claude ??
    (opts.config.llmRunnerClaudeUrl
      ? runner('claude', opts.config.llmRunnerClaudeUrl)
      : unconfiguredLlmClient()))
  const codex =
    await (opts.codex ??
    (opts.config.llmRunnerCodexUrl
      ? runner('codex', opts.config.llmRunnerCodexUrl)
      : unconfiguredLlmClient()))
  registerStudioGraph(app, db, {
    claude, codex, deployment, runnerFs: runnerFs ?? undefined,
    chatModels: opts.config.chatModels, chatTextOnly: opts.config.chatTextOnly,
    browserMcpEnabled: opts.config.readerMode !== 'off',
    webEnabled: !!(opts.config.webService || opts.config.modelApiWeb),
    isAgentOnline: id => agentRegistry.isOnline(id)
  })
  // Auxiliary model calls have no Billing admission; public chat keeps only accounted turns.
  conversationSummary = opts.config.chatTextOnly === true ? undefined : createConversationSummaryService({
    db,
    // Prefer Codex; retry failed chunks once through the other configured runner.
    client: opts.codex || opts.config.llmRunnerCodexUrl ? codex : claude,
    model: opts.codex || opts.config.llmRunnerCodexUrl ? 'gpt-6-luna' : 'haiku',
    fallback: (opts.codex || opts.config.llmRunnerCodexUrl) && (opts.claude || opts.config.llmRunnerClaudeUrl)
      ? { client: claude, model: 'haiku' } : undefined,
    publish: async (userId, conversation) => {
      frames.publish(await clientEvent(db, userId, { t: 'chat.conversation', conversation }), userId)
    }
  })
  // Файловые темы docs/kb — раздел «Использование» (общий для всех); поверх них
  // ScopedKnowledgeBase добавляет статьи из БД (персональные и проектные) и
  // решает, что кому видно.
  const fileKb = opts.kbService ?? new ModuleKnowledgeBaseService({
    root: opts.config.kbRoot, dataDir: opts.config.dataDir,
    sources: readKbSources(opts.config.dataDir, opts.config.kbModules),
    credentials: opts.kbCredentials ?? gitStoreCredentials(opts.config.githubToken),
    refreshMs: opts.config.kbRefreshMs,
    managedByEnv: opts.config.kbModules !== undefined
  })
  if (fileKb instanceof ModuleKnowledgeBaseService) {
    // Owner modules clone and index GitHub repositories; tests and local servers skip them unless enabled.
    if (opts.config.kbOwnerModules) {
      try { await fileKb.reconcileModules() }
      catch { app.log.warn('KB module reconciliation failed') }
    }
    fileKb.start()
    app.addHook('onClose', async () => fileKb.close())
  }
  const kb = new ScopedKnowledgeBase(fileKb, db)
  app.decorate('kbRpc', createLocalKbRpc(kb, db, opts.config.kbToolEnabled))
  // Телеметрия обращений к БЗ: одна на процесс (как реестр ходов) — её события
  // рассылаются всем соединениям пользователя, а строки живут в БД.
  const kbUsage = opts.kbUsage ?? createKbUsageTracker({ db })
  registerUiPerformanceRoutes(app)
  registerKbRoutes(app, kb, { db, toolEnabled: opts.config.kbToolEnabled,
    reconcileModules: fileKb instanceof ModuleKnowledgeBaseService ? () => fileKb.reconcileModules() : undefined })

  // Входящий Anthropic Messages API для подключения внешнего Claude Code CLI.
  // Авторизация клиента намеренно отсутствует: маршрут предназначен для закрытой сети.
  registerAnthropicGateway(app, {
    enabled: opts.config.chatTextOnly !== true,
    backend: opts.config.claudeGatewayBackend,
    codex: await codex,
    upstreamUrl: opts.config.claudeGatewayUpstreamUrl,
    upstreamApiKey: opts.config.claudeGatewayUpstreamKey,
    authMode: opts.config.claudeGatewayAuthMode,
    modelMap: opts.config.claudeGatewayModelMap
  })

  // Машины-агенты: MCP-мост для проброса Bash (реестр и роуты машин — в модуле машин выше).
  // Секрет MCP: в режиме remote общий с процессом Make (он проверяет им scope-токены), иначе — свой на процесс.
  const mcpSecret = opts.config.mcpSecret || randomBytes(16).toString('hex')
  const remoteFileBroker = new RemoteFileBroker()
  const deployTrigger = opts.deployTrigger ?? (opts.config.deployApiSocket
    ? new UnixDeployClient(opts.config.deployApiSocket)
    : undefined)
  // Лимиты ответов инструментов моста — из настроек CI, на каждый вызов: они
  // режут размер контекста хода, а его цена = контекст × число запросов.
  const ttsClient = opts.ttsClient ?? new RemoteTtsClient({ baseUrl: opts.config.ttsRunnerUrl ?? 'http://127.0.0.1:8791', token: opts.config.ttsRunnerToken ?? '', fetch: managedTts?.fetchImpl })
  registerRemoteBashMcp(
    app,
    agentRegistry,
    mcpSecret,
    async () => ciToolOutputLimits(await db.ci.getCiSettings()),
    // Машины проекта для адресации операций (query `project` дописывает
    // отправитель хода — turns.ts у чата, modelHooks.ts у CI-рана).
    async (projectId) => await db.machines.listProjectMachines(projectId),
    (token) => remoteFileBroker.get(token),
    commandGate,
    opts.historicalEvidence ? new HistoricalEvidence(opts.historicalEvidence,
      async (userId, projectId) => (await db.projects.getProject(userId, projectId)) !== null) : undefined,
    {
      // Raw routes are supplied by the Make owner package. Older packages expose no transfers.
      available: async (conversationId) => {
        if (app.hasRoute({ method: 'GET', url: '/api/make/:id/files/raw' }) &&
          app.hasRoute({ method: 'PUT', url: '/api/make/:id/files/raw' })) return true
        // A remote Make uses a wildcard proxy, so probe an existing file through the same authority.
        if (!makeRemote) return false
        try {
          const userId = await db.chat.conversationOwner(conversationId)
          const file = (await make.service.listFiles(conversationId))[0]
          if (!userId || !file) return false
          const url = '/api/make/' + encodeURIComponent(conversationId) + '/files/raw?path=' + encodeURIComponent(file.path)
          return makeRequests.run(userId, 'GET', url, async authorization =>
            (await app.inject({ method: 'GET', url, headers: { authorization } })).statusCode === 200)
        } catch { return false }
      },
      read: async (conversationId, path) => {
        const userId = await db.chat.conversationOwner(conversationId)
        if (!userId) throw new Error('Conversation unavailable')
        const url = '/api/make/' + encodeURIComponent(conversationId) + '/files/raw?path=' + encodeURIComponent(path)
        return makeRequests.run(userId, 'GET', url, async authorization => {
          const response = await app.inject({ method: 'GET', url, headers: { authorization } })
          if (response.statusCode !== 200) throw new Error('Make raw read failed: ' + response.statusCode)
          return response.rawPayload.toString('base64')
        })
      },
      write: async (conversationId, path, dataBase64, turn) => {
        const userId = await db.chat.conversationOwner(conversationId)
        if (!userId) throw new Error('Conversation unavailable')
        const url = '/api/make/' + encodeURIComponent(conversationId) + '/files/raw?path=' + encodeURIComponent(path) +
          (turn ? '&turn=' + encodeURIComponent(turn) : '')
        await makeRequests.run(userId, 'PUT', url, async authorization => {
          const response = await app.inject({ method: 'PUT', url, headers: { authorization, 'content-type': 'application/octet-stream' },
            payload: Buffer.from(dataBase64, 'base64') })
          if (response.statusCode < 200 || response.statusCode >= 300) throw new Error('Make raw write failed: ' + response.statusCode)
        })
      }
    },
    async (token, conversationId, path) => {
      const scope = remoteFileBroker.scope(token)
      if (!fileStorage || !scope || scope.conversationId !== conversationId) throw new Error('forbidden')
      return readChatImageBytes({ db, storage: fileStorage }, scope, path, MAKE_FILE_MAX_BYTES)
    },
    { db, ttsClient, prodAgentId: process.env.VC_OPERATOR_PROD_AGENT_ID?.trim(), scope: token => remoteFileBroker.scope(token),
      vitestLimit: async machineId => kanban.service.runs.vitestLimit?.(machineId) }
  )
  // Консоль с ассистентом (mcp__console__*): ход адресуется query `conv`, а
  // инструменты пишут/читают ту же живую PTY-сессию, что видит пользователь.
  registerConsoleMcp(app, agentRegistry, mcpSecret, { db, scope: token => remoteFileBroker.scope(token) })
  const gitWorkspaces: GitWorkspaceService = new GitWorkspaceService({
    db,
    getStand: (user, project, stand) => makeProjectAdapters.getStand(user, project, stand),
    runtime: {
      exec: (agentId, command, timeoutMs, signal, meta) => agentRegistry.exec(agentId, command, timeoutMs, signal, meta),
      fsRead: (agentId, path) => agentRegistry.fsRead(agentId, path),
      fsWrite: (agentId, path, dataBase64) => agentRegistry.fsWrite(agentId, path, dataBase64),
      isOnline: (agentId) => agentRegistry.isOnline(agentId),
      policyOf: (agentId) => agentRegistry.policyOf(agentId),
      platformOf: (agentId) => agentRegistry.platformOf(agentId),
      nameOf: (agentId) => agentRegistry.nameOf(agentId)
    },
    gate: commandGate
  })
  // Make (mcp__make__*): файлы проекта разговора в <dataDir>/make/<conv>; изменения
  // уходят владельцу кадром make.changed. Ядро и Make видят друг друга только через
  // порты MakeCore / MakeService (docs/plans/make-standalone.md): здесь — единственная
  // точка, где Make получает доступ к данным чата, канбана и машин.
  const makeProjectAdapters = new MakeProjectAdapters({
    db, git: gitWorkspaces, kanbanUrl: opts.config.kanbanMode === 'remote' ? opts.config.kanbanUrl : undefined,
    machines: agentRegistry, previews: projectPreviews,
    previewAccess: proxyPorts(opts.config.standProxyPorts).length ? makeStandPreviewAccess(
      standProxy, opts.config.standProxyPublicHost || (opts.config.publicUrl ? new URL(opts.config.publicUrl).host : 'localhost')) : undefined,
    authority: makeRequests, fetchImpl: opts.makeKanbanFetch,
    boardChanged: projectId => kanban.service.board.changed(projectId),
    readDesignFile: async (userId, conversationId, path) => {
      const url = '/api/make/' + encodeURIComponent(conversationId) + '/file?path=' + encodeURIComponent(path)
      return makeRequests.run(userId, 'GET', url, async authorization => {
        // Injection uses the same authenticated route/proxy in embedded and remote modes.
        const response = await app.inject({ method: 'GET', url, headers: { authorization } })
        if (response.statusCode !== 200) projectModeError(response.statusCode, 'make_design_file_unavailable')
        const file = response.json() as { content?: unknown }
        if (typeof file.content !== 'string') projectModeError(502, 'invalid_make_file_response')
        return file.content
      })
    }
  })
  registerStandDeliveryRoutes(app, new StandDeliveries({
    db, git: gitWorkspaces, stands: makeProjectAdapters, machines: agentRegistry,
    coordinator: new StandDeliveryCoordinator(opts.standDeliveryIntegration, opts.standDeliveryFetch)
  }))
  // Headed «Открыть в отдельном окне» on the user's own machine (see makeBridge/machineWindowRunner.ts).
  const machineWindowRunners = new MachineWindowRunners({
    expectedVersion: opts.config.browserWindowRunnerVersion,
    listOwnedAgentIds: async (userId) => (await db.machines.listAgents(userId)).map((agent) => agent.id),
    isOnline: (agentId) => agentRegistry.isOnline(agentId),
    telemetryOf: (agentId) => agentRegistry.telemetryOf(agentId),
    fsRead: (agentId, path) => agentRegistry.fsRead(agentId, path),
    http: (agentId, request) => agentRegistry.http(agentId, request)
  })
  machineWindowRunners.register(app)
  const windowPreparation = new WindowPreparation({
    machines: agentRegistry,
    owned: async user => (await db.machines.listAgents(user)).map(agent => agent.id),
    defaultId: async user => (await db.settings.getSettings(user)).defaultAgentId,
    release: opts.config.browserWindowRunnerVersion && opts.config.browserWindowRunnerArchiveUrl
      ? { version: opts.config.browserWindowRunnerVersion, url: opts.config.browserWindowRunnerArchiveUrl } : undefined,
    publish: (user, status) => frames.publish({ t: 'browser.window.status', ...status }, user),
  })
  const pendingWindowStarts = new Map<string, symbol>()
  app.addHook('onClose', async () => { pendingWindowStarts.clear(); windowPreparation.close() })
  app.get<{ Querystring: { machineId?: string } }>('/api/browser/window-status', async (req, reply) => {
    const id = req.query.machineId
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' })
    if (!id) return reply.code(400).send({ error: 'machine_id_required' })
    if (!(await db.machines.listAgents(req.user.name)).some(agent => agent.id === id))
      return reply.code(404).send({ error: 'machine_not_found' })
    return windowPreparation.status(req.user.name, id) ?? { status: 'idle', machineId: id }
  })
  const startMachineWindow = async (req: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply): Promise<boolean> => {
    const closing = /^\/api\/browser\/([^/?]+)(?:\?|$)/.exec(req.url)
    if (req.method === 'DELETE' && closing && req.user) pendingWindowStarts.delete(req.user.name + ':' + decodeURIComponent(closing[1]!))
    const match = /^\/api\/browser\/([^/?]+)\/start(?:\?|$)/.exec(req.url)
    if (req.method !== 'POST' || !match || !req.user || !browserRunner) return false
    let body: { window?: { url?: unknown; machineId?: string }; viewport?: unknown }
    try { body = Buffer.isBuffer(req.body) ? JSON.parse(req.body.toString('utf8') || '{}') : (req.body ?? {}) as typeof body } catch { return false }
    if (!body || typeof body !== 'object') return false
    const url = typeof body.window?.url === 'string' ? body.window.url : ''
    if (!/^https?:\/\//i.test(url)) return false
    const user = req.user.name
    const id = decodeURIComponent(match[1]!)
    const conversation = await db.chat.getConversation(user, id)
    if (conversation?.assistantKind !== 'playwright-reader' || !await userHasCapability(db, user, 'playwright-reader.use')) return false
    const machine = await machineWindowRunners.find(user)
    if (!machine) {
      const preparation = await windowPreparation.prepare(user, typeof body.window?.machineId === 'string' ? body.window.machineId : undefined)
      if (!preparation) return false
      const key = user + ':' + id
      const pending = Symbol()
      pendingWindowStarts.set(key, pending)
      void preparation.completion.then(async ready => {
        if (pendingWindowStarts.get(key) !== pending) return
        pendingWindowStarts.delete(key)
        if (!ready || !await db.chat.getConversation(user, id) || !await userHasCapability(db, user, 'playwright-reader.use')) return
        const runner = await machineWindowRunners.find(user, preparation.status.machineId)
        if (!runner) throw new Error('machine_window_runner_unavailable')
        await browserRunner.start({ sessionId: id, userKey: user, conversationKey: id, profileMode: 'persistent', window: { url },
          upstream: machineWindowRunners.upstreamFor(runner, runnerFacingBase) } as Parameters<typeof browserRunner.start>[0])
      }).catch(() => frames.publish({ t: 'browser.window.status', status: 'error', machineId: preparation.status.machineId,
        machineName: preparation.status.machineName, phase: 'error', percent: 100, message: 'machine_window_open_failed' }, user))
      reply.code(202).send(preparation.status)
      return true
    }
    pendingWindowStarts.delete(user + ':' + id)
    try {
      reply.send(await browserRunner.start({ sessionId: id, userKey: user, conversationKey: id, profileMode: 'persistent', window: { url },
        upstream: machineWindowRunners.upstreamFor(machine, runnerFacingBase) } as Parameters<typeof browserRunner.start>[0]))
    } catch (error) {
      const status = typeof (error as { status?: unknown }).status === 'number' ? (error as { status: number }).status : 502
      reply.code(status).send({ error: 'browser_runner', message: error instanceof Error ? error.message : 'machine window failed' })
    }
    return true
  }
  registerGithubRoutes(app, github)
  registerMakeDesktopRoutes(app, opts.makeDesktop)
  registerCliInstallRoutes(app, opts.config.publicUrl)
  const makeCore = new LocalMakeCore({
    github,
    db,
    git: gitWorkspaces,
    standPreview: (user, project, operation) => makeProjectAdapters.standPreview(user, project, operation),
    makeStand: (user, conversation, operation) => makeProjectAdapters.makeStand(user, conversation, operation),
    userStand: (user, operation) => userStands.userStand(user, operation),
    standWindowStatus: async window => {
      try {
        const status = await browserRunner?.command(window.sessionId, { requestId: randomUUID(), incarnation: '', actor: 'assistant', command: { type: 'status' } })
        return { ready: !!status && 'state' in status && status.state === 'ready' }
      } catch { return { ready: false } }
    },
    closeStandWindow: async window => { await browserRunner?.stop(window.sessionId).catch(() => undefined) },
    openStandWindow: async (user, conversationId, standId, url, current) => {
      if (!await userHasCapability(db, user, 'playwright-reader.use'))
        throw Object.assign(new Error('playwright_reader_forbidden'), { statusCode: 403 })
      const makeConversation = await db.chat.getConversation(user, conversationId)
      if (!makeConversation || makeConversation.assistantKind !== 'make')
        throw Object.assign(new Error('conversation_not_found'), { statusCode: 404 })
      const title = `Make window · ${conversationId.slice(0, 8)}`
      let reader = current?.sessionId ? await db.chat.getConversation(user, current.sessionId) : null
      if (reader?.assistantKind !== 'playwright-reader') reader = null
      if (!reader && makeConversation.makeBrowserSessionId) {
        const bound = await db.chat.getConversation(user, makeConversation.makeBrowserSessionId)
        if (bound?.assistantKind === 'playwright-reader') reader = bound
      }
      if (!reader) {
        reader = (await db.chat.listConversations(user, {
          scope: 'playwright-reader', ...(makeConversation.tenantId ? { tenantId: makeConversation.tenantId } : {}), limit: 50
        })).find(item => item.assistantKind === 'playwright-reader' && item.title === title) ?? null
      }
      if (!reader) {
        reader = await db.chat.createConversation(user, title, 'playwright-reader', null, 'playwright-reader', makeConversation.tenantId)
      }
      if (!reader || !browserRunner)
        throw Object.assign(new Error('playwright_reader_unavailable'), { statusCode: 503 })
      let machineRunner = await machineWindowRunners.find(user)
      if (!machineRunner) {
        let standMachine = parseUserStandId(standId)?.machineId ?? ProjectPreviews.agentOf(standId)
        if (!standMachine && makeConversation.projectId) {
          standMachine = (await makeProjectAdapters.getStand(user, makeConversation.projectId, standId).catch(() => null))?.machineId ?? null
        }
        const preparation = await windowPreparation.prepare(user, standMachine)
        if (preparation && await preparation.completion) machineRunner = await machineWindowRunners.find(user, preparation.status.machineId)
      }
      const started = await browserRunner.start({ sessionId: reader.id, userKey: user, conversationKey: reader.id, window: { url },
        ...(machineRunner ? { upstream: machineWindowRunners.upstreamFor(machineRunner, runnerFacingBase) } : {}) } as Parameters<typeof browserRunner.start>[0])
      if (started.state !== 'ready') throw Object.assign(new Error('browser_window_not_ready'), { statusCode: 503 })
      await db.chat.setConversationMakeBrowserSession(user, conversationId, reader.id)
      return {
        standId, url, sessionId: reader.id,
        previousSessionId: current ? current.previousSessionId : makeConversation.makeBrowserSessionId ?? null,
      }
    },
    transferTask: (user, args) => makeProjectAdapters.createTransferTask(user, args),
    // boardChanged — ленивая ссылка: канбан собирается ниже, а зовут её уже в запросе.
    boardChanged: (projectId) => kanban.service.board.changed(projectId),
    // Чтение репозитория проекта: файловый мост машины только на чтение —
    // Make копирует файлы к себе, но в общую копию проекта не пишет.
    machineFs: {
      list: (agentId, path) => agentRegistry.fsList(agentId, path),
      read: (agentId, path) => agentRegistry.fsRead(agentId, path),
      isOnline: (agentId) => agentRegistry.isOnline(agentId)
    }
  })
  const makeRemote = opts.config.makeMode === 'remote'
  if (makeRemote && !(opts.config.makeUrl && (managedMake || opts.config.internalToken) && opts.config.mcpSecret)) {
    throw new Error('VC_MAKE_MODE=remote требует VC_MAKE_URL, VC_INTERNAL_TOKEN и VC_MCP_SECRET')
  }
  // В remote MCP Make слушает процесс Make: исполнителю нужен его адрес, а не адрес ядра.
  const makeMcpBaseUrl = makeRemote
    ? `${(opts.config.makeMcpPublicBase ?? opts.config.makeUrl!).replace(/\/+$/, '')}${MAKE_MCP_PATH}?k=${mcpSecret}`
    : buildPublicMcpUrl(opts.config, MAKE_MCP_PATH, mcpSecret)
  // External Make (`make=https://…` in VC_APPLICATIONS) with a service credential: prompt context, files and statistics
  // come from the shared service for this core; its events arrive on /internal/make/events with a ticket delegation.
  const makeExternalUrl = externalApplicationUrl('make')
  const makeServiceToken = ticketOptions.serviceTokens?.make
  const makeExternal = !!(makeExternalUrl && makeServiceToken)
  const make: { service: MakeService; hub: MakeHub; register?: (app: FastifyInstance) => void } = makeExternal
    ? externalMake(makeExternalUrl!, makeServiceToken!)
    : opts.config.makeMode === 'off' ? disabledMake() : makeRemote
    ? createRemoteMake({ makeUrl: opts.config.makeUrl!, token: managedMake?.token ?? opts.config.internalToken!, fetchImpl: managedMake?.fetchImpl, mcpSecret, mcpBaseUrl: makeMcpBaseUrl })
    : createMakeModule({ dataDir: opts.config.dataDir, mcpSecret, mcpBaseUrl: makeMcpBaseUrl, core: makeCore })
  make.register?.(app)
  // Стенд доступен и напрямую портом ядра, минуя Caddy, — пути Make ядро переправляет в его процесс само.
  if (makeRemote) registerMakeProxy(app, { makeUrl: opts.config.makeUrl!, fetchImpl: managedMake?.publicFetchImpl,
    ...(ticketApplications('make') && ticketOptions.serviceTokens?.make ? {
      prepareHeaders: (req, headers) => {
        // Only Core's authenticated request user can mint an application delegation.
        for (const name of ['authorization', 'cookie', 'x-vc-csrf', 'x-sislexa-core-id', 'x-sislexa-delegation', 'x-sislexa-mcp-token', 'x-sislexa-tenant-id']) headers.delete(name)
        if (!req.user) return
        headers.set('authorization', `Bearer ${ticketOptions.serviceTokens!.make}`)
        headers.set('x-sislexa-core-id', deployment.coreId)
        headers.set('x-sislexa-delegation', ticketStore.delegations.issue({
          applicationId: 'make', coreId: deployment.coreId, userId: req.user.name,
          tenantId: req.user.account?.tenantId ?? null, sid: null, expiresAt: Date.now() + 5 * 60_000,
        }).token)
      },
    } : {}),
  })
  // Канбан отдельным процессом: общая база (Postgres), пути канбана ядро переправляет туда, состояние
  // машин/KB/виджета отдаёт по `/internal/*`, ленты событий принимает обратно (docs/plans/kanban-service.md).
  const kanbanRemote = opts.config.kanbanMode === 'remote'
  if (kanbanRemote && !(opts.config.kanbanUrl && opts.config.internalToken && opts.config.mcpSecret)) {
    throw new Error('VC_KANBAN_MODE=remote требует VC_KANBAN_URL, VC_INTERNAL_TOKEN и VC_MCP_SECRET')
  }
  if (kanbanRemote && !opts.config.dbUrl && !opts.db) throw new Error('VC_KANBAN_MODE=remote требует общую базу VC_DB_URL (Postgres)')
  // Снимок «что открыто» у виджета и мост в браузер: состояние ядра, которое mcp__kanban__* читает через
  // порт `KanbanCore.widgets`; сам MCP канбана регистрирует кластер.
  registerUniversalSearch(app, db, kb, make.service)
  const widgetContexts = new WidgetContextStore()
  const widgetUiRelay = new WidgetUiRelay()
  const imageStudioCore = new LocalImageStudioCore({
    db, client: codex, chatModels: opts.config.chatModels, generationEnabled: opts.config.chatTextOnly !== true, generationCwd: opts.imageGenerationWorkdir,
    readGenerated: async (userId, path) => {
      if (runnerFs) {
        const remote = await runnerFs.readFile(userId, path)
        if (remote) return remote
      }
      const local = readCoreUserFile(path, opts.config.dataDir, userId)
      return local.ok ? local.file : null
    }
  })
  const imageStudioRemote = opts.config.imageStudioMode === 'remote'
  if (imageStudioRemote && !(opts.config.imageStudioUrl && (managedStudio || opts.config.internalToken) && opts.config.mcpSecret)) {
    throw new Error('VC_IMAGE_STUDIO_MODE=remote требует VC_IMAGE_STUDIO_URL, VC_INTERNAL_TOKEN и VC_MCP_SECRET')
  }
  const imageStudioMcpBaseUrl = imageStudioRemote
    ? `${opts.config.imageStudioUrl!.replace(/\/+$/, '')}${IMAGE_STUDIO_MCP_PATH}?k=${mcpSecret}`
    : buildPublicMcpUrl(opts.config, IMAGE_STUDIO_MCP_PATH, mcpSecret)
  // В remote ядро не открывает файлы галерей: единственный владелец — процесс студии.
  const imageStudio = opts.config.imageStudioMode === 'off' ? { service: disabledImageStudio } : imageStudioRemote
    ? { service: createRemoteImageStudio({ studioUrl: opts.config.imageStudioUrl!, token: managedStudio?.token ?? opts.config.internalToken!, fetchImpl: managedStudio?.fetchImpl }) }
    : createImageStudioModule({ dataDir: opts.config.dataDir, core: imageStudioCore, mcpSecret })
  if ('register' in imageStudio) imageStudio.register(app)
  if (imageStudioRemote) registerImageStudioProxy(app, { studioUrl: opts.config.imageStudioUrl!, fetchImpl: managedStudio?.publicFetchImpl })

  // Инструменты БЗ для модели (mcp__kb__*): тот же секрет процесса, ход
  // адресуется токеном ?turn= (его выдаёт и снимает TurnManager).
  const releaseBridge = opts.config.kanbanMode === 'remote' && opts.config.kanbanUrl
    ? new ReleaseBridge(db, opts.config.kanbanUrl) : undefined
  const operatorConfirmations = new OperatorConfirmations()
  // When the GitHub App cannot reach a repository, the operator uses this deployment's release token.
  const releaseToken = (error: unknown): { token: string } => {
    const token = process.env.VC_GITHUB_TOKEN?.trim()
    if (!token) throw error
    return { token }
  }
  registerKbMcp(app, {
    releaseBridge,
    kb,
    secret: mcpSecret,
    usage: kbUsage,
    db,
    viewOf: async (entry) => ({ ...(await kbViewOf(db, entry.userId)), ...(entry.projectId ? { projectId: entry.projectId } : {}) }),
    agents: {
      isOnline: (agentId) => agentRegistry.isOnline(agentId),
      versionOf: (agentId) => agentRegistry.versionOf(agentId),
      platformOf: (agentId) => agentRegistry.platformOf(agentId)
    },
    deployTrigger,
    operator: {
      chats: () => operatorChats,
      confirmations: operatorConfirmations,
      userTurns: operatorId => turnManager.userTurns(operatorId),
      holdStarts: () => turnManager.holdStarts(),
      notifyShip: (userId, conversationId, message) => turnManager.notifyShip(userId, conversationId, message),
      health: healthSnapshot,
      applications: () => applicationVersions.snapshot(),
      repositories: () => readApplicationRepositories(),
      // The GitHub App when it can read the repository, otherwise the release token of this deployment.
      github: {
        readToken: async (repository: string) => github.readToken(repository).catch(error => releaseToken(error)),
        pullRequestToken: async (repository: string) => github.pullRequestToken(repository).catch(error => releaseToken(error))
      },
      lab: {
        start: async (userId: string, body: unknown) => {
          if (!labStart) return { error: { error: 'lab_unavailable' } }
          const checked = await checkLabSpec(db, userId, body, 'start', lab.rolesEnabled)
          return 'error' in checked ? { error: checked.error } : await labStart(userId, checked.spec)
        },
        view: (userId: string, experimentId: string) => labExperimentView(db, userId, experimentId),
        latest: async (userId: string) => (await db.chat.listLabExperiments(userId))[0]?.id ?? null
      },
      ...(fileStorage ? { storage: fileStorage as unknown as NonNullable<OperatorDeps['storage']> } : {}),
      ...(process.env.VC_OPERATOR_PROD_AGENT_ID?.trim() ? { prodAgentId: process.env.VC_OPERATOR_PROD_AGENT_ID.trim() } : {}),
      ...(process.env.VC_OPERATOR_CONFIRMATIONS === '1' ? { requireConfirmations: true } : {}),
      ...(process.env.VC_OPERATOR_RUNNER_AGENT_ID?.trim() ? { runnerAgentId: process.env.VC_OPERATOR_RUNNER_AGENT_ID.trim() } : {}),
      ...(process.env.VC_OPERATOR_MODELS_AGENT_ID?.trim() ? { modelsAgentId: process.env.VC_OPERATOR_MODELS_AGENT_ID.trim() } : {}),
      machines: {
        exec: (agentId, command, timeoutMs, meta) => agentRegistry.exec(agentId, command, timeoutMs, undefined, meta),
        setMedia: (userId, id, remoteMedia) => applyAgentPolicy(db, agentRegistry, userId, id, { remoteMedia }),
        update: (userId, agentId) => updateOwnedAgent(db, agentRegistry, userId, agentId, { operatorPublicUrl: opts.config.publicUrl ?? '' }),
        canUse: (userId, agentId, projectId) => db.machines.canUseAgent(userId, agentId, projectId),
        isOnline: agentId => agentRegistry.isOnline(agentId)
      },
      // Make owns the stand list of a conversation; Core reads it through Make's own routes as the user.
      restartMakeStand: async (userId, conversationId, id, binding) => {
        const request = (method: 'GET' | 'POST', path: string, payload?: Record<string, string>) => {
          const url = `/api/make/${encodeURIComponent(conversationId)}/${path}`
          return makeRequests.run(userId, method, url, async authorization => {
            const response = await app.inject({ method, url, headers: { authorization }, payload })
            if (response.statusCode >= 300) throw new Error(`Make ${path} HTTP ${response.statusCode}`)
            const state = response.json() as Record<string, unknown>
            if (state.status === 'failed' || state.phase === 'failed') throw new Error(String(state.error ?? 'stand_failed'))
            return state
          })
        }
        if (binding !== null) {
          const { standId, hostProjectId } = binding as Record<string, unknown>
          if (typeof standId !== 'string' || typeof hostProjectId !== 'string') throw new Error('missing_binding')
          const op = { op: 'status', standId, hostProjectId } as const
          const restarted = await makeProjectAdapters.makeStand(userId, conversationId, op, true)
          if (restarted.phase === 'failed') throw new Error(restarted.error ?? 'restart_failed')
          const state = await request('POST', 'stand', op)
          return { restarted: true, status: state.phase,
            ...(typeof state.previewUrl === 'string' ? { url: state.previewUrl } : {}) }
        }
        const path = 'stands/' + encodeURIComponent(id)
        await request('POST', path + '/stop')
        await request('POST', path + '/start')
        const state = await request('GET', path + '/status')
        return { restarted: state.status !== 'stopped', status: state.status,
          ...(typeof state.url === 'string' ? { url: state.url } : {}) }
      },
      makeStands: async (userId, conversationId) => {
        const read = (path: string) => {
          const url = `/api/make/${encodeURIComponent(conversationId)}/${path}`
          return makeRequests.run(userId, 'GET', url, async authorization => {
            const response = await app.inject({ method: 'GET', url, headers: { authorization } })
            return response.statusCode === 200 ? response.json() as unknown : null
          })
        }
        const list = await read('stands')
        if (!list) throw new Error('make_stands_unavailable')
        // The bound stand state lists the component checkouts; absent for conversations without a project stand.
        return { list, bound: await read('stand').catch(() => null) }
      }
    }
  })
  registerStudioRuns(app, db, mcpSecret, () => {
    if (opts.config.chatTextOnly) return 'text_only'
    if (opts.config.chatModelApi && !toolTransitClient?.available()) return 'transit_unavailable'
    return 'ready'
  }, () => ({
    make: makeExternal || opts.config.makeMode !== 'off',
    kanban: kanbanRemote || Boolean(kanbanExternalUrl && kanbanServiceToken)
  }))
  registerHistoryMcp(app, { db, secret: mcpSecret, storage: fileStorage, machines: agentRegistry,
    // Read per call: the recognition client is created further below.
    speech: { translate: { url: opts.config.translateRunnerUrl, token: opts.config.translateRunnerToken },
      tts: ttsClient, stt: () => sttClient, sttModel: () => machineWhisperModel() } })
  // Действия веб-превью (mcp__browser__*): relay «сервер → клиенты пользователя»,
  // сессии WS подписываются на подключении; сам MCP собирает модуль ридера ниже.
  const previewRelay = opts.previewRelay ?? new PreviewActionRelay()
  // Playwright Reader: REST-оркестрация изолированного Chromium в browser-runner.
  // Клиент создаётся, только если задан адрес раннера; иначе роуты отвечают 501.
  const browserRunner = opts.browserRunner ?? (opts.config.browserRunnerUrl && opts.config.browserRunnerToken
    ? createBrowserRunnerClient({ baseUrl: opts.config.browserRunnerUrl, token: opts.config.browserRunnerToken })
    : undefined)
  // Кадры браузерной проверки задач: файл на диске, в ленте рана — ссылка.
  const browserShotsRoot = join(opts.config.dataDir, 'ci-browser-shots')
  registerBrowserShotRoutes(app, { db, shotsRoot: browserShotsRoot })
  // Кадры проверки живут короче снимков вердикта: их за ран много, а смысл
  // они имеют, пока лента этого рана кому-то интересна.
  const sweepBrowserCheckShots = async (): Promise<void> => {
    try { sweepBrowserShots({ root: browserShotsRoot, knownRunIds: await db.ci.ciRunIds(), maxAgeMs: 7 * 24 * 60 * 60_000 }) }
    catch (error) { app.log.warn({ error }, 'browser check shot sweep failed') }
  }
  await sweepBrowserCheckShots()
  const browserShotSweepTimer = setInterval(sweepBrowserCheckShots, 24 * 60 * 60_000)
  browserShotSweepTimer.unref?.()
  app.addHook('onClose', async () => clearInterval(browserShotSweepTimer))

  const remoteBashMcpBaseUrl = buildPublicMcpUrl(opts.config, REMOTE_BASH_MCP_PATH, mcpSecret)
  const kbMcpBaseUrl = buildPublicMcpUrl(opts.config, KB_MCP_PATH, mcpSecret)
  const webGrant = opts.config.webService ? registerWebMcp(app,
    buildPublicMcpUrl(opts.config, WEB_PATH, mcpSecret), opts.config.webService,
    (user, limit) => db.llm.reserveWebCall(user, limit)) : undefined
  const historyMcpBaseUrl = buildPublicMcpUrl(opts.config, HISTORY_MCP_PATH, mcpSecret)
  // Web Reader отдельным процессом: MCP «browser» слушает он — исполнителю нужен его адрес (docs/plans/web-reader-service.md).
  const readerRemote = opts.config.readerMode === 'remote'
  if (readerRemote && !(opts.config.readerUrl && (managedReader || opts.config.internalToken) && opts.config.mcpSecret)) throw new Error('VC_READER_MODE=remote требует VC_READER_URL, VC_INTERNAL_TOKEN и VC_MCP_SECRET')
  const previewMcpBaseUrl = previewMcpBaseUrlOf(opts.config, mcpSecret)
  const consoleMcpBaseUrl = buildPublicMcpUrl(opts.config, CONSOLE_MCP_PATH, mcpSecret)
  // MCP канбана слушает процесс канбана: исполнителю нужен его адрес, а не адрес ядра.
  const kanbanMcpBase = (opts.config.kanbanMcpPublicBase ?? opts.config.kanbanUrl ?? '').replace(/\/+$/, '')
  const kanbanMcpBaseUrl = kanbanRemote ? `${kanbanMcpBase}${KANBAN_MCP_PATH}?k=${mcpSecret}` : undefined

  // «Исследовать проект»: модель на машине проекта сверяет статьи раздела
  // «Разработка проекта» с кодом. Живёт рядом с MCP-мостом — ей нужен тот же
  // remote-bash, что и ходам модели.
  registerKbResearchRoutes(
    app,
    db,
    opts.config.chatTextOnly === true ? undefined : new KbResearchManager({
      db,
      claude: await claude,
      codex: await codex,
      mcpBaseUrl: remoteBashMcpBaseUrl,
      agentNameOf: (agentId) => agentRegistry.nameOf(agentId)
    })
  )

  // Админ-страница пользователей (роуты под guard requireAdmin).
  // Админка отдельным процессом: ядро переправляет `/api/admin/*` (кроме типов проектов — они у канбана), а деплой и
  // уведомления об отзыве сессий отдаёт по `/internal/admin/rpc`.
  const adminRemote = opts.config.adminMode === 'remote'
  if (adminRemote && !(opts.config.adminUrl && opts.config.internalToken && opts.config.mcpSecret)) throw new Error('VC_ADMIN_MODE=remote требует VC_ADMIN_URL, VC_INTERNAL_TOKEN и VC_MCP_SECRET')
  if (adminRemote) registerServiceProxy(app, { name: 'admin', baseUrl: opts.config.adminUrl!, prefixes: ['/api/admin'],
    ...(oauth ? { prepareHeaders: (req, headers) => {
      if (!req.authUser) throw new Error('Identity authentication required')
      headers.set('authorization', `Bearer ${req.authUser.accessToken}`)
      headers.delete('cookie')
    } } : {}) })
  else registerAdminRoutes(app, db, agentRegistry, deployTrigger, make.service, mailer, opts.config.publicUrl, sessionHub, fileStorage, opts.config.oauth ? opts.config.fileStorage?.url : undefined)

  registerTestPlanRoute(app, { defaultBuild: localApplication(deployment, 'make') ? 'full' : 'minimal' })

  // Проекты + канбан-доска (членство в проекте) + живой board.changed по WS.
  // Модель Whisper — общий машинный ресурс (файлы моделей одни на сервер), поэтому
  // её выбор берём у канонического пользователя (admin), а не per-user.
  const machineWhisperModel = async (): Promise<WhisperModel> => (await db.settings.getSettings('admin')).whisperModel

  const sttClient = opts.sttClient ?? (opts.config.sttRunnerUrl && opts.config.sttRunnerToken
    ? new RemoteSttClient({ baseUrl: opts.config.sttRunnerUrl, token: opts.config.sttRunnerToken, connectTimeoutMs: opts.config.sttRunnerConnectTimeoutMs, fetchImpl: managedStt?.fetchImpl, connection: managedStt ? () => component!.connection('stt-runner') : undefined })
    : undefined)
  const ttsConfigured = Boolean(opts.ttsClient || (opts.config.ttsRunnerUrl && opts.config.ttsRunnerToken))
  let ttsRunnerHealthy = false
  const refreshTtsHealth = async () => {
    try { ttsRunnerHealthy = ttsConfigured && (ttsClient.health ? (await ttsClient.health()).ok : true) }
    catch { ttsRunnerHealthy = false }
  }
  let sttRunnerHealthy = Boolean(opts.sttEngine)
  let runnerModels: import('@voicechat/shared').WhisperModelInfo[] = []
  const refreshSttHealth = async () => {
    if (!sttClient) { sttRunnerHealthy = Boolean(opts.sttEngine); return }
    try {
      const health = await sttClient.health()
      sttRunnerHealthy = health.ok && health.whisper.available
      runnerModels = health.models
    } catch { sttRunnerHealthy = false; runnerModels = [] }
  }
  await Promise.all([refreshSttHealth(), refreshTtsHealth()])
  const sttHealthTimer = setInterval(() => { void refreshSttHealth(); void refreshTtsHealth() }, 10_000)
  app.addHook('onClose', async () => clearInterval(sttHealthTimer))

  app.get(REST.sttStatus, async (): Promise<SttStatus> => {
    await refreshSttHealth()
    const model = await machineWhisperModel()
    return { present: sttRunnerHealthy && runnerModels.some((item) => item.model === model && item.present), model: await model }
  })

  const resources = detectResources()
  const capabilities = async (): Promise<SystemCapabilities> => {
    const whisperModel = await machineWhisperModel()
    const value = computeCapabilities(resources, whisperModel, undefined,
      speechMemOverrides({ stt: opts.config.minMemSttBytes, tts: opts.config.minMemTtsBytes }, { stt: Boolean(sttClient), tts: ttsConfigured }))
    if (!sttRunnerHealthy) value.stt = { available: false, reason: 'Распознавание речи пока недоступно', code: 'runner_unavailable', retryable: true }
    else if (sttClient && !runnerModels.some((item) => item.model === whisperModel && item.present)) value.stt = { available: false, reason: 'Модель распознавания речи не установлена', code: 'model_unavailable', retryable: false }
    if (!opts.ttsClient && (!opts.config.ttsRunnerUrl || !opts.config.ttsRunnerToken)) {
      value.tts = { available: false, reason: 'Нет доступного сервиса озвучки: TTS Runner не настроен' }
    }
    else if (!ttsRunnerHealthy) value.tts = { available: false, reason: 'Озвучка пока недоступна', code: 'runner_unavailable', retryable: true }
    // Configuration is independent of a service outage, missing model or tariff denial.
    value.stt.configured = Boolean(sttClient || opts.sttEngine)
    value.tts.configured = Boolean(opts.ttsClient || (opts.config.ttsRunnerUrl && opts.config.ttsRunnerToken))
    if (opts.config.rolesMode) {
      value.rolesMode = true; value.dispatcherMode = true
      const started = (await modeTrials?.settings())?.defaultProcessing
      if (started && started !== 'normal') value.defaultProcessing = started
    }
    if (opts.config.rolesMode && opts.config.rolesExecute) {
      value.planExecution = true
      if (opts.config.rolesWrite) value.planWrites = true
    }
    value.analytics = { configured: Boolean(managedAnalytics) }
    return value
  }
  app.get(REST.systemCapabilities, async (req,reply): Promise<SystemCapabilities> => {
    reply.header('X-Studio-Probe','history-v1')
    reply.header('X-Studio-Checks','1')
    await Promise.all([refreshSttHealth(), refreshTtsHealth()])
    const value = await capabilities()
    if (!hasProductCapability(req.user?.account, 'voice.stt')) value.stt = { ...value.stt, available: false, reason: TARIFF_DENIED, code: 'tariff_denied', retryable: false }
    if (!hasProductCapability(req.user?.account, 'voice.tts')) value.tts = { ...value.tts, available: false, reason: TARIFF_DENIED, code: 'tariff_denied', retryable: false }
    return value
  })

  app.get(REST.sttModels, async () => sttClient ? sttClient.models() : import('@voicechat/shared').then(({ WHISPER_MODELS }) => WHISPER_MODELS.map((model) => ({ model, present: false, sizeBytes: 0 }))))
  app.delete<{ Params: { model: WhisperModel } }>('/api/stt/models/:model', async (req) => {
    if (!sttClient) return { ok: true }
    await sttClient.deleteModel(req.params.model)
    await refreshSttHealth()
    return { ok: true }
  })
  const sttEngine = opts.sttEngine
  const modelDownload = sttClient ? new ModelDownloadManager(async (onProgress) => sttClient.downloadModel(await machineWhisperModel(), onProgress)) : undefined

  const diarization = new StubDiarizationEngine()

  // Вложения разговора с выбранной машиной постоянно хранятся на ней. Сервер
  // только принимает байты запроса и пересылает агенту; без машины сохраняется
  // совместимый локальный режим.
  const draftUploadDeps: DraftUploadDeps = {
    uploads,
    conversationExists: async (userId, conversationId) => Boolean(await db.chat.getConversation(userId, conversationId)),
    conversationAttachments: (userId, conversationId) => db.chat.conversationAttachments(userId, conversationId),
    ...(fileStorage ? { deleteStorageFile: async (userId: string, spaceId: string, path: string) => {
      try { await fileStorage.deleteFile(userId, spaceId, path) } catch (error) {
        // A file or a space that is already gone is the wanted result.
        if ((error as { code?: unknown } | null)?.code !== 'not_found') throw error
      }
    } } : {}),
    log: message => app.log.warn(message)
  }
  draftUploadSweep = options => sweepDraftUploads(draftUploadDeps, options)
  conversationUploadsRemoved = async (userId, conversationId) => {
    // Machine calls are bounded: an offline or slow machine must not hold the deletion.
    const deleteMachineFile = (agentId: string, path: string) => Promise.race([
      agentRegistry.fsDeleteFileSafe(agentId, path),
      new Promise((_, reject) => setTimeout(() => reject(new Error('machine timeout')), 5_000).unref?.())
    ])
    // Records are removed before this returns; files on machines are removed in the background.
    void removeConversationUploads({ uploads, deleteMachineFile, log: message => app.log.warn(message) }, userId, conversationId)
      .catch(error => app.log.warn({ err: error, conversationId }, 'uploads of a deleted conversation were not removed'))
  }
  const draftUploadMaxAgeMs = opts.config.draftUploadMaxAgeMs ?? DEFAULT_DRAFT_UPLOAD_MAX_AGE_MS
  if (draftUploadMaxAgeMs > 0) app.addHook('onClose', async () => stopDraftUploadSweep())
  const stopDraftUploadSweep = draftUploadMaxAgeMs > 0 ? startDraftUploadSweep(draftUploadDeps, draftUploadMaxAgeMs) : () => {}
  // Каталог Sislexa по умолчанию: при подключении машины и перед первой записью файлов чата.
  // Хранилище разговора на машине — общий helper ядра и модуля машин (полный лог долгой команды из чата).
  const { ensureChatStorage, managedChatStorage } = createManagedChatStorage({ db, machines: agentRegistry, log: (m, extra) => app.log.info(extra ?? {}, m) })
  const generatedCleanup = new GeneratedCleanupService({
    targets: async () => await db.machines.listGeneratedCleanupTargets(),
    ttlDays: async (userId) => (await db.settings.getSettings(userId)).generatedFilesTtlDays,
    messages: async (userId, conversationId) => await db.chat.listMessages(userId, conversationId),
    resolve: managedChatStorage,
    list: (machineId, path) => agentRegistry.fsList(machineId, path),
    deleteFile: (machineId, path) => agentRegistry.fsDeleteFileSafe(machineId, path),
    defer: async (target, error, nextAttemptAt) => await db.machines.deferGeneratedCleanup(target.userId, target.conversationId, error, nextAttemptAt),
    complete: async (target) => await db.machines.completeGeneratedCleanup(target.conversationId),
    log: opts.generatedCleanupLog ?? ((result) => app.log.info({ event: 'generated_cleanup', ...result }))
  })
  // Тестовые buildServer используют фейковые реестры и запускают сервис явно.
  // Production-процесс делает первый проход после старта и затем каждые шесть часов.
  if (!process.env.VITEST) {
    // Фоновая очистка Make (roadmap-2 п.16): снимки и PNG стори старше 30 дней, раз в 6 часов и при старте.
    // В режиме remote чистит сам процесс Make — здесь только встроенный.
    const makeSweep = async (): Promise<void> => {
      if (makeRemote) return
      try { const r = await make.service.sweep(); if (r.snapshots || r.shots) app.log.info({ event: 'make_sweep', ...r }) } catch (error) { app.log.warn({ event: 'make_sweep_failed', error: String(error) }) }
    }
    const makeSweepTimer = setInterval(() => { void makeSweep() }, 6 * 60 * 60 * 1000)
    makeSweepTimer.unref()
    app.addHook('onClose', async () => clearInterval(makeSweepTimer))
    queueMicrotask(() => { void makeSweep() })
    // Учётки и сессии (auth-roadmap п.18): раз в сутки чистим истёкшие сессии/инвайты и отключаем неактивных (VC_INACTIVE_DAYS, 0 — выкл).
    const inactiveDays = Number(process.env.VC_INACTIVE_DAYS ?? 180)
    const accountsSweep = async (): Promise<void> => {
      try {
        // Брошенные сессии сначала гасим, потом чистим: порядок важен, иначе
        // только что отозванная строка ждала бы неделю до следующего прохода.
        const staleDays = Number(process.env.VC_SESSION_STALE_DAYS ?? 90)
        const stale = await db.identity.revokeStaleSessions(Number.isFinite(staleDays) ? staleDays : 0)
        const sessions = await db.identity.pruneSessions(), invites = await db.identity.pruneInvites()
        const blocked = inactiveDays > 0 ? await db.identity.blockInactiveUsers(inactiveDays) : []
        for (const name of blocked) await db.identity.logSecurityEvent({ user: name, type: 'inactive_blocked', details: `нет входов ${inactiveDays} дн.` })
        if (sessions || invites || stale || blocked.length) app.log.info({ event: 'accounts_sweep', sessions, invites, stale, blocked }, 'accounts sweep')
      } catch (error) { app.log.warn({ error }, 'accounts sweep failed') }
    }
    await accountsSweep()
    const accountsTimer = setInterval(accountsSweep, 24 * 60 * 60 * 1000)
    accountsTimer.unref()
    app.addHook('onClose', async () => clearInterval(accountsTimer))
    const pruneSnapshots = () => db.chat.pruneStageSnapshots().catch(() => {
      app.log.warn('Stage snapshot cleanup failed')
    })
    void pruneSnapshots()
    const snapshotTimer = setInterval(pruneSnapshots, 60 * 60_000)
    snapshotTimer.unref()
    app.addHook('onClose', async () => clearInterval(snapshotTimer))
    const cleanupTimer = setInterval(() => { void generatedCleanup.run() }, 6 * 60 * 60 * 1000)
    cleanupTimer.unref()
    app.addHook('onClose', async () => clearInterval(cleanupTimer))
    queueMicrotask(() => { void generatedCleanup.run() })
  }

  // Process-wide admission also bounds the number of user keys admitted per window.
  const uploadTotal = new SlidingWindowLimiter(300, 60_000, () => Date.now())
  const uploadByUser = new SlidingWindowLimiter(20, 60_000, () => Date.now())
  app.register(async uploadScope => {
  await registerUploadParsers(uploadScope)
  uploadScope.post(
    REST.uploads,
    { bodyLimit: 64 * 1024 * 1024, onRequest: async (req, reply) => {
      // Refuse an oversized upload by its declared length, before the body is read, and close the
      // connection: without it the server would still drain the whole body before the client reads
      // the answer. Runs after the global auth guard.
      const tooLarge = declaredUploadTooLarge(req.headers)
      if (tooLarge) { reply.header('connection', 'close'); return storageError(reply, tooLarge) }
    }, preHandler: async (req, reply) => {
      // The auth guard runs first; sessions and IP changes share the same user budget.
      const total = uploadTotal.hit('uploads')
      const verdict = total.ok ? uploadByUser.hit(uid(req)) : total
      if (!verdict.ok) return reply.code(429).header('retry-after', String(verdict.retryAfterSec))
        .send({ error: 'upload_rate_limit', retryAfterSec: verdict.retryAfterSec })
    } }, // до 64 МБ на вложение (base64 раздувает ~на треть)
    async (req, reply): Promise<UploadInfo> => {
      // Reuse the guard's cached Identity verdict. Ordinary sessions also use Bearer.
      const auth = await modelTokens.authenticate(req)
      const personal = auth.ok && auth.access !== undefined
      if (personal && !await isChatHttps(req, opts.config.chatHttpsProxy))
        return reply.code(403).send({ error: 'https_required' }) as never
      let upload: Awaited<ReturnType<typeof readUpload>>
      try { upload = await readUpload(req) } catch (error) { return storageError(reply, error) as never }
      const { name, agentId: requestedAgentId, conversationId, mimeType } = upload.metadata
      const userId = uid(req)
      if ((personal || browserSessions.requests.has(req)) && !conversationId) return reply.code(400).send({ error: 'conversation required' }) as never
      if (conversationId) {
        const conversation = await db.chat.getConversation(userId, conversationId)
        if (!conversation || conversation.tenantId && conversation.tenantId !== req.user?.account?.tenantId) {
          return reply.code(404).send({ error: 'conversation not found' }) as never
        }
      }
      const resolvedMachine = !requestedAgentId && conversationId
        ? await db.chat.resolveConversationMachine(userId, conversationId, { isOnline: (id) => agentRegistry.isOnline(id) })
        : null
      const agentId = requestedAgentId ?? (resolvedMachine?.source === 'disabled' ? undefined : resolvedMachine?.agentId ?? undefined)
      const uploadName = name ?? 'file'
      const safeMime = typeof mimeType === 'string' && /^[a-z]+\/[a-z0-9.+-]+$/i.test(mimeType) ? mimeType : 'application/octet-stream'
      if (fileStorage && chatFilesUseStorage({ storage: true, oauth: Boolean(oauth), setting: (await db.settings.getSettings(userId)).chatFilesBackend, capabilities: req.user?.account?.capabilities })) {
        if (!conversationId) return reply.code(400).send({ error: 'conversation required' }) as never
        try {
          const { entry, ref } = await withStorageTenant(req.user?.account?.tenantId,
            () => chatLayout!.write(userId, conversationId, uploadName, upload.bytes, { mimeType: safeMime }, 'attached'),
            req.user?.role)
          const thumbnailAvailable = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(entry.mimeType.toLowerCase())
          const rec = uploads.saveStorage(uploadName, {...ref, thumbnailAvailable}, entry.size, entry.mimeType, userId, conversationId)
          rec.tenantId = req.user?.account?.tenantId
          uploads.track(rec)
          return { id: rec.id, name: rec.name, path: rec.path, size: rec.size, mimeType: rec.mimeType, storage: rec.storage, thumbnailAvailable }
        } catch (error) { return storageError(reply, error) as never }
      }
      let bytes: Buffer
      try { bytes = await bufferUpload(upload.bytes) } catch (error) { return storageError(reply, error) as never }
      let managed: Awaited<ReturnType<typeof managedChatStorage>> = null
      if (conversationId) {
        try {
          managed = await managedChatStorage(userId, conversationId)
        } catch (error) {
          return reply.code(503).send({ error: error instanceof Error ? error.message : String(error) }) as never
        }
      }
      if (managed && requestedAgentId && requestedAgentId !== managed.binding.machineId) {
        return reply.code(409).send({ error: 'Разговор привязан к другой машине хранения' }) as never
      }
      let writeAgentId = managed?.binding.machineId ?? agentId
      if (writeAgentId && !(await db.machines.listAgents(userId)).some((agent) => agent.id === writeAgentId)) {
        if (managed || requestedAgentId) return reply.code(404).send({ error: 'machine not found' }) as never
        // A project execution target does not grant upload access. Store the file on the server.
        writeAgentId = undefined
      }
      if (writeAgentId) {
        try {
          const root = managed ? managed.storage.rootPath : (await agentRegistry.fsList(writeAgentId, '')).root
          const directory = managed?.attachments ?? machineUploadDir(root)
          const target = managed
            ? machineManagedFilePath(directory, randomBytes(16).toString('hex'), uploadName)
            : machineUploadPath(root, randomBytes(16).toString('hex'), uploadName)
          await agentRegistry.fsMkdir(writeAgentId, directory)
          await agentRegistry.fsWrite(writeAgentId, target, bytes.toString('base64'))
          const rec = uploads.saveRemote(uploadName, target, writeAgentId, bytes.byteLength, safeMime, userId)
          rec.tenantId = req.user?.account?.tenantId
          rec.conversationId = conversationId
          uploads.track(rec)
          return { id: rec.id, name: rec.name, path: rec.path, mimeType: rec.mimeType, size: rec.size, agentId: rec.agentId }
        } catch (err) {
          return reply.code(503).send({ error: err instanceof Error ? err.message : String(err) }) as never
        }
      }
      const rec = uploads.save(uploadName, bytes, safeMime, userId)
      rec.tenantId = req.user?.account?.tenantId
      rec.conversationId = conversationId
      uploads.track(rec)
      return { id: rec.id, name: rec.name, path: rec.path, mimeType: rec.mimeType, size: rec.size }
    }
  )
  })

  // An attachment removed from an unsent draft: the stored file must not stay in the chat space
  // and in the quota. Only the owner, and only while no message of the conversation uses it.
  app.delete<{ Params: { id: string } }>(`${REST.uploads}/:id`, async (req, reply) => {
    const userId = uid(req)
    const upload = uploads.get(req.params.id)
    if (!upload || upload.ownerId !== userId || (upload.tenantId && upload.tenantId !== req.user?.account?.tenantId)) {
      return reply.code(404).send({ error: 'not_found' })
    }
    if (upload.conversationId) {
      const used = await db.chat.conversationAttachments(userId, upload.conversationId)
      if (used.some(attachment => attachmentUsesUpload(attachment, upload))) {
        return reply.code(409).send({ error: 'upload_in_use', message: 'Вложение уже отправлено в сообщении.' })
      }
    }
    try {
      if (upload.storage) {
        if (!fileStorage) return reply.code(404).send({ error: 'storage_disabled' })
        await fileStorage.deleteFile(userId, upload.storage.spaceId, upload.storage.path)
      } else if (upload.agentId) {
        // The machine may be offline; the record still goes away so the draft stays consistent.
        await agentRegistry.fsDeleteFileSafe(upload.agentId, upload.path).catch(() => undefined)
      }
    } catch (error) {
      // A file that is already gone is the wanted result.
      if (!(error instanceof Error) || !/not_found/.test(String((error as { code?: unknown }).code ?? error.message))) return storageError(reply, error)
    }
    uploads.remove(upload.id)
    return { ok: true }
  })

  // Attachments of the unsent draft of a conversation. Upload records outlive a reload and a
  // restart, so the composer can show them again and let the user send or remove them.
  app.get<{ Params: { id: string } }>('/api/conversations/:id/draft-uploads', async (req, reply) => {
    const userId = uid(req)
    const conversation = await db.chat.getConversation(userId, req.params.id)
    if (!conversation || conversation.tenantId && conversation.tenantId !== req.user?.account?.tenantId) {
      return reply.code(404).send({ error: 'conversation_not_found', message: CONVERSATION_GONE })
    }
    const drafts = await conversationDraftUploads(draftUploadDeps, userId, req.params.id)
    return { uploads: drafts.map(upload => ({
      id: upload.id, name: upload.name, path: upload.path, mimeType: upload.mimeType, size: upload.size,
      ...(upload.agentId ? { agentId: upload.agentId } : {}),
      ...(upload.storage ? { storage: upload.storage, thumbnailAvailable: upload.storage.thumbnailAvailable === true } : {})
    })) }
  })

  app.post<{ Body: ImageRetouchRequest }>(
    REST.imageRetouch,
    { bodyLimit: 2 * 1024 * 1024, onRequest: async (_req, reply) => {
      if (opts.config.chatTextOnly === true) return reply.code(503).send({
        error: 'auxiliary_model_disabled', message: 'Ретушь недоступна в режиме текстового чата.'
      })
    } },
    async (req, reply): Promise<ImageRetouchResult> => {
      const userId = uid(req)
      const body = req.body
      if (!body || !await db.chat.getConversation(userId, body.conversationId)) return reply.code(404).send({ error: 'Разговор не найден' }) as never
      if (!body.prompt?.trim() || body.prompt.length > 4000) return reply.code(400).send({ error: 'Введите описание ретуши длиной до 4000 символов' }) as never
      const historyFiles = (await db.chat.historyFiles(userId, body.conversationId)).flatMap((message) => message.attachments ?? [])
      const allowed = (file: MessageAttachment): boolean => {
        if (historyFiles.some((known) => known.path === file.path && known.agentId === file.agentId && known.storage?.spaceId === file.storage?.spaceId && known.storage?.path === file.storage?.path)) return true
        const upload = file.uploadId ? uploads.get(file.uploadId) : undefined
        return Boolean(upload && upload.ownerId === userId && upload.conversationId === body.conversationId && upload.path === file.path && upload.agentId === file.agentId && upload.storage?.spaceId === file.storage?.spaceId && upload.storage?.path === file.storage?.path)
      }
      if (!allowed(body.source) || (body.references ?? []).some((file) => !allowed(file))) return reply.code(403).send({ error: 'Изображение не принадлежит этому разговору' }) as never

      const readAttachment = async (file: MessageAttachment): Promise<Buffer> => {
        if (file.storage) {
          if (!fileStorage) throw new Error('File storage is disabled')
          return Buffer.from((await fileStorage.readFile(userId, file.storage.spaceId, file.storage.path)).bytes)
        }
        if (file.agentId) {
          if (!(await db.machines.listAgents(userId)).some((agent) => agent.id === file.agentId)) throw new Error('Машина-источник недоступна')
          const result = await agentRegistry.fsRead(file.agentId, file.path)
          if (!result.dataBase64) throw new Error(`Файл ${file.name} не найден на машине-источнике`)
          return Buffer.from(result.dataBase64, 'base64')
        }
        if (runnerFs) {
          const result = await runnerFs.readFile(userId, file.path)
          if (result?.dataBase64) return Buffer.from(result.dataBase64, 'base64')
        }
        const settings = await db.settings.getSettings(userId)
        const local = readCoreUserFile(file.path, opts.config.dataDir, userId, [join(opts.config.dataDir, 'uploads'), ...(settings.workdir ? [settings.workdir] : [])])
        if (!local.ok) throw new Error(`Файл ${file.name} не найден на сервере`)
        return Buffer.from(local.file.dataBase64, 'base64')
      }

      try {
        const managed = await managedChatStorage(userId, body.conversationId)
        const executeRetouch = async (): Promise<ImageRetouchResult> => {
        const original = await readAttachment(body.source)
        const references = await Promise.all((body.references ?? []).map(readAttachment))
        const generator = opts.imageRetouchGenerator ?? llmRetouchGenerator({
          client: codex,
          userId,
          model: (await db.settings.getSettings(userId)).codexModel,
          readGenerated: async (path) => {
            if (runnerFs) {
        const remote = await runnerFs.readFile(userId, path)
        if (remote) return remote
      }
            const local = readCoreUserFile(path, opts.config.dataDir, userId)
            return local.ok ? local.file : null
          }
        })
        const processed = await processImageRetouch({ original, selection: body.selection, prompt: body.prompt, references, generate: generator })
        const name = `retouch-${randomBytes(12).toString('hex')}.png`
        const outputAgentId = managed?.binding.machineId ?? body.source.agentId
        const path = await saveRetouchedImage({
          image: processed.image,
          name,
          localRoot: userFilesDirectory(opts.config.dataDir, userId),
          ...(managed ? { targetDir: managed.generated } : {}),
          ...(outputAgentId ? {
            agentId: outputAgentId,
            remote: {
              root: async () => (await agentRegistry.fsList(outputAgentId, '')).root,
              mkdir: (dir) => agentRegistry.fsMkdir(outputAgentId, dir),
              write: (target, data) => agentRegistry.fsWrite(outputAgentId, target, data)
            }
          } : {})
        })
        const image: MessageAttachment = {
          path,
          name,
          mimeType: 'image/png',
          size: processed.image.byteLength,
          ...(outputAgentId ? { agentId: outputAgentId } : {}),
          retouch: { source: body.source, selection: body.selection, prompt: body.prompt.trim(), ...(body.references?.length ? { references: body.references } : {}) }
        }
        const text = imageBlock({ path, ...(image.agentId ? { agentId: image.agentId } : {}), caption: `Локальная ретушь: ${body.prompt.trim()}` })
        const now = new Date()
        const message = await db.chat.addMessage(userId, body.conversationId, 'ai', text, now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }), 'codex', undefined, image.agentId ?? null, [image])
        return { message, image }
        }
        return managed
          ? await withGeneratedFileLease(managed.binding.machineId, body.source.path, executeRetouch)
          : await executeRetouch()
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause)
        return reply.code(422).send({ error: message }) as never
      }
    }
  )

  app.post<{ Body: ArtifactPublishRequest }>(
    REST.artifactPublish,
    async (req, reply): Promise<ArtifactPublishResult> => {
      const userId = uid(req)
      const body = req.body
      if (!body || !await db.chat.getConversation(userId, body.conversationId)) return reply.code(404).send({ error: 'Разговор не найден' }) as never
      try {
        const managed = await managedChatStorage(userId, body.conversationId)
        if (!managed) return reply.code(409).send({ error: 'Публикация доступна только для разговора с MachineStorage' }) as never
        if (body.source.agentId !== managed.binding.machineId) return reply.code(403).send({ error: 'Файл относится к другой машине' }) as never
        const separator = managed.generated.includes('\\') && !managed.generated.includes('/') ? '\\' : '/'
        const sourceParent = body.source.path.slice(0, Math.max(body.source.path.lastIndexOf('/'), body.source.path.lastIndexOf('\\')))
        if (sourceParent !== managed.generated) return reply.code(403).send({ error: 'Публиковать можно только непосредственный файл из .generated этого разговора' }) as never
        const known = (await db.chat.historyFiles(userId, body.conversationId)).some((message) =>
          (message.attachments ?? []).some((file) => file.path === body.source.path && file.agentId === body.source.agentId)
          || parseImages(message.text).images.some((image) => image.path === body.source.path && image.agentId === body.source.agentId)
        )
        if (!known) return reply.code(403).send({ error: 'Файл не принадлежит этому разговору' }) as never
        return await withGeneratedFileLease(managed.binding.machineId, body.source.path, async () => {
        const source = await agentRegistry.fsRead(managed.binding.machineId, body.source.path)
        if (!source.dataBase64) throw new Error('Временный файл не найден')
        await agentRegistry.fsMkdir(managed.binding.machineId, managed.artifacts)
        const rawName = (body.name || body.source.name || 'artifact').split(/[/\\]/).at(-1) || 'artifact'
        const safeName = rawName.replace(/[^\p{L}\p{N}._ -]+/gu, '_').replace(/^\.+/, '') || `artifact${extname(body.source.name)}`
        const listing = await agentRegistry.fsList(managed.binding.machineId, managed.artifacts)
        const occupied = new Set((listing.entries ?? []).map((entry) => entry.name))
        let finalName = safeName
        if (!body.overwrite && occupied.has(finalName)) {
          const dot = finalName.lastIndexOf('.')
          const stem = dot > 0 ? finalName.slice(0, dot) : finalName
          const extension = dot > 0 ? finalName.slice(dot) : ''
          let suffix = 2
          while (occupied.has(`${stem}-${suffix}${extension}`)) suffix++
          finalName = `${stem}-${suffix}${extension}`
        }
        const target = `${managed.artifacts}${separator}${finalName}`
        await agentRegistry.fsWrite(managed.binding.machineId, target, source.dataBase64)
        const artifact: MessageAttachment = {
          path: target,
          name: finalName,
          mimeType: body.source.mimeType,
          size: body.source.size,
          agentId: managed.binding.machineId
        }
        const text = imageBlock({ path: target, agentId: managed.binding.machineId, caption: `Опубликованный результат: ${finalName}` })
        const now = new Date()
        const message = await db.chat.addMessage(userId, body.conversationId, 'ai', text, now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }), 'codex', undefined, managed.binding.machineId, [artifact])
        return { artifact, message }
        })
      } catch (error) {
        return reply.code(422).send({ error: error instanceof Error ? error.message : String(error) }) as never
      }
    }
  )

  // Публичные совместимые маршруты проксируют физический каталог TTS Runner.
  app.get(REST.ttsVoices, async () => ttsClient.listVoices())
  app.delete<{ Params: { id: string } }>('/api/tts/voices/:id', async (req, reply) => {
    if (!opts.ttsClient && (!opts.config.ttsRunnerUrl || !opts.config.ttsRunnerToken)) return { ok: true }
    if (!ttsClient.deleteVoice) return reply.code(503).send({ error: 'TTS runner unavailable' })
    await ttsClient.deleteVoice(req.params.id)
    return { ok: true }
  })
  app.get(REST.ttsCatalog, async (): Promise<TtsVoiceCatalog> => {
    const voices = await ttsClient.listVoices()
    return { downloadable: false, voices: voices.map((voice) => ({ ...voice, installed: true })) }
  })

  // Один реестр ходов LLM на процесс: ходы переживают обрыв WS-соединения,
  // ответ сохраняется в БД сервером, клиенты получают события broadcast'ом.
  let accounting: ChatAccounting | undefined
  let accountingStore: AccountingStore | undefined
  let accountingTimer: NodeJS.Timeout | undefined
  let settledTurns: TurnManager | undefined
  const billingTransport = opts.billingTransport ?? (managedBilling && component
    ? { ...managedBilling, environmentId: component.config.environmentId } : undefined)
  // Model API upstream owns admission and settlement using the workspace token.
  if (billingTransport && !opts.config.chatModelApi) {
    mkdirSync(opts.config.dataDir, { recursive: true })
    accountingStore = new AccountingStore(join(opts.config.dataDir, 'chat-accounting.sqlite'))
    accounting = new ChatAccounting({ store: accountingStore, sessions: billingSessions,
      billing: billingTransport, environmentId: billingTransport.environmentId,
      periodBilling: opts.billingTransport ? undefined : managedBilling,
      finishStoppedChatInBackground: opts.config.chatTextOnly,
      logAdmissionFailure: entry => app.log.warn({ event: 'chat_accounting_admission_failed', ...entry }, 'Chat accounting admission failed'),
      // Assigned below; a settlement needs network round trips, so it never fires before that.
      onUserSettled: userId => { void settledTurns?.resumeAfterAccounting(userId).catch(() => {}) },
      resolveRunner: async target => {
        if (target.engineId) {
          const resolved = await db.llm.resolveLlmEngine(target.engineId, target.kind, 'admin')
          if (resolved.engine?.id !== target.engineId || resolved.engine.baseUrl !== target.baseUrl) return undefined
          return new RemoteLlmClient({ kind: resolved.engine.kind, baseUrl: resolved.engine.baseUrl, token: resolved.engine.token })
        }
        const client = target.kind === 'codex' ? codex : claude
        return client instanceof RemoteLlmClient ? client : undefined
      } })
    let reconciling = false
    const reconcile = async () => {
      if (reconciling) return
      reconciling = true
      try { await accounting!.reconcileAll() } finally { reconciling = false }
    }
    accountingTimer = setInterval(() => { void reconcile() }, 5000)
    accountingTimer.unref()
    void reconcile()
  }
  const toolTransitHub = opts.config.modelApiToolTransit
    ? new ToolTransitHub(opts.config.mcpPublicBase ?? `http://127.0.0.1:${opts.config.port}`)
    : undefined
  if (toolTransitHub) {
    registerToolTransit(app, {
      hub: toolTransitHub,
      requestBytes: MODEL_TOOL_TRANSIT_LIMITS.requestBytes,
      authorize: async (req) => {
        const verdict = await modelTokens.authenticate(req)
        if (!verdict.ok || !verdict.user.account?.capabilities.includes('chat.use') || verdict.user.role === 'observer') return undefined
        const token = modelTokens.token(req)
        // The transit is a separate right of the token, granted by an administrator.
        return token && await db.llm.modelTokenToolTransit(token.sid) ? token : undefined
      }
    })
  }
  registerModelProvider(app, { db, token: modelTokens.token, accounting, sessions: billingSessions,
    enabled: opts.config.modelApiProviderProxy, concurrency: opts.config.modelApiProviderConcurrency,
    baseUrl: opts.config.modelApiProviderUrl, runnerToken: opts.config.llmRunnerToken })
  const speechProxy = { enabled: opts.config.speechApiProxy, runners: {
    stt: { url: opts.config.sttRunnerUrl, token: opts.config.sttRunnerToken },
    tts: { url: opts.config.ttsRunnerUrl, token: opts.config.ttsRunnerToken },
    translate: { url: opts.config.translateRunnerUrl, token: opts.config.translateRunnerToken }
  } }
  registerSpeechRunner(app, { ...speechProxy, authenticate, token: modelTokens.token })
  registerModelRunner(app, { db, availability, webGrant, token: modelTokens.token, accounting, store: accountingStore, sessions: billingSessions,
    speechProxy: async req => speechProxyCapabilities(speechProxy, req.user?.account?.capabilities ?? []),
    ...(opts.config.modelApiProviderProxy && opts.config.modelApiProviderUrl && opts.config.llmRunnerToken
      ? { providerProxy: () => runnerProviderProxy(opts.config.modelApiProviderUrl!, opts.config.llmRunnerToken!) } : {}),
    ...(toolTransitHub ? { transit: toolTransitHub, transitAllowed: (sid: string) => db.llm.modelTokenToolTransit(sid) } : {}),
    claude, codex, chatModels: opts.config.chatModels,
    concurrency: opts.config.modelApiConcurrency,
    requestsPerMinute: opts.config.modelApiRequestsPerMinute })
  // The laboratory is created after the turn manager it drives; it learns of failed turns through this hook.
  let modeTrials: ModeTrials | undefined
  let labTurnFailed: ((conversationId: string, message: string) => void) | undefined
  // The laboratory is created after the operator tools are wired; they reach it through this reference.
  let labStart: ((userId: string, spec: LabExperimentSpec) => Promise<{ id: string }>) | undefined
  const turnManager = settledTurns = createTurnManager({
    availability,
    rolesExecute: opts.config.rolesExecute, rolesWrite: opts.config.rolesWrite, planRuntime: agentRegistry, rolesParallel: opts.config.rolesParallel, rolesReadModel: opts.config.rolesReadModel,
    standCode: {
      code: (user, stand, input) => userStands.code(user, stand, input),
      check: async (user, stand, files, checks) => (await userStands.userStand(user, { op: 'check', machineId: stand.machineId, folder: stand.folder, files, ...(checks && { checks }) }) as { check: UserStandCheckResult }).check
    },
    rolesMode: opts.config.rolesMode, rolesRequireApproval: opts.config.rolesRequireApproval,
    chatTextOnly: opts.config.chatTextOnly,
    chatModelApi: opts.config.chatModelApi,
    ...(siteTariffs ? { siteTariffs } : localSpend && managedBilling ? {
      checkChatLimits: async (login:string,session:import('@voicechat/shared').LlmBillingSession | undefined) => {
        const authorization=billingSessions.authorization(login,session)
        if (!authorization || !session) throw Error('user_session_required')
        return exhaustedPeriod(managedBilling,authorization,session.tenantId,{login,spend:localSpend,limit:await testLimit?.(login,session.tenantId)})
      }
    } : {}),
    webGrant, modelApiWeb: opts.config.modelApiWeb,
    ...(toolTransitClient ? { modelApiTools: () => toolTransitClient.available() } : {}),
    chatModels: opts.config.chatModels,
    deployment,
    delegation,
    accounting,
    db,
    claude: await claude,
    codex: await codex,
    conversationSummary,
    engineClient: (engine) => new RemoteLlmClient({ kind: engine.kind, baseUrl: engine.baseUrl, ...(engine.token ? { token: engine.token } : {}) }),
    kb,
    kbUsage,
    kbToolEnabled: opts.config.kbToolEnabled,
    kbTool: kbToolBroker,
    historyTool: historyTurnBroker,
    chatFileStorage: fileStorage ?? undefined,
    resolveUpload: async (id, userId, options) => {
      const upload = uploads.get(id)
      if (!upload || upload.ownerId && upload.ownerId !== userId) return null
      if (upload.storage && fileStorage && upload.ownerId) {
        if (options) {
          if (upload.conversationId !== options.conversationId) return null
          const target = await chatFileTarget(fileStorage, { userId, conversationId: options.conversationId }, upload.storage.spaceId, upload.storage.path)
          if (!target) return null
          if (options.storageTools) {
            const entry = await target.storage.statFile(userId, target.spaceId, target.path)
            if (entry.size > 64 * 1024 || !/^(text\/|application\/(json|xml|javascript))/.test(entry.mimeType))
              return { serverPath: upload.path, runnerName: upload.name, dataBase64: '', preserveServerPath: true }
          }
        }
        const file = await fileStorage.readFile(upload.ownerId, upload.storage.spaceId, upload.storage.path)
        return { serverPath: upload.path, runnerName: upload.name, dataBase64: Buffer.from(file.bytes).toString('base64'), preserveServerPath: true }
      }
      if (options && upload.conversationId && upload.conversationId !== options.conversationId) return null
      if (!upload.agentId) {
        if (!options?.remoteFiles) return upload.path
        // The MCP broker knows the Core path and original name, not a runner-local copy.
        const bytes = await readFile(upload.path).catch(() => null)
        return bytes && { serverPath: upload.path, runnerName: upload.name, dataBase64: bytes.toString('base64'), preserveServerPath: true }
      }
      try {
        const file = await agentRegistry.fsRead(upload.agentId, upload.path)
        if (!file.dataBase64) return null
        return { serverPath: upload.path, runnerName: upload.name, dataBase64: file.dataBase64, preserveServerPath: true }
      } catch {
        return null
      }
    },
    agents: {
      isOnline: (id) => agentRegistry.isOnline(id),
      waitOnline: (id) => agentRegistry.waitForOnline(id),
      nameOf: (id) => agentRegistry.nameOf(id),
      policyOf: (id) => agentRegistry.policyOf(id),
      fsList: (id, path) => agentRegistry.fsList(id, path),
      fsRead: (id, path) => agentRegistry.fsRead(id, path),
      fsMkdir: (id, path) => agentRegistry.fsMkdir(id, path),
      fsWrite: (id, path, data) => agentRegistry.fsWrite(id, path, data)
    },
    ensureChatStorage,
    ensureProjectMainCurrent,
    studioContext: (conversationId) => imageStudio.service.promptContext(conversationId),
    captureStudioImages: (userId, conversationId, finalText) => imageStudio.service.captureImages(userId, conversationId, finalText),
    readServerFile: async (userId, path) => {
      if (path.startsWith('storage:')) {
        const match = /^storage:([^/]+)\/(.+)$/.exec(path)
        if (!match || !fileStorage) return null
        const file = await fileStorage.readFile(userId, decodeURIComponent(match[1]), match[2])
        return {path, name: match[2].split('/').pop() ?? 'file', mimeType: file.entry.mimeType, size: file.entry.size, dataBase64: Buffer.from(file.bytes).toString('base64')}
      }
      if (runnerFs) {
        const remote = await runnerFs.readFile(userId, path)
        if (remote) return remote
      }
      const settings = await db.settings.getSettings(userId)
      const roots = [
        join(opts.config.dataDir, 'uploads'),
        ...(settings.workdir ? [settings.workdir] : [])
      ]
      const res = readCoreUserFile(path, opts.config.dataDir, userId, roots)
      return res.ok ? res.file : null
    },
    // MCP для исполнителя должен смотреть либо на loopback dev-сервера, либо на публичную базу из VC_MCP_PUBLIC_BASE.
    mcpBaseUrl: remoteBashMcpBaseUrl,
    kbMcpBaseUrl,
    historyMcpBaseUrl,
    previewMcpBaseUrl: opts.config.readerMode === 'off' ? undefined : previewMcpBaseUrl,
    consoleMcpBaseUrl,
    measureToolCatalog: true,
    makeMcpBaseUrl: opts.config.makeMode === 'off' ? undefined : makeMcpBaseUrl,
    externalMcpUrl,
    imageStudioMcpBaseUrl: opts.config.imageStudioMode === 'off' ? undefined : imageStudioMcpBaseUrl,
    kanbanMcpBaseUrl,
    widgetContexts,
    make: make.service,
    previewTurns: createPreviewTurnTokens(mcpSecret),
    previewState: async (userId, conversationId) => {
      const outcome = await previewRelay.request(userId, conversationId, { kind: 'status' }, 5_000)
      if (!outcome.ok) return /^Панель Web Reader не (подключена|ответила)/.test(outcome.error ?? '')
        ? { problem: 'Превью Make не открыто, проверка страницы сейчас невозможна. Не повторяй её в этом ходе: скажи об этом в ответе и попроси открыть превью.' } : undefined
      return previewFact(outcome.result, page => standProxy.standOf(userId, page))
    },
    remoteFileTool: remoteFileBroker,
    onAuthError: (userId, provider, message) => { authStatus.reportRunError(userId, provider, message) },
    onAnswerSaved: (userId, conversationId, turnId) => { modeTrials?.consider(userId, conversationId, turnId) },
    onTurnError: (_userId, conversationId, message) => { labTurnFailed?.(conversationId, message) }
  })

  // Канбан — отдельный сервис `sislexa-kanban`; ядро отдаёт ему свои зависимости портом (docs/plans/kanban-service.md).
  // Module registration needs the multi-repository engine; injected test services refuse it.
  const kbModules: KanbanCore['kbModules'] = fileKb instanceof ModuleKnowledgeBaseService
    ? { modules: () => fileKb.modules(), ensureModule: (input) => fileKb.ensureSource(input), removeModule: (id) => fileKb.removeSource(id) }
    : { modules: async () => [], ensureModule: async () => { throw new Error('kb_modules_unavailable') }, removeModule: async () => false }
  const kanbanCore = createLocalKanbanCore({ registry: agentRegistry, kb, kbModules, uploads, widgets: { contexts: widgetContexts, ui: widgetUiRelay }, ensureProjectMainCurrent })
  // External Kanban (`projects=https://…` in VC_APPLICATIONS) with a service credential: the shared Kanban host
  // serves this core's tenant; it calls back on /internal/kanban/* with the application token. No UI proxy.
  const kanbanExternalUrl = externalApplicationUrl('projects')
  const kanbanServiceToken = ticketOptions.serviceTokens?.projects
  const onKanbanError = (error: unknown, what: string) => app.log.warn({ err: error, what }, 'kanban: фоновый вызов процесса канбана не удался')
  const remoteKanban = kanbanRemote
    ? createRemoteKanban({ kanbanUrl: opts.config.kanbanUrl!, token: opts.config.internalToken!, onError: onKanbanError })
    : kanbanExternalUrl && kanbanServiceToken
      ? createRemoteKanban({ kanbanUrl: kanbanExternalUrl, token: kanbanServiceToken, onError: onKanbanError, fetchImpl: externalServiceFetch({
        application: 'projects', coreId: deployment.coreId, serviceToken: kanbanServiceToken, delegations: ticketStore.delegations }) })
      : null
  const kanban: { service: KanbanService } = remoteKanban ?? { service: createOfflineKanban() }
  const unsubscribeQueue = kanban.service.runs.subscribe(frame => {
    if ((frame.t === 'ci.done' || frame.t === 'ci.run') && frame.run.status === 'cancelled') {
      void cancelRunJobs(agentRegistry, frame.runId).catch(error =>
        app.log.warn({ error, runId: frame.runId }, 'Failed to cancel queued commands'))
    }
  })
  app.addHook('onClose', async () => unsubscribeQueue())
  if (remoteKanban) {
    if (kanbanRemote) registerKanbanProxy(app, { kanbanUrl: opts.config.kanbanUrl! })
    // Зеркало машин у канбана: снимок после каждого изменения реестра (онлайн, политика, телеметрия);
    // телеметрия приходит часто, поэтому с небольшой задержкой — один пуш на пачку изменений.
    let pushTimer: NodeJS.Timeout | null = null
    const pushMachines = (): void => {
      if (pushTimer) return
      pushTimer = setTimeout(() => {
        pushTimer = null
        remoteKanban.pushMachines(machinesSnapshot(agentRegistry)).catch((error) => app.log.warn({ err: error }, 'kanban: снимок машин не доставлен'))
      }, 250)
      pushTimer.unref?.()
    }
    agentRegistry.onChange(pushMachines)
    app.addHook('onClose', async () => { if (pushTimer) clearTimeout(pushTimer) })
  }
  // Web Reader: прокси превью и MCP «browser» — модулем с портом к ядру (docs/plans/web-reader-service.md).
  // Порт ядра нужен и в `remote`: его отдаёт `/internal/reader/core` отдельному процессу ридера.
  const readerCore = createLocalReaderCore({
    machines: agentRegistry,
    app, db, relay: previewRelay, runKeys: previewRunKeys, shotsRoot: browserShotsRoot,
    publish: (message, userId) => frames.publish(message, userId),
    previews: () => kanban.service.previews.list()
  })
  const playwrightReaderCore = createLocalPlaywrightReaderCore({
    standWindow: async (userId, sessionId) => {
      const conversations = await db.chat.listConversations(userId, { scope: 'make' })
      for (const conversation of conversations) {
        if (conversation.makeBrowserSessionId !== sessionId) continue
        const url = `/api/make/${encodeURIComponent(conversation.id)}/stands`
        const window = await makeRequests.run(userId, 'GET', url, async authorization => {
          const response = await app.inject({ method: 'GET', url, headers: { authorization } })
          if (response.statusCode !== 200) throw new Error('make_stand_window_closed: Call make_stand_window open; stand roles unavailable')
          return (response.json() as { roles?: { window?: { sessionId: string; url: string } } }).roles?.window
        })
        if (window?.sessionId === sessionId) return { url: window.url }
      }
      return null
    },
    db, issuePreviewRunKey: (...args) => readerCore.issuePreviewRunKey(...args),
    logBrowserShot: (...args) => readerCore.logBrowserShot(...args)
  })
  let playwrightReader: PlaywrightReaderService
  if (opts.config.playwrightReaderMode === 'off') {
    playwrightReader = disabledPlaywrightReader
  } else if (opts.config.playwrightReaderMode === 'remote') {
    if (!(opts.config.playwrightReaderUrl && (managedPlaywright || opts.config.internalToken))) throw new Error('VC_PLAYWRIGHT_READER_MODE=remote требует VC_PLAYWRIGHT_READER_URL и VC_INTERNAL_TOKEN')
    playwrightReader = createRemotePlaywrightReader({ baseUrl: opts.config.playwrightReaderUrl, token: managedPlaywright?.token ?? opts.config.internalToken!, fetchImpl: managedPlaywright?.fetchImpl })
    registerPlaywrightReaderProxy(app, { baseUrl: opts.config.playwrightReaderUrl, fetchImpl: managedPlaywright?.publicFetchImpl,
      // A stand window (`start` with `window`) opens on the user's machine when it runs a headed runner;
      // the Reader service only knows the server runner (see makeBridge/machineWindowRunner.ts).
      intercept: (req, reply) => startMachineWindow(req, reply) })
  } else {
    app.addHook('preHandler', async (req, reply) => { if (await startMachineWindow(req, reply)) return reply })
    const module = createPlaywrightReaderModule({ core: playwrightReaderCore, runner: browserRunner, runnerFacingBase })
    module.register(app)
    playwrightReader = module.service
  }
  registerMakePreviewInspector(app)
  if (readerRemote) registerReaderProxy(app, { readerUrl: opts.config.readerUrl!, fetchImpl: managedReader?.publicFetchImpl })
  else if (opts.config.readerMode === 'embedded') createReaderModule({ app, core: readerCore, mcpSecret, browser: playwrightReader })
  // Register internal RPC only when a managed provider or legacy migration credential is configured.
  const sharedServices = ticketDelegation
    ? createSharedServiceAuthority({ credentials: ticketOptions.credentials, enabled: ticketApplications, delegations: ticketStore.delegations,
      coreId: deployment.coreId, mcpSecrets: ticketOptions.mcpSecrets ?? {} }) : undefined
  if (process.env.NODE_ENV === 'development' && opts.config.internalToken) {
    registerStandChat(app, db, header => sameSecret(header, 'Bearer ' + opts.config.internalToken))
  }
  if (opts.config.internalToken || component || sharedServices) {
    registerInternalRoutes(app, {
      maintenance, token: opts.config.internalToken ?? '', component, makeCore, authenticate, imageStudio: imageStudioCore, sharedServices,
      ...(makeRemote || makeExternal ? { makeHub: make.hub } : { makeService: make.service }),
      identityCore: db,
      releaseBridge,
      admin: { ...(deployTrigger ? { deployTrigger } : {}), sessionHub },
      reader: readerCore,
      playwrightReader: { core: playwrightReaderCore, service: playwrightReader },
      ...(remoteKanban ? { kanban: { core: kanbanCore, machinesSnapshot: () => machinesSnapshot(agentRegistry), tunnels: remoteKanban.tunnels, apply: (event) => remoteKanban.apply(event) } } : {})
    })
  }
  // Панель кода: git в рабочей копии задачи или сессии. Своего транспорта у неё нет —
  // всё через тот же exec/fs машины-агента, что у CI и проводника.
  registerIntegrationTokenRoutes(app, db)
  registerLabMcp(app)
  const attemptFiles = new AttemptFiles({ code: (user, stand, input) => userStands.code(user, stand, input),
    workshop: make.service.trialFiles,
    makeUrl(userId, conversationId) {
      const turnId = randomUUID(), external = externalMcpUrl('make', { userId, conversationId, turnId })
      return external || opts.config.makeMode !== 'off' ? `${external ?? makeMcpBaseUrl}&conv=${encodeURIComponent(conversationId)}&turn=${turnId}` : undefined
    } })
  const lab = createLab({ db, files: attemptFiles, limits: opts.config.labLimits, probeMcp: labMcpProbe(app, mcpSecret), turns: turnManager, sandboxRetentionMs: opts.config.labSandboxRetentionMs, cooldownMs: opts.config.labCooldownMs, isOnline: agentId => agentRegistry.isOnline(agentId),
    ...(process.env.VC_OPERATOR_PROD_AGENT_ID?.trim() ? { prodAgentId: process.env.VC_OPERATOR_PROD_AGENT_ID.trim() } : {}) })
  labTurnFailed = (conversationId, message) => lab.turnFailed(conversationId, message)
  labStart = (userId, spec) => lab.start(userId, spec)
  const chatBillingSession = (req: import('fastify').FastifyRequest) => {
    const token = req.headers.authorization?.replace(/^Bearer /, '') ?? cookieToken(req.headers.cookie)
    return token && req.user ? billingSessions.register(req.user, verifyToken(token, sessionSecret)?.sid ?? null, token) : undefined
  }
  registerLabRoutes(app, db, lab, chatBillingSession)
  registerHttpTurns(app, {
    db, uploads, turns: turnManager, session: chatBillingSession, httpsProxy: opts.config.chatHttpsProxy,
    publish: async (userId, conversationId, message) => {
      frames.publish(await clientEvent(db, userId, { t: 'chat.message', conversationId, message }), userId)
      conversationSummary?.consider(userId, conversationId)
    }
  })
  // The judge reads two whole answers: the cheap reading model is enough for it.
  const judgePair = opts.config.rolesReadModel, judgeProvider = judgePair?.startsWith('codex:') ? 'codex' as const : 'claude' as const
  modeTrials = new ModeTrials({ db, lab, check: checkLabSpec, release: VERSION ?? 'dev',
    ...(judgePair ? { judge: { provider: judgeProvider, model: judgePair.slice(judgePair.indexOf(':') + 1), client: judgeProvider === 'codex' ? await codex : await claude } } : {}),
    log: (error, message) => app.log.warn({ err: error }, message) })
  registerModeTrials(app, db, modeTrials, !!lab.rolesEnabled)
  void lab.recover().then(() => modeTrials!.recover()).catch(error => app.log.warn({ err: error }, 'lab recovery failed'))
  registerProjectStandPreviewRoutes(app, db, projectPreviews)
  registerApplicationTickets(app, { ...ticketOptions, manifest: deployment, tickets: ticketStore, authenticate, issuer: req => {
    const token = req.headers.authorization?.replace(/^Bearer /, '') ?? cookieToken(req.headers.cookie)
    const sid = verifyToken(token, sessionSecret)?.sid ?? null
    const billingSession = token && req.user ? billingSessions.register(req.user, sid, token) : undefined
    return { sid, ...(billingSession ? { billingSession } : {}) }
  } })
  registerIntegrationIngress(app, db, { kanbanUrl: kanbanRemote ? opts.config.kanbanUrl : undefined, internalToken: opts.config.internalToken })
  const operatorChats = new OperatorChats(db, turnManager)
  let operatorSweep: NodeJS.Timeout | undefined
  app.addHook('onListen', async () => {
    const sweep = () => operatorChats.tick().catch(error => app.log.warn(error))
    operatorSweep = setInterval(sweep, 5000)
    operatorSweep.unref()
    await sweep()
  })
  app.addHook('onClose', async () => { clearInterval(operatorSweep) })
  const planChanges = registerPlanChanges(app, { db, turns: turnManager, runtime: agentRegistry, gate: commandGate })
  await planChanges.maintain()
  const planSweep = setInterval(() => {
    void planChanges.maintain().catch(error => app.log.warn(error))
  }, 60_000)
  planSweep.unref()
  app.addHook('onClose', async () => { clearInterval(planSweep) })
  registerProjectGitRoutes(app, gitWorkspaces)
  // Компоненты проекта в Make: тот же сервис рабочих копий плюс Storybook на машине.
  const storybookSessions = new StorybookSessions({
    settings: db.settings,
    registry: {
      ptyStart: (agentId, ptyId, cols, rows, cwd, emit) => agentRegistry.ptyStart(agentId, ptyId, cols, rows, cwd, emit),
      ptyInput: (ptyId, data) => agentRegistry.ptyInput(ptyId, data),
      ptyKill: (ptyId) => agentRegistry.ptyKill(ptyId),
      ptyLive: (ptyId) => agentRegistry.ptyLive(ptyId),
      http: (agentId, request) => agentRegistry.http(agentId, request),
      isOnline: (agentId) => agentRegistry.isOnline(agentId),
      nameOf: (agentId) => agentRegistry.nameOf(agentId)
    }
  })
  registerProjectComponentsRoutes(app, {
    standProxy: proxyPorts(opts.config.standProxyPorts).length ? standProxy : undefined,
    git: gitWorkspaces,
    storybook: storybookSessions,
    tickets: new ComponentTicketService({ db, git: gitWorkspaces }),
    tunnels: {
      isOnline: (agentId) => agentRegistry.isOnline(agentId),
      // Туннель поднимает только своя машина пользователя: чужой агент слушать порт не должен.
      ownsAgent: async (userId, agentId) => (await db.machines.listAgents(userId)).some((agent) => agent.id === agentId),
      create: async (id, sourceAgentId, targetAgentId, targetPort, authorize) =>
        agentRegistry.createTunnel(id, sourceAgentId, targetAgentId, targetPort, authorize),
      close: (id) => agentRegistry.closeTunnel(id)
    }
  })

  // The signal handler saves unfinished answers before it closes the server (shutdown.ts).
  app.decorate('saveInterruptedTurns', () => turnManager.flushInterrupted())
  // Плановая остановка (деплой/SIGTERM → app.close()): сохранить частичные
  // ответы активных ходов, чтобы рестарт контейнера не терял набранный текст.
  app.addHook('onClose', async () => {
    if (accountingTimer) clearInterval(accountingTimer)
    await turnManager.flushInterrupted()
    await accounting?.shutdown()
    accountingStore?.close()
  })

  const makeHandlers = (user: SessionUser, sid: string | null, token: string, delegated?: ChatDelegationReference, chatOnly = false): WsHandlers =>
    createSession({
      delegation: delegated,
      chatOnly,
      billingSession: delegated ? undefined : billingSessions.register(user, sid, token),
      db,
      turns: turnManager,
      user,
      // Свой sid нужен, чтобы отличить «завершили эту вкладку» от «завершили
      // соседнюю»: первой полагается уйти на экран входа, второй — обновить список.
      sid,
      sessions: sessionHub,
      sttEngine,
      sttClient,
      getWhisperModel: machineWhisperModel,
      ttsClient,
      diarization,
      capabilities,
      modelDownload,
      agentsFeed: {
        // Список машин — только этого пользователя (изоляция).
        list: async () => {
          const online = agentRegistry.onlineIds()
          return (await db.machines.listAgents(user.name)).map((a) => ({
            ...a,
            online: online.has(a.id),
            version: agentRegistry.versionOf(a.id),
            telemetry: agentRegistry.telemetryOf(a.id),
            imageHost: agentRegistry.imageHostOf(a.id),
            health: agentRegistry.healthOf?.(a.id),
            updateStatus: agentRegistry.updateStatusOf?.(a.id)
          }))
        },
        subscribe: (cb) => agentRegistry.onChange(cb)
      },
      ...(runnerFs
        ? {
            observerTail: {
              watchCc: (userId, slug, id, onItems) => runnerFs.watchCc(userId, slug, id, onItems),
              watchCx: (userId, id, onItems) => runnerFs.watchCx(userId, id, onItems)
            }
          }
        : {}),
      pty: {
        start: (agentId, ptyId, cols, rows, cwd, emit) =>
          agentRegistry.ptyStart(agentId, ptyId, cols, rows, cwd, emit),
        input: (ptyId, data) => agentRegistry.ptyInput(ptyId, data),
        resize: (ptyId, cols, rows) => agentRegistry.ptyResize(ptyId, cols, rows),
        detach: (ptyId) => agentRegistry.ptyDetach(ptyId),
        kill: (ptyId) => agentRegistry.ptyKill(ptyId)
      },
      // Live board: membership check + change subscriptions.
      board: {
        canAccess: async (projectId) => await db.projects.isProjectMember(user.name, projectId),
        subscribe: kanban.service.board.subscribe,
        subscribePreparationRuns: kanban.service.board.subscribePreparationRuns,
        subscribeTaskRepositories: kanban.service.board.subscribeTaskRepositories,
        subscribeQaStages: kanban.service.board.subscribeQaStages,
        subscribeImprovements: kanban.service.board.subscribeImprovements,
        subscribeReleases: kanban.service.board.subscribeReleases
      },
      preparationNotifications: {
        canAccess: async (projectId) => await db.projects.getProject(user.name, projectId) !== null,
        subscribe: kanban.service.notifications.subscribe
      },
      ci: kanban.service.runs,
      frames,
      kbUsage,
      authStatus,
      preview: {
        subscribe: (userId, sink) => previewRelay.subscribe(userId, sink),
        resolve: (userId, requestId, outcome, conversationId) => previewRelay.resolve(userId, requestId, outcome, conversationId)
      },
      make: { subscribe: (userId, sink) => make.service.subscribe(userId, sink) },
      widgetUi: {
        subscribe: (userId, sink) => widgetUiRelay.subscribe(userId, sink),
        resolve: (userId, requestId, outcome, conversationId) => widgetUiRelay.resolve(userId, requestId, outcome, conversationId),
        // Снимок принимаем только от владельца разговора: чужой кадр не должен
        // подменять ассистенту представление о чужом экране.
        surfaceChanged: async (userId, conversationId, surface) => {
          if (await db.chat.conversationOwner(conversationId) === userId) widgetContexts.updateSurface(conversationId, surface)
        }
      }
    })

  await app.register(async (scoped) => {
    scoped.get('/ws', { websocket: true }, async (socket, request) => {
      // Тестовый оверрайд обработчиков — без аутентификации.
      if (opts.createWsHandlers) {
        await attachWs(socket, opts.createWsHandlers(), { maintenance })
        return
      }
      // Аутентификация WS: токен в query (?token=…). Нет/неверный/заблокирован → закрываем.
      // Токен в query (desktop/старые клиенты) либо cookie-сессия web (п.5): браузер шлёт cookie при upgrade сам.
      const wsQuery = request.query as { token?: string; tenantId?: string } | undefined
      if (rejectsAttribution(request.query)) { socket.close(4003, 'Untrusted attribution'); return }
      const browserSession = browserSessions.requests.get(request)
      const token = oauth ? request.headers.authorization?.replace(/^Bearer /, '') : browserSession ? request.headers.authorization?.replace(/^Bearer /, '')
        : wsQuery?.token ?? cookieToken(request.headers.cookie)
      // Кадры, пришедшие пока идёт проверка сессии (запросы к базе), нельзя терять: клиент шлёт
      // первое сообщение сразу после open, а слушатель появится только в attachWs. С SQLite проверка
      // укладывалась в микрозадачи и окно было незаметно; с Postgres оно — миллисекунды сети.
      const early: Array<[Buffer, boolean]> = []
      const buffer = (data: Buffer, isBinary: boolean): void => { early.push([data, isBinary]) }
      socket.on('message', buffer)
      const verifySocket = async () => {
        if (browserSession && !browserSessions.current(browserSession)) return null
        if (!token && !(oauth && request.headers.cookie) && request.headers[DELEGATION_HEADER] === undefined) return null
        try {
          const tenantId = wsQuery?.tenantId ?? request.headers['x-sislexa-tenant-id']
          const verdict = await authenticate({method:'GET',url:'/ws',headers:{...(token ? {authorization:'Bearer '+token} : {}), ...(oauth ? {cookie: request.headers.cookie} : {}), [DELEGATION_HEADER]: request.headers[DELEGATION_HEADER], ...(tenantId ? {'x-sislexa-tenant-id':tenantId} : {})}})
          return verdict.ok ? verdict.user : null
        } catch { return null }
      }
      const user = await verifySocket()
      if (!user) {
        socket.off('message', buffer)
        socket.close(browserSession ? 4403 : 1008, 'Unauthorized')
        return
      }
      // A role change requires fresh handlers; an old socket must not retain its former privileges.
      const socketIdentityCurrent = async () => {
        const active = await verifySocket()
        if (delegated) { try { await delegation!.current(delegated) } catch { return false } }
        return sameAccountContext(user, active)
      }
      let delegated: ChatDelegationReference | undefined
      const grant = request.headers[DELEGATION_HEADER]
      try {
        if (grant !== undefined) {
          if (!delegation || typeof grant !== 'string') throw new DelegationDenied()
          delegated = await delegation.bind(grant, user.name, user.account?.tenantId)
        }
      } catch { socket.off('message', buffer); socket.close(4003, 'Delegation denied'); return }
      const sid = verifyToken(token, sessionSecret)?.sid ?? null
      const expiryTimer = browserSession ? setTimeout(() => socket.close(4401, 'Chat session expired'),
        Math.max(1, browserSession.expiresAt - Date.now())) : undefined
      expiryTimer?.unref()
      socket.once('close', () => clearTimeout(expiryTimer))
      const unsubscribe = sessionHub.onChange(event => {
        if(event.user!==user.name)return
        if(event.revokedSid===sid)queueMicrotask(()=>socket.close(browserSession ? 4403 : 4001,'Session revoked'))
        else void socketIdentityCurrent().then(active=>{if(!active)socket.close(browserSession ? 4403 : 4001,'Session revoked')})
      })
      let checkingIdentity=false
      const identityTimer=setInterval(()=>{
        if(checkingIdentity||socket.readyState!==socket.OPEN)return
        checkingIdentity=true
        void socketIdentityCurrent().then(active=>{if(!active)socket.close(browserSession ? (browserSessions.current(browserSession) ? 4403 : 4401) : 4001,'Session expired')}).finally(()=>{checkingIdentity=false})
      },30_000)
      identityTimer?.unref()
      socket.once('close',()=>{
        unsubscribe()
        if(identityTimer)clearInterval(identityTimer)
        if(delegated) delegation?.release(delegated)
      })
      socket.off('message', buffer)
      let browserReady = false
      await attachWs(socket, makeHandlers(user, sid, token!, delegated, !!browserSession), {
        maintenance,
        unauthorizedCloseCode: browserSession ? 4403 : 4001,
        initialFrames: early,
        authorizeMessage: async () => {
          if (browserSession && !browserSessions.current(browserSession)) { socket.close(4401, 'Chat session expired'); return false }
          if (!await socketIdentityCurrent()) return false
          try { if (delegated) await delegation!.current(delegated); return true } catch { return false }
        },
        authorizeOutput: delegated || browserSession ? async message => {
          if (browserSession && !await socketIdentityCurrent()) return false
          if (browserSession?.conversationId && 'conversationId' in message && message.conversationId !== browserSession.conversationId) return false
          if (!delegated) {
            if ('conversationId' in message && typeof message.conversationId === 'string') {
              const conversation = await db.chat.getConversation(user.name, message.conversationId)
              if (!conversation || conversation.tenantId !== user.account?.tenantId) return false
            }
            if (message.t === 'chat.ready') { browserReady = true; return true }
            return browserReady && (message.t.startsWith('claude.') || message.t === 'chat.message' || message.t === 'chat.settings.updated')
          }
          if (message.t === 'chat.ready') {
            try {
              const resources = message.snapshot.context.resources
              if (resources.kind !== 'conversation-ids') return false
              for (const id of resources.conversationIds) await delegation!.authorize(delegated!, 'read', id)
              return true
            } catch { return false }
          }
          if (!('conversationId' in message) || typeof message.conversationId !== 'string') return false
          try { await delegation!.authorize(delegated!, 'read', message.conversationId); return true } catch { return false }
        } : undefined,
        authorizeCommand: async (message, context) => {
          if (rejectsAttribution(message)) return false
          if (browserSession && !['chat.connect', 'claude.send', 'claude.cancel', 'claude.queue.edit',
            'claude.queue.delete', 'claude.queue.reorder', 'claude.queue.now'].includes(message.t)) return false
          if (browserSession?.conversationId && 'conversationId' in message
            && message.conversationId !== undefined && message.conversationId !== browserSession.conversationId) return false
          if (browserSession && message.t === 'claude.send' && message.attachments !== undefined) {
            if (!Array.isArray(message.attachments) || message.attachments.some(id => {
              const upload = typeof id === 'string' ? uploads.get(id) : undefined
              return !upload || upload.ownerId !== user.name || upload.tenantId !== user.account?.tenantId
                || upload.conversationId !== message.conversationId
            })) {
              context.send({ t: 'claude.error', conversationId: message.conversationId, message: 'attachment_not_allowed' })
              return false
            }
          }
          if (browserSession && message.t === 'chat.connect' && !delegated) {
            if (message.v !== 1 || !user.account) return false
            context.send({ t: 'chat.ready', snapshot: {
              version: 1, connectionId: browserSession.sessionId, cursor: randomBytes(16).toString('hex'),
              context: createVerifiedChatApplicationContext({
                version: 1, application: { version: 1, originApplicationId: 'core', executorApplicationId: 'core', tokenId: null, delegationId: null },
                principal: { identityIssuer: 'identity', userId: user.name, tenantId: user.account.tenantId,
                  environmentId: component?.config.environmentId ?? 'legacy' },
                sessionId: browserSession.sessionId, verifiedAt: Date.now(), expiresAt: browserSession.expiresAt,
                permissions: hasProductCapability(user.account, 'chat.use') ? CHAT_PERMISSIONS : ['chat:conversations:read', 'chat:settings:read', 'chat:turns:cancel'], resources: { kind: 'all-conversations' },
                capabilities: [{ id: 'chat.text', available: hasProductCapability(user.account, 'chat.use'),
                    ...(!hasProductCapability(user.account, 'chat.use') ? { reason: 'not-granted' as const } : {}) }, { id: 'chat.attachments', available: true },
                  { id: 'chat.queue', available: true }, { id: 'chat.tools', available: false, reason: 'host-unsupported' },
                  { id: 'chat.voice.input', available: false, reason: 'host-unsupported' },
                  { id: 'chat.voice.output', available: false, reason: 'host-unsupported' }]
              }, Date.now()),
              settings: (await db.settings.getChatSettings(user.name))!,
              reconnect: { status: 'resync-required', reason: 'initial-connect' }
            } })
            return false
          }
          if (delegated) {
            try {
              if (message.t === 'chat.connect') {
                const id = browserSession?.conversationId ?? message.conversationId
                if (message.v !== 1 || !id) throw new DelegationDenied()
                context.send({ t: 'chat.ready', snapshot: await delegation!.snapshot(delegated, id, !!accounting) })
                return false
              }
              if (!['claude.send', 'claude.cancel', 'claude.queue.edit', 'claude.queue.delete', 'claude.queue.reorder', 'claude.queue.now'].includes(message.t)
                || !('conversationId' in message) || typeof message.conversationId !== 'string') throw new DelegationDenied()
              if (message.t === 'claude.send' && (message.attachments?.length || message.assistantContext || message.execTarget)) throw new DelegationDenied()
              const scope = ['claude.send', 'claude.queue.now'].includes(message.t) ? 'execute' : 'write'
              await delegation!.authorize(delegated, scope, message.conversationId)
              const ids = message.t === 'claude.queue.reorder' ? message.ids
                : message.t === 'claude.queue.edit' || message.t === 'claude.queue.delete' || message.t === 'claude.queue.now'
                  ? [message.id] : []
              for (const id of ids) {
                const payload = await db.chat.queuedTurnPayload(user.name, message.conversationId, id)
                if (!payload?.delegation || payload.delegation.applicationId !== delegated.applicationId
                  || payload.delegation.grantId !== delegated.grantId) throw new DelegationDenied()
              }
            } catch { context.send({ t: 'claude.error', conversationId: '', message: 'delegation_denied' }); return false }
          }
          const error = await commandAccessError(db, user, message)
          if (error) { context.send(error); return false }
          return true
        },
        // Логгер Fastify выключен — пишем в stdout контейнера: по счётчикам видно, какие кадры забили очередь.
        onOverflow: (info) => console.warn('[ws] исходящая очередь переполнена, соединение разорвано:', JSON.stringify({ user: user.name, ...info }))
      })
    })
  })

  if(managedIdentity && localApplication(deployment, 'identity')){
    for(const prefix of ['/login/','/account/']){
      const proxy=async(req:import('fastify').FastifyRequest,reply:import('fastify').FastifyReply)=>{
        const response=await managedIdentity.publicFetchImpl(new URL(req.url,managedIdentity.url),{redirect:'error'})
        return reply.code(response.status).type(response.headers.get('content-type')??'application/octet-stream').header('cache-control',response.headers.get('cache-control')??'no-cache').send(Buffer.from(await response.arrayBuffer()))
      }
      app.get(prefix,proxy);app.get(prefix+'*',proxy)
    }
  }
  registerApplicationFrontends(app, opts.config.applicationFrontends, undefined, deployment, opts.config.applicationFrontendsOverride)

  // The recorder is an owner-built artifact, also available when the host runs in Vite.
  if (opts.config.readerMode === 'embedded') {
    const recorderDir = opts.config.webRecorderDir && existsSync(opts.config.webRecorderDir)
      ? opts.config.webRecorderDir
      : dirname(createRequire(import.meta.url).resolve('@sislexa/web-reader/recorder/index.html'))
    const { default: fastifyStatic } = await import('@fastify/static')
    await app.register(fastifyStatic, {
      root: recorderDir, prefix: '/web-recorder/', wildcard: false, decorateReply: false
    })
  }
  if (opts.config.webDir && existsSync(opts.config.webDir)) {
    await registerBrowserUi(app, opts.config.webDir, opts.config.browserUiDir ?? join(opts.config.dataDir, 'browser-ui'))
  }

  app.addHook('onClose', async () => {
    if (!opts.db) db.close() // закрываем только созданную нами БД
  })

  app.addHook('onListen', async () => turnManager.resumeDeploymentQueue())
  return app
}
