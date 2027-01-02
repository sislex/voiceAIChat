/** Public, user-authenticated subset of the private LLM Runner v1 contract. */
export const MODEL_RUNNER_API_PREFIX = '/api/model-runner/v1/'
/** Transparent speech runner transport; append the runner's /v1 paths to a kind base. */
export const SPEECH_RUNNER_API_PREFIX = '/api/speech-runner/v1/'
export type SpeechProxyKind = 'stt' | 'tts' | 'translate'
export interface SpeechProxyCapabilities { speechProxy?: SpeechProxyKind[] }
export const SPEECH_PROXY_LIMITS = { concurrency: 8, requestsPerMinute: 120, bodyBytes: 16 * 1024 * 1024 } as const

import type { BoardRequestOptions } from './projects'
import type { MakePresenceClient } from '@voicechat/make-contracts/make'
// Контракт клиент↔сервер (Ф1). HTTP REST — запрос/ответ; WebSocket — стриминг.
// Семантика соответствует прежним Electron-IPC каналам (1:1), но транспорт-нейтральна.

import type {
  ClaudeLogEntry,
  Conversation,
  LlmProvider,
  Message,
  MessageAttachment,
  MessageRole,
  SttSegment,
  TurnMeta,
  TurnUsage,
  WhisperModel
} from './types'
import type { CcItem } from './cc'
import type { CxItem } from './codexSessions'
import type { MachineCommandEvent, MachineStatusEvent } from '@sislexa/agent-contracts'
import type { CiRunDetail, CiLogLine, CiRun, CiRunStep, CiFixAttempt, CiRunConclusion, CiRunSummary, CiInteraction } from './ci'
import type { KbUsageQuery } from './kb'
import type { QaRunStage } from './qa'
import type { PreviewAction, PreviewActionResult } from '@voicechat/browser-contracts/previewActions'
import type { WidgetUiAction, WidgetUiActionResult } from './widgetAssistant'
import type { LoginStatusMap } from './auth'

/** Preserve legacy boolean calls and share selection across both board phases. */
function boardQuery(options?: boolean | BoardRequestOptions): string {
  const selection = typeof options === 'boolean' ? { includeCompleted: options } : options
  const query: string[] = []
  if (selection?.includeCompleted) query.push('includeCompleted=1')
  if (selection?.projects !== undefined) {
    query.push('projects=' + selection.projects.map(id => encodeURIComponent(id)).join(','))
  }
  return query.length ? '?' + query.join('&') : ''
}

// --- Общие ---------------------------------------------------------------

/** Сегмент для передачи по сети (совпадает с SttSegment). */
export type SttSegmentWire = SttSegment

/** Обновление распознавания (частичное/финальное). */
export interface SttUpdate {
  segments: SttSegmentWire[]
  text: string
}

/** Статус локальной модели Whisper. */
export interface SttStatus {
  present: boolean
  model: WhisperModel
}

/** Доступность одной функции (STT/TTS) на этой машине/в контейнере. */
export interface CapabilityStatus {
  /** A voice engine or service is configured, independently of health, resources and user access. Omitted by older servers. */
  configured?: boolean
  code?: string
  retryable?: boolean
  /** Функция разрешена (ресурсов достаточно). */
  available: boolean
  /** Причина недоступности для показа в UI ('' — если доступно). */
  reason: string
}

/**
 * Возможности системы по ресурсам контейнера. Считаются на сервере при старте:
 * если памяти меньше порога — распознавание речи (STT) и/или озвучка (TTS)
 * блокируются (и в настройках, и жёстко на сервере).
 */
export interface SystemCapabilities {
  rolesMode?: boolean
  /** The conversation mode «Диспетчер» is available. */
  dispatcherMode?: boolean
  /** Mode of a new conversation; absent — the ordinary one. */
  defaultProcessing?: import('./roles').ProcessingMode
  planExecution?: boolean
  planWrites?: boolean
  stt: CapabilityStatus
  tts: CapabilityStatus
  /** Deployment configuration only; absence preserves legacy client behavior, not an outage signal. */
  analytics?: { configured: boolean }
  /** Лимит памяти контейнера (cgroup) либо память хоста, байты. */
  memoryLimitBytes: number
  /** Число доступных CPU (cgroup-квота либо ядра хоста). */
  cpuCount: number
}

// --- HTTP REST -----------------------------------------------------------
//
// GET    /api/health                         -> { ok, version }
// GET    /api/conversations                  -> Conversation[]
// POST   /api/conversations {title?}         -> Conversation
// GET    /api/conversations/:id              -> ConversationWithMessages | 404
// POST   /api/conversations/:id/thread/reset -> Conversation | 404
// PATCH  /api/conversations/:id {title}      -> Conversation
// DELETE /api/conversations/:id              -> { ok }
// POST   /api/conversations/:id/messages AddMessageArgs -> Message
// POST   /api/migrations/desktop DesktopMigrationBundle -> DesktopMigrationResult
// GET    /api/settings                       -> Settings
// PUT    /api/settings  Settings             -> Settings
// GET    /api/system/capabilities            -> SystemCapabilities
// GET    /api/stt/status                     -> SttStatus
// GET    /api/tts/voices                     -> TtsVoiceInfo[]
// GET    /api/tts/catalog                    -> TtsVoiceCatalog

/** Optional paging; before is applied only when limit is supplied. */
export interface ConversationHistoryQuery {
  /** Integer in 1..200. Omit for the legacy full history. */
  limit?: number
  before?: string
}

export interface ConversationHistory {
  hasMore: boolean
  oldestId: string | null
  /** Total published messages, independent of before. */
  total: number
}

export const INVALID_HISTORY_CURSOR = 'invalid_history_cursor' as const

export interface ConversationWithMessages {
  conversation: Conversation
  messages: Message[]
  /** Present only when limit was supplied. */
  history?: ConversationHistory
}

/** Full service data loaded for one message on demand. */
export interface MessageServiceData {
  activity?: ClaudeLogEntry[]
  request?: TurnMeta['request']
}

export interface AddMessageArgs {
  /** Заранее назначенный клиентом id; ключ идемпотентности повторного POST. */
  messageId?: string
  role: MessageRole
  text: string
  time: string
  /** Движок ответа (для роли 'ai'); запекается в сообщение. */
  engine?: LlmProvider
  /** Метаданные хода (токены/тайминги/детали запроса) — для роли 'ai'. */
  meta?: TurnMeta
  /** Цель этой реплики: id машины, null — сервер, 'none' — команды запрещены. */
  execTarget?: string | null
  /** Только метаданные вложений, без байтов. */
  attachments?: MessageAttachment[]
}

/** Legacy-данные монолитного desktop для одноразового идемпотентного импорта. */
export interface DesktopMigrationBundle {
  conversations: Array<{
    conversation: Pick<Conversation, 'id' | 'title' | 'createdAt' | 'updatedAt' | 'claudeSessionId' | 'execTarget'>
    messages: Message[]
  }>
}

export interface DesktopMigrationResult {
  conversationsImported: number
  messagesImported: number
}

export interface HealthResponse {
  application?: import('./applicationRelease').ApplicationRuntimeMetadata
  ok: true
  /** Номер версии собранного релиза; null, если release-метаданные не переданы. */
  version: string | null
  /** ISO-время сборки/выпуска релиза. */
  releasedAt: string
  /** Короткий Git SHA собранного релиза; null вне Git-сборки. */
  commit: string | null
  /** Номер связанной задачи в формате chat-149; null, если определить нельзя. */
  task: string | null
  /** When this deployment started running the current Core release; omitted when unknown. */
  updatedAt?: string
}

/** Пути REST (единый источник для сервера и клиентов). */
export type SitePlan = 'free' | 'start' | 'pro' | 'max'
export type SiteTariffEvent = { login: string; eventId: string } & (
  | { action: 'trial' | 'cancel' | 'refund' }
  | { action: 'activate'; plan: Exclude<SitePlan, 'free'>; endsAt: number }
  | { action: 'extend'; endsAt: number }
  | { action: 'gift'; plan: 'pro' | 'max' }
)
export interface SiteTariffOffer {
  plan: SitePlan
  name: string
  monthlyMicroUsd: number
  annualMicroUsd: number | null
  storageBytes: number
  models: SiteTariffBalance['availableModels']
  dailyMicroUsd: number
  poolMicroUsd: number
  giftMicroUsd: number
  giftDays: number | null
  weeklySonnet: number
  trialMicroUsd: number | null
}
export interface SiteTariffBalance {
  period: { kind: 'trial' | 'paid'; startsAt: number; endsAt: number | null } | null
  gifts: { kind: 'verified' | 'payment'; remainingMicroUsd: number; expiresAt: number | null }[]
  weeklySonnet: { remaining: number; resetsAt: number }
  estimatedReplies: Record<string, number | null>
  plan: SitePlan
  dailyRemainingMicroUsd: number
  poolKind: 'gift' | 'monthly'
  poolRemainingMicroUsd: number
  dailyResetAt: number
  monthlyResetAt: number
  availableModels: { provider: 'claude' | 'codex'; model: string }[]
}

