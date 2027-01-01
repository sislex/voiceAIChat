import type { PreviewAccessibilityOptions, PreviewAccessibilityResult } from '@voicechat/browser-contracts/previewAccessibility'
import type { BrowserEvaluateOptions, BrowserEvaluationSummary } from '@voicechat/browser-contracts/browserEvaluation'
import type { BrowserConsoleOptions, BrowserDiagnosticValue, BrowserLogContext, BrowserLogSummary, BrowserNetworkOptions, BrowserNetworkState } from '@voicechat/browser-contracts/browserDiagnostics'
import type { BrowserDownloadCommand, BrowserDownloadInfo } from '@voicechat/browser-contracts/browserDownloads'
import type { BrowserDialogAnswer, BrowserDialogInfo } from '@voicechat/browser-contracts/browserDialogs'
import type { CodexThreadUsage } from './codexUsage'
import type { BrowserProfileMode, BrowserSiteDataResetOptions } from '@voicechat/browser-contracts/browserProfile'
// Общие типы, разделяемые между main, preload и renderer.

import type { BrowserFrameContext, BrowserFrameTarget } from '@voicechat/browser-contracts/browserFrames'
import type { BrowserWaitOptions } from '@voicechat/browser-contracts/browserWaiting'
import type { PreviewElementPayload } from '@voicechat/browser-contracts/previewInspector'
import type { PreviewAuditOptions, PreviewAuditResult } from '@voicechat/browser-contracts/previewAudit'
import type { PreviewProbeOptions, PreviewProbeResult } from '@voicechat/browser-contracts/previewProbe'

/** Состояния голосового пайплайна. */
export type VoiceState = 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking'

/** Роль автора сообщения. `u1`/`u2`/… — спикеры пользователя, `ai` — Claude. */
export type MessageRole = `u${number}` | 'ai'

/** Явный запрос ассистента на выбор способа начать разработку. */
export interface TaskLaunchRequest {
  title: string
  description: string
  acceptanceCriteria: string
}

/** Одно предложение в списке задач, сохранённом вместе с ответом ассистента. */
export interface TaskLaunchProposal extends TaskLaunchRequest {
  id: string
  status?: 'opened' | 'created' | 'declined'
  taskId?: string
  result?: TaskLaunchResult
}

/** Исход серверной обработки предложения; legacy in_progress остаётся читаемым. */
export type TaskLaunchResult =
  | { type: 'in_progress'; taskId: string }
  | { type: 'preparation'; status: 'success'; taskId: string; runId: string }
  | { type: 'preparation'; status: 'partial'; taskId: string; runId?: string; error: string; canRetry: true }

/** Сообщение в ленте чата. */
/** Компактная ссылка на файл чата. Байты никогда не попадают в SQLite. */
export interface MessageAttachment {
  /** Непрозрачный id UploadStore, если файл был загружен через чат. */
  uploadId?: string
  /** Фактический абсолютный путь файла на машине или сервере. */
  path: string
  name: string
  mimeType: string
  size: number
  /** Машина-источник; отсутствие означает сервер. */
  agentId?: string
  /** File in the storage service; when set, `path` is display-only and `agentId` is absent. */
  storage?: import('./fileStorage').StorageFileRef
  /** Storage provenance for user uploads and assistant output. */
  origin?: 'attached' | 'generated'
  /** True when the storage-backed image can be read through STORAGE_REST.thumbnail. */
  thumbnailAvailable?: boolean
  caption?: string
  /** Параметры локальной ретуши результата; позволяют восстановить выделение из истории. */
  retouch?: import('@voicechat/image-studio-contracts/imageRetouch').ImageRetouchRecord
}

/** Assistant output references immutable message metadata, with bytes served by Storage. */
export interface GeneratedChatAttachment extends MessageAttachment {
  origin: 'generated'
  storage: NonNullable<MessageAttachment['storage']>
}

export interface Message {
  id: string
  conversationId: string
  role: MessageRole
  text: string
  /** Локальное время в формате HH:MM для отображения. */
  time: string
  /** UNIX-время создания (мс) для сортировки/персиста. */
  createdAt: number
  /**
   * Движок, сгенерировавший ответ (только для роли 'ai'). Запекается в момент
   * ответа, чтобы подпись не менялась при смене движка в настройках.
   * Отсутствует у старых сообщений и у реплик пользователя.
   */
  engine?: LlmProvider
  /**
   * Метаданные хода (токены/тайминги/детали запроса) — только для ответов 'ai'.
   * Отсутствует у реплик пользователя и у ответов, сохранённых до этой фичи.
   */
  meta?: TurnMeta
  /** Снимок цели выполнения для этой реплики: id машины, null — сервер, 'none' — без выполнения. */
  execTarget?: string | null
  /** Метаданные файлов, приложенных к этой реплике; без байтов. */
  attachments?: MessageAttachment[]
  /** Серверная группа альтернатив этой реплики. Отсутствует, пока вариант один. */
  branch?: {
    index: number
    count: number
    previousId: string | null
    nextId: string | null
  }
}

/** Сегмент распознанной речи после диаризации. */
export interface Segment {
  speakerId: number
  text: string
  /** Таймкоды в секундах относительно начала записи. */
  start?: number
  end?: number
}

/** Спикер внутри разговора (стабильный id). */
export interface Speaker {
  id: number
  label: string
}

/** Разговор в сайдбаре. */
export type KbContextMode = 'auto' | 'manual' | 'off'

/** Статус жизненного цикла чата (бейдж в сайдбаре). */
export type ConversationStatus =
  | 'planned'          // планируется
  | 'developing'       // разрабатывается
  | 'planning_done'    // планирование закончено
  | 'development_done' // разработка закончена
  | 'done'             // закончено

export const PLAYWRIGHT_READER_KIND = 'playwright-reader' as const
export const CONSOLE_READER_KIND = 'console-reader' as const
export type AssistantKind = 'web-recorder' | 'playwright-reader' | 'console-reader' | 'make' | 'images' | 'kanban'
export type ConversationScope = 'chat' | 'kanban' | 'make' | 'images' | 'console' | 'playwright-reader' | 'web-reader'

export function conversationScopeForAssistantKind(kind: AssistantKind | null | undefined, projectId?: string | null): ConversationScope {
  if (kind === 'kanban' && projectId) return 'kanban'
  if (kind === 'make') return 'make'
  if (kind === 'images') return 'images'
  if (kind === 'console-reader') return 'console'
  if (kind === 'playwright-reader') return 'playwright-reader'
  if (kind === 'web-recorder') return 'web-reader'
  return 'chat'
}

export type BrowserSessionState = 'idle' | 'starting' | 'ready' | 'reconnecting' | 'stopping' | 'stopped' | 'failed'

export interface BrowserViewport {
  width: number
  height: number
  deviceScaleFactor: number
}

export interface BrowserTab {
  dialogId?: string
  id: string
  url: string
  title: string
  active: boolean
  /** Вкладка, открывшая popup; нужна модели для продолжения после входа. */
  openerTabId?: string
}

export interface BrowserError {
  code: 'not_found' | 'forbidden' | 'not_ready' | 'stale_incarnation' | 'stale_tab' | 'stale_element_ref' | 'timeout' | 'policy_blocked' | 'confirmation_required' | 'runner_unavailable' | 'internal'
  message: string
  retryable: boolean
  details?: Record<string, string | number | boolean | null>
}

export interface BrowserSessionMetadata {
  downloads?: BrowserDownloadInfo[]
  downloadCount?: number
  dialogs?: BrowserDialogInfo[]
  dialogCount?: number
  profileMode?: BrowserProfileMode
  id: string
  conversationId: string
  incarnation: string
  state: BrowserSessionState
  activeTabId: string | null
  tabs: BrowserTab[]
  viewport: BrowserViewport
  currentUrl: string | null
  title: string | null
  /**
   * Кто выполнял последнюю команду. Сессия одна на разговор, человек и модель
   * делят страницу — без этого непонятно, кто её только что увёл.
   */
  lastActor?: 'user' | 'assistant'
  /** Ручной режим запрещает модели менять страницу до возврата управления. */
  control?: 'shared' | 'user'
  queuedCommands?: number
  /** Tail of the session log: the panel shows it as a live feed of both sides. */
  history?: BrowserHistoryEntry[]
  /** Emulated device, so the panel shows touch and pixel ratio, not just width. */
  device?: BrowserDeviceState
  /** Открытая просьба модели к человеку: панель показывает её и ждёт ответа. */
  ask?: BrowserAskRequest
  /**
   * Внутренний адрес, с которого страница пришла на самом деле, если оператор
   * настроил алиас. Сам `currentUrl` при этом остаётся тем, который назвал
   * человек: алиас — деталь транспорта, ей нечего делать в записанном сценарии.
   */
  aliasedHost?: string
  error?: BrowserError
}

export interface BrowserFrameMetadata {
  incarnation: string
  tabId: string
  sequence: number
  viewport: BrowserViewport
  mimeType: 'image/jpeg' | 'image/webp'
  timestamp: number
}

/**
 * Emulated environment of the browser. Everything here is a context-level
 * setting in Playwright, so it survives navigation and applies to every tab —
 * which is exactly how a person's own machine behaves.
 */
export interface BrowserEnvironmentOptions {
  colorScheme?: 'light' | 'dark' | 'no-preference'
  reducedMotion?: 'reduce' | 'no-preference'
  forcedColors?: 'active' | 'none'
  offline?: boolean
  /** Coordinates given to the page; `null` revokes the position. */
  geolocation?: { latitude: number; longitude: number; accuracy?: number } | null
  /** Permissions the site would otherwise have to ask the person for. */
  permissions?: string[]
}

/** Current emulation, echoed back so the model can see what is in effect. */
export interface BrowserEnvironmentState {
  colorScheme: 'light' | 'dark' | 'no-preference'
  reducedMotion: 'reduce' | 'no-preference'
  forcedColors: 'active' | 'none'
  offline: boolean
  geolocation?: { latitude: number; longitude: number; accuracy?: number } | null
  permissions: string[]
}

export interface BrowserCookieRequest {
  /** `list` reads, `add` sets one, `clear` drops all or those named. */
  action: 'list' | 'add' | 'clear'
  name?: string
  value?: string
  url?: string
  domain?: string
  path?: string
  expires?: number
  httpOnly?: boolean
  secure?: boolean
  sameSite?: 'Strict' | 'Lax' | 'None'
}

export interface BrowserCookieInfo {
  name: string
  value: string
  domain: string
  path: string
  expires?: number
  httpOnly?: boolean
  secure?: boolean
  sameSite?: string
}

export type BrowserInputAction =
  | { type: 'mouseMove'; x: number; y: number }
  | { type: 'mouseDown'; x: number; y: number; button?: 'left' | 'middle' | 'right' }
  | { type: 'mouseUp'; x: number; y: number; button?: 'left' | 'middle' | 'right' }
  | { type: 'click'; x: number; y: number; button?: 'left' | 'middle' | 'right'; clickCount?: 1 | 2; modifiers?: Array<'Shift' | 'Control' | 'Alt' | 'Meta'>; detail?: 1 | 2 }
  | { type: 'wheel'; deltaX: number; deltaY: number; x?: number; y?: number }
  | { type: 'drag'; from: { x: number; y: number }; to: { x: number; y: number } }
  | { type: 'type'; text: string }
  | { type: 'press'; key: string; repeat?: number }
  /**
   * Keyboard shortcut as the person types it: modifiers held down around one
   * key. keyDown/keyUp could express it, but only as three round trips, and a
   * dropped middle call left Control stuck down for every later keystroke.
   */
  | { type: 'hotkey'; key: string; modifiers: Array<'Shift' | 'Control' | 'Alt' | 'Meta' | 'ControlOrMeta'>; repeat?: number }
  | { type: 'keyDown'; key: string }
  | { type: 'keyUp'; key: string }

/**
 * Действие по селектору или тексту. Раньше раннер понимал только координаты
 * (`click(x, y)`), а MCP-инструменты модели — селекторы, поэтому модель не могла
 * управлять изолированным Chromium вовсе. В Playwright каждое такое действие —
 * один вызов локатора, поэтому разрыв закрывается контрактом, а не обвязкой.
 */
export type BrowserSelectorAction =
  | { kind: 'click'; selector?: string; text?: string; button?: 'left' | 'right'; clickCount?: 1 | 2; modifiers?: Array<'Shift' | 'Control' | 'Alt' | 'Meta'> }
  | { kind: 'press'; selector: string; key: string; modifiers?: Array<'Shift' | 'Control' | 'Alt' | 'Meta' | 'ControlOrMeta'>; repeat?: number }
  | { kind: 'scroll'; selector?: string; to?: 'top' | 'bottom' | 'element' | 'nextPage' | 'prevPage'; dx?: number; dy?: number }
  | { kind: 'type'; selector?: string; field?: string; text: string; submit?: boolean; append?: boolean; delay?: number }
  | { kind: 'read'; selector?: string; limit?: number; offset?: number }
  | { kind: 'find'; text?: string; selector?: string; role?: string; limit?: number; visibleOnly?: boolean }
  | ({ kind: 'wait' } & BrowserWaitOptions)
  /** Наведение курсора: выпадающие меню и тултипы иначе не открыть. */
  | { kind: 'hover'; selector?: string; text?: string }
  /** Сложный контрол: select по значению или подписи, checkbox/radio, date/range. */
  | { kind: 'set'; selector: string; value?: string; values?: string[]; checked?: boolean }
  /**
   * Whole form in one call. A person fills a form as one act; doing it field by
   * field costs the model a round trip each, and a form that re-renders between
   * calls (React controlled inputs) loses the earlier fields entirely.
   */
  | { kind: 'fillForm'; selector?: string; fields: BrowserFormField[]; delay?: number }
  /** Current state of a form: every field, its value and whether it is required. */
  | { kind: 'formState'; selector?: string; limit?: number }
  /** Browser validation as the person sees it: which fields block submit and why. */
  | { kind: 'validity'; selector?: string }
  /** Submit a form the way Enter does, running validation and the submit handler. */
  | { kind: 'submit'; selector?: string }
  /** Options a control offers: select, datalist, radio group. */
  | { kind: 'options'; selector: string; limit?: number }
  /** Drop files onto a zone — the upload path that has no input[type=file]. */
  | { kind: 'dropFile'; selector: string; files: BrowserUploadFile[] }
  /** Перетаскивание от одного селектора к другому (перенос карточки на доске). */
  | { kind: 'drag'; from: string; to: string }
  /** Дерево доступности: роли и имена, как их видит скринридер. */
  | { kind: 'a11y'; selector?: string; limit?: number }
  /** Загрузка файла в input[type=file]: содержимое приходит base64 от модели. */
  | { kind: 'upload'; selector: string; name: string; mimeType?: string; base64: string; files?: BrowserUploadFile[] }
  /**
   * Что за элемент в точке кадра. Нужен записи сценария: клик по кадру
   * координатный, а шаг сценария обязан быть селекторным — иначе запись
   * рассыплется от любого сдвига вёрстки.
   */
  | { kind: 'describe'; x: number; y: number }
  /** Прокрутить к элементу: вслепую колесом до него можно не добраться. */
  | { kind: 'scrollTo'; selector: string }
  /**
   * Keyboard-first work the way a person does it. Without a focus of its own the
   * model had to click an element to reach it, and a click on a menu entry or a
   * link is a different event than tabbing onto it — that difference is exactly
   * what keyboard accessibility bugs live in. No selector reports the currently
   * focused element instead of moving focus.
   */
  | { kind: 'focus'; selector?: string }
  /** Empty a field the way Ctrl+A Delete does, with input/change events. */
  | { kind: 'clear'; selector: string }
  /** Select text of an element (or the whole document) as a drag would. */
  | { kind: 'selectText'; selector?: string }
  /** What is selected right now: the text a person would copy. */
  | { kind: 'copy' }
  /** Paste text into the focused field (or `selector`) with a paste event. */
  | { kind: 'paste'; selector?: string; text: string }
  /** Tab order of the page: what a keyboard user walks through, in order. */
  | { kind: 'focusOrder'; selector?: string; limit?: number }
  /** Scroll a feed until the target appears or the content ends. */
  | { kind: 'scrollUntil'; selector?: string; text?: string; container?: string; maxScrolls?: number; step?: number }
  /** How many nodes match — an assertion that does not pull their text along. */
  | { kind: 'count'; selector?: string; text?: string; visibleOnly?: boolean }
  /** A table as rows under headings, with paging. */
  | { kind: 'table'; selector: string; offset?: number; limit?: number; columns?: string[] }
  /** Repeating blocks (cards, feed items) as records with their own actions. */
  | { kind: 'list'; selector: string; offset?: number; limit?: number }
  /** Where the page is scrolled and how much is left below. */
  | { kind: 'metrics' }
  /** Geometry of one element: visible, covered, how far to scroll to it. */
  | { kind: 'measure'; selector: string }
  /** Draw a box around an element so the person sees what the model means. */
  | { kind: 'highlight'; selector: string; ms?: number }
  /** Video and audio of the page: state, and play/pause/seek/mute as a person does. */
  | { kind: 'media'; selector?: string; do?: 'play' | 'pause' | 'mute' | 'unmute'; seconds?: number }
  /**
   * Web storage of the site: what the page keeps between reloads. Half of the
   * "works for me" bugs live here — a stale flag in localStorage, a leftover
   * draft, a feature toggle — and the model could only reach it through
   * `evaluate`, which the project policy gates as dangerous code.
   */
  | { kind: 'storage'; area?: 'local' | 'session' | 'both'; do?: 'read' | 'set' | 'remove' | 'clear'; key?: string; value?: string; limit?: number }
  /** Source of the page itself, in slices — the markup a person would view. */
  | { kind: 'source'; selector?: string; offset?: number; limit?: number }
  /** A table taken out as CSV: the shape a person pastes into a spreadsheet. */
  | { kind: 'csv'; selector: string; offset?: number; limit?: number }
  /**
   * Several checks at once, answered as one verdict. A person looking at a page
   * says "the total is 500, the error is gone, three rows" in one breath; the
   * model had to read each of them separately and reason about raw text.
   */
  | { kind: 'expect'; checks: BrowserExpectation[] }

/** Результат селекторного действия: чтение и поиск возвращают данные, остальные — только факт. */
export interface BrowserSelectorResult {
  ok: boolean
  frame?: BrowserFrameContext
  /** После клика/ввода мог произойти переход; модель должна видеть реальную страницу. */
  page?: { url: string; title: string }
  /** Текст страницы, найденного узла (`read`) или снимок дерева ролей (`a11y`). */
  text?: string
  /** Совпадения для `find`: селектор, видимый текст и признак видимости. */
  matches?: Array<{ selector: string; text: string; visible: boolean }>
  /** Число символов read или совпадений find до применения лимита. */
  total?: number
  offset?: number
  nextOffset?: number
  scrolled?: { top: number; left: number; maxTop: number; maxLeft: number }
  waitedMs?: number
  headings?: Array<{ level: number; text: string }>
  links?: Array<{ text: string; href: string }>
  buttons?: string[]
  inputs?: Array<{ selector: string; type: string; name: string; placeholder: string; value: string; label?: string; disabled?: boolean; checked?: boolean }>
  tables?: Array<{ selector: string; caption: string; rows: string[][]; totalRows: number; totalColumns: number; truncated?: boolean }>
  frames?: Array<{ selector: string; src: string; title: string; name: string }>
  /** Структура ограничивается отдельно от порции текста, не ломая JSON ответа. */
  structureTruncated?: boolean
  /** Описание элемента под точкой (`describe`). */
  element?: BrowserElementDescription
  /** Focused element after `focus`, or the current one when asked without a selector. */
  focus?: BrowserFocusState
  /** Selected text after `selectText`/`copy` — what Ctrl+C would put in the buffer. */
  selection?: { text: string; truncated?: boolean }
  /** Tab order: elements a keyboard reaches, in the order Tab reaches them. */
  focusOrder?: Array<{ selector: string; tag: string; name: string; role?: string; tabIndex: number; visible: boolean; disabled?: boolean }>
  /** Per-field outcome of `fillForm`: a partially filled form must not read as success. */
  filled?: Array<{ selector: string; ok: boolean; error?: string }>
  /** Form contents for `formState`: what the page would submit right now. */
  form?: { selector: string; action?: string; method?: string; fields: BrowserFormFieldState[]; total: number; truncated?: boolean }
  /** Validation as the browser reports it; `blocking` is what stops submit. */
  validity?: { valid: boolean; blocking: Array<{ selector: string; message: string; reasons: string[] }>; checked: number }
  /** Options of a control for `options`. */
  options?: { selector: string; kind: 'select' | 'datalist' | 'radio'; multiple?: boolean; total: number; items: Array<{ value: string; label: string; selected?: boolean; disabled?: boolean }> }
  /** Number of matches for `count` — `total` carries it, this says what was counted. */
  counted?: { selector?: string; text?: string; visible: number; all: number }
  /** Table contents for `table`: records keyed by heading. */
  table?: { selector: string; headings: string[]; total: number; offset: number; rows: Array<Record<string, string>>; nextOffset?: number }
  /** Repeating blocks for `list`. */
  list?: { selector: string; total: number; offset: number; nextOffset?: number; items: Array<{ selector: string; title?: string; text: string; href?: string; actions?: Array<{ selector: string; text: string }> }> }
  /** Page geometry for `metrics`. */
  metrics?: { scroll: { top: number; left: number }; page: { width: number; height: number }; viewport: { width: number; height: number }; screensBelow: number; atBottom: boolean }
  /** Element geometry for `measure`; `covered` is the usual reason a click misses. */
  measured?: { selector: string; rect: { x: number; y: number; width: number; height: number }; inViewport: boolean; hidden: boolean; covered: boolean; coveredBy?: string; scrollToTop: number }
  /** How the feed scrolled for `scrollUntil`: steps taken and whether it ended. */
  scrolledUntil?: { found: boolean; scrolls: number; atBottom: boolean; top: number }
  /** Media elements of the page for `media`, with what the person would see. */
  media?: Array<{ selector: string; kind: 'video' | 'audio'; paused: boolean; muted: boolean; currentTime: number; duration: number; volume: number; src?: string; readyState: number }>
  /** Verdict of `expect`: which checks passed and what the page actually showed. */
  expected?: { passed: boolean; checks: Array<{ ok: boolean; describe: string; actual?: string }> }
  /** Session log for `history`: what happened in this browser, by whom. */
  history?: { total: number; entries: BrowserHistoryEntry[] }
  /** Web storage for `storage`, per area, with the origin it belongs to. */
  storage?: { origin: string; local?: Array<{ key: string; value: string; bytes: number }>; session?: Array<{ key: string; value: string; bytes: number }>; localTotal?: number; sessionTotal?: number; truncated?: boolean }
  /** Page source for `source`, sliced like `read`. */
  source?: { html: string; total: number; offset: number; nextOffset?: number }
  /** Table as CSV text for `csv`, with the same paging as `table`. */
  csv?: { text: string; rows: number; total: number; offset: number; nextOffset?: number }
  /**
   * Why the action failed and what to do about it. The raw Playwright line
   * ("Timeout 5000ms exceeded") told the model nothing it could act on, so it
   * retried the same click; each of these failures has a different next step.
   */
  failure?: {
    kind: 'not-found' | 'ambiguous' | 'covered' | 'disabled' | 'detached' | 'navigated' | 'timeout' | 'other'
    reason: string
    advice?: string
    /** Elements that look like the one asked for — what a person would see instead. */
    candidates?: Array<{ text: string; tag: string; visible: boolean; disabled?: boolean }>
  }
  /**
   * Текст отдан не целиком: страница длиннее запрошенного лимита. Признак нужен
   * проверкам сценария — «текста нет» и «до текста не дочитали» это разные
   * беды, и вторую нельзя выдавать за первую.
   */
  truncated?: boolean
  error?: string
}

/**
 * One check of `expect`. Deliberately narrow: these are the things a person
 * states about a page out loud, not a general expression language.
 */
export type BrowserExpectation =
  | { is: 'text'; selector?: string; value: string; absent?: boolean }
  | { is: 'visible'; selector: string; absent?: boolean }
  | { is: 'count'; selector: string; value: number }
  | { is: 'value'; selector: string; value: string }
  | { is: 'url'; value: string }

/**
 * One line of what happened in the browser session. Kept by the runner because
 * only it sees both sides: the person clicking in the panel and the model
 * acting through MCP. Without it nobody could answer "what did the model just
 * do here" — the page state is the only trace, and it lies about the order.
 */
export interface BrowserHistoryEntry {
  at: number
  actor: 'user' | 'assistant'
  /** Short human wording: "клик по «Войти»", "переход на …", "заметка". */
  title: string
  kind: string
  selector?: string
  url?: string
  ok: boolean
  /** Wall-clock duration of the command, including browser waits. */
  durationMs?: number
  /** Bounded human-readable outcome returned by the browser action. */
  result?: string
  error?: string
  /** Console/page errors emitted while this exact command was running. */
  pageErrors?: string[]
  /** Small JPEG evidence captured immediately around the action. */
  beforeImage?: string
  afterImage?: string
  /** Free-text note left by the model for the person watching the panel. */
  note?: string
}

/**
 * Emulated device. "Phone" used to mean only a narrow window: the page laid out
 * as mobile, but `maxTouchPoints` stayed zero, `pointer: coarse` never matched
 * and `devicePixelRatio` stayed 1 — which is exactly what carousels, hover menus
 * and anything that tells a finger from a mouse get wrong.
 */
export interface BrowserDeviceOptions {
  preset?: string
  width?: number
  height?: number
  deviceScaleFactor?: number
  touch?: boolean
  orientation?: 'portrait' | 'landscape'
  userAgent?: string
}

export interface BrowserDeviceState {
  preset?: string
  width: number
  height: number
  deviceScaleFactor: number
  touch: boolean
  orientation: 'portrait' | 'landscape'
  userAgent?: string
}

/**
 * Просьба модели к человеку. Живёт в сессии, а не в переписке: человек смотрит
 * на кадр браузера, и просьба должна быть там же, где экран, которого она
 * касается.
 */
export interface BrowserAskRequest {
  id: string
  text: string
  at: number
  /** Сколько ждать ответа; по истечении просьба закрывается как неотвеченная. */
  timeoutMs: number
  answered?: { done: boolean; text?: string; at: number }
}

/**
 * Именованный снимок состояния страницы. «Не сломалась ли вёрстка» человек
 * проверяет глазами — смотрит до и после; у модели сравнивать было не с чем.
 */
export interface BrowserSnapshotInfo {
  name: string
  fullPage?: boolean
  at: number
  url: string
  title: string
  bytes: number
  textLength: number
}