export const REST = {
  makeDesktopLatest: '/api/make-desktop/latest',
  makeDesktopDownload: (platform: import('./makeDesktop').MakeDesktopPlatform, version?: string) =>
    '/api/make-desktop/download/' + platform + (version ? '?version=' + encodeURIComponent(version) : ''),
  makeDesktopUpdate: (file: string, channel = 'stable') =>
    '/api/make-desktop/update/' + encodeURIComponent(channel) + '/' + encodeURIComponent(file),
  githubAccess: '/api/me/github-access',
  githubAccessVerify: '/api/me/github-access/verify',
  makeProjectDefaults: '/api/me/make-project-defaults',
  devStandAccess: '/api/dev-stand-access',
  projectDevStands: (id: string) => `/api/projects/${encodeURIComponent(id)}/dev-stands`,
  projectDevStand: (id: string, standId: string) => `/api/projects/${encodeURIComponent(id)}/dev-stands/${encodeURIComponent(standId)}`,
  projectDevStandDeliveries: (id: string, standId: string) => `/api/projects/${encodeURIComponent(id)}/dev-stands/${encodeURIComponent(standId)}/deliveries`,
  projectDevStandSyncDev: (id: string, standId: string) => `/api/projects/${encodeURIComponent(id)}/dev-stands/${encodeURIComponent(standId)}/sync-dev`,
  projectDevStandSyncDevStatus: (id: string, standId: string) => `/api/projects/${encodeURIComponent(id)}/dev-stands/${encodeURIComponent(standId)}/sync-dev/status`,
  projectDevStandComponent: (id: string, standId: string, component: import('./devStand').DevComponentId) =>
    `/api/projects/${encodeURIComponent(id)}/dev-stands/${encodeURIComponent(standId)}/components/${encodeURIComponent(component)}`,
  uiPerformance: '/api/ui-performance',
  uiPerformanceReport: '/api/ui-performance/report',
  health: '/api/health',
  kbStatus: '/api/kb/status',
  kbModules: '/api/kb/modules',
  kbModulesReconcile: '/api/kb/modules/reconcile',
  /** GET ?days=14 — how well the knowledge base answers; administrators only. */
  adminKbQuality: '/api/admin/kb-quality',
  kbTopics: '/api/kb/topics',
  kbSearch: '/api/kb/search',
  kbContext: '/api/kb/context',
  kbDocument: (id: string) => `/api/kb/documents/${encodeURIComponent(id)}`,
  /** Запись статьи БЗ (создание/правка); раздел и проект — в теле запроса. */
  kbDocuments: '/api/kb/documents',
  /** «Исследовать проект»: POST — запустить, GET — состояние последнего прогона. */
  projectKbResearch: (id: string) => `/api/projects/${encodeURIComponent(id)}/kb/research`,
  /** Телеметрия обращений модели к БЗ: по одному чату и агрегат по проекту. */
  conversationKbUsage: (id: string) => `/api/conversations/${encodeURIComponent(id)}/kb-usage`,
  conversationThreadCost: (id: string) => `/api/conversations/${encodeURIComponent(id)}/thread-cost`,
  conversationSummary: (id: string) => `/api/conversations/${encodeURIComponent(id)}/summary`,
  conversationSummaryRefresh: (id: string) => `/api/conversations/${encodeURIComponent(id)}/summary/refresh`,
  conversationKbUsageViewed: (id: string) => `/api/conversations/${encodeURIComponent(id)}/kb-usage/viewed`,
  projectKbUsage: (id: string) => `/api/projects/${encodeURIComponent(id)}/kb-usage`,
  sessionLogin: '/api/session/login',
  sessionMe: '/api/session/me',
  sessionAccountAccess: '/api/session/account-access',
  billingAccount: '/api/billing/account',
  billingPolicy: '/api/billing/policy',
  analyticsAccount: '/api/analytics/account',
  analyticsActivity: '/api/analytics/activity',
  sessionTariffs: '/api/session/tariffs',
  sessionTariff: (id: string) => `/api/session/tariffs/${encodeURIComponent(id)}`,
  sessionTariffAssignments: '/api/session/tariff-assignments',
  sessionTariffAssignment: (user: string) => `/api/session/tariff-assignments/${encodeURIComponent(user)}`,
  sessionLogout: '/api/session/logout',
  /** Сессии текущего пользователя и «выйти везде» (auth-roadmap п.4). */
  sessionList: '/api/session/list',
  sessionApiTokens: '/api/session/api-tokens',
  sessionApiToken: (sid: string) => `/api/session/api-tokens/${encodeURIComponent(sid)}`,
  /** Bearer → HttpOnly cookie-сессия + CSRF (auth-roadmap п.5). */
  sessionCookie: '/api/session/cookie',
  /** Второй фактор TOTP (auth-roadmap п.6): код после пароля, настройка и отключение. */
  session2fa: '/api/session/2fa',
  session2faSetup: '/api/session/2fa/setup',
  session2faEnable: '/api/session/2fa/enable',
  session2faDisable: '/api/session/2fa/disable',
  sessionLogoutAll: '/api/session/logout-all',
  /** «Это не я»: гасит все сессии и требует смену пароля при следующем входе. */
  sessionPanic: '/api/session/panic',
  /** Снять доверие со всех своих устройств. */
  sessionUntrustAll: '/api/session/untrust-all',
  sessionRevoke: (sid: string) => `/api/session/${encodeURIComponent(sid)}`,
  /** Имя устройства и отметка «доверенное» для своей сессии. */
  sessionUpdate: (sid: string) => `/api/session/${encodeURIComponent(sid)}`,
  /** События безопасности, связанные с конкретным устройством. */
  sessionHistory: (sid: string) => `/api/session/${encodeURIComponent(sid)}/history`,
  adminSessions: (user: string) => `/api/admin/users/${encodeURIComponent(user)}/sessions`,
  adminSessionRevoke: (sid: string) => `/api/admin/sessions/${encodeURIComponent(sid)}`,
  /** Снять доверие с устройства пользователя (админ). */
  adminSessionUntrust: (sid: string) => `/api/admin/sessions/${encodeURIComponent(sid)}/trust`,
  sessionPreview: '/api/session/preview',
  conversations: '/api/conversations',
  conversationTurn: (id: string, turnId: string) => `/api/conversations/${encodeURIComponent(id)}/turns/${encodeURIComponent(turnId)}`,
  cancelConversationTurn: (id: string, turnId: string) => `/api/conversations/${encodeURIComponent(id)}/turns/${encodeURIComponent(turnId)}/cancel`,
  urgentConversationTurn: (id: string, turnId: string) => `/api/conversations/${encodeURIComponent(id)}/turns/${encodeURIComponent(turnId)}/urgent`,
  answerConversationTurn: (id: string, turnId: string) => `/api/conversations/${encodeURIComponent(id)}/turns/${encodeURIComponent(turnId)}/answer`,
  conversationTurns: (id: string) => `/api/conversations/${encodeURIComponent(id)}/turns`,
  conversationGroups: '/api/conversation-groups',
  conversationGroup: (id: string) => `/api/conversation-groups/${encodeURIComponent(id)}`,
  conversationMembership: (id: string) => `/api/conversations/${encodeURIComponent(id)}/membership`,
  /** Make: состояние/файлы проекта разговора. */
  makeState: (id: string) => `/api/make/${encodeURIComponent(id)}`,
  makeFile: (id: string) => `/api/make/${encodeURIComponent(id)}/file`,
  makeRename: (id: string) => `/api/make/${encodeURIComponent(id)}/rename`,
  makeSnapshots: (id: string) => `/api/make/${encodeURIComponent(id)}/snapshots`,
  makeRestore: (id: string, snapshotId: string) => `/api/make/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(snapshotId)}/restore`,
  makeReset: (id: string) => `/api/make/${encodeURIComponent(id)}/reset`,
  makePublish: (id: string) => `/api/make/${encodeURIComponent(id)}/publish`,
  makeCheck: (id: string) => `/api/make/${encodeURIComponent(id)}/check`,
  makeTemplate: (id: string) => `/api/make/${encodeURIComponent(id)}/template`,
  makeUpload: (id: string) => `/api/make/${encodeURIComponent(id)}/upload`,
  makeSearch: (id: string) => `/api/make/${encodeURIComponent(id)}/search`,
  makeReplace: (id: string) => `/api/make/${encodeURIComponent(id)}/replace`,
  makeSnapshotDiff: (id: string, snapshotId: string) => `/api/make/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(snapshotId)}/diff`,
  makeSnapshotFile: (id: string, snapshotId: string) => `/api/make/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(snapshotId)}/file`,
  makeRestoreFile: (id: string, snapshotId: string) => `/api/make/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(snapshotId)}/restore-file`,
  makeImport: (id: string) => `/api/make/${encodeURIComponent(id)}/import`,
  makeImportUrl: (id: string) => `/api/make/${encodeURIComponent(id)}/import-url`,
  makeNotes: (id: string) => `/api/make/${encodeURIComponent(id)}/notes`,
  makeTests: (id: string) => `/api/make/${encodeURIComponent(id)}/tests`,
  makeTestsPage: (id: string, file: string) => `/api/preview/make/${encodeURIComponent(id)}/__tests__?file=${encodeURIComponent(file)}`,
  makeStories: (id: string) => `/api/make/${encodeURIComponent(id)}/stories`,
  /** Страница-раннер сториз внутри превью (cookie-аутентификация, как у превью). */
  makeLibrary: '/api/make/library',
  makeLibraryExport: (id: string) => `/api/make/${encodeURIComponent(id)}/library`,
  makeLibraryInsert: (id: string, slug: string) => `/api/make/${encodeURIComponent(id)}/library/${encodeURIComponent(slug)}/insert`,
  makeLibraryItem: (slug: string) => `/api/make/library/${encodeURIComponent(slug)}`,
  makeShots: (id: string) => `/api/make/${encodeURIComponent(id)}/shots`,
  makeUsage: (id: string) => `/api/make/${encodeURIComponent(id)}/usage`,
  makeComments: (id: string) => `/api/make/${encodeURIComponent(id)}/comments`,
  makePresence: (id: string) => `/api/make/${encodeURIComponent(id)}/presence`,
  makeComment: (id: string, commentId: string) => `/api/make/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`,
  /** Комментарии зрителей публикации (roadmap-4 п.34): GET — одобренные, POST — новый (в модерацию). */
  makePublicComments: (token: string) => `/p/${encodeURIComponent(token)}/__comments__`,
  makeCleanup: (id: string) => `/api/make/${encodeURIComponent(id)}/cleanup`,
  makeShotImage: (id: string, shotId: string) => `/api/preview/make/${encodeURIComponent(id)}/__shots__/${encodeURIComponent(shotId)}.png`,
  makeGalleryPage: (id: string) => `/api/preview/make/${encodeURIComponent(id)}/__gallery__`,
  makeStoriesPage: (id: string) => `/api/preview/make/${encodeURIComponent(id)}/__stories__`,
  /** Превью и ZIP-экспорт живут под /api/preview/…: там действует preview-cookie для iframe и ссылок. */
  makePreview: (id: string) => `/api/preview/make/${encodeURIComponent(id)}/`,
  makeShare: (id: string) => `/api/make/${encodeURIComponent(id)}/share`,
  /** Обратная связь Make → доска: задачи, ссылающиеся на проект (или его страницу). */
  // Обмен с репозиторием проекта: листинг машины, копирование в мастерскую,
  // статусы связей и возврат правок в проект.
  makeProjectFiles: (id: string) => `/api/make/${encodeURIComponent(id)}/project-files`,
  makeProjectLinks: (id: string) => `/api/make/${encodeURIComponent(id)}/project-links`,
  makeProjectPull: (id: string) => `/api/make/${encodeURIComponent(id)}/project-pull`,
  makeTaskLinks: (id: string) => `/api/make/${encodeURIComponent(id)}/task-links`,
  makeTaskLink: (id: string, linkId: string) => `/api/make/${encodeURIComponent(id)}/task-links/${encodeURIComponent(linkId)}`,
  makeShareGrants: (id: string) => `/api/make/${encodeURIComponent(id)}/share/grants`,
  makeShared: (token: string) => `/api/make/shared/${encodeURIComponent(token)}`,
  makeSharedFile: (token: string, path: string) => `/api/make/shared/${encodeURIComponent(token)}/file?path=${encodeURIComponent(path)}`,
  makeSharedStories: (token: string) => `/api/make/shared/${encodeURIComponent(token)}/stories`,
  makeSharedPreview: (token: string) => `/api/preview/make-shared/${encodeURIComponent(token)}/`,
  makeExport: (id: string) => `/api/preview/make/${encodeURIComponent(id)}/export.zip`,
  conversationDraft: '/api/conversations/draft',
  conversationsSearch: '/api/conversations/search',
  /** Полнотекстовый поиск по сообщениям пользователя (FTS5). */
  universalSearch: '/api/universal-search',
  messagesSearch: '/api/search',
  conversation: (id: string, query?: ConversationHistoryQuery) => {
    const params: string[] = []
    if (query?.limit !== undefined) params.push(`limit=${query.limit}`)
    if (query?.before !== undefined) params.push(`before=${encodeURIComponent(query.before)}`)
    return `/api/conversations/${id}${params.length ? `?${params.join('&')}` : ''}`
  },
  conversationThreadReset: (id: string) => `/api/conversations/${encodeURIComponent(id)}/thread-reset`,
  /** Compatibility route for published clients expecting a Conversation response. */
  conversationThreadResetLegacy: (id: string) => `/api/conversations/${encodeURIComponent(id)}/thread/reset`,
  conversationMachines: (id: string) => `/api/conversations/${encodeURIComponent(id)}/machines`,
  turnActions: (id: string, turnId: string) => `/api/conversations/${encodeURIComponent(id)}/turns/${encodeURIComponent(turnId)}/actions`,
  studioEconomics: '/api/studio/economics',
  openTurnInStudio: (id: string, turnId: string) => `/api/conversations/${encodeURIComponent(id)}/turns/${encodeURIComponent(turnId)}/actions/open-in-studio`,
  saveTurn: (id: string, turnId: string) => `/api/conversations/${encodeURIComponent(id)}/turns/${encodeURIComponent(turnId)}/actions/save`,
  conversationContextSnapshot: (id: string) => `/api/conversations/${encodeURIComponent(id)}/context-snapshot`,
  /** Включить/выключить пункт контекста разговора (тумблер инспектора). */
  conversationContextItem: (id: string, itemId: string) => `/api/conversations/${encodeURIComponent(id)}/context/${encodeURIComponent(itemId)}`,
  /**
   * Предпросмотр автоконтекста БЗ по черновику сообщения. POST, а не GET с
   * query: черновик — текст пользователя, и в URL он попадать не должен.
   */
  conversationContextKbPreview: (id: string) => `/api/conversations/${encodeURIComponent(id)}/context-kb-preview`,
  /** Прочитать цепочку AGENTS.md рабочей директории разговора (по явной просьбе). */
  conversationAgentsChain: (id: string) => `/api/conversations/${encodeURIComponent(id)}/agents-chain`,
  /**
   * Скопировать набор выключенных источников контекста из другого разговора.
   * POST с телом `{ fromConversationId }`: разговор-источник — не параметр
   * адреса, а данные операции, и в URL ему не место.
   */
  conversationContextConfiguration: (id: string) => `/api/conversations/${encodeURIComponent(id)}/context-configuration`,
  conversationContextCopy: (id: string) => `/api/conversations/${encodeURIComponent(id)}/context-copy`,
  /** Чем контекст этого разговора отличается от другого (без изменений). */
  conversationContextDiff: (id: string, otherId: string) =>
    `/api/conversations/${encodeURIComponent(id)}/context-diff/${encodeURIComponent(otherId)}`,
  conversationProject: (id: string) => `/api/conversations/${encodeURIComponent(id)}/project`,
  conversationStatus: (id: string) => `/api/conversations/${encodeURIComponent(id)}/status`,
  messages: (id: string) => `/api/conversations/${id}/messages`,
  desktopMigration: '/api/migrations/desktop',
  message: (id: string, messageId: string) => `/api/conversations/${id}/messages/${messageId}`,
  messageBranch: (id: string, messageId: string) => `/api/conversations/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}/branch`,
  messageServiceData: (conversationId: string, messageId: string) =>
    `/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/service-data`,
  /** JSON base64, raw bytes or one multipart file; see ChatUploadMetadata in fileStorage.ts. Returns UploadInfo; auth/CSRF required. */
  uploads: '/api/uploads',
  /** Локальная AI-ретушь: crop+маска обрабатываются отдельно, результат публикуется сообщением. */
  imageRetouch: '/api/images/retouch',
  /** Явная публикация временного managed-результата в artifacts разговора. */
  artifactPublish: '/api/artifacts/publish',
  /** Чтение файла с диска сервера (только «своя» область) — картинки от CLI. */
  serverFile: '/api/files/read',
  /** Same-origin прокси внешнего сайта для iframe-превью. */
  preview: (url: string) => `/api/preview?url=${encodeURIComponent(url)}`,
  /** Playwright Reader: оркестрация изолированной Chromium-сессии разговора. */
  browserWindowStatus: (machineId: string) => `/api/browser/window-status?machineId=${encodeURIComponent(machineId)}`,
  browserSessionStart: (id: string) => `/api/browser/${encodeURIComponent(id)}/start`,
  browserSessionCommand: (id: string) => `/api/browser/${encodeURIComponent(id)}/command`,
  browserSessionScreenshot: (id: string) => `/api/browser/${encodeURIComponent(id)}/screenshot`,
  browserSessionFrames: (id: string) => `/api/browser/${encodeURIComponent(id)}/frames`,
  browserSession: (id: string) => `/api/browser/${encodeURIComponent(id)}`,
  settings: '/api/settings',
  llmAccess: '/api/llm-access',
  chatModels: '/api/chat/models',
  /** Личные данные текущей сессии; uid никогда не передаётся клиентом. */
  meLlmAccess: '/api/me/llm-access',
  /**
   * Свой профиль и свой журнал безопасности. Живут вне `/api/admin/`: тот
   * префикс целиком закрыт привилегией `users:manage`, а человек вправе знать
   * о себе то же, что о нём знает администратор. Имени пользователя в пути нет
   * физически — оно берётся из сессии, поэтому чужое подставить некуда.
   */
  meProfile: '/api/me/profile',
  meSecurity: '/api/me/security',
  /** Личный отчёт по расходу моделей текущего пользователя. */
  usage: '/api/usage',
  meUsage: '/api/me/usage',
  meSiteTariff: '/api/me/site-tariff',
  siteTariffs: '/api/session/site-tariffs',
  adminSiteTariffs: '/api/admin/site-tariffs',
  llmEngines: '/api/llm-engines',
  systemCapabilities: '/api/system/capabilities',
  /** Verified application/access context for the current authenticated chat session. */
  chatContext: '/api/chat/context',
  chatSession: '/api/chat/session',
  /** Versioned account chat settings snapshot and revision-checked patches. */
  chatSettings: '/api/chat/settings',
  conversationSettings: (id: string) => `/api/conversations/${encodeURIComponent(id)}/settings`,
  sttStatus: '/api/stt/status',
  sttModels: '/api/stt/models',
  sttModel: (model: string) => `/api/stt/models/${model}`,
  ttsVoices: '/api/tts/voices',
  ttsCatalog: '/api/tts/catalog',
  ttsVoice: (id: string) => `/api/tts/voices/${id}`,
  ttsVoiceDownload: (id: string) => `/api/tts/voices/${id}/download`,
  sttDownload: '/api/stt/download',
  mcpServers: '/api/mcp/servers',
  authStatus: '/api/auth/status',
  agents: '/api/agents',
  agentScript: '/api/agents/script',
  agentInstallAndroid: '/api/agents/install-android.sh',
  agentInstallWindows: '/api/agents/install-windows.ps1',
  /** cmd.exe installer: works without PowerShell; the ps1 route wraps it. */
  agentInstallWindowsCmd: '/api/agents/install-windows.cmd',
  agentInstallLinux: '/api/agents/install-linux.sh',
  agentInstallMacos: '/api/agents/install-macos.sh',
  agentApp: '/api/agents/app',
  loginApplicationArtifacts: '/api/login-application/artifacts',
  loginApplicationDownload: '/api/login-application/download',
  loginEnrollmentIssue: '/api/login-application/enrollments',
  loginEnrollmentRedeem: '/api/login-application/enrollments/redeem',
  loginEnrollmentStatus: (id: string) => `/api/login-application/enrollments/${encodeURIComponent(id)}`,
  desktopApp: '/api/app/desktop',
  androidApp: '/api/app/android',
  androidApk: '/api/app/android/apk',
  agent: (id: string) => `/api/agents/${encodeURIComponent(id)}`,
  agentStorages: (id: string) => `/api/agents/${encodeURIComponent(id)}/storages`,
  conversationStorage: (id: string) => `/api/conversations/${encodeURIComponent(id)}/storage`,
  agentMediaDevices: (id: string) => `/api/agents/${encodeURIComponent(id)}/media/devices`,
  agentMedia: (id: string, action: string) => `/api/agents/${encodeURIComponent(id)}/media/${encodeURIComponent(action)}`,
  agentScreenCapabilities: (id: string) => `/api/agents/${encodeURIComponent(id)}/screen/capabilities`,
  agentBrowser: (id: string, action: string) => `/api/agents/${encodeURIComponent(id)}/browser/${encodeURIComponent(action)}`,
  agentScreen: (id: string, action: string) => `/api/agents/${encodeURIComponent(id)}/screen/${encodeURIComponent(action)}`,
  agentPolicy: (id: string) => `/api/agents/${encodeURIComponent(id)}/policy`,
  agentToken: (id: string) => `/api/agents/${encodeURIComponent(id)}/token`,
  /** Обновить агента на машине: сервер выполняет на ней ту же команду установки. */
  agentUpdate: (id: string) => `/api/agents/${encodeURIComponent(id)}/update`,
  // --- Файловый проводник по машине ---
  agentFs: (id: string) => `/api/agents/${encodeURIComponent(id)}/fs`,
  agentFsPreview: (id: string) => `/api/agents/${encodeURIComponent(id)}/fs/preview`,
  agentFsFile: (id: string) => `/api/agents/${encodeURIComponent(id)}/fs/file`,
  agentFsRename: (id: string) => `/api/agents/${encodeURIComponent(id)}/fs/rename`,
  agentFsMkdir: (id: string) => `/api/agents/${encodeURIComponent(id)}/fs/mkdir`,
  agentFsTrash: (id: string) => `/api/agents/${encodeURIComponent(id)}/fs/trash`,
  agentFsCopyTo: (id: string) => `/api/agents/${encodeURIComponent(id)}/fs/copy-to`,
  agentExec: (id: string) => `/api/agents/${encodeURIComponent(id)}/exec`,
  agentsExecBatch: '/api/agents/exec-batch',
  agentCommands: (id: string) => `/api/agents/${encodeURIComponent(id)}/commands`,
  /** Последняя доступная версия агента (публично; для «Проверить обновления»). */
  agentLatestVersion: '/api/agents/version',
  ccProjects: '/api/cc/projects',
  ccSessions: (slug: string) => `/api/cc/projects/${encodeURIComponent(slug)}/sessions`,
  ccTranscript: (slug: string, id: string) =>
    `/api/cc/projects/${encodeURIComponent(slug)}/sessions/${encodeURIComponent(id)}`,
  ccResume: '/api/cc/resume',
  cxProjects: '/api/cx/projects',
  cxSessions: '/api/cx/sessions',
  cxTranscript: '/api/cx/transcript',
  cxResume: '/api/cx/resume',
  // --- Админ-страница пользователей (только admin) ---
  adminUsers: '/api/admin/users',
  adminStorage: '/api/admin/storage',
  /** Browser test plan grouped by library (admin only). */
  adminTestPlan: '/api/admin/test-plan',
  adminUsersUsageSummary: '/api/admin/users/usage-summary',
  /** Spending at the other installations that share the accounts. */
  adminSiteUsage: '/api/admin/users/site-usage',
  /** Машины одного человека: список людей их не отдаёт, карточка грузит по требованию. */
  adminUserMachines: (name: string) => `/api/admin/users/${encodeURIComponent(name)}/machines`,
  /** Журнал безопасности (auth-roadmap п.7): `?user=&limit=`. */
  adminSecurity: '/api/admin/security',
  /** Инвайты на саморегистрацию (auth-roadmap п.8). */
  adminInvites: '/api/admin/invites',
  adminInvite: (token: string) => `/api/admin/invites/${encodeURIComponent(token)}`,
  sessionInvite: (token: string) => `/api/session/invite/${encodeURIComponent(token)}`,
  sessionRegister: '/api/session/register',
  /** Открытая регистрация с подтверждением email: статус, заявка, подтверждение, повторное письмо; настройка в админке. */
  sessionSignup: '/api/session/signup',
  sessionSignupResend: '/api/session/signup/resend',
  sessionVerify: '/api/session/verify',
  adminSignup: '/api/admin/signup',
  /** Квота собственных проектов текущего пользователя. */
  projectsQuota: '/api/projects/quota',
  /** Сброс пароля кодом администратора (п.10) и смена своего пароля (пп.11–12). */
  sessionReset: '/api/session/reset',
  sessionResetRequest: '/api/session/reset/request',
  sessionResetEmail: '/api/session/reset/email',
  sessionPassword: '/api/session/password',
  /** Отметить уведомления безопасности просмотренными (п.16). */
  sessionNoticesSeen: '/api/session/notices/seen',
  adminUserResetCode: (name: string) => `/api/admin/users/${encodeURIComponent(name)}/reset-code`,
  adminUser: (name: string) => `/api/admin/users/${encodeURIComponent(name)}`,
  adminUserBlock: (name: string) => `/api/admin/users/${encodeURIComponent(name)}/block`,
  adminUserLlmAccess: (name: string) => `/api/admin/users/${encodeURIComponent(name)}/llm-access`,
  adminUserUsage: (name: string) => `/api/admin/users/${encodeURIComponent(name)}/usage`,
  adminUserConversations: (name: string) =>
    `/api/admin/users/${encodeURIComponent(name)}/conversations`,
  adminUserMessages: (name: string) => `/api/admin/users/${encodeURIComponent(name)}/messages`,
  adminLlmEngines: '/api/admin/llm-engines',
  adminModelPrices: '/api/admin/model-prices',
  adminMakeStats: '/api/admin/make/stats',
  adminMachineUpdate: (id: string) => `/api/admin/machines/${encodeURIComponent(id)}/update`,
  adminMachineStats: '/api/admin/machines/stats',
  adminCommandPolicy: '/api/admin/command-policy',
  adminMachineTokenRevoke: (id: string) => `/api/admin/machines/${encodeURIComponent(id)}/token/revoke`,
  agentPinIp: (id: string) => `/api/agents/${encodeURIComponent(id)}/pin-ip`,
  adminMachineMetrics: '/api/admin/machines/metrics',
  adminMakeMetrics: '/api/admin/make/metrics',
  adminOperationsMetrics: '/api/admin/operations/metrics',
  adminOperationsStatus: '/api/admin/operations/status',
  adminModelPrice: (provider: string, model: string) => '/api/admin/model-prices/' + encodeURIComponent(provider) + '/' + encodeURIComponent(model),
  adminLlmEngine: (id: string) => `/api/admin/llm-engines/${encodeURIComponent(id)}`,
  adminLlmEngineHealth: (id: string) => `/api/admin/llm-engines/${encodeURIComponent(id)}/health`,
  /** Запустить безопасный host-side деплой (только admin). */
  adminDeploy: '/api/admin/deploy',
  // --- Проекты + канбан ---
  projects: '/api/projects',
  project: (id: string) => `/api/projects/${encodeURIComponent(id)}`,
  subprojects: (id: string) => `/api/projects/${encodeURIComponent(id)}/subprojects`,
  board: (id: string, options?: BoardRequestOptions) =>
    `/api/projects/${encodeURIComponent(id)}/board${boardQuery(options)}`,
  projectTenant: (id: string) => `/api/projects/${encodeURIComponent(id)}/tenant`,
  // Дерево типов проекта: каталог общий, решения по публикации — под /api/admin/.
  projectInvitations: (id: string) => `/api/projects/${encodeURIComponent(id)}/invitations`,
  projectInvitation: (id: string, invitationId: string) => `/api/projects/${encodeURIComponent(id)}/invitations/${encodeURIComponent(invitationId)}`,
  projectInvitationResend: (id: string, invitationId: string) => `/api/projects/${encodeURIComponent(id)}/invitations/${encodeURIComponent(invitationId)}/resend`,
  // Приём и отклонение — вне /api/projects/: адресат ещё не участник проекта.
  myInvitations: '/api/invitations',
  invitationAccept: (token: string) => `/api/invitations/${encodeURIComponent(token)}/accept`,
  invitationDecline: (token: string) => `/api/invitations/${encodeURIComponent(token)}/decline`,
  /** Публичный превью по ссылке из письма: под /api/session/ его пускает isPublic. */
  invitationPreview: (token: string) => `/api/session/invitation/${encodeURIComponent(token)}`,
  projectDeriveType: (id: string) => `/api/projects/${encodeURIComponent(id)}/derive-type`,
  projectTypes: '/api/project-types',
  projectType: (id: string) => `/api/project-types/${encodeURIComponent(id)}`,
  projectTypePublish: (id: string) => `/api/project-types/${encodeURIComponent(id)}/publish`,
  projectTypeUnpublish: (id: string) => `/api/project-types/${encodeURIComponent(id)}/unpublish`,
  adminProjectTypes: '/api/admin/project-types',
  adminProjectTypeReview: (id: string) => `/api/admin/project-types/${encodeURIComponent(id)}/review`,
  projectMembers: (id: string) => `/api/projects/${encodeURIComponent(id)}/members`,
  projectMember: (id: string, username: string) =>
    `/api/projects/${encodeURIComponent(id)}/members/${encodeURIComponent(username)}`,
  projectMachineShare: (id: string, agentId: string) => `/api/projects/${encodeURIComponent(id)}/machines/${encodeURIComponent(agentId)}/share`,
  projectMachines: (id: string) => `/api/projects/${encodeURIComponent(id)}/machines`,
  projectMachine: (id: string, agentId: string) =>
    `/api/projects/${encodeURIComponent(id)}/machines/${encodeURIComponent(agentId)}`,
  projectDefaultMachine: (id: string) => `/api/projects/${encodeURIComponent(id)}/default-machine`,
  projectAutomatedQaCheck: (id: string) => `/api/projects/${encodeURIComponent(id)}/automated-qa/check`,
  projectUserDefaultMachine: (id: string) => `/api/projects/${encodeURIComponent(id)}/machines/default`,
  /** Снапшот доски; includeCompleted=1 добавляет давно завершённые задачи. */
  projectBoard: (id: string, options?: boolean | BoardRequestOptions) =>
    `/api/projects/${encodeURIComponent(id)}/board${boardQuery(options)}`,
  /**
   * Вторая фаза доски: состояние карточек (чат, merge, подготовка, последний
   * ран) и сводки CI. Отдельный запрос — чтобы доска рисовалась по скелету, не
   * дожидаясь обхода восьми таблиц ранов.
   */
  projectBoardStatuses: (id: string, options?: boolean | BoardRequestOptions) =>
    `/api/projects/${encodeURIComponent(id)}/board/statuses${boardQuery(options)}`,
  /** Вид доски текущего человека в проекте: фильтры, свимлейны, показ скрытых. */
  projectBoardView: (id: string) => `/api/projects/${encodeURIComponent(id)}/board/view`,
  projectColumns: (id: string) => `/api/projects/${encodeURIComponent(id)}/columns`,
  projectColumnsReorder: (id: string) => `/api/projects/${encodeURIComponent(id)}/columns/reorder`,
  projectColumn: (id: string, columnId: string) =>
    `/api/projects/${encodeURIComponent(id)}/columns/${encodeURIComponent(columnId)}`,
  projectColumnHidden: (id: string, columnId: string) =>
    `/api/projects/${encodeURIComponent(id)}/columns/${encodeURIComponent(columnId)}/hidden`,
  projectTasks: (id: string) => `/api/projects/${encodeURIComponent(id)}/tasks`,
  projectTask: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}`,
  projectTaskReworkCycles: (id: string, taskId: string) => `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/rework-cycles`,
  /** Черновики доработок: правятся и удаляются, пока не отправлены. */
  projectTaskReworkDrafts: (id: string, taskId: string) => `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/rework-drafts`,
  projectTaskReworkDraft: (id: string, taskId: string, cycleId: string) => `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/rework-drafts/${encodeURIComponent(cycleId)}`,
  projectTaskReworkDraftSubmit: (id: string, taskId: string, cycleId: string) => `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/rework-drafts/${encodeURIComponent(cycleId)}/submit`,
  projectTaskMove: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/move`,
  projectTaskChat: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/chat`,
  /** Связи карточки с дизайнами Make: список, добавление, снятие. */
  taskDesigns: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/designs`,
  taskDesign: (id: string, taskId: string, linkId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/designs/${encodeURIComponent(linkId)}`,
  /** Make-проекты, привязанные к проекту: источники дизайна для карточек. */
  projectDesignSources: (id: string) => `/api/projects/${encodeURIComponent(id)}/design-sources`,
  taskReworkCycles: (id: string, taskId: string) => `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/rework-cycles`,
  taskAttachments: (id: string, taskId: string, scope?: string) => `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/attachments${scope ? `?scope=${encodeURIComponent(scope)}` : ''}`,
  taskAttachment: (id: string, taskId: string, attachmentId: string) => `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/attachments/${encodeURIComponent(attachmentId)}`,
  taskReworkMakeFiles: (id: string, taskId: string, conversationId: string) => `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/rework-make/${encodeURIComponent(conversationId)}/files`,
  taskMergeStart: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/merge`,
  taskMergeMachines: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/merge/machines`,
  mergeRun: (runId: string) => `/api/merge/runs/${encodeURIComponent(runId)}`,
  taskTemporaryResources: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/temporary-resources`,
  taskRepositories: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/repositories`,
  taskMergeRuns: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/merge/runs`,
  mergeRunDeploy: (runId: string) => `/api/merge/runs/${encodeURIComponent(runId)}/deploy`,
  mergeRunMachine: (runId: string) => `/api/merge/runs/${encodeURIComponent(runId)}/machine`,
  taskQa: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/qa`,
  taskComponentQa: (id:string,taskId:string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/qa/component`,
  taskComponentQaRuns: (id:string,taskId:string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/qa/component/runs`,
  taskComponentQaAction: (id:string,taskId:string,runId:string,action:'cancel'|'complete'|'fix') =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/qa/component/runs/${encodeURIComponent(runId)}/${action}`,
  taskQaCriteria: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/qa/criteria`,
  taskQaCriterion: (id: string, taskId: string, criterionId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/qa/criteria/${encodeURIComponent(criterionId)}`,
  taskQaPreparationComplete: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/qa/preparation/complete`,
  taskQaPreparationRetry: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/qa/preparation/retry`,
  taskQaSessions: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/qa/sessions`,
  taskQaSession: (id: string, taskId: string, sessionId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/qa/sessions/${encodeURIComponent(sessionId)}`,
  taskQaResult: (id: string, taskId: string, resultId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/qa/results/${encodeURIComponent(resultId)}`,
  taskQaComplete: (id: string, taskId: string, sessionId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/qa/sessions/${encodeURIComponent(sessionId)}/complete`,
  taskQaFix: (id: string, taskId: string, sessionId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/qa/sessions/${encodeURIComponent(sessionId)}/fix`,

  // --- Git в рабочей копии задачи/сессии ---
  // Все ручки принимают `workspace=<id>` (см. `GitWorkspaceRef.id`): путь на машине
  // клиент не присылает никогда — его резолвит сервер по своим таблицам.
  projectGitWorkspaces: (id: string) => `/api/projects/${encodeURIComponent(id)}/git/workspaces`,
  projectGitStatus: (id: string, workspace: string, changesLimit?: number) =>
    `/api/projects/${encodeURIComponent(id)}/git/status?workspace=${encodeURIComponent(workspace)}${changesLimit ? `&changesLimit=${changesLimit}` : ''}`,
  projectGitBranches: (id: string, workspace: string, refresh?: boolean) =>
    `/api/projects/${encodeURIComponent(id)}/git/branches?workspace=${encodeURIComponent(workspace)}${refresh ? '&refresh=1' : ''}`,
  projectGitTree: (id: string, workspace: string, dir: string, ref?: string) =>
    `/api/projects/${encodeURIComponent(id)}/git/tree?workspace=${encodeURIComponent(workspace)}&dir=${encodeURIComponent(dir)}${ref ? `&ref=${encodeURIComponent(ref)}` : ''}`,
  projectGitFile: (id: string, workspace: string, path: string, ref?: string) =>
    `/api/projects/${encodeURIComponent(id)}/git/file?workspace=${encodeURIComponent(workspace)}&path=${encodeURIComponent(path)}${ref ? `&ref=${encodeURIComponent(ref)}` : ''}`,
  projectGitDiff: (id: string, workspace: string, path: string, base?: string) =>
    `/api/projects/${encodeURIComponent(id)}/git/diff?workspace=${encodeURIComponent(workspace)}&path=${encodeURIComponent(path)}${base ? `&base=${encodeURIComponent(base)}` : ''}`,
  projectGitSaveFile: (id: string) => `/api/projects/${encodeURIComponent(id)}/git/file`,
  projectGitCheckout: (id: string) => `/api/projects/${encodeURIComponent(id)}/git/checkout`,
  projectGitBranch: (id: string) => `/api/projects/${encodeURIComponent(id)}/git/branch`,
  projectGitCommit: (id: string) => `/api/projects/${encodeURIComponent(id)}/git/commit`,
  projectGitPush: (id: string) => `/api/projects/${encodeURIComponent(id)}/git/push`,
  projectGitPull: (id: string) => `/api/projects/${encodeURIComponent(id)}/git/pull`,
  projectGitDiscard: (id: string) => `/api/projects/${encodeURIComponent(id)}/git/discard`,
  projectGitBranchChanges: (id: string, workspace: string, base?: string) =>
    `/api/projects/${encodeURIComponent(id)}/git/branch-changes?workspace=${encodeURIComponent(workspace)}${base ? `&base=${encodeURIComponent(base)}` : ''}`,
  projectGitLog: (id: string, workspace: string, path?: string) =>
    `/api/projects/${encodeURIComponent(id)}/git/log?workspace=${encodeURIComponent(workspace)}${path ? `&path=${encodeURIComponent(path)}` : ''}`,
  projectGitCommitDetail: (id: string, workspace: string, sha: string) =>
    `/api/projects/${encodeURIComponent(id)}/git/commit?workspace=${encodeURIComponent(workspace)}&sha=${encodeURIComponent(sha)}`,
  projectGitGrep: (id: string, workspace: string, query: string) =>
    `/api/projects/${encodeURIComponent(id)}/git/grep?workspace=${encodeURIComponent(workspace)}&query=${encodeURIComponent(query)}`,
  projectGitFileBytes: (id: string, workspace: string, path: string) =>
    `/api/projects/${encodeURIComponent(id)}/git/file-bytes?workspace=${encodeURIComponent(workspace)}&path=${encodeURIComponent(path)}`,
  projectGitConflict: (id: string, workspace: string, path: string) =>
    `/api/projects/${encodeURIComponent(id)}/git/conflict?workspace=${encodeURIComponent(workspace)}&path=${encodeURIComponent(path)}`,
  projectGitStage: (id: string) => `/api/projects/${encodeURIComponent(id)}/git/stage`,
  projectGitResolve: (id: string) => `/api/projects/${encodeURIComponent(id)}/git/resolve`,
  /** Компоненты рабочей копии и Storybook проекта на машине (режим «Проект» в Make). */
  projectComponents: (id: string, workspace: string) =>
    `/api/projects/${encodeURIComponent(id)}/components?workspace=${encodeURIComponent(workspace)}`,
  projectComponentStories: (id: string, workspace: string, path: string) =>
    `/api/projects/${encodeURIComponent(id)}/components/stories?workspace=${encodeURIComponent(workspace)}&path=${encodeURIComponent(path)}`,
  projectStorybook: (id: string, workspace: string) =>
    `/api/projects/${encodeURIComponent(id)}/components/storybook?workspace=${encodeURIComponent(workspace)}`,
  projectStorybookAction: (id: string) => `/api/projects/${encodeURIComponent(id)}/components/storybook`,
  projectComponentTicket: (id: string) => `/api/projects/${encodeURIComponent(id)}/components/ticket`,
  /** Как открыть кадр: прямой адрес, туннель локального агента или прокси машины. */
  projectStorybookOpen: (id: string) => `/api/projects/${encodeURIComponent(id)}/components/storybook/open`,
  projectStorybookTunnel: (id: string, tunnelId: string, workspace: string) =>
    `/api/projects/${encodeURIComponent(id)}/components/storybook/tunnels/${encodeURIComponent(tunnelId)}?workspace=${encodeURIComponent(workspace)}`,

  // --- CI-раннер (Авто-подготовка окружения для таска) ---
  ciCommands: '/api/ci/commands',
  ciCommand: (id: string) => `/api/ci/commands/${encodeURIComponent(id)}`,
  ciCommandUsage: (id: string) => `/api/ci/commands/${encodeURIComponent(id)}/usage`,
  ciSettings: '/api/ci/settings',
  ciSuggestions: '/api/ci/suggestions',
  ciSuggestion: (id: string) => `/api/ci/suggestions/${encodeURIComponent(id)}`,
  ciWorkspaces: '/api/ci/workspaces',
  projectApplicationCatalog: (id: string) => `/api/projects/${encodeURIComponent(id)}/application-releases/catalog`,
  projectApplicationReleases: (id: string) => `/api/projects/${encodeURIComponent(id)}/application-releases`,
  projectApplicationEnvironment: (id: string, environment: import('./applicationDeployment').ApplicationEnvironmentName) => `/api/projects/${encodeURIComponent(id)}/application-releases/environments/${encodeURIComponent(environment)}`,
  projectBrowserUiReleases: (id: string) => `/api/projects/${encodeURIComponent(id)}/application-releases/browser-ui`,
  projectBrowserUiReleaseActions: (id: string) => `/api/projects/${encodeURIComponent(id)}/application-releases/browser-ui/actions`,
  projectReleaseBranches: (id: string) => `/api/projects/${encodeURIComponent(id)}/releases/branches`,
  /** GET; callers may append the selected build machine as ?agentId=<encoded id>. */
  projectReleasePreflight: (id: string) => `/api/projects/${encodeURIComponent(id)}/releases/preflight`,
  projectReleaseMachines: (id: string) => `/api/projects/${encodeURIComponent(id)}/releases/machines`,
  projectReleases: (id: string) => `/api/projects/${encodeURIComponent(id)}/releases`,
  projectReleaseDeploy: (id: string) => `/api/projects/${encodeURIComponent(id)}/releases/deploy`,
  projectManagedProductionPreflight: (id: string) => `/api/projects/${encodeURIComponent(id)}/releases/managed/preflight`,
  projectManagedProductionConfirm: (id: string) => `/api/projects/${encodeURIComponent(id)}/releases/managed/confirm`,
  /** Авто-подготовка прод-машины: storage/привязка/каталоги/команды/managed за один запрос. */
  projectProductionBootstrap: (id: string) => `/api/projects/${encodeURIComponent(id)}/production/bootstrap`,
  projectRelease: (id: string, releaseId: string) => `/api/projects/${encodeURIComponent(id)}/releases/${encodeURIComponent(releaseId)}`,
  projectReleaseChanges: (id: string, releaseId: string, from?: string) => `/api/projects/${encodeURIComponent(id)}/releases/${encodeURIComponent(releaseId)}/changes${from ? `?from=${encodeURIComponent(from)}` : ''}`,
  projectCi: (id: string) => `/api/projects/${encodeURIComponent(id)}/ci`,
  projectCiLlm: (id: string) => `/api/projects/${encodeURIComponent(id)}/ci/llm`,
  taskCiLlm: (id: string, taskId: string) => `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/ci/llm`,
  taskCi: (id: string, taskId: string) => `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/ci`,
  taskCiMachines: (id: string, taskId: string) => `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/ci/machines`,
  ciRunStart: (id: string, taskId: string) => `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/ci/run`,
  /** Принудительный запуск на явно указанной машине (даже из очереди). */
  ciRunForceStart: (id: string, taskId: string) => `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/ci/run-on-machine`,
  ciMetrics: (id: string) => `/api/projects/${encodeURIComponent(id)}/ci/metrics`,
  ciRun: (runId: string) => `/api/ci/runs/${encodeURIComponent(runId)}`,
  ciRunLog: (runId: string) => `/api/ci/runs/${encodeURIComponent(runId)}/log`,
  /** Кадр браузерной проверки рана: файл на диске, ссылка в строке лога ленты. */
  ciRunBrowserShot: (runId: string, name: string) =>
    `/api/ci/runs/${encodeURIComponent(runId)}/browser-shots/${encodeURIComponent(name)}`,
  /** Обращения модели к БЗ внутри одного рана и агрегат по всем ранам задачи. */
  ciRunKbUsage: (runId: string) => `/api/ci/runs/${encodeURIComponent(runId)}/kb-usage`,
  taskKbUsage: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/kb-usage`,
  /** Отчёт по расходу модели: один ран и все раны задачи (раздел «Отчёт» карточки). */
  ciRunReport: (runId: string) => `/api/ci/runs/${encodeURIComponent(runId)}/report`,
  taskCiReport: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/report`,
  // Активность карточки (как в Jira): комментарии, ворклог, история.
  taskActivity: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/activity`,
  taskComments: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/comments`,
  taskComment: (id: string, taskId: string, commentId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/comments/${encodeURIComponent(commentId)}`,
  taskWorklog: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/worklog`,
  taskWorklogEntry: (id: string, taskId: string, entryId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/worklog/${encodeURIComponent(entryId)}`,
  taskTimeline: (id: string, taskId: string) =>
    `/api/projects/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}/timeline`,
  ciRunCancel: (runId: string) => `/api/ci/runs/${encodeURIComponent(runId)}/cancel`,
  /** Убрать только ещё ожидающий ран; ответ отличает гонку с началом выполнения. */
  ciRunDequeue: (runId: string) => `/api/ci/runs/${encodeURIComponent(runId)}/dequeue`,
  ciRunRetry: (runId: string) => `/api/ci/runs/${encodeURIComponent(runId)}/retry`,
  ciRunRetryFromStep: (runId: string) => `/api/ci/runs/${encodeURIComponent(runId)}/retry-from-step`,
  ciRunDiscardAndRetry: (runId: string) => `/api/ci/runs/${encodeURIComponent(runId)}/discard-and-retry`,
  ciConsoleExec: (runId: string) => `/api/ci/runs/${encodeURIComponent(runId)}/console`,
  ciConsoleMode: (runId: string) => `/api/ci/runs/${encodeURIComponent(runId)}/console/mode`,
  ciRunInteraction: (runId: string, interactionId: string) =>
    `/api/ci/runs/${encodeURIComponent(runId)}/interactions/${encodeURIComponent(interactionId)}`,
  conversationTaskContext: (id: string) => `/api/conversations/${encodeURIComponent(id)}/task-context`,
  /** Метки всех чатов пользователя, привязанных к задачам (подсветка списка бесед). */
  /**
   * Метки чатов задач. Сводки ранов по умолчанию не отдаются — они весили почти
   * весь ответ; `withRuns` включает их для тех, кому состояние действительно нужно.
   */
  conversationTaskChats: (withRuns?: boolean) =>
    `/api/conversations/task-chats${withRuns ? '?withRuns=1' : ''}`
} as const

// --- WebSocket -----------------------------------------------------------
//
// Аудио-чанки (Int16 PCM) шлются бинарными кадрами. Остальное — JSON-кадры {t,...}.
// Синтезированное аудио TTS сервер шлёт бинарными кадрами с префиксом-заголовком
// (см. кодирование ниже) либо base64 в JSON `tts.audio` (реализация выберёт).

/** Метаданные загруженного вложения (ответ POST /api/uploads). */
export interface UploadInfo {
  /** id загруженного файла на сервере (для передачи в claude.send). */
  id: string
  /** Имя файла (для отображения). */
  name: string
  /** Фактический путь, сохраняемый в истории только как метаданные. */
  path: string
  mimeType: string
  size: number
  agentId?: string
  /** Set when the file was stored in the storage service instead of a machine. */
  storage?: import('./fileStorage').StorageFileRef
  /** Storage-backed image has a generated-on-demand preview endpoint. */
  thumbnailAvailable?: boolean
}

/** Содержимое файла с диска сервера (ответ GET /api/files/read). */
export interface ServerFileInfo {
  /** Имя файла (для скачивания и заголовка). */
  name: string
  /** Содержимое в base64. */
  dataBase64: string
}

/** Серверная запись очереди следующего хода. Payload хранится в SQLite, поэтому
 * карточка и вложения восстанавливаются после reconnect/restart. */
export interface QueueControlRequest {
  conversationId: string
  action: 'read' | 'auto' | 'wait' | 'approve'
  autoSend?: boolean
  id?: string
}
export interface QueueControlState {
  autoSend: boolean
  waiting: boolean
  approvalId?: string
}

export interface HttpTurnState {
  conversationId: string
  turnId: string
  revision: string
  status: 'queued' | 'running' | 'completed' | 'cancelled' | 'error'
  stage: import('./turnStages').TurnStageKind | null
  tools: Array<{
    name: string | null
    status: 'running' | import('./turnStages').TurnStageStatus
    startedAt: number
    durationMs: number | null
  }>
  text: string
  startedAt: number | null
  durationMs: number | null
  costUsd: number | null
  question: { messageId: string | null; questions: import('./questions').QuestionSpec[] } | null
}

export const HTTP_TURN_MAX_WAIT_MS = 30_000

export interface HttpTurnRequest {
  text: string
  attachments?: string[]
  execTarget?: string | null
  answerQuestionId?: string
  queueOnly?: boolean
}

/** Text-only interruption of the addressed live operator turn. */
export type HttpTurnUrgentRequest = Pick<HttpTurnRequest, 'text'>

export interface HttpTurnAnswerRequest extends HttpTurnRequest {
  /** The saved question.messageId from the addressed turn. */
  answerQuestionId: string
  queueOnly?: false
}

export interface HttpTurnReceipt {
  conversationId: string
  messageId: string
  turnId: string
}

export interface QueueTurnPayload {
  /** Reserved by Core at HTTP admission, never supplied by a client. */
  reservedTurnId?: string
  dispatch?: import('./dispatchDecision').DispatchRecheckRequest
  thin?: true
  delegation?: import('./chatContract').ChatDelegationReference
  billingSession?: import('./llmAccounting').LlmBillingSession
  segments: SttSegmentWire[]
  attachments?: string[]
  verbose?: boolean
  execTarget?: string | null
  assistantContext?: import('./widgetAssistant').WidgetAssistantContext
}

export interface QueuedTurn {
  id: string
  conversationId: string
  messageId: string
  text: string
  attachments: string[]
  /** Метаданные для превью; upload-id в attachments остаются авторитетным payload запуска. */
  attachmentDetails?: MessageAttachment[]
  position: number
  status: 'queued' | 'failed'
  /** User-visible reason retained across queue snapshots. */
  error?: string
  createdAt: number
}

/** Активный (незавершённый) ход модели — для восстановления стрима после reconnect. */
/** Кем и где выполняется ход — для шапки живого ответа до его завершения. */
export interface TurnTarget {
  provider: LlmProvider
  /** Модель, ушедшая в CLI ('' — умолчание движка). */
  model: string
  /** Машина выполнения: id агента, null — сервер, 'none' — без выполнения. */
  execTarget: string | null
}

export interface ActiveTurn extends Partial<TurnTarget> {
  turnId?: string
  planRun?: import('./roles').PlanRunState
  conversationId: string
  /** Накопленный частичный текст ответа. */
  partial: string
  /** Активность хода — восстановление живого статуса и счётчика действий. */
  activity?: ClaudeLogEntry[]
  /** Накопленные счётчики токенов хода — восстановление живого счётчика. */
  usage?: TurnUsage
}

/** client → server. */
export type ClientMessage =
  | { t: 'chat.connect'; v: 1; cursor?: string; conversationId?: string }
  | { t: 'audio.start'; sampleRate: number }
  | { t: 'audio.stop' }
  | {
      t: 'claude.send'
      answerWithModel?: { messageId: string }
      /** Run the saved assistant plan with empty segments. */
      runPlan?: { messageId: string; retry?: string[]; skip?: string[] }
      /** Request a minimal system prompt only when the turn is already text-only. */
      thin?: true
      conversationId: string
      /** Сохранённая пользовательская реплика; служит идемпотентным ключом очереди. */
      messageId?: string
      /** Assistant message whose question form was submitted. */
      answerQuestionId?: string
      queueOnly?: boolean
      dispatch?: import('./dispatchDecision').DispatchRecheckRequest
      segments: SttSegmentWire[]
      /** id вложений (из POST /api/uploads), которые Claude должен учесть. */
      attachments?: string[]
      /** Режим консоли: слать активность агента (claude.log). */
      verbose?: boolean
      /** Цель именно этого хода: id машины, null — сервер, 'none' — без команд. */
      execTarget?: string | null
      /**
       * Ход-исправление: пропустить системный preflight общей копии проекта.
       * Нужен ровно для случая, когда сам preflight и упал (грязное дерево):
       * иначе кнопка «Исправить» уводила бы в тот же отказ по кругу.
       */
      skipProjectSync?: boolean
      assistantContext?: import('./widgetAssistant').WidgetAssistantContext
    }
  | { t: 'claude.cancel'; conversationId?: string }
  | { t: 'claude.queue.edit'; conversationId: string; id: string; text: string; segments: SttSegmentWire[] }
  | { t: 'claude.queue.delete'; conversationId: string; id: string }
  /** Полный желаемый порядок ожидающих элементов; сервер применяет его атомарно. */
  | { t: 'claude.queue.reorder'; conversationId: string; ids: string[] }
  | ({ t: 'claude.queue.control' } & QueueControlRequest)
  | { t: 'claude.queue.now'; conversationId: string; id: string }
  | { t: 'tts.speak'; text: string; voice: string }
  | { t: 'tts.cancel' }
  | { t: 'tts.downloadVoice'; id: string }
  | { t: 'stt.download' }
  | { t: 'cc.tail.start'; slug: string; id: string }
  | { t: 'cc.tail.stop' }
  | { t: 'cx.tail.start'; id: string }
  | { t: 'cx.tail.stop' }
  | { t: 'pty.start'; agentId: string; ptyId: string; cols: number; rows: number; cwd?: string; projectId?: string }
  | { t: 'pty.input'; ptyId: string; data: string }
  | { t: 'pty.resize'; ptyId: string; cols: number; rows: number }
  | { t: 'pty.kill'; ptyId: string }
  | { t: 'board.subscribe'; projectId: string }
  | { t: 'board.unsubscribe' }
  | { t: 'ci.subscribe'; runId: string }
  | { t: 'ci.unsubscribe'; runId: string }
  /**
   * Ответ клиента на preview.action: результат действия в панели превью.
   * `requestId` — из запроса; `result` уходит модели сериализованным JSON.
   */
  | { t: 'preview.result'; conversationId?: string; registrationId?: string; requestId: string; ok: boolean; result?: PreviewActionResult; error?: string }
  /**
   * Ответ клиента на widget.action: результат действия канбан-ассистента в UI.
   * `result.surface` — снимок экрана после действия, чтобы модель видела итог
   * нажатия, а не догадывалась о нём.
   */
  | { t: 'widget.result'; conversationId: string; requestId: string; ok: boolean; result?: WidgetUiActionResult; error?: string }
  /**
   * Пользователь сменил экран во время хода ассистента. Без этого кадра модель
   * весь ход считает, что открыт тот раздел, что был на момент реплики.
   */
  | { t: 'widget.surface'; conversationId: string; projectId: string; surface: import('./widgetAssistant').WidgetSurfaceSnapshot }

/** server → client. */
export type ServerMessage =
  | { t: 'heartbeat' }
  | import('./browserWindow').BrowserWindowStatusFrame
  | { t: 'chat.ready'; snapshot: import('./chatContract').ChatConnectionSnapshot }
  | { t: 'chat.settings.updated'; settings: import('./chatContract').ChatSettingsSnapshot }
  | { t: 'auth.status'; v: 1; status: LoginStatusMap }
  | { t: 'stt.partial'; update: SttUpdate }
  | { t: 'stt.final'; update: SttUpdate }
  | { t: 'stt.error'; message: string; code?: string; retryable?: boolean }
  /** Receipt on the sending socket, before admission or preparation. */
  | { t: 'claude.accepted'; conversationId: string; messageId: string }
  /** Ход стартовал: движок/модель/машина известны сразу, а не только в claude.done. */
  | ({ t: 'claude.start'; conversationId: string } & TurnTarget)
  /** Full execution snapshot on every plan change. */
  | { t: 'claude.plan'; conversationId: string; turnId: string; run: import('./roles').PlanRunState }
  | { t: 'claude.token'; conversationId: string; delta: string }
  | {
      t: 'claude.done'
      conversationId: string
      text: string
      meta?: TurnMeta
      engine?: LlmProvider
      /** Сообщение, сохранённое сервером в БД (клиент не сохраняет сам). */
      message?: Message
    }
  | {
      t: 'claude.error'
      conversationId: string
      message: string
      /**
       * Готовое исправление: клиент рисует кнопку с `label`, а по нажатию
       * отправляет `prompt` обычным ходом (`skipProjectSync`, если помечено).
       * Так пользователю не приходится самому придумывать, что писать модели.
       */
      fix?: { label: string; prompt: string; skipProjectSync?: boolean }
    }
  | { t: 'claude.log'; conversationId: string; entry: ClaudeLogEntry }
  | { t: 'claude.usage'; conversationId: string; usage: TurnUsage }
  | { t: 'claude.active'; turns: ActiveTurn[] }
  | { t: 'claude.queue'; conversationId: string; items: QueuedTurn[]; paused: boolean; control?: QueueControlState; pauseReason?: QueuePauseReason; published?: Message; removedMessageIds?: string[] }
  | { t: 'tts.audio'; audio: string } // base64 WAV (или бинарный кадр — см. реализацию)
  | { t: 'tts.error'; message: string; code?: string; retryable?: boolean }
  | { t: 'tts.voiceProgress'; id: string; percent: number }
  | { t: 'tts.voiceDone'; id: string }
  | { t: 'tts.voiceError'; id: string; message: string }
  | { t: 'stt.downloadProgress'; percent: number }
  | { t: 'stt.downloadDone' }
  | { t: 'stt.downloadError'; message: string }
  | { t: 'cc.tail'; slug: string; id: string; items: CcItem[] }
  | { t: 'cx.tail'; id: string; items: CxItem[] }
  | { t: 'agents'; agents: import('./agentProtocol').AgentWithUpdate[] }
  | { t: 'pty.output'; ptyId: string; data: string }
  | { t: 'pty.exit'; ptyId: string; exitCode: number | null }
  | { t: 'pty.error'; ptyId: string; message: string }
  | { t: 'board.changed'; projectId: string }
  /** Долгая команда машины завершилась (см. VC_LONG_COMMAND_MS) — тост/уведомление владельцу. */
  | { t: 'machine.command'; event: MachineCommandEvent }
  /** Watchdog: машина не в сети дольше порога / вернулась. */
  | { t: 'machine.status'; event: MachineStatusEvent }
  | { t: 'preparation.run.updated'; projectId: string; taskId: string; runId: string }
  | { t: 'task.repositories.updated'; projectId: string; taskId: string }
  /**
   * Адресная инвалидация состояния QA-этапа задачи (Component QA, интеграционные
   * тесты, Automated QA). Панели держали это опросом раз в 1,5–2 с всё время, пока
   * ран активен: на проде один открытый таск давал десятки запросов в минуту.
   * Кадр несёт только адрес — снимок панель читает своим REST-запросом.
   */
  | { t: 'qa.stage.updated'; projectId: string; taskId: string; stage: QaRunStage | 'manual_qa' }
  /**
   * Release Center: подготовка или деплой релиза сменили статус либо шаг. Кадр
   * несёт адрес и новый статус — список и подробности перечитываются REST-ом,
   * поэтому опрос раз в 2–5 с больше не нужен, пока соединение живо.
   */
  | { t: 'release.updated'; projectId: string; releaseId: string; status: import('./release').ReleaseStatus }
  /**
   * Очередь «Улучшения» проекта изменилась. Отдельно от `board.changed`: доска
   * инвалидируется на каждое движение любой задачи, и панель улучшений ходила за
   * своим списком ровно столько же раз, хотя предложения меняются редко.
   */
  | { t: 'project.improvements.updated'; projectId: string }
  /** Снимок уведомлений подготовки изменился; содержимое читается только по HTTP. */
  | { t: 'task-preparation.notifications.invalidate'; v: 1; projectId: string }
  /**
   * Изменились приглашения текущего пользователя. Отдельный кадр, а не общий
   * канал уведомлений проекта: приглашённый ещё НЕ участник, и проверка членства
   * его бы отсекла.
   */
  | { t: 'invitations.invalidate'; v: 1 }
  /** Состав участников или роль в проекте изменились — перечитать проект. */
  | { t: 'project.membership'; v: 1; projectId: string }
  /** Список сессий пользователя устарел — перечитать (лёгкая инвалидация). */
  | { t: 'sessions.update'; v: 1 }
  /** Эту сессию завершили: клиент уходит на экран входа, не дожидаясь 401. */
  | { t: 'session.revoked'; v: 1; sid: string }
  | { t: 'ci.snapshot'; runId: string; detail: CiRunDetail; log: CiLogLine[] }
  | { t: 'ci.run'; runId: string; run: CiRun }
  | { t: 'ci.step'; runId: string; step: CiRunStep }
  | { t: 'ci.log'; runId: string; line: CiLogLine }
  | { t: 'ci.fix'; runId: string; attempt: CiFixAttempt }
  | { t: 'ci.done'; runId: string; run: CiRun; conclusion?: CiRunConclusion }
  | { t: 'ci.summary'; projectId: string; summary: CiRunSummary }
  | { t: 'ci.interaction'; runId: string; interaction: CiInteraction }
  | { t: 'merge.snapshot'; runId: string; run: import('./merge').MergeRun }
  /**
   * Сообщение, которое сервер сам дописал в чат (резюме CI-рана): открытый чат
   * должен показать его сразу, а не после переоткрытия. Ход модели здесь не при
   * чём — поэтому это не `claude.done`.
   */
  | { t: 'chat.message'; conversationId: string; message: Message }
  /** Активная цепочка сменилась при редактировании, повторе или выборе ветки. */
  | { t: 'chat.history'; conversationId: string; messages: Message[] }
  | { t: 'chat.conversation'; conversation: Conversation }
  /**
   * Обращение к базе знаний (авто-инъекция сервером или вызов mcp__kb__*
   * моделью). Рассылается по userId, как `claude.usage`, — подписки нет.
   * `query.status: 'pending'` приходит в начале обращения, терминальный статус —
   * вторым кадром с тем же `query.id`; гонку «REST-снапшот vs инкремент» клиент
   * закрывает монотонным `query.seq`.
   */
  | { t: 'kb.usage'; conversationId: string; projectId: string | null; query: KbUsageQuery }
  /**
   * Действие модели в панели веб-превью (инструменты mcp__browser__*).
   * Выполняет его только клиент, у которого чат `conversationId` активен;
   * остальные отвечают preview.result с ok:false — сервер ждёт первый успех.
   */
  | { t: 'preview.action'; conversationId: string; requestId: string; action: PreviewAction }
  /**
   * Действие канбан-ассистента в интерфейсе пользователя: открыть ссылку,
   * нажать команду палитры, открыть карточку. Выполняет только клиент с
   * открытым проектом этого разговора; остальные отвечают ok:false.
   */
  | { t: 'widget.action'; conversationId: string; projectId: string; requestId: string; action: WidgetUiAction; expiresAt?: number }
  | { t: 'widget.action.expired'; conversationId: string; projectId: string; requestId: string }
  /** Прогресс плана работ канбан-ассистента: шаги, статусы, ошибка. */
  | { t: 'assistant.orchestration'; plan: import('./orchestration').Orchestration }
  /** Reader: действие изменило/прочитало живую страницу — панель синхронизирует кадр и ленту. */
  | { t: 'reader.changed'; conversationId: string; address: string | null; title: string | null; navigated: boolean; action: PreviewAction; /** Короткий итог действия для ленты (проверка: пройдена или нет). */ summary?: string; ok?: boolean }
  /** Make: файлы проекта изменились (ассистентом или пользователем) — превью и дерево обновляются. */
  | { t: 'make.changed'; conversationId: string; rev: number; paths: string[] }
  /** Presence вкладок проекта Make (roadmap-2 п.14): кто открыл проект и какой файл правит. */
  | { t: 'make.presence'; conversationId: string; clients: MakePresenceClient[] }

export type ClientMessageType = ClientMessage['t']
export type ServerMessageType = ServerMessage['t']

/** Полный список типов сообщений — для проверок контракта в тестах. */
export const CLIENT_MESSAGE_TYPES: ClientMessageType[] = [
  'chat.connect',
  'audio.start',
  'audio.stop',
  'claude.send',
  'claude.cancel',
  'claude.queue.edit',
  'claude.queue.delete',
  'claude.queue.reorder',
  'claude.queue.now',
  'claude.queue.control',
  'tts.speak',
  'tts.cancel',
  'tts.downloadVoice',
  'stt.download',
  'cc.tail.start',
  'cc.tail.stop',
  'cx.tail.start',
  'cx.tail.stop',
  'pty.start',
  'pty.input',
  'pty.resize',
  'pty.kill',
  'board.subscribe',
  'board.unsubscribe',
  'ci.subscribe',
  'ci.unsubscribe',
  'preview.result',
  'widget.result',
  'widget.surface'
]

export const SERVER_MESSAGE_TYPES: ServerMessageType[] = [
  'heartbeat',
  'browser.window.status',
  'chat.ready',
  'chat.settings.updated',
  'auth.status',
  'stt.partial',
  'stt.final',
  'stt.error',
  'claude.accepted',
  'claude.start',
  'claude.plan',
  'claude.token',
  'claude.done',
  'claude.error',
  'claude.log',
  'claude.usage',
  'claude.active',
  'claude.queue',
  'tts.audio',
  'tts.error',
  'tts.voiceProgress',
  'tts.voiceDone',
  'tts.voiceError',
  'stt.downloadProgress',
  'stt.downloadDone',
  'stt.downloadError',
  'cc.tail',
  'cx.tail',
  'agents',
  'pty.output',
  'pty.exit',
  'pty.error',
  'board.changed',
  'machine.command',
  'machine.status',
  'preparation.run.updated',
  'qa.stage.updated',
  'release.updated',
  'project.improvements.updated',
  'task.repositories.updated',
  'task-preparation.notifications.invalidate',
  'invitations.invalidate',
  'project.membership',
  'sessions.update',
  'session.revoked',
  'ci.snapshot',
  'ci.run',
  'ci.step',
  'ci.log',
  'ci.fix',
  'ci.done',
  'ci.summary',
  'ci.interaction',
  'merge.snapshot',
  'chat.message',
  'chat.history',
  'chat.conversation',
  'kb.usage',
  'preview.action',
  'widget.action',
  'widget.action.expired',
  'assistant.orchestration',
  'reader.changed',
  'make.changed',
  'make.presence'
]

/**
 * Адрес превью конкретной страницы дизайна: база превью Make + путь файла.
 * Отдельная функция, потому что её зовут и UI (ссылка «Открыть макет»), и
 * сервер (строка дизайна в промпте) — склейка руками уже разъезжалась бы.
 */
export function makeDesignPreviewUrl(conversationId: string, path: string): string {
  return `${REST.makePreview(conversationId)}${path.replace(/^\/+/, '')}`
}

/** Why a queue is paused: `accounting` waits for the cost of the previous answer; absent means an error stopped it. */
export type QueuePauseReason = 'accounting' | 'user-input'