/** Итог сравнения снимка с текущим состоянием страницы. */
export interface BrowserSnapshotComparison {
  name: string
  /**
   * Вердикт словами. Доля пикселей сама по себе не отвечает на вопрос человека:
   * «нет различий» при изменившемся тексте почти всегда значит, что изменение
   * ниже сгиба, а не что его нет.
   */
  verdict: 'identical' | 'visual' | 'dom-only' | 'resized'
  /** Снимок сделан во всю длину страницы, а не только видимой части. */
  fullPage?: boolean
  /** Доля различающихся пикселей: 0 — совпало, 1 — не совпало нигде. */
  ratio: number
  changed: number
  total: number
  width: number
  height: number
  /** Прямоугольник, в который уместились различия: «всё в шапке» — это диагноз. */
  area?: { x: number; y: number; width: number; height: number }
  sizeChanged: boolean
  /** Что появилось и исчезло в тексте страницы. */
  text?: { added: string[]; removed: string[]; addedTotal: number; removedTotal: number }
  urlChanged?: boolean
}

/**
 * Правило сети: подменить ответ, заблокировать запрос или задержать его.
 * Человек делает это в devtools за минуту; модель умела только смотреть журнал
 * постфактум, а воспроизвести условие — нет.
 */
export interface BrowserNetworkRule {
  /** Шаблон адреса с `*`: тот же синтаксис, что у `wait` по URL. */
  url: string
  action: 'mock' | 'block' | 'delay'
  status?: number
  body?: string
  contentType?: string
  delayMs?: number
}

export interface BrowserNetworkRuleList {
  rules: BrowserNetworkRule[]
  total: number
}

/** Finger gesture: a tap is not a mouse click, and pages handle them apart. */
export interface BrowserTouchAction {
  gesture: 'tap' | 'swipe' | 'long-press'
  selector?: string
  x?: number
  y?: number
  direction?: 'up' | 'down' | 'left' | 'right'
  distance?: number
  ms?: number
}

/** One field of a form fill: value, checkbox state or a chosen option. */
export interface BrowserFormField {
  selector: string
  value?: string
  values?: string[]
  checked?: boolean
}

/** File handed to the page as bytes, for input[type=file] and drop zones alike. */
export interface BrowserUploadFile {
  name: string
  mimeType?: string
  base64: string
}

/** A field as the page holds it now — the answer to "did my fill land?". */
export interface BrowserFormFieldState {
  selector: string
  tag: string
  type?: string
  name?: string
  label?: string
  value?: string
  checked?: boolean
  required?: boolean
  disabled?: boolean
  readOnly?: boolean
  /** Browser-side validation message, empty when the field is valid. */
  invalid?: string
}

/**
 * Focused element as the keyboard sees it. `selector` is built the same way as
 * for describe, so the model can act on what it found; `withinDialog` matters
 * because focus escaping an open modal is the classic keyboard-trap bug.
 */
export interface BrowserFocusState {
  /** No element is focused: focus sits on body or the page has just loaded. */
  none?: boolean
  selector?: string
  tag?: string
  role?: string
  name?: string
  text?: string
  value?: string
  disabled?: boolean
  readOnly?: boolean
  /** Visible focus ring: outline/box-shadow actually drawn on the element. */
  visibleRing?: boolean
  withinDialog?: boolean
  rect?: { x: number; y: number; width: number; height: number }
}

/** Элемент кадра, пригодный для шага сценария и для разбора вёрстки. */
export interface BrowserElementDescription {
  /** Документы от верхнего к выбранному: селектор элемента относителен последнему. */
  frame?: string[]
  /** Устойчивый селектор: data-testid → id → aria-label → роль → путь по тегам. */
  selector: string
  /** Насколько селектор надёжен: по testid переживает правки вёрстки, по пути — нет. */
  stability: 'testid' | 'id' | 'label' | 'role' | 'path'
  /** Сколько узлов страницы отвечает этому селектору; больше одного — модель должна уточнить цель. */
  matches?: number
  tag: string
  text: string
  /** Положение и размер во вьюпорте — для разбора вёрстки и целей нажатия. */
  rect: { x: number; y: number; width: number; height: number }
}

/**
 * Осмотр страницы: журнал консоли, сетевые запросы и вычисленные стили. Нужен
 * этапу автотестов — без него проверять нечего: модель видит только картинку и
 * текст, но не знает об ошибках страницы и упавших запросах.
 */
export type BrowserInspectAction =
  | ({ kind: 'audit' } & PreviewAuditOptions)
  | ({ kind: 'probe' } & PreviewProbeOptions)
  | ({ kind: 'accessibility' } & PreviewAccessibilityOptions)
  | ({ kind: 'console' } & BrowserConsoleOptions)
  | ({ kind: 'network' } & BrowserNetworkOptions)
  | { kind: 'styles'; selector: string; properties?: string[] }
  /**
   * Выполнить JS в контексте страницы. Гейт (политика проекта и подтверждение
   * опасного кода) стоит на уровне MCP-инструмента, до выбора транспорта, и
   * действует на этот путь так же, как на превью пользователя.
   */
  | ({ kind: 'evaluate' } & BrowserEvaluateOptions)

export interface BrowserConsoleEntry extends BrowserLogContext {
  level: string; text: string; at: number
  sourceType?: string
  textTruncated?: boolean
  source?: { url: string; line?: number; column?: number }
  args?: BrowserDiagnosticValue[]
  argsPending?: boolean
  argsTruncated?: boolean
  argsUnavailable?: boolean
  stack?: string
  stackTruncated?: boolean
}
export interface BrowserNetworkEntry extends BrowserLogContext {
  method: string; url: string; status: number; ok: boolean; at: number
  state?: BrowserNetworkState
  resourceType?: string
  durationMs?: number
  error?: string
  download?: boolean
  redirectedFrom?: string
  redirectedTo?: string
}

export interface BrowserInspectResult extends BrowserLogSummary, BrowserEvaluationSummary {
  ok: boolean
  page?: { url: string; title: string }
  frame?: BrowserFrameContext
  /** JSON-сериализованный результат `evaluate`. */
  value?: unknown
  console?: BrowserConsoleEntry[]
  network?: BrowserNetworkEntry[]
  styles?: Record<string, string>
  audit?: PreviewAuditResult['audit']
  probe?: PreviewProbeResult['probe']
  accessibility?: PreviewAccessibilityResult['accessibility']
  error?: string
}

export interface BrowserScreenshotRect { x: number; y: number; width: number; height: number }

export interface BrowserScreenshotOptions extends BrowserFrameTarget {
  fullPage?: boolean
  selector?: string
  rect?: BrowserScreenshotRect
  format?: 'png' | 'jpeg' | 'webp'
  quality?: number
  scale?: 'css' | 'device'
  animations?: 'allow' | 'disabled'
  timeoutMs?: number
}

/** Координаты документа в CSS px, снятые у той же страницы, что изображение. */
export interface BrowserScreenshotMetadata {
  frame?: BrowserFrameContext
  /** Элемент выходит за границу iframe; снята только видимая часть. */
  clipped?: boolean
  page: { url: string; title: string }
  rect: BrowserScreenshotRect
  scale: 'css' | 'device'
}

export const BROWSER_SCREENSHOT_HEADER = 'x-vc-browser-screenshot'

export type BrowserCommand = BrowserFrameTarget & (
  /** Пассивное наблюдение: адрес и вкладки обновляются и после действий модели. */
  | { type: 'status' }
  | { type: 'frames' }
  | BrowserDownloadCommand
  | { type: 'dialogs'; tabId?: string }
  | ({ type: 'handleDialog' } & BrowserDialogAnswer)
  | ({ type: 'clearSiteData' } & BrowserSiteDataResetOptions)
  /** Передача управления и отмена очереди доступны только человеку. */
  | { type: 'control'; owner: 'shared' | 'user' }
  | { type: 'cancel' }
  | { type: 'navigate'; url: string }
  | { type: 'selector'; action: BrowserSelectorAction }
  | { type: 'inspect'; action: BrowserInspectAction }
  | { type: 'back' | 'forward' | 'reload' | 'stop' }
  | { type: 'newTab'; url?: string }
  | { type: 'selectTab' | 'closeTab'; tabId: string }
  | { type: 'resize'; viewport: Pick<BrowserViewport, 'width'> & Partial<Pick<BrowserViewport, 'height' | 'deviceScaleFactor'>> }
  /**
   * The conditions the person is actually in: system theme, reduced motion,
   * high contrast, a phone without network, a location. Pages behave differently
   * under each, and none of it could be reproduced from the model's side.
   */
  | ({ type: 'environment' } & BrowserEnvironmentOptions)
  /** Cookies of the session: read them, add one, or drop them by name. */
  | ({ type: 'cookies' } & BrowserCookieRequest)
  /** What happened in this session, by both sides; `clear` empties the log. */
  | { type: 'history'; actor?: 'user' | 'assistant'; limit?: number; clear?: boolean }
  /** A line the model writes into the panel so the person sees its intent. */
  | { type: 'note'; text: string }
  /**
   * Просьба к человеку и ожидание его ответа. Есть места, где модель не должна
   * действовать сама: код из СМС, капча, вход по паролю из менеджера. Раньше она
   * упиралась в такой экран и либо стояла молча, либо пыталась пройти его сама.
   */
  | { type: 'ask'; text: string; timeoutMs?: number }
  /** Ответ человека на просьбу: сделал или отказался. */
  | { type: 'answer'; askId: string; done: boolean; text?: string }
  /** Emulated device: size, pixel ratio, touch, orientation, user agent. */
  | ({ type: 'device' } & BrowserDeviceOptions)
  /** A finger gesture on the page — tap, swipe, long press. */
  | ({ type: 'touch' } & BrowserTouchAction)
  /** Network rules: mock a response, block a request, slow it down. */
  | { type: 'network-rules'; do: 'add' | 'remove' | 'list'; rule?: BrowserNetworkRule; url?: string }
  /** Named state snapshots and their comparison with the page as it is now. */
  | { type: 'snapshot'; do: 'save' | 'list' | 'compare' | 'remove'; name?: string; threshold?: number; fullPage?: boolean }
  /** A report of what was checked in the browser — for a task comment. */
  | { type: 'report'; title?: string; limit?: number }
  /**
   * Вкладки так, как их называет человек: «та, где корзина», а не идентификатор.
   * Ждать новую вкладку после клика тоже приходилось опросом в цикле.
   */
  | { type: 'tabs-do'; do: 'find' | 'wait-new' | 'close-others'; match?: string; timeoutMs?: number }
  /** Состояние самой сессии: сколько живёт, что эмулируется, что подменено. */
  | { type: 'session-info' }
  | { type: 'input'; action: BrowserInputAction }
  /** Снимок: всей страницы, вьюпорта или узла по селектору. */
  | ({ type: 'screenshot' } & BrowserScreenshotOptions)
)

export interface BrowserCommandRequest {
  requestId: string
  incarnation: string
  tabId?: string
  actor: 'user' | 'assistant'
  command: BrowserCommand
}

export function isPlaywrightReaderConversation(value: Pick<Conversation, 'assistantKind'>): boolean {
  return value.assistantKind === PLAYWRIGHT_READER_KIND
}

/** Chromium может быть выбран внутри Web Reader без смены разговора и истории модели. */
export function isChromiumReaderConversation(value: Pick<Conversation, 'assistantKind' | 'previewEngine'>): boolean {
  return isPlaywrightReaderConversation(value) || value.assistantKind === 'web-recorder' && value.previewEngine === 'chromium'
}

/** Разговор инструмента Make (веб-проект с ассистентом). */
export function isMakeConversation(value: Pick<Conversation, 'assistantKind'>): boolean {
  return value.assistantKind === 'make'
}
export function isConsoleReaderConversation(value: Pick<Conversation, 'assistantKind'>): boolean {
  return value.assistantKind === CONSOLE_READER_KIND
}

export function shouldApplyBrowserFrame(current: Pick<BrowserSessionMetadata, 'incarnation' | 'activeTabId'>, lastSequence: number, frame: BrowserFrameMetadata): boolean {
  return frame.incarnation === current.incarnation && frame.tabId === current.activeTabId && frame.sequence > lastSequence
}

export function scaleBrowserCoordinates(x: number, y: number, renderedWidth: number, renderedHeight: number, viewport: BrowserViewport): { x: number; y: number } {
  if (renderedWidth <= 0 || renderedHeight <= 0) return { x: 0, y: 0 }
  return {
    x: Math.max(0, Math.min(viewport.width, x * viewport.width / renderedWidth)),
    y: Math.max(0, Math.min(viewport.height, y * viewport.height / renderedHeight))
  }
}

export const SYSTEM_CONVERSATION_GROUP_IDS = ['all', 'archive'] as const
export type SystemConversationGroupId = typeof SYSTEM_CONVERSATION_GROUP_IDS[number]

export interface ConversationGroup {
  id: string
  name: string
  position: number
  createdAt: number
  updatedAt: number
  conversationCount?: number
}

export interface ConversationGroupCatalog {
  groups: ConversationGroup[]
}

export interface ConversationMembershipMutation {
  groupIds: string[]
  archived: boolean
}

export interface ConversationSummary {
  /** Absent for model summaries written by older servers. */
  source?: 'model' | 'fallback'
  text: string
  coversUntilMessageId: string
  updatedAt: number
}

export interface ConversationContextUsage {
  usedTokens: number
  windowTokens: number
  provider: LlmProvider
  model: string
  measuredAt: number
}

export interface Conversation {
  processing: import('./roles').ProcessingMode
  id: string
  /** Identity tenant that owns this conversation and pays for its operations. */
  tenantId?: string
  title: string
  createdAt: number
  updatedAt: number
  messageCount: number
  /** Bounded opening text of the last published message on the active branch. */
  lastMessagePreview?: string | null
  /** Rolling server-generated context for bounded cold starts. */
  summary?: ConversationSummary
  /** Fill of the current provider thread after its latest completed turn. */
  contextUsage?: ConversationContextUsage
  /** session-id Claude CLI, привязанный к разговору (null до первого ответа). */
  claudeSessionId: string | null
  /** Изменяемая цель новых ходов только этого чата. */
  execTarget: string | null
  /** Корневая директория для команд на выбранной машине. */
  workdir: string | null
  /** Restrict machine file tools to the saved CLI working directory. */
  cliFolder?: boolean
  /** Фактический managed Git workspace; legacy workdir сам по себе его не определяет. */
  workspace?: import('./projects').WorkspaceView | null
  /** Имена навыков выбранной машины, включённых для этого разговора. */
  skillNames: string[]
  /** Исполнитель только этого разговора; null — из общих настроек пользователя. */
  llmEngineId?: string | null
  /** Движок только этого разговора; null — из общих настроек пользователя. */
  llmProvider: LlmProvider | null
  /**
   * Модель только этого разговора (алиас claude / id codex, '' — модель по
   * умолчанию codex). Действует лишь вместе с llmProvider; null — из настроек.
   */
  llmModel: string | null
  /** Скорость рассуждения следующих ходов; legacy-разговоры читаются как medium. */
  reasoningEffort: ReasoningEffort
  /** Независимый режим глубокого мышления следующих ходов. */
  deepThinking: boolean
  /** Режим прав агента только этого разговора; null — из общих настроек. */
  permissionMode: PermissionMode | null
  /** Использование базы знаний только в этом разговоре. */
  kbContextMode?: KbContextMode
  /** Chat — только сообщения; Workspace — рабочий контекст; Make/Console — специализированный рабочий контекст соответствующего разговора. */
  assistantMode?: ConversationAssistantMode
  /** Shared mode applied to the conversation (`shared:*`); null for personal and built-in modes. */
  sharedModeId?: string | null
  /** id пунктов контекста, выключенных пользователем в инспекторе: не попадают ассистенту. */
  disabledContext?: string[]
  /** Обязательная область происхождения и авторизации разговора. */
  scope: ConversationScope
  /** Проект, к которому привязан чат (null/undefined — не привязан). */
  projectId?: string | null
  /** Служебный приватный чат виджета; его строковое имя становится лейблом источника в селекторах. */
  assistantKind?: AssistantKind | null
  /**
   * Режим применения мутаций канбан-ассистентом: `auto` — сразу, `confirm` —
   * через подтверждение пользователя. Дефолт `auto`.
   */
  assistantAutonomy?: import('./widgetAssistant').WidgetAssistantAutonomy
  /** Движок Web Reader сохраняется с разговором, чтобы refresh не менял рабочую сессию. */
  previewEngine?: 'proxy' | 'chromium'
  /** Make: Web Reader or Playwright Reader conversation whose browser the assistant uses; null — none. */
  makeBrowserSessionId?: string | null
  /** URL веб-превью только этого разговора; null — наследовать у проекта. */
  previewUrl?: string | null
  /** URL проекта для превью; сервер отдаёт рядом, чтобы чат не зависел от загрузки списка проектов. */
  projectPreviewUrl?: string | null
  /** Задача, с которой связан чат (кнопка «Чат» на карточке); null — не связан. */
  taskId?: string | null

  /** Статус жизненного цикла чата; дефолт 'developing'. */
  status?: ConversationStatus
  /** Момент архивирования; null означает активную беседу. */
  archivedAt?: number | null
  /** Пользовательские группы беседы; архивная беседа всегда имеет пустой список. */
  groupIds?: string[]
  /** Sum of priced AI turns in USD. Partial means a lower bound, unknown means null. */
  costUsd?: number | null
  /** Полнота серверного агрегата стоимости. Поле отсутствует у legacy-клиентов. */
  costStatus?: 'known' | 'partial' | 'unknown'
  /** Неизменяемая цель последнего сообщения; используется подписью в списке чатов. */
  lastExecTarget: string | null
}

/** Найденное сообщение: карточка результата полнотекстового поиска. */
export interface MessageSearchHit {
  messageId: string
  conversationId: string
  /** Заголовок беседы — карточка результата показывает его вместо id. */
  conversationTitle: string
  /** Проект беседы (null — беседа без проекта). */
  projectId: string | null
  role: MessageRole
  createdAt: number
  /** Локальное время сообщения (HH:MM) — как в ленте чата. */
  time: string
  /**
   * Фрагмент текста вокруг совпадений: совпавшие слова обёрнуты в
   * `<mark>…</mark>`. Это **не HTML для вставки** — текст сообщения произволен,
   * поэтому клиент разбирает разметку сам (`splitSnippet` в UI).
   */
  snippet: string
  /** Оценка bm25: меньше — релевантнее (используется курсором пагинации). */
  score: number
}

/** Страница результатов поиска по сообщениям. */
export interface MessageSearchResult {
  hits: MessageSearchHit[]
  /** Курсор следующей страницы; null — результаты закончились. */
  nextCursor: string | null
  /**
   * Запрос, ушедший в FTS5 после экранирования. Пустая строка — искать было
   * нечего (только спецсимволы или пробелы), результат заведомо пустой.
   */
  match: string
}

/** Stable settings keys and the exact model IDs passed to the runner. */
export type ClaudeModel =
  | 'claude-opus-5-5'
  | 'opus[1m]'
  | 'fable'
  | 'claude-sonnet-5-5'
  | 'sonnet'
  | 'haiku'
  | 'claude-fable-5-1'
  | 'claude-haiku-4-5'
  | 'claude-sonnet-5'
  | 'claude-opus-5'
  | 'claude-fable-5'
  | 'claude-opus-4-8'
  | 'claude-opus-4-7'
  | 'claude-opus-4-6'
  | 'claude-sonnet-4-6'
  | 'qwen-4-35b-a3b-direct'
  | 'inkling-2-mini-direct'

export interface ClaudeModelInfo {
  id: ClaudeModel
  label: string
  hint?: string
  cliId?: string
}

export const CLAUDE_MODELS: ClaudeModelInfo[] = [
  // The first entry is the fallback for an unavailable choice.
  { id: 'opus[1m]', label: 'Opus 5.6', cliId: 'claude-opus-5-6[1m]' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5' },
  { id: 'fable', label: 'Fable 5.2', cliId: 'claude-fable-5-2' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'sonnet', label: 'Sonnet 5.6', cliId: 'claude-sonnet-5-6' },
  { id: 'haiku', label: 'Haiku 5.5', cliId: 'claude-haiku-5-5' },
  { id: 'claude-fable-5-1', label: 'Fable 5.1' },
  { id: 'claude-haiku-4-5', label: 'Haiku 4.5' },
  { id: 'claude-sonnet-5', label: 'Sonnet 5' },
  { id: 'claude-opus-5', label: 'Opus 5' },
  { id: 'claude-fable-5', label: 'Fable 5' },
  { id: 'claude-opus-4-8', label: 'Opus 4.8' },
  { id: 'claude-opus-4-7', label: 'Opus 4.7' },
  { id: 'claude-opus-4-6', label: 'Opus 4.6' },
  { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
  // Models on our own machine m5 are signed with Sislexa as the provider: they are not Claude (owner, 2026-12-30).
  { id: 'qwen-4-35b-a3b-direct', label: 'Qwen 4 35B A3B — Sislexa', hint: 'Not a Claude model: qwen4:35b-a3b in Ollama on our own machine m5, called by the runner itself; no provider charge' },
  { id: 'inkling-2-mini-direct', label: 'Inkling 2 mini 26B — Sislexa', hint: 'Not a Claude model: inkling-2-mini:26b in Ollama on our own machine m5, called by the runner itself; no provider charge' },
]

/** Resolve pinned versions before legacy family aliases. Leave retired defaults unset. */
export function normalizeClaudeModel(raw: string): ClaudeModel | '' {
  const exact = CLAUDE_MODELS.find(m => m.id === raw)
  if (exact) return exact.id
  const version = ('claude-' + raw.replace(/^claude-/, '')).replace(/(\d)\.(\d)/, '$1-$2').replace(/\[1m\]$/, '')
  const pinned = CLAUDE_MODELS.find(m => (m.cliId ?? m.id).replace(/\[1m\]$/, '') === version)
  if (pinned) return pinned.id
  const alias = raw.replace(/^claude-/, '')
  if (alias.startsWith('opus')) return 'opus[1m]'
  if (alias.startsWith('fable')) return 'fable'
  if (alias.startsWith('sonnet')) return 'sonnet'
  if (alias.startsWith('haiku')) return 'haiku'
  return ''
}

/** Роль пользователя приложения (многопользовательский режим web-версии). */
export type SystemRole = 'admin' | 'developer' | 'tester' | 'observer'
/** Compatibility name for system authorization; a tariff never changes this value. */
export type UserRole = SystemRole

/** Аутентифицированный пользователь сессии. */
export interface SessionUser {
  /** Additive account context; current servers resolve it from live Identity state. */
  account?: import('@sislexa/identity/contracts/accountAccess').AuthenticatedAccount
  /** Логин (он же идентификатор владельца данных). */
  name: string
  role: UserRole
  /** Временный пароль — до смены доступна только смена пароля (auth-roadmap п.11). */
  mustChangePassword?: boolean
}

/** Почему сессия закончилась: показывается в списке недавно завершённых. */
export type SessionEndReason = 'revoked' | 'expired' | 'evicted' | 'panic' | 'logout_all' | 'admin' | 'stale'

/** Место входа по адресу: город и страна либо признак локальной сети. */
export interface SessionGeo {
  country?: string
  city?: string
  local?: boolean
  /** Готовая подпись для показа — считает её сервер, клиент не собирает сам. */
  label: string
}

/**
 * Сессия пользователя (auth-roadmap п.4): устройство, адрес, активность;
 * `current` — та, с которой сделан запрос. Зеркало `DeviceSession` из
 * @voicechat/sessions-core: совместимость проверяет `sessions.test.ts`, все
 * поля сверх базовых — необязательные, чтобы старые записи читались как есть.
 */
export interface SessionInfo {
  sid: string
  user: string
  createdAt: number
  lastSeen: number
  expiresAt: number
  ip: string
  userAgent: string
  current?: boolean
  /** Имя устройства, заданное пользователем. */
  label?: string | null
  /** Ключ устройства: на нём держатся доверие и распознавание нового входа. */
  deviceKey?: string | null
  trustedAt?: number | null
  platform?: string | null
  clientVersion?: string | null
  geo?: SessionGeo | null
  /** Сколько раз отмечалась активность (не чаще раза в минуту) — грубая мера. */
  requests?: number
  lastPath?: string | null
  /**
   * SHA-256 секрета устройства из cookie. Нужен серверу, чтобы решить, доверять
   * ли устройству; клиенту не показывается — роут списка его вырезает.
   */
  deviceSecret?: string | null
  /** Вход подтверждён вторым фактором (или доверенным устройством после него). */
  twoFactor?: boolean
  /** Сессия уже завершена (отозвана или истекла) — показывается отдельным списком. */
  ended?: boolean
  /** Когда завершилась: момент отзыва либо истечения. */
  endedAt?: number
  endReason?: SessionEndReason | null
}
/** Ответ логина при включённом втором факторе (auth-roadmap п.6): пароль верен, нужен код по одноразовому тикету. */
export interface LoginChallenge { requires2fa: true; ticket: string }

/** TTL сессии: «запомнить меня» — 30 дней без активности; без него — 12 часов (auth-roadmap п.15). */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60_000
export const SESSION_SHORT_TTL_MS = 12 * 60 * 60_000

/**
 * Режим прав агента (передаётся в `claude --permission-mode`). Безопасный для
 * неинтерактивного (`-p`) запуска набор: bypass (полный доступ, текущее поведение),
 * acceptEdits (авто-правки файлов), plan (только планирование, без изменений).
 */
export type PermissionMode = 'bypassPermissions' | 'acceptEdits' | 'plan'

/**
 * Режим наполнения хода. Chat отправляет только историю/сообщение и инструкции;
 * Workspace подключает общий рабочий контекст, Make — тот же контекст со
 * специализацией Make-разговора, а Console — со специализацией живой консоли.
 */
export type ConversationAssistantMode = 'chat' | 'workspace' | 'make' | 'console' | 'operator'

export const CONVERSATION_ASSISTANT_MODES: Array<{ id: ConversationAssistantMode; label: string; description: string }> = [
  { id: 'workspace', label: 'Workspace', description: 'Контекст проекта, БЗ, навыки, машины, MCP и инструменты доступны модели.' },
  { id: 'make', label: 'Make', description: 'Полный Workspace-контекст и специализированные инструкции, проект, превью и MCP-инструменты Make.' },
  { id: 'console', label: 'Console', description: 'Полный Workspace-контекст и специализированные инструкции для работы в видимой консоли через mcp__console__*.' },
  { id: 'operator', label: 'Sislexa: оператор', description: 'Полный Workspace-контекст и инструкции оператора: состояние прода, выпуски, карточки и журнал действий. Только для admin.' },
  { id: 'chat', label: 'Chat', description: 'Только история, текущее сообщение и инструкции — без инструментов и дополнительного контекста.' }
]

/** Legacy-разговоры работают как раньше: полный Workspace-контекст. */
export function isWorkspaceAssistantMode(mode: ConversationAssistantMode | null | undefined): boolean {
  return mode !== 'chat'
}

/** Режим прав для меню настроек. */
export interface PermissionModeInfo {
  id: PermissionMode
  label: string
}

export const PERMISSION_MODES: PermissionModeInfo[] = [
  { id: 'bypassPermissions', label: 'Полный доступ' },
  { id: 'acceptEdits', label: 'Авто-правки файлов' },
  { id: 'plan', label: 'Только планирование' }
]

/**
 * Режимы контекста базы знаний с подписями. Раньше подписи были литералами в
 * `<option>` настроек разговора; инспектор контекста показывает тот же выбор, и
 * две копии подписей разошлись бы при первой же правке формулировки.
 */
export const KB_CONTEXT_MODES: Array<{ id: KbContextMode; label: string }> = [
  { id: 'auto', label: 'Авто-контекст + инструменты модели' },
  { id: 'manual', label: 'По запросу модели (только инструменты)' },
  { id: 'off', label: 'Не использовать' }
]

/** Значение статуса чата по умолчанию. */
export const DEFAULT_CONVERSATION_STATUS: ConversationStatus = 'developing'

/**
 * Допустимые значения жизненного цикла с подписями. Ручного селекта на карточке
 * чата больше нет (там режим чата, см. `chatModeLabel`), но список остаётся
 * источником валидации статуса на сервере и подписей для будущих поверхностей.
 */
export const CONVERSATION_STATUSES: Array<{ id: ConversationStatus; label: string }> = [
  { id: 'planned', label: 'планируется' },
  { id: 'developing', label: 'разрабатывается' },
  { id: 'planning_done', label: 'планирование закончено' },
  { id: 'development_done', label: 'разработка закончена' },
  { id: 'done', label: 'закончено' }
]

/**
 * Режим разговора словом — им подписана карточка чата в сайдбаре. Три подписи
 * ровно на три пункта «Режима разговора»: планирование, авто-правки и полный
 * доступ (у связанной с канбаном беседы — «задача»).
 */
export const CHAT_MODE_LABELS: Record<PermissionMode, string> = {
  plan: 'план',
  acceptEdits: 'разработка',
  bypassPermissions: 'задача'
}

/**
 * Подпись режима чата. `null`/`undefined` у разговора означает «как в общих
 * настройках», поэтому вызывающий передаёт вторым аргументом действующий
 * дефолт пользователя; без него берём дефолт настроек (`bypassPermissions`).
 * Для полного доступа обычный чат называется «чат», а беседа, связанная с
 * канбан-задачей, — «задача».
 */
export function chatModeLabel(
  mode: PermissionMode | null | undefined,
  fallback: PermissionMode = 'bypassPermissions',
  linkedToTask = false
): string {
  const effectiveMode = mode ?? fallback
  return effectiveMode === 'bypassPermissions' && !linkedToTask
    ? 'чат'
    : CHAT_MODE_LABELS[effectiveMode]
}

/** Подпись пульсирующего индикатора активного хода: «идет разработка». */
export function activeStatusLabel(
  mode: PermissionMode | null | undefined,
  fallback: PermissionMode = 'bypassPermissions',
  linkedToTask = false
): string {
  return `идет ${chatModeLabel(mode, fallback, linkedToTask)}`
}

export type WhisperModel = 'large-v3-turbo' | 'medium' | 'small'

/** Все поддерживаемые модели Whisper (для списков/управления). */
export const WHISPER_MODELS: WhisperModel[] = ['large-v3-turbo', 'medium', 'small']

/** Вид записи активности агента (для режима консоли). */
export type ClaudeLogKind =
  | 'system'
  | 'thinking'
  | 'tool_use'
  | 'tool_result'
  | 'result'
  | 'stt' // тайминг распознавания речи (клиентский замер)
  | 'tts' // тайминг генерации речи (клиентский замер)
  | 'other'

/** Счётчики токенов хода. Во время ответа растут (claude.usage), финал — в TurnMeta. */
export interface TurnUsage {
  /** Токены ввода. */
  inputTokens?: number
  /** Токены вывода. */
  outputTokens?: number
  /** Токены, прочитанные из кэша промпта (cache_read_input_tokens). */
  cacheReadTokens?: number
  /** Токены, записанные в кэш промпта (cache_creation_input_tokens). */
  cacheCreationTokens?: number
  /** Фактический режим тарификации, если его сообщил источник usage. */
  pricingMode?: 'standard' | 'batch' | 'flex' | 'fast'
  /** Фактическая категория контекста, если её сообщил источник usage. */
  contextTier?: 'short' | 'long'
  /** Input of the latest model call: Codex thread totals and multi-call Claude turns are cumulative. */
  contextInputTokens?: number
}

/**
 * Сводка расхода одной сессии наблюдателя (агрегат по всему транскрипту).
 * Токены — суммарные по сессии; `costUsd` — ОЦЕНКА по прайс-таблице (в файлах
 * сессий CLI реальной стоимости нет), поэтому в UI помечается «≈».
 */
export interface SessionUsage extends TurnUsage {
  /** Модель сессии (последняя замеченная в транскрипте). */
  model?: string
  /** Оценка стоимости сессии в USD; undefined — прайс модели неизвестен. */
  costUsd?: number
  /** Число ходов ассистента в сессии. */
  turns?: number
}

/** Метаданные завершённого хода Claude (из result-события stream-json). */
export interface TurnMeta extends TurnUsage {
  answeredBy?: { role: import('./roles').RoleKind; provider: string; model: string }
  dispatch?: import('./roles').TurnDispatch
  plan?: import('./roles').TurnPlan
  planForecast?: import('./roles').PlanForecast
  planRun?: import('./roles').PlanRunState
  sourceMessageId?: string
  /** The recorded turn of this answer: its stages stay reachable after newer answers. */
  turnId?: string
  /** Persisted user-input gate. Only a newly admitted user answer resolves it. */
  userInput?: {
    answeredBy?: string
    dismissed?: boolean
    continuation?: {
      provider: LlmProvider
      model: string
      temporaryMode?: { assistantMode: ConversationAssistantMode; disabledContext: string[]; startId?: string }
    }
  }

  /** Provider session id (without the provider prefix), shared by Claude and Codex. */
  sessionId?: string
  /** Size summary for service data omitted from a client-facing message. */
  serviceData?: {
    activityEntries: number
    activityBytes: number
    requestBytes: number
  }
  /** DOM-область, выбранная пользователем в веб-превью для этой реплики. */
  previewElement?: PreviewElementPayload
  /** Контекст редактора Make: какой файл открыт и что выделено (п.21). */
  editorContext?: EditorContextPayload
  /** Снимок «До правок», сделанный перед первой записью этого хода — для кнопки «Откатить правки». */
  makeSnapshotId?: string
  /** Длительность хода, мс. */
  durationMs?: number
  /** Число ходов агента (num_turns). */
  numTurns?: number
  /** Raw Claude result counter before web charges and turn normalization. */
  claudeSessionCostUsd?: number
  /** Cost of this turn, when known. */
  costUsd?: number
  /** Модель, которой отправлен ход (алиас claude / id codex). */
  model?: string
  /**
   * Real model id that answered a Claude turn, as reported by the CLI stream (`system/init`,
   * or the single non-helper key of the result's `modelUsage`). `model` keeps the picked alias,
   * so the two together show when an alias was served by another model. Codex does not report it.
   */
  resolvedModel?: string
  /**
   * Cumulative thread totals reported by Codex `turn.completed` (whole thread,
   * not this turn). Kept so the next turn of the thread can be priced as the
   * difference; the `TurnUsage` fields above already hold that difference.
   */
  codexThreadUsage?: CodexThreadUsage
  /** Что именно ушло модели этим ходом — для панели «Подробнее». */
  request?: TurnRequestInfo
  /** Lightweight action state, available without fetching diagnostics. */
  permissionMode?: string
  /** Legacy-предложение одной задачи; читается UI для обратной совместимости. */
  taskLaunch?: TaskLaunchRequest
  /** Независимые предложения задач и их персистентное состояние. */
  taskLaunches?: TaskLaunchProposal[]
  /**
   * Активность хода (команды/thinking/результаты) для подробного вида сообщения.
   * Persisted separately in message_service_data; loaded explicitly for details.
   * History and completion frames never contain this field.
   */
  activity?: ClaudeLogEntry[]
  /**
   * Ход прерван остановкой сервера (деплой/рестарт) — сохранена только
   * набранная к этому моменту часть ответа.
   */
  interrupted?: boolean
  /** The user pressed Stop; the saved text is the part produced so far. */
  stopped?: boolean
  /**
   * The stopped run still finishes in the background on the model API and is charged by actual
   * usage, so the cost of this message is not final.
   */
  costPending?: boolean
  /**
   * Сообщение не является ответом хода, а продублированный в чат вопрос
   * CI-рана: ответ на него уходит в ран, а не запускает новый ход чата.
   */
  ciInteraction?: { runId: string; interactionId: string }
  /**
   * Сообщение — резюме законченного CI-рана, дописанное сервером в связанный чат
   * задачи (а не ответ хода). Метка нужна, чтобы резюме можно было отличить от
   * обычного ответа модели и связать с раном.
   */
  ciRunSummary?: { runId: string }
}

export interface SourceVersions {
  knowledge?: string
  environment?: string
  methods?: string
  outputs?: string
  review?: string
}

export interface ToolCatalogBytes {
  bytes: number
  bytesByServer: Record<string, number>
  provider: LlmProvider
}

/**
 * Детали запроса одного хода: всё, что мы отправили модели, плюс окружение хода
 * (инструменты/навыки из system/init CLI). Внутренний системный промпт Claude Code
 * из CLI недоступен и здесь не фигурирует.
 */
export interface TurnRequestInfo {
  sourceVersions?: SourceVersions
  contextStages?: Array<{ resultRevision?: string; title: string; attempt: number; model: string; chars: number; manifest: NonNullable<TurnRequestInfo['contextManifest']> }>
  contextManifest?: Array<{ itemIds: string[]; title: string; revision: string }>
  contextDelivery?: Array<{ itemIds: string[]; title: string; status: 'sent' | 'inThread' | 'revoked' }>
  threadContext?: { key: string; skills: Record<string, string>; files?: string }
  toolCatalog?: Partial<ToolCatalogBytes> & { chars: number; count: number; complete: boolean }
  /** Движок хода. */
  provider: LlmProvider
  /** Модель хода (алиас claude / id codex). */
  model: string
  /** Полный текст промпта, отправленный этим ходом. */
  prompt: string
  /** Размер промпта в символах. */
  promptChars: number
  /** Скорость рассуждения, зафиксированная в начале хода. */
  reasoningEffort?: ReasoningEffort
  /** Независимый режим глубокого мышления, зафиксированный в начале хода. */
  deepThinking?: boolean
  /** Режим прав агента (permission mode). */
  permissionMode?: string
  /** Рабочий каталог процесса CLI. */
  cwd?: string
  /** Пути вложений, приложенных к ходу. */
  attachments?: string[]
  /** Имя машины, если команды выполняются удалённо (иначе — на сервере). */
  execTarget?: string
  /** true — продолжение сессии (--resume); false — холодный старт из истории. */
  resumed: boolean
  /** Разделы KB, автоматически добавленные перед ходом. */
  kbContext?: {
    confidence: 'high' | 'medium' | 'low'
    /**
     * Числа опциональны: сообщения, сохранённые до появления телеметрии БЗ,
     * остаются валидными (и панель собирает по ним отчёт-фолбэк).
     */
    sections: Array<{
      documentId: string
      title: string
      heading: string
      sourcePath: string
      anchor: string
      /** Символы этого раздела в отданном модели тексте. */
      chars?: number
      /** Оценка токенов раздела (ceil(chars/4), см. estimateKbTokens). */
      estimatedTokens?: number
      freshness?: 'current' | 'stale' | 'unknown'
    }>
  }
  /** Доступные инструменты (из system/init CLI). */
  tools?: string[]
  /** Доступные навыки/slash-команды (из system/init CLI). */
  slashCommands?: string[]
  /** MCP-серверы хода (из system/init CLI). */
  mcpServers?: string[]
  /** @deprecated Legacy records only; new writes retain counts, never a history copy. */
  messages?: TurnContextMessage[]
  messageCount?: number
  lastMessageId?: string
}

/** Одно сообщение контекста хода (роль + текст). */
export interface TurnContextMessage {
  role: MessageRole
  text: string
}

/** Сведения из system/init-события Claude CLI (окружение хода). */
export interface ClaudeInitInfo {
  tools?: string[]
  slashCommands?: string[]
  mcpServers?: string[]
  model?: string
  cwd?: string
  permissionMode?: string
}

/** Одна запись активности агента для панели консоли. */
export interface ClaudeLogEntry {
  kind: ClaudeLogKind
  /** Короткая читаемая строка для панели. */
  summary: string
  /**
   * Имя инструмента ровно в том виде, как его назвал CLI: `mcp__remote__read` у
   * claude, `remote:read` у codex, `Bash` у встроенного. Структурная метка для
   * счётчиков вызовов (`classifyCiToolCall`) — в панели показывается `summary`,
   * а не она. Есть только у `kind === 'tool_use'`; у старых записей нет.
   */
  tool?: string
  /**
   * id вызова инструмента (`tool_use.id` и `tool_result.tool_use_id`): по нему
   * ответ сшивается со своим вызовом, иначе объём ответа не привязать к
   * инструменту — в `tool_result` имени нет, а вызовы бывают параллельными.
   * Есть только у claude (codex id не даёт) и не у всех записей.
   */
  toolUseId?: string
  /** Доп. детали (полный ввод инструмента / результат / размышление). */
  detail?: string
  /** Сырая строка stream-json (для раскрытия «как в консоли»). */
  raw: string
  /** Смещение (символов) в тексте ответа, где произошло действие — для
   *  чередования действий с абзацами. Нет поля — старое сообщение (fallback). */
  at?: number
  /** Момент действия (epoch мс) — для длительностей в кратком виде. */
  ts?: number
}

/** Состояние одной модели Whisper на диске (для управления местом). */
export interface WhisperModelInfo {
  model: WhisperModel
  /** Файл модели присутствует и валиден. */
  present: boolean
  /** Размер файла в байтах (0, если не установлена). */
  sizeBytes: number
}

/** Реальный голос TTS активного движка. */
export interface TtsVoiceInfo {
  /** Идентификатор голоса движка (piper: имя .onnx без расширения; say: имя голоса). */
  id: string
  /** Человекочитаемое название для меню. */
  label: string
}

/** Голос из каталога для скачивания. */
export interface CatalogVoice {
  id: string
  label: string
  /** Уже скачан локально. */
  installed: boolean
}

/** Каталог скачиваемых голосов TTS. */
export interface TtsVoiceCatalog {
  /** Скачивание доступно (активный движок — Piper с доступным бинарём). */
  downloadable: boolean
  voices: CatalogVoice[]
}

/** Дополнительная инструкция AI-помощнику формулировки. */
export interface ModifierPrompt {
  id: string
  title: string
  text: string
  enabled: boolean
  readonly?: boolean
}

/** Системные подсказки помощника, с которых начинается новый профиль. */
export const DEFAULT_AI_ASSIST_PROMPTS: ModifierPrompt[] = [
  { id: 'clear', title: 'Ясно и конкретно', text: 'Сделай формулировку ясной, конкретной и однозначной.', enabled: true, readonly: true },
  { id: 'concise', title: 'Кратко', text: 'Убери повторы и лишние слова, сохранив важные детали.', enabled: true },
  { id: 'structured', title: 'Структурированно', text: 'Если уместно, добавь структуру и явный ожидаемый результат.', enabled: true }
]

export type PersonalizationResponseStyle = 'brief' | 'normal' | 'detailed' | 'step-by-step'
export type PersonalizationTone = 'neutral' | 'friendly' | 'business' | 'plain'

/** Персональные предпочтения общения, применяемые только к пользовательским LLM-ходам. */
export interface UserPersonalization {
  contextMode?: 'economy' | 'normal' | 'advanced'
  fieldOfWork?: string
  learningGoal?: string
  expertise?: 'beginner' | 'intermediate' | 'expert'
  examples?: 'include' | 'avoid'
  addressForm?: 'informal' | 'formal'
  /** null — без обращения; пустая строка в форме нормализуется в null. */
  preferredName: string | null
  birthDay: number | null
  birthMonth: number | null
  birthYear: number | null
  /** BCP-47 код; null — определять по текущему сообщению. */
  responseLanguage: string | null
  responseStyle: PersonalizationResponseStyle
  tone: PersonalizationTone
  /** Аватар — эмодзи или 1–2 буквы (auth-roadmap п.12); null — стандартная иконка. */
  avatar?: string | null
}

export const DEFAULT_PERSONALIZATION: UserPersonalization = {
  preferredName: null,
  birthDay: null,
  birthMonth: null,
  birthYear: null,
  responseLanguage: null,
  responseStyle: 'normal',
  tone: 'neutral',
  avatar: null
}

/** Пользовательские настройки приложения. */
/**
 * Встроенные виды инструкций чата: у каждого — стандартный текст подсказки и парсер
 * ответного fenced-блока (сборка и вырезание — `chatInstructions.ts`).
 */
export const CHAT_INSTRUCTION_KINDS = ['console', 'explorer', 'git', 'questions', 'image', 'taskLaunch'] as const
export type ChatInstructionKind = (typeof CHAT_INSTRUCTION_KINDS)[number]

/**
 * Инструкция чата — текст, который сервер дописывает к каждому промпту. Встроенная
 * (`kind` задан) без `text` использует стандартный текст своего вида; `text` — правка
 * пользователя. Пользовательская (без `kind`) — просто текст, блоков в ответе у неё нет.
 */
export interface ChatInstruction {
  id: string
  title: string
  description: string
  enabled: boolean
  kind?: ChatInstructionKind
  text?: string
}

/** Стандартный набор: пять встроенных, все включены, текст — стандартный. */
export const DEFAULT_CHAT_INSTRUCTIONS: ChatInstruction[] = [
  { id: 'console', kind: 'console', enabled: true, title: 'Открывать терминал в чате', description: 'По просьбе «открой консоль» модель вставляет в ответ живой терминал машины.' },
  { id: 'explorer', kind: 'explorer', enabled: true, title: 'Открывать проводник в чате', description: 'По просьбе «открой проводник» модель вставляет файловый проводник машины.' },
  { id: 'git', kind: 'git', enabled: true, title: 'Открывать панель кода в чате', description: 'По просьбе «покажи изменения» модель вставляет панель кода рабочей копии: diff, правка, коммит.' },
  { id: 'questions', kind: 'questions', enabled: true, title: 'Уточняющие вопросы с вариантами', description: 'Модель может закончить ответ вопросами с кнопками-вариантами ответа.' },
  { id: 'image', kind: 'image', enabled: true, title: 'Показывать созданные изображения', description: 'Файл-картинку, созданный на машине, модель показывает прямо в сообщении.' },
  { id: 'taskLaunch', kind: 'taskLaunch', enabled: true, title: 'Спрашивать разрешение перед изменением проекта', description: 'Перед правкой файлов модель предлагает завести задачу в канбан или работать в чате.' }
]

/**
 * Приводит сохранённое значение к списку. Принимает и первый формат настройки —
 * `Record<kind, boolean>` (тогда это стандартный набор с флагами), и отсутствие
 * значения (стандартный набор). Пустой массив — осознанный выбор «ни одной».
 */
export function normalizeChatInstructions(raw: unknown): ChatInstruction[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is ChatInstruction =>
      !!item && typeof item === 'object' && typeof (item as ChatInstruction).id === 'string' && typeof (item as ChatInstruction).title === 'string'
    ).map((item) => ({ ...item, enabled: item.enabled !== false, description: item.description ?? '' }))
  }
  const flags = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  return DEFAULT_CHAT_INSTRUCTIONS.map((item) => ({ ...item, enabled: flags[item.id] !== false }))
}

/** Progress is independent from general settings and contains no audio or transcript. */
export const ONBOARDING_STEPS = ['microphone', 'tts', 'llm', 'machine', 'voice'] as const
export type OnboardingStep = typeof ONBOARDING_STEPS[number]
export const ONBOARDING_STATUSES = ['idle', 'checking', 'success', 'warning', 'error', 'skipped'] as const
export type OnboardingStatus = typeof ONBOARDING_STATUSES[number]
export interface OnboardingResult { status: OnboardingStatus; diagnostic: string }
export interface OnboardingState {
  configuration?: Partial<Record<OnboardingStep, string>>
  version: 1
  current: OnboardingStep
  results: Record<OnboardingStep, OnboardingResult>
}
export function initialOnboarding(): OnboardingState {
  return { version: 1, current: 'microphone', results: Object.fromEntries(
    ONBOARDING_STEPS.map(step => [step, { status: 'idle', diagnostic: '' }])
  ) as OnboardingState['results'] }
}
export function parseOnboarding(raw: unknown, recover = false): OnboardingState | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as OnboardingState
  if (value.version !== 1 || !ONBOARDING_STEPS.includes(value.current) || !value.results) return null
  const state = initialOnboarding()
  state.current = value.current
  if (value.configuration !== undefined) {
    if (!value.configuration || typeof value.configuration !== 'object' || Array.isArray(value.configuration)) return null
    state.configuration = {}
    for (const step of ONBOARDING_STEPS) {
      const entry = value.configuration[step]
      if (entry !== undefined && (typeof entry !== 'string' || entry.length > 1000)) return null
      if (entry !== undefined) state.configuration[step] = entry
    }
  }
  for (const step of ONBOARDING_STEPS) {
    const result = value.results[step]
    if (!result || !ONBOARDING_STATUSES.includes(result.status) || typeof result.diagnostic !== 'string' || result.diagnostic.length > 600) return null
    state.results[step] = recover && result.status === 'checking'
      ? { status: 'warning', diagnostic: 'Проверка прервана. Запустите её снова.' }
      : { status: result.status, diagnostic: result.diagnostic }
  }
  return state
}
export function onboardingTransition(state: OnboardingState, step: OnboardingStep, result: OnboardingResult): OnboardingState {
  const results = { ...state.results, [step]: result }
  if (step !== 'voice') results.voice = { status: 'idle', diagnostic: 'Повторите голосовой тест после изменения проверки.' }
  return { ...state, current: step, results }
}

export interface Settings {
  chatFilesBackend?: 'machine' | 'storage'
  onboarding?: OnboardingState | null
  /** `''` — the user has not chosen a model yet. */
  model: ClaudeModel | ''
  whisperModel: WhisperModel
  diarization: boolean
  /** id выбранного голоса TTS (реальный id движка; '' — голос по умолчанию). */
  voice: string
  /** deviceId выбранного микрофона или null (по умолчанию). */
  micDeviceId: string | null
  /** Автоматически озвучивать ответы Claude по мере генерации. */
  autoSpeak: boolean
  /** Режим консоли: показывать активность агента (команды, thinking, mode…). */
  showConsole: boolean
  /** Тема интерфейса. */
  theme: 'light' | 'dark' | 'green' | 'system'
  /** Пользователь прошёл (или пропустил) приветственный мастер. */
  onboarded: boolean
  /** Какие завершения долгих команд машины показывать пользователю. */
  machineCommandNotices: 'all' | 'failures' | 'off'
  /** Длительность тоста в секундах; 0 — до ручного закрытия. */
  machineCommandNoticeSeconds: number
  /** Показывать системное уведомление для разрешённых режимом событий. */
  machineCommandSystemNotifications: boolean
  /** Режим прав агента для Claude CLI. */
  permissionMode: PermissionMode
  /** Рабочий каталог для сессии агента (доступ к репозиторию); null — по умолчанию. */
  workdir: string | null
  /** Barge-in голосом: речь во время озвучки прерывает её и начинает запись. */
  bargeIn: boolean
  /** Hands-free: непрерывный диалог — авто-стоп по тишине и авто-старт после ответа. */
  handsFree: boolean
  /** id машины-агента, где выполнять shell-команды; null — на сервере. */
  execTarget: string | null
  /** Выбранный исполнитель LLM; null — default для роли и провайдера. */
  llmEngineId: string | null
  /** LLM-движок: Claude Code CLI или Codex CLI. */
  llmProvider: LlmProvider
  /** Скорость рассуждения по умолчанию для следующего хода. */
  reasoningEffort: ReasoningEffort
  /** Независимый режим глубокого мышления по умолчанию. */
  deepThinking: boolean
  /** Ordinary Make conversations: a direct request to change the code of a stand runs as search → edit → check, without a tool loop. Absent means on. */
  directCodeChange?: boolean
  /** The dispatcher shows a plan that changes nothing only when similar work used to cost more than this, USD. */
  planApprovalUsd?: number
  /** Модель Codex (`codex exec -m`); '' — модель по умолчанию из конфига codex. */
  codexModel: string
  /** id машины-агента по умолчанию для новых разговоров; null — сервер. */
  defaultAgentId: string | null
  /** Отдельный движок AI-помощника формулировки. */
  aiAssistProvider: LlmProvider
  /** Модель AI-помощника; пусто — быстрая модель по умолчанию движка. */
  aiAssistModel: string
  /** Дефолтные модификаторы для полей ввода. */
  aiAssistPrompts: ModifierPrompt[]
  /** TTL временных файлов managed `.generated` в днях (1–3650). */
  generatedFilesTtlDays: number
  /** Централизованные предпочтения общения с моделью. */
  personalization: UserPersonalization
  /** Инструкции чата (терминал, вопросы, картинки, свои тексты): что получает модель с каждым ходом. */
  chatInstructions: ChatInstruction[]
  /** Письма о входе с нового сочетания IP и User-Agent. */
  loginNewDeviceEmails: boolean
  /**
   * Пресеты контекста: именованные наборы выключенных источников. Настроил один
   * раз («минимальный контекст», «без базы знаний») — применяешь к любому чату,
   * вместо того чтобы щёлкать тумблеры по памяти.
   */
  contextPresets: ContextPreset[]
  /**
   * Источники базового мода Required. Их наследуют все остальные встроенные
   * и пользовательские моды; выключить их можно только в самом Required.
   */
  requiredContextItems?: string[]
  /**
   * Мод, который применяется к **новым обычным** разговорам: id пользовательского
   * мода либо mode:chat/mode:required. null и mode:workspace означают встроенный Workspace.
   * Make-разговоры всегда создаются во встроенном mode:make.
   */
  defaultContextPresetId: string | null
}

/** Поддерживаемые LLM-движки (CLI). */
export type LlmProvider = 'claude' | 'codex'

/** Provider-neutral reasoning speed selected in the chat composer. */
export type ReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export const REASONING_EFFORTS: readonly ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']
export const REASONING_EFFORT_OPTIONS: ReadonlyArray<{ id: ReasoningEffort; label: string }> = [
  { id: 'low', label: 'Маленькая' },
  { id: 'medium', label: 'Средняя' },
  { id: 'high', label: 'Высокая' },
  { id: 'xhigh', label: 'Экстра высокая' },
  { id: 'max', label: 'Максимальная' }
]

/** Авторизованный серверный снимок эффективного контекста следующего хода. */
export interface ContextSnapshotItem {
  id: string
  type: string
  source: string
  scope: string
  priority: string
  title: string
  description: string
  explanation: string
  configured: boolean
  available: boolean
  includedInNextTurn: boolean
  /** Доступен ли источник в редакторе конфигураций, даже если унаследован и заблокирован в разговоре. */
  configurable?: boolean
  /** Можно ли выключить пункт в текущем разговоре (безопасность, информация и Required-наследование — нельзя). */
  toggleable: boolean
  /**
   * На что влияет тумблер: `prompt-block` — исчезает блок промпта, `tool` —
   * инструмент попадает в `--disallowedTools`, `skill` — навык не уходит
   * исполнителю. Поле обязательно у выключаемого пункта: без него однажды
   * появился тумблер, который писал в `disabledContext`, где его никто не
   * читает, и делал вид, что что-то меняет. Инвариантный тест сверяет
   * объявленный эффект с фактическим.
   */
  effect?: 'prompt-block' | 'tool' | 'skill' | null
  /** Включён ли пункт пользователем. Выключенный не попадает ассистенту в следующих ходах. */
  enabled: boolean
  /**
   * Почему пункт нельзя выключить: `safety` — правила платформы и приложения,
   * `info` — чистая информация без вклада в промпт, `kind` — инструмент даёт
   * сам вид чата (превью, консоль, Make, панель ассистента), `required` — источник
   * унаследован из базового мода Required. У выключаемого — null.
   * UI объясняет замок словами, а не догадкой по id.
   */
  lockReason?: 'safety' | 'info' | 'kind' | 'required' | null
  /** Размер вклада пункта в промпт: символы и грубая оценка токенов (chars/4). */
  size?: { chars: number; approxTokens: number } | null
  /**
   * Наследование значения: откуда взято и что стояло бы без переопределения.
   * Строка `source` отвечает «откуда», а это — «что переопределено и чем».
   */
  inheritance?: { effective: string; overriddenFrom?: string; inheritedFrom?: string } | null
  details?: Record<string, string | number | boolean | string[] | null>
}

export interface ContextSnapshotGroup {
  id: string
  order: number
  title: string
  description: string
  items: ContextSnapshotItem[]
  /**
   * Вклад группы в постоянную часть промпта. Ответ на «какая часть настроек
   * съедает место»: у пункта размер уже есть, но складывать их глазами — работа.
   */
  size?: { chars: number; approxTokens: number } | null
}

export interface ConversationContextSnapshot {
  schemaVersion: 1
  conversationId: string
  generatedAt: string
  freshnessWarning: string
  summary: {
    provider: LlmProvider
    model: string
    permissionMode: { value: PermissionMode; displayName: string; explanation: string }
    kbMode: { value: KbContextMode; displayName: string; explanation: string }
  }
  groups: ContextSnapshotGroup[]
  /**
   * Роль смотрящего: админ видит закрытые тексты инструкций и правит любые
   * настройки, остальные — всё, что не про безопасность и других людей.
   * Решает сервер: UI не выводит права из роли самостоятельно.
   */
  viewerRole: UserRole
  /**
   * Владелец разговора. Совпадает со смотрящим в обычном случае; отличается,
   * когда админ открыл чужой чат — тогда это нужно показать прямо, иначе легко
   * решить, что правишь свой контекст.
   */
  owner: string
  /** Смотрящий — не владелец (админский просмотр чужого разговора). */
  foreign: boolean
  /** Что ушло в прошлый ход; null — ходов ещё не было. */
  lastTurn: ContextLastTurn | null
  /** Журнал изменений контекста этого разговора, новые сверху. */
  changes: ContextChangeEvent[]
  /**
   * Инструменты, которые уйдут в `--disallowedTools`: человек выключил их
   * тумблером, и модель не сможет их вызвать. Прямой ответ на «что она НЕ
   * сможет» — по списку доступных возможностей этого не увидеть.
   */
  disallowedTools: string[]
  /**
   * MCP-серверы профиля CLI, как их печатает сам движок. Каталог возможностей в
   * группах — это то, что подключает приложение; здесь — что видит CLI. Пусто —
   * список получить не удалось (движок не установлен или не ответил).
   */
  cliMcpServers: Array<{ name: string; detail: string; status: string }>
  /** Несогласованности конфигурации (порядок: problem раньше notice). */
  warnings: ContextWarning[]
  /**
   * Полный текст блоков, которые сервер добавит к следующему ходу, в порядке
   * сборки. Строится тем же билдером, что и сам ход (`contextBlocks.ts`),
   * иначе предпросмотр расходится с отправленным.
   */
  promptPreview: {
    /** Блоки, попадающие в промпт при текущих настройках. */
    blocks: ContextPromptBlock[]
    /** Effective order revision, including legacy append order and unsaved drafts. */
    orderRevision?: string
    /** Склеенный текст блоков — то, что уйдёт поверх истории разговора. */
    text: string
    chars: number
    approxTokens: number
    /** Чего в предпросмотре принципиально нет (динамика хода, закрытые тексты CLI). */
    omitted: string[]
    /**
     * Оценка стоимости постоянной части в USD за один ход (только входные
     * токены). `null` — прайса для модели нет: досчитывать выдуманной ценой
     * нельзя, «—» честнее.
     */
    costUsd: number | null
    /**
     * Сколько уйдёт в следующий ход целиком: постоянная часть плюс история
     * разговора. Ответ на вопрос, которого предпросмотр сам по себе не даёт —
     * у длинного чата история весит больше всех настроек вместе взятых, и
     * «выключить пару источников» там ничего не меняет. При живой сессии
     * движка (`resumed`) история заново не передаётся, и итог равен постоянной
     * части плюс новое сообщение.
     */
    turnTotal: {
      windowTokens?: number
      stageChecks?: Array<{ title: string; attempt: number; model: string; approxTokens: number; blocks: Array<{ title: string; before?: string; after?: string; from?: number; to?: number }> | null }>
      blockCheck?: Array<{ title: string; before?: string; after?: string; from?: number; to?: number }> | null
      lastInput?: { model: string; prompt: number; catalog?: number; partial?: boolean; resumed: boolean; call?: number; turn?: number }
      toolCatalog?: Partial<ToolCatalogBytes> & { approxTokens: number; count: number; complete: boolean; at: string }
      sessionTokens?: number
      chars: number
      approxTokens: number
      historyChars: number
      historyApproxTokens: number
      /** Ход продолжит сессию движка: историю движок помнит сам. */
      resumed: boolean
    }
    /**
     * Во что обошёлся бы тот же объём на других моделях того же движка. Пусто —
     * прайса нет ни для одной. Считается по той же таблице, что и `costUsd`:
     * своей цены UI не знает и знать не должен.
     */
    costByModel: Array<{ model: string; costUsd: number }>
  }
  /** Размеры промпта последних ходов, новые сверху: виден рост контекста. */
  turnSizes: ContextTurnSize[]
}

/**
 * Предпросмотр автоконтекста базы знаний по черновику сообщения. Отвечает на
 * вопрос, который снимок сам ответить не может: снимок описывает сохранённое
 * состояние, а подбор документов зависит от текста, который ещё не отправлен.
 */
export interface ContextKbPreview {
  /** Режим БЗ разговора на момент запроса; `off` — подбора не будет. */
  mode: KbContextMode
  /** Текст, который сервер допишет к промпту; пусто — инъекции не будет. */
  text: string
  chars: number
  approxTokens: number
  /** Уверенность подбора (её же считает ход модели); null — подбора не было. */
  confidence: 'high' | 'medium' | 'low' | null
  /** Разделы, попавшие в контекст: id документа, заголовок и размер блока. */
  sections: Array<{ documentId: string; title: string; anchor?: string; chars: number }>
  /** Почему инъекции нет: `off`, `empty-query`, причина от подборщика. */
  emptyReason: string | null
}

/**
 * Цепочка AGENTS.md рабочей директории, прочитанная с машины по явному запросу.
 * Снимок её не раскрывает: файл живёт на чужом хосте, и читать его без просьбы
 * человека сервер не должен. От общей к конкретной — тот же порядок, в каком её
 * применяет CLI.
 */
export interface AgentsChainFile {
  /** Абсолютный путь на машине. */
  path: string
  /** Содержимое файла; null — файл есть в цепочке, но прочитать не удалось. */
  text: string | null
  chars: number
  /** Почему не прочитан (нет файла, отказ политики, таймаут). */
  error?: string
}

export interface AgentsChainResult {
  /** Машина, на которой читали; null — доступной машины нет. */
  machineName: string | null
  workdir: string | null
  files: AgentsChainFile[]
  /** Общая причина, когда читать было негде (нет машины/директории). */
  unavailable?: string
}

/**
 * Факт последнего хода: что реально ушло модели. Снимок — прогноз на следующее
 * сообщение, а этот блок отвечает на другой вопрос: «а что было отправлено?».
 * Данные берутся из `meta.request` сохранённого ответа, ничего не досчитывается.
 */
export interface ContextLastTurn {
  contextDelivery?: TurnRequestInfo['contextDelivery']
  /** Когда получен ответ (метка сообщения). */
  at: string
  provider: LlmProvider
  model: string
  /** Полный текст промпта того хода — то, что действительно ушло. */
  prompt: string
  chars: number
  approxTokens: number
  /** Ход продолжал сессию движка (история не пересобиралась). */
  resumed: boolean
  permissionMode?: string
  attachments: number
  /** Разделы БЗ, добавленные тем ходом (пусто — автоконтекста не было). */
  kbSections: string[]
  /** Имена приложенных файлов — «2 вложения» не отвечает на вопрос «какие». */
  attachmentNames: string[]
}

/** Размер промпта одного состоявшегося хода — для истории роста контекста. */
export interface ContextTurnSize {
  toolCatalog?: ToolCatalogBytes & { complete: boolean }
  sourceVersions?: SourceVersions
  at: string
  model: string
  chars: number
  approxTokens: number
  /** Ход продолжал сессию движка: история в этом промпте не пересобиралась. */
  resumed: boolean
  /** Оценка стоимости входных токенов этого хода; null — прайса для модели нет. */
  costUsd: number | null
}

/**
 * Несогласованность конфигурации, которую заметил сервер. Не ошибка запроса:
 * настройки формально верны, но вместе дают не то, чего человек ждёт («чат
 * привязан к проекту, а проектный контекст выключен»).
 */
export interface ContextWarning {
  /** Пункт снимка, к которому относится (для перехода); null — общее. */
  itemId: string | null
  /** `notice` — стоит знать, `problem` — почти наверняка не то, что нужно. */
  level: 'notice' | 'problem'
  text: string
}

/**
 * Чем контекст двух разговоров отличается. Отвечает на вопрос «почему там
 * работает, а здесь нет» до того, как человек что-то перезапишет копированием.
 */
export interface ContextDiff {
  /** Разговор-образец: id и название. */
  otherId: string
  otherTitle: string
  /** Выключено там, включено здесь (id пунктов с заголовками). */
  onlyThere: Array<{ itemId: string; title: string }>
  /** Выключено здесь, включено там. */
  onlyHere: Array<{ itemId: string; title: string }>
  /** Настройки, которые различаются: движок, модель, режимы. */
  settings: Array<{ label: string; here: string; there: string }>
}

/**
 * Пользовательская конфигурация ассистента. Старое имя ContextPreset оставлено
 * в контракте для совместимости с уже сохранёнными настройками.
 */
export interface ContextPreset {
  autoTag?: string
  version?: number
  parentId?: string
  mixins?: string[]
  ownDisabled?: string[]
  model?: string
  revisions?: ModeRevision[]
  id: string
  name: string
  /** Коротко объясняет назначение конфигурации в селекторе и каталоге. */
  description?: string
  /** Базовый режим определяет, подключать ли расширенный контекст и инструменты. */
  assistantMode?: ConversationAssistantMode
  /** id выключенных пунктов; остальные считаются включёнными. */
  disabled: string[]
}

/** Запись журнала контекста: кто, когда и какой источник включил или выключил. */
export interface ContextChangeEvent {
  at: number
  /** Логин того, кто изменил (админ может править чужой разговор). */
  actor: string
  itemId: string
  enabled: boolean
  /**
   * Новое значение настройки разговора (режим доступа, база знаний, движок).
   * Есть только у событий-настроек; у тумблера состояние выражает `enabled`.
   */
  value?: string
}

/** Блок системного промпта: чем он добавлен и какой у него текст. */
export interface ContextPromptBlock {
  itemBytes?: number[]
  /** Stable content revision of this exact ordered set of sources. */
  revision?: string
  /**
   * id пунктов инспектора, за которыми стоит этот блок (`personalization`,
   * `instruction-…`). Их может быть несколько: стандартные «терминал» и
   * «проводник» склеиваются в одну подсказку модели.
   */
  itemIds: string[]
  title: string
  text: string
  chars: number
  approxTokens: number
}

/** Модель Codex для меню (id → в `codex exec -m`). */
export interface CodexModelInfo {
  id: string
  label: string
}

/**
 * Codex CLI presets followed by supported hidden legacy models and the models of our own machines.
 * Stale saved selections (including the old empty default) are resolved to the
 * first allowed catalog model by clampModel before a chat turn is dispatched.
 */
export const CODEX_MODELS: CodexModelInfo[] = [
  { id: 'gpt-6.2-sol', label: 'gpt-6.2-sol (default) — Fast, go-to model for coding and everyday work.' },
  { id: 'gpt-6.3-astra', label: 'gpt-6.3-astra — Our most capable and intuitive model.' },
  { id: 'gpt-6.2-astra', label: 'gpt-6.2-astra — Previous generation model for complex coding and professional work.' },
  { id: 'gpt-6.1-terra', label: 'gpt-6.1-terra — Efficient model that excels at visual understanding and computer use.' },
  { id: 'gpt-6.1-sol', label: 'gpt-6.1-sol — Previous generation model for coding and everyday work.' },
  { id: 'gpt-6-astra', label: 'gpt-6-astra — Previous generation model for complex coding and professional work.' },
  { id: 'gpt-6-sol', label: 'gpt-6-sol — Legacy model for coding and everyday work.' },
  { id: 'gpt-6-luna', label: 'gpt-6-luna — Fast and affordable model for easier tasks.' },
  { id: 'gpt-5.6-luna', label: 'gpt-5.6-luna — Legacy fast model for simpler tasks.' },
]

/** Модель Codex по умолчанию — первый пункт меню. */
export const DEFAULT_CODEX_MODEL = CODEX_MODELS[0].id

export const DEFAULT_SETTINGS: Settings = {
  // Chat files go to the storage service when it is configured; a machine is an explicit choice.
  chatFilesBackend: 'storage',
  directCodeChange: true,
  planApprovalUsd: 0.3,
  // Empty until the user picks a model; a turn without a choice is refused.
  model: '',
  whisperModel: 'large-v3-turbo',
  diarization: true,
  voice: 'ru_RU-ruslan-medium',
  micDeviceId: null,
  autoSpeak: false,
  showConsole: false,
  theme: 'light',
  onboarded: false,
  machineCommandNotices: 'failures',
  machineCommandNoticeSeconds: 8,
  machineCommandSystemNotifications: true,
  permissionMode: 'bypassPermissions',
  workdir: null,
  bargeIn: false,
  handsFree: false,
  execTarget: null,
  llmEngineId: null,
  llmProvider: 'claude',
  reasoningEffort: 'medium',
  deepThinking: false,
  codexModel: DEFAULT_CODEX_MODEL,
  defaultAgentId: null,
  aiAssistProvider: 'claude',
  aiAssistModel: 'haiku',
  aiAssistPrompts: DEFAULT_AI_ASSIST_PROMPTS,
  generatedFilesTtlDays: 30,
  personalization: DEFAULT_PERSONALIZATION,
  chatInstructions: DEFAULT_CHAT_INSTRUCTIONS.map((item) => ({ ...item })),
  loginNewDeviceEmails: true,
  contextPresets: [],
  requiredContextItems: [],
  defaultContextPresetId: null
}

/**
 * Приводит присланный патч настроек к контракту: неизвестные ключи выбрасывает,
 * значения не того типа и не из набора — тоже. Настройки сохраняются одной
 * JSON-записью и мержатся с прежними, поэтому один мусорный ключ («theme»:
 * «нечто») иначе оседал бы в записи навсегда и ломал экран при каждом чтении.
 * Общая для клиента и сервера: границу проверяет тот, кто пишет.
 */

export interface ModeRevision {
  autoTag?: string
  version: number
  name: string
  description?: string
  assistantMode?: ConversationAssistantMode
  disabled: string[]
  parentId?: string
  mixins?: string[]
  ownDisabled?: string[]
  model?: string
}

// Disabled sources are restrictions. Combining modes can only narrow access.
export function resolveModeGraph(modes: ContextPreset[], required: string[] = []) {
  const tags = new Set<string>()
  for (const {autoTag} of modes) {
    if (autoTag === undefined) continue
    if (typeof autoTag !== 'string' || !/^#[\p{L}\p{N}_-]{1,32}$/u.test(autoTag))
      throw Error('После # укажите от 1 до 32 букв, цифр, дефисов или подчёркиваний')
    const key = autoTag.toLowerCase()
    if (tags.has(key)) throw Error('Метка ' + autoTag + ' уже используется другим модом')
    tags.add(key)
  }
  const byId = new Map(modes.map(m => [m.id, m]))
  if (byId.size !== modes.length || modes.filter(m => !/^builtin:(workspace|chat|make|console|make-ui-test|operator)$/.test(m.id)).length > 20) throw new Error('Проверьте уникальность ID и лимит в 20 модов')
  const active = new Set<string>()
  const models = new Map<string,string>()
  const resolved = new Map<string, Map<string, string>>()
  function visit(id: string): Map<string, string> {
    const cached = resolved.get(id)
    if (cached) return cached
    const m = byId.get(id)
    if (!m) throw new Error('Отсутствует связанный мод ' + id)
    if (active.has(id)) throw new Error('Циклическая зависимость у мода «' + m.name + '»')
    active.add(id)
    const sources = new Map<string, string>()
    const candidates = new Set<string>()
    for (const ref of [m.parentId, ...(m.mixins ?? [])]) {
      if (!ref) continue
      for (const [key, owner] of visit(ref)) sources.set(key, owner)
      const candidate = models.get(ref)
      if (candidate) candidates.add(candidate)
    }
    if (m.model==='inherit') {
      if (candidates.size!==1) throw Error(candidates.size
        ? 'У связанных модов разные модели. Выберите модель для «'+m.name+'».'
        : 'Для «'+m.name+'» нет модели для наследования.')
      models.set(id,[...candidates][0]!)
    } else if (m.model) models.set(id,m.model)
    for (const key of m.ownDisabled ?? m.disabled) if (!sources.has(key)) sources.set(key, id)
    for (const key of required) sources.delete(key)
    active.delete(id)
    resolved.set(id, sources)
    return sources
  }
  for (const m of modes) visit(m.id)
  return Object.assign(resolved,{models})
}

function modeMetadata(item: ContextPreset): Partial<ContextPreset> {
  const clean = (x: unknown) => typeof x === 'string' ? x.trim().slice(0,160) : ''
  const ids = (x: unknown) => Array.isArray(x) ? [...new Set(x.map(clean).filter(Boolean))] : []
  const fields = (v: Partial<ModeRevision>) => ({
    version: Number.isSafeInteger(v.version) && Number(v.version)>0 ? Number(v.version) : 1,
    parentId: clean(v.parentId), mixins: ids(v.mixins).slice(0,20),
    ...(v.autoTag !== undefined ? {autoTag:v.autoTag} : {}),
    model: clean(v.model), ownDisabled: Array.isArray(v.ownDisabled) ? v.ownDisabled.filter(key => typeof key === 'string') : Array.isArray(v.disabled) ? v.disabled.filter(key => typeof key === 'string') : []
  })
  if (!item.version) return {}
  return { ...fields(item), revisions: Array.isArray(item.revisions) ? item.revisions.slice(-10)
    .filter(v => v && typeof v === 'object').map(v => ({
      ...fields(v), name: clean(v.name).slice(0,60), description: String(v.description ?? '').slice(0,240),
      assistantMode: item.id === 'builtin:operator' ? 'operator' : v.assistantMode === 'chat' || v.assistantMode === 'make' || v.assistantMode === 'console' ? v.assistantMode : 'workspace',
      disabled: Array.isArray(v.disabled) ? v.disabled.filter(key => typeof key === "string") : []
    })) : [] }
}

export function sanitizeSettingsPatch(raw: unknown): Partial<Settings> {
  if (typeof raw !== 'object' || raw === null) return {}
  const input = raw as Record<string, unknown>
  const patch: Record<string, unknown> = {}
  const bool = (key: keyof Settings): void => { if (typeof input[key] === 'boolean') patch[key] = input[key] }
  const oneOf = <T extends string>(key: keyof Settings, values: readonly T[]): void => {
    if (typeof input[key] === 'string' && (values as readonly string[]).includes(input[key] as string)) patch[key] = input[key]
  }
  const text = (key: keyof Settings): void => { if (typeof input[key] === 'string') patch[key] = input[key] }
  const nullableText = (key: keyof Settings): void => {
    if (input[key] === null || typeof input[key] === 'string') patch[key] = input[key]
  }

  if (input.onboarding === null) patch.onboarding = null
  else if (input.onboarding !== undefined) {
    const onboarding = parseOnboarding(input.onboarding)
    if (onboarding) patch.onboarding = onboarding
  }
  if (typeof input.model === 'string') patch.model = normalizeClaudeModel(input.model)
  oneOf('chatFilesBackend', ['machine', 'storage'] as const)
  oneOf('whisperModel', WHISPER_MODELS)
  oneOf('theme', ['light', 'dark', 'green', 'system'] as const)
  oneOf('machineCommandNotices', ['all', 'failures', 'off'] as const)
  oneOf('permissionMode', PERMISSION_MODES.map((mode) => mode.id))
  oneOf('llmProvider', ['claude', 'codex'] as const)
  oneOf('reasoningEffort', REASONING_EFFORTS)
  bool('deepThinking')
  bool('directCodeChange')
  if (typeof input.planApprovalUsd === 'number' && Number.isFinite(input.planApprovalUsd)) patch.planApprovalUsd = Math.min(100, Math.max(0, input.planApprovalUsd))
  oneOf('aiAssistProvider', ['claude', 'codex'] as const)
  for (const key of ['diarization', 'autoSpeak', 'showConsole', 'onboarded', 'bargeIn', 'handsFree', 'loginNewDeviceEmails', 'machineCommandSystemNotifications'] as const) bool(key)
  for (const key of ['voice', 'codexModel', 'aiAssistModel'] as const) text(key)
  for (const key of ['micDeviceId', 'workdir', 'execTarget', 'llmEngineId', 'defaultAgentId', 'defaultContextPresetId'] as const) nullableText(key)
  if (Number.isInteger(input.generatedFilesTtlDays)) patch.generatedFilesTtlDays = input.generatedFilesTtlDays
  if (typeof input.machineCommandNoticeSeconds === 'number' && Number.isFinite(input.machineCommandNoticeSeconds)) {
    patch.machineCommandNoticeSeconds = Math.min(120, Math.max(0, input.machineCommandNoticeSeconds))
  }
  if (Array.isArray(input.aiAssistPrompts)) {
    patch.aiAssistPrompts = (input.aiAssistPrompts as unknown[])
      .filter((item): item is ModifierPrompt => typeof item === 'object' && item !== null && typeof (item as ModifierPrompt).id === 'string')
      .map((item) => ({ ...item, title: String(item.title ?? ''), text: String(item.text ?? ''), enabled: item.enabled !== false }))
  }
  if (input.chatInstructions !== undefined) patch.chatInstructions = normalizeChatInstructions(input.chatInstructions)
  // Пресеты контекста: имя и список id. Приводим к контракту здесь, иначе мусор
  // осядет в записи настроек навсегда (она мержится, а не заменяется).
  if (Array.isArray(input.requiredContextItems)) {
    patch.requiredContextItems = [...new Set(input.requiredContextItems.filter((entry): entry is string => typeof entry === 'string'))].slice(0, 200)
  }
  if (Array.isArray(input.contextPresets)) {
    const presets: ContextPreset[] = (input.contextPresets as unknown[])
      .filter((item): item is ContextPreset => typeof item === 'object' && item !== null && typeof (item as ContextPreset).id === 'string')
      .map((item) => ({
        ...modeMetadata(item),
        id: item.id,
        name: String(item.name ?? '').trim().slice(0, 60) || 'Без названия',
        description: String(item.description ?? '').trim().slice(0, 240),
        assistantMode: item.id === 'builtin:operator' ? 'operator' as const : item.assistantMode === 'chat' || item.assistantMode === 'make' || item.assistantMode === 'console'
          ? item.assistantMode
          : 'workspace' as const,
        disabled: Array.isArray(item.disabled) ? item.disabled.filter((entry): entry is string => typeof entry === 'string') : []
      }))
      .slice(0, 26)
    try {
      const graph = resolveModeGraph(presets)
      patch.contextPresets = presets.map(m => m.version
        ? { ...m, disabled: Array.from(graph.get(m.id)!.keys()) }
        : m)
    } catch {
      // Ignore malformed catalogs in legacy settings patches without replacing saved modes.
    }
  }
  if (typeof input.personalization === 'object' && input.personalization !== null) patch.personalization = input.personalization
  return patch as Partial<Settings>
}

/** Один сегмент распознанной речи (speakerId=1 до диаризации). */
export interface SttSegment {
  speakerId: number
  text: string
  /** Таймкоды в секундах от начала записи (если движок их даёт). */
  start?: number
  end?: number
}

/** Результат распознавания буфера аудио. */
export interface SttResult {
  segments: SttSegment[]
  /** Полный текст (сегменты, склеенные пробелом). */
  text: string
  /** true — финальный результат; false — частичная гипотеза. */
  isFinal: boolean
}

/** Открытый файл и выделение в редакторе Make — уходит модели вместе с сообщением как контекст «правь здесь». */
export interface EditorContextPayload {
  path: string
  startLine?: number
  endLine?: number
  /** Фрагмент выделения (обрезан до 2000 символов). */
  snippet?: string
}

/**
 * Ответ команды раннера зависит от её вида: навигация и вкладки отдают
 * метаданные сессии, `selector` — результат чтения и поиска, `inspect` —
 * журналы страницы. Разбор нужен и панели, и мосту: до круга 11 сигнатура
 * обещала метаданные всегда, и вызывающие читали `incarnation` там, где его нет.
 */
export function isBrowserSessionMetadata(value: unknown): value is BrowserSessionMetadata {
  return typeof value === 'object' && value !== null && typeof (value as { incarnation?: unknown }).incarnation === 'string'
}
