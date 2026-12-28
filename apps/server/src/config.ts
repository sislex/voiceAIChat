import { parseApplications, validateCoreId, type DeploymentManifest, type ApplicationId } from '@voicechat/shared'
import { parseChatModelPolicy, type ChatModelPolicy } from './chatModelPolicy.js'
// Конфигурация сервера из окружения.

import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { coreOAuthConfig, type CoreOAuthConfig } from "./auth/oauth.js"
import { fileStorageConfig, type FileStorageConfig } from './fileStorage/config.js'

export interface ServerConfig {
  labSandboxRetentionMs?: number
  labCooldownMs?: number
  labLimits?: import('./lab/admission.js').LabLimits
  oauth?: CoreOAuthConfig
  fileStorage?: FileStorageConfig
  chatModels?: ChatModelPolicy
  chatTextOnly?: boolean
  /** Assistant mode of new ordinary conversations; a chat-only deployment uses `chat` (VC_DEFAULT_ASSISTANT_MODE). */
  defaultAssistantMode?: 'chat' | 'workspace'
  /** Use upstream model API billing and disable workspace tools on the stand. */
  chatModelApi?: boolean
  webService?: { url: string; secret: string; perTurn: number; perDay: number }
  modelApiWeb?: boolean
  chatRequireBilling?: boolean
  deployment?: DeploymentManifest
  /** Explicit opt-in for delegated external applications; disabled until S3 acceptance. */
  delegatedChatEnabled: boolean
  port: number
  host: string
  /** Origins Electron/web dev-клиентов, которым разрешены credentialed CORS-запросы. */
  corsOrigins: string[]
  /** VC_SPEECH_CORS_ORIGINS: browser origins allowed to call only the speech proxy with a models token (no cookies). */
  speechCorsOrigins: string[]
  /** Каталог данных (БД, модели). */
  dataDir: string
  /** Регистрация с подтверждением email: SMTP (smtp://user:pass@host:587 | smtps://…:465), отправитель и публичный URL для ссылок. */
  smtpUrl: string | null
  mailFrom: string | null
  publicUrl: string | null
  /** Каталог голосов Piper. */
  piperVoicesDir: string
  /** Путь к исполняемому piper (или python для `python -m piper`). */
  piperBin: string
  /** Префикс аргументов piper (['-m','piper'] при запуске через python). */
  piperArgsPrefix: string[]
  /** Путь к .dmg компаньон-приложения для скачивания (undefined — не собрано). */
  agentAppPath?: string
  /** Сколько мс операции машины (exec/fs) ждут возврата офлайн-агента перед отказом; 0 — сразу отказ. */
  agentOfflineGraceMs: number
  /** Команда машины длиннее этого (мс) считается долгой: владелец получает уведомление, для чата сохраняется лог. */
  longCommandMs: number
  /** Watchdog: машина без агента дольше этого (мс) — тревога владельцу; 0 — выключено. */
  agentOfflineAlertMs: number
  /** Путь к .dmg десктоп-приложения для скачивания (undefined — не собрано). */
  desktopAppPath?: string
  androidManifestPath?: string
  /** Отдельный macOS ARM64 DMG приложения безопасного подключения машины. */
  loginApplicationPath?: string
  /** Owner-built panel directories explicitly selected by deployment configuration. */
  applicationFrontends?: Record<string, string>
  /** Allow configured sources to replace pinned frontend archives. */
  applicationFrontendsOverride?: boolean
  /** Published Core UI directory served by the API process when VC_WEB_DIR is set. */
  webDir?: string
  /** Persistent immutable browser releases and atomic activation record. */
  browserUiDir?: string
  /** Каталог standalone Web Recorder, раздаваемый под /web-recorder/. */
  webRecorderDir?: string
  /** Backend входящего Claude gateway: прозрачный upstream или локальный Codex CLI. */
  claudeGatewayBackend: 'upstream' | 'codex'
  /** Anthropic-compatible upstream для входящих запросов Claude Code. */
  claudeGatewayUpstreamUrl?: string
  /** API-ключ upstream; входящий gateway остаётся без авторизации. */
  claudeGatewayUpstreamKey?: string
  /** Способ передачи ключа upstream. */
  claudeGatewayAuthMode: 'x-api-key' | 'bearer' | 'both'
  /** Отображение имён моделей Claude Code в имена upstream. */
  claudeGatewayModelMap: Record<string, string>
  /** Корень read-only базы знаний Markdown. */
  kbRefreshMs?: number
  kbModules?: string
  /** Register the owner knowledge base modules of docs/kb/modules.md at startup (production only). */
  kbOwnerModules?: boolean
  rolesMode?: boolean
  rolesExecute?: boolean
  rolesWrite?: boolean
  rolesParallel?: number
  /** `provider:model` for read-only plan stages; used only when it is cheaper than the chosen model. */
  rolesReadModel?: string
  rolesRequireApproval?: boolean
  kbRoot: string
  /** CLI для выборочного semantic reranking; disabled оставляет чистый BM25. */
  kbRerankProvider: 'disabled' | 'claude' | 'codex'
  /** Age after which the stored file of an unsent draft attachment is removed; 0 turns the sweep off. */
  draftUploadMaxAgeMs?: number
  /** Студия картинок: встроенный модуль для dev/desktop или отдельный процесс. */
  imageStudioMode: 'embedded' | 'remote' | 'off'
  imageStudioUrl?: string
  /** Публичная база MCP-эндпоинтов для контейнера-исполнителя; без env остаётся loopback сервера. */
  mcpPublicBase?: string
  /**
   * Make: `embedded` — роуты и MCP Make в этом процессе (dev, desktop, тесты); `remote` — отдельный
   * сервис `apps/make` по адресу `makeUrl`, ядро ходит к нему за контекстом промпта и списком файлов,
   * а он к ядру — за данными чата/канбана и авторизацией (`/internal/*`). См. docs/plans/make-standalone.md.
   */
  makeMode: 'embedded' | 'remote' | 'off'
  makeUrl?: string
  /** База `/mcp/make` глазами исполнителя LLM в режиме `remote`; без неё — `makeUrl`. */
  makeMcpPublicBase?: string
  /**
   * Канбан: `remote` — отдельный процесс канбана по адресу `kanbanUrl` на той же базе (только Postgres),
   * ядро переправляет ему пути канбана, отдаёт состояние машин/KB/виджета по `/internal/*` и принимает
   * ленты событий (docs/plans/kanban-service.md). `off` — канбан не подключён: доски, CI/QA и релизов
   * нет. Встроенного режима больше нет, код канбана живёт только в `sislexa-kanban`.
   */
  kanbanMode: 'remote' | 'off'
  standProxyPorts?: string
  standProxyPublicHost?: string
  standProxyPublicScheme?: 'http' | 'https'
  kanbanUrl?: string
  /** База `/mcp/kanban` и `/mcp/ci-commands` глазами исполнителя LLM в режиме `remote`; без неё — `kanbanUrl`. */
  kanbanMcpPublicBase?: string
  /**
   * Машины: `embedded` — реестр и WebSocket агентов в этом процессе; `remote` — отдельный процесс машин по
   * адресу `machinesUrl` на той же базе (Postgres): ядро переправляет туда REST машин и WebSocket `/agent`,
   * а состояние машин читает из зеркала по шине событий. См. docs/plans/machines-service.md.
   */
  machinesMode: 'embedded' | 'remote'
  machinesUrl?: string
  /** Админка: `remote` — `/api/admin/*` обслуживает отдельный процесс по адресу `adminUrl` (те же порты к ядру и машинам). */
  adminMode: 'embedded' | 'remote'
  adminUrl?: string
  /**
   * Web Reader: `remote` — прокси превью `/api/preview*` и MCP «browser» `/mcp/preview` обслуживает отдельный
   * процесс по адресу `readerUrl` (docs/plans/web-reader-service.md); ядро переправляет туда пути превью.
   */
  readerMode: 'embedded' | 'remote' | 'off'
  readerUrl?: string
  /** База `/mcp/preview` глазами исполнителя LLM в режиме `remote`; без неё — `readerUrl`. */
  readerMcpPublicBase?: string
  /** Playwright Reader: REST Chromium и команды модели обслуживает приложение по адресу playwrightReaderUrl. */
  playwrightReaderMode: 'embedded' | 'remote' | 'off'
  playwrightReaderUrl?: string
  /** Адрес ядра для отдельных процессов канбана и машин (`VC_CORE_URL`); самому ядру не нужен. */
  coreUrl?: string
  /** Bearer внутреннего API `/internal/*` между сервисами; без него внутренний API выключен. */
  componentConfigPath?: string
  internalToken?: string
  /** Секрет MCP-эндпоинтов (`?k=`); в `remote` обязан совпадать у ядра и Make, иначе — случайный на процесс. */
  mcpSecret?: string
  /**
   * Адрес сервера, видимый из контейнера browser-runner: по нему изолированный
   * Chromium открывает прокси превью, когда проверяет dev-сервер машины. В
   * compose совпадает с `mcpPublicBase`, но совпадать не обязан — исполнитель
   * CLI и браузер живут в разных контейнерах и могут видеть сервер по разным
   * именам. Без env берётся `mcpPublicBase`, затем loopback.
   */
  browserPreviewBase?: string
  /** MCP-инструменты БЗ для модели (mcp__kb__*); VC_KB_TOOL=off выключает срез целиком. */
  kbToolEnabled: boolean
  /** Пароль пользователя admin при сиде новой БД (пусто — без пароля). */
  adminPassword: string
  /**
   * База на Postgres вместо SQLite-файла (`VC_DB_URL=postgres://user:pass@host:5432/db`). Без переменной
   * — `<dataDir>/voicechat.db`, как раньше. Перенос данных — `db/copyToPostgres.cli.ts`
   * (docs/plans/db-postgres.md).
   */
  dbUrl: string | null
  /** Порог памяти для распознавания речи (STT), байты; undefined — дефолт по модели. */
  minMemSttBytes?: number
  /** Порог памяти для озвучки (TTS), байты; undefined — дефолт. */
  minMemTtsBytes?: number
  /** GitHub token для server-side PR merge. */
  githubToken?: string
  /**
   * База URL контейнера-исполнителя claude (`POST /v1/run`). Задана — сервер не
   * делает spawn, а ходит по HTTP (`llm/remoteClient.ts`). Реестра исполнителей
   * пока нет: адрес один и берётся из env.
   */
  llmRunnerClaudeUrl?: string
  /** То же для codex; по умолчанию — тот же исполнитель, что и для claude. */
  llmRunnerCodexUrl?: string
  /** Bearer-токен исполнителей (пусто — закрытая сеть без авторизации). */
  llmRunnerToken?: string
  /**
   * Provider side of the model API tool transit: applications may declare their own MCP tools and
   * this Core relays the runner's calls back to them (llm/toolTransit.ts). Off unless enabled.
   */
  modelApiToolTransit?: boolean
  speechApiProxy?: boolean
  modelApiProviderProxy?: boolean
  modelApiProviderConcurrency?: number
  modelApiProviderUrl?: string
  modelApiConcurrency?: number
  modelApiRequestsPerMinute?: number
  /** Таймаут ожидания заголовков /v1/run, мс (сам ход не ограничен). */
  llmRunnerConnectTimeoutMs?: number
  /** Browser Runner (Playwright Reader): изолированный Chromium; сервер сам его не запускает. */
  browserWindowRunnerVersion?: string
  browserWindowRunnerArchiveUrl?: string
  browserRunnerUrl?: string
  /** Service-токен browser-runner (обязателен, если задан URL). */
  browserRunnerToken?: string
  /** Внутренний TTS Runner; сервер никогда не запускает TTS-бинари сам. */
  ttsRunnerUrl?: string
  /** Обязательный Bearer-токен TTS Runner. */
  ttsRunnerToken?: string
  translateRunnerUrl?: string
  translateRunnerToken?: string
  /** Внутренний STT Runner; сервер никогда не открывает его браузеру. */
  sttRunnerUrl?: string
  sttRunnerToken?: string
  sttRunnerConnectTimeoutMs?: number
  /** Unix-сокет host-side API, запускающего voicechat-deploy. */
  deployApiSocket?: string
}

function defaultDataDir(home: string): string {
  const parent = join(home, '.sislexa')
  const dir = join(parent, 'server')
  if (lstatSync(dir, { throwIfNoEntry: false })) return dir

  const legacy = join(home, '.voicechat-server')
  const entry = lstatSync(legacy, { throwIfNoEntry: false })
  if (!entry) return dir

  mkdirSync(parent, { recursive: true, mode: 0o700 })
  if (entry.isSymbolicLink()) {
    // Preserve external storage even if the original link is relative.
    symlinkSync(realpathSync(legacy), dir, 'junction')
  } else {
    renameSync(legacy, dir)
  }
  return dir
}

// Авто-обнаружение готовых артефактов из desktop-приложения в этом монорепо —
// чтобы `npm run dev` в apps/server работал без env. В проде/на другой машине этих
// путей нет → откат к дефолтам, а env всегда имеет приоритет.
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const REPO = {
  piperBin: join(REPO_ROOT, '.venv-piper/bin/piper'),
  piperVoicesDir: join(REPO_ROOT, 'artifacts/voice/piper-voices'),
  agentAppDir: join(REPO_ROOT, 'artifacts/agent'),
  desktopAppDir: join(REPO_ROOT, 'artifacts/desktop'),
  loginApplicationDir: join(REPO_ROOT, 'artifacts/login-application')
}

/** Первый .dmg в каталоге (собранный компаньон-агент) или undefined. */
function findDmg(dir: string): string | undefined {
  try {
    const f = readdirSync(dir).find((n) => n.endsWith('.dmg'))
    return f ? join(dir, f) : undefined
  } catch {
    return undefined
  }
}

// Под тестами (vitest) авто-обнаружение репо-путей ОТКЛЮЧЕНО: иначе деструктивные
// операции в тестах (удаление модели/голоса) затронули бы реальные файлы репозитория.
const AUTODISCOVER = !process.env.VITEST

/** env → значение → in-repo артефакт (если существует и не тест) → дефолт. */
function pick(envVal: string | undefined, repoPath: string, fallback: string): string {
  if (envVal) return envVal
  if (AUTODISCOVER && existsSync(repoPath)) return repoPath
  return fallback
}

function parseModelMap(raw: string | undefined): Record<string, string> {
  if (!raw) return {}
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(
      Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    )
  } catch {
    throw new Error('VC_CLAUDE_MODEL_MAP должен быть JSON-объектом {\"входная-модель\":\"upstream-модель\"}')
  }
}

/** Разбирает порог памяти: число байт или с суффиксом G/M/K (напр. '1.5G'). undefined — не задан. */
function parseBytes(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const m = /^\s*([\d.]+)\s*([gmk])?b?\s*$/i.exec(raw)
  if (!m) return undefined
  const n = Number(m[1])
  if (!Number.isFinite(n) || n <= 0) return undefined
  const mult = { g: 1024 ** 3, m: 1024 ** 2, k: 1024 }[m[2]?.toLowerCase() ?? ''] ?? 1
  return Math.round(n * mult)
}

/** Целое положительное число из env; undefined — не задано или мусор. */
function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const standProxyPublicScheme = env.VC_STAND_PROXY_PUBLIC_SCHEME ||
    (env.VC_PUBLIC_URL ? new URL(env.VC_PUBLIC_URL).protocol.slice(0, -1) : 'http')
  if (standProxyPublicScheme !== 'http' && standProxyPublicScheme !== 'https') {
    throw new Error('Invalid VC_STAND_PROXY_PUBLIC_SCHEME: expected http or https')
  }
  const deployment: DeploymentManifest = {
    coreId: validateCoreId(env.VC_CORE_ID ?? new URL(env.VC_PUBLIC_URL ?? 'http://localhost').hostname),
    applications: parseApplications(env.VC_APPLICATIONS),
  }
  const mode = (id: ApplicationId, value: string | undefined): 'embedded' | 'remote' | 'off' => {
    const app = deployment.applications.find(a => a.id === id)!
    if (value === 'off' && app.location === 'local') app.enabled = false
    return !app.enabled || app.location === 'external' || value === 'off' ? 'off' : value === 'remote' ? 'remote' : 'embedded'
  }
  const dataDir = env.VC_DATA_DIR ?? defaultDataDir(env.HOME || homedir())
  return {
    deployment,
    oauth: coreOAuthConfig(env),
    fileStorage: fileStorageConfig(env),
    delegatedChatEnabled: env.VC_DELEGATED_CHAT_ENABLED === 'true',
    port: Number(env.PORT ?? 8787),
    host: env.HOST ?? '127.0.0.1',
    dataDir,
    corsOrigins: [...new Set([
      'sislexa://app',
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      ...(env.VC_CORS_ORIGINS ?? '').split(',').map((value) => value.trim()).filter(Boolean)
    ])],
    speechCorsOrigins: (env.VC_SPEECH_CORS_ORIGINS ?? '').split(',').map((value) => value.trim()).filter(Boolean),
    smtpUrl: env.VC_SMTP_URL ?? null,
    chatModels: parseChatModelPolicy(env.VC_CHAT_MODELS || undefined),
    chatTextOnly: env.VC_CHAT_TEXT_ONLY === 'true',
    defaultAssistantMode: env.VC_DEFAULT_ASSISTANT_MODE === 'chat' ? 'chat' : 'workspace',
    chatModelApi: env.VC_CHAT_MODEL_API === 'true',
    modelApiWeb: env.VC_CHAT_MODEL_API === 'true' && env.VC_MODEL_API_WEB === 'true',
    ...(env.VC_WEB_URL?.trim() && env.VC_WEB_TURN_SECRET?.trim() && env.VC_CHAT_MODEL_API !== 'true' ? {
      webService: {
        url: new URL('/mcp', env.VC_WEB_URL.trim()).href, secret: env.VC_WEB_TURN_SECRET,
        perTurn: /^\d+$/.test(env.VC_WEB_PER_TURN ?? '') ? Number(env.VC_WEB_PER_TURN) : 10,
        perDay: /^\d+$/.test(env.VC_WEB_PER_DAY ?? '') ? Number(env.VC_WEB_PER_DAY) : 100
      }
    } : {}),
    chatRequireBilling: env.VC_CHAT_REQUIRE_BILLING === 'true',
    mailFrom: env.VC_MAIL_FROM ?? null,
    publicUrl: env.PUBLIC_URL ?? env.VC_PUBLIC_URL ?? null,
    piperVoicesDir: pick(env.VC_PIPER_VOICES_DIR, REPO.piperVoicesDir, join(dataDir, 'models', 'piper')),
    piperBin: pick(env.VC_PIPER_BIN, REPO.piperBin, 'piper'),
    piperArgsPrefix: env.VC_PIPER_ARGS ? env.VC_PIPER_ARGS.split(' ') : [],
    agentAppPath: env.VC_AGENT_APP ?? (AUTODISCOVER ? findDmg(REPO.agentAppDir) : undefined),
    // В тестах — 0, чтобы офлайн-проверки отвечали мгновенно; в проде даём агенту 15 с на переподключение.
    agentOfflineAlertMs: env.VC_AGENT_OFFLINE_ALERT_MIN !== undefined ? Math.max(0, Number(env.VC_AGENT_OFFLINE_ALERT_MIN) || 0) * 60_000 : 10 * 60_000,
    longCommandMs: env.VC_LONG_COMMAND_MS !== undefined ? Math.max(0, Number(env.VC_LONG_COMMAND_MS) || 0) : 10_000,
    agentOfflineGraceMs: env.VC_AGENT_OFFLINE_GRACE_MS !== undefined ? Math.max(0, Number(env.VC_AGENT_OFFLINE_GRACE_MS) || 0) : (AUTODISCOVER ? 15_000 : 0),
    androidManifestPath: env.VC_ANDROID_MANIFEST ?? (AUTODISCOVER ? fileURLToPath(new URL('../../../vendor/android/android-release.json', import.meta.url)) : undefined),
    desktopAppPath: env.VC_DESKTOP_APP ?? (AUTODISCOVER ? findDmg(REPO.desktopAppDir) : undefined),
    loginApplicationPath: env.VC_LOGIN_APPLICATION ?? (AUTODISCOVER ? findDmg(REPO.loginApplicationDir) : undefined),
    webDir: env.VC_WEB_DIR,
    browserUiDir: env.VC_BROWSER_UI_DIR,
    webRecorderDir: env.VC_WEB_RECORDER_DIR,
    claudeGatewayBackend: env.VC_CLAUDE_GATEWAY_BACKEND === 'codex' ? 'codex' : 'upstream',
    claudeGatewayUpstreamUrl: env.VC_CLAUDE_UPSTREAM_URL,
    claudeGatewayUpstreamKey: env.VC_CLAUDE_UPSTREAM_API_KEY,
    claudeGatewayAuthMode:
      env.VC_CLAUDE_UPSTREAM_AUTH === 'bearer' || env.VC_CLAUDE_UPSTREAM_AUTH === 'both'
        ? env.VC_CLAUDE_UPSTREAM_AUTH
        : 'x-api-key',
    claudeGatewayModelMap: parseModelMap(env.VC_CLAUDE_MODEL_MAP),
    kbRefreshMs: Number(env.VC_KB_REFRESH_MS) > 0 ? Number(env.VC_KB_REFRESH_MS) : 600_000,
    kbModules: env.VC_KB_MODULES,
    rolesRequireApproval: !['0', 'false'].includes(env.VC_ROLES_REQUIRE_APPROVAL ?? ''),
    rolesWrite: env.VC_ROLES_WRITE === '1' || env.VC_ROLES_WRITE === 'true',
    rolesExecute: env.VC_ROLES_EXECUTE === '1' || env.VC_ROLES_EXECUTE === 'true',
    rolesParallel: parsePositiveInt(env.VC_ROLES_PARALLEL) ?? 3,
    rolesReadModel: env.VC_ROLES_READ_MODEL?.trim() || undefined,
    rolesMode: env.VC_ROLES_MODE === '1' || env.VC_ROLES_MODE === 'true',
    kbOwnerModules: env.VC_KB_OWNER_MODULES === '1',
    kbRoot: env.VC_KB_ROOT ?? join(REPO_ROOT, 'docs/kb'),
    kbRerankProvider: env.VC_KB_RERANK_PROVIDER === 'disabled' || env.VC_KB_RERANK_PROVIDER === 'claude' ? env.VC_KB_RERANK_PROVIDER : 'codex',
    draftUploadMaxAgeMs: env.VC_DRAFT_UPLOAD_MAX_AGE_HOURS !== undefined && Number.isFinite(Number(env.VC_DRAFT_UPLOAD_MAX_AGE_HOURS)) && Number(env.VC_DRAFT_UPLOAD_MAX_AGE_HOURS) >= 0
      ? Math.round(Number(env.VC_DRAFT_UPLOAD_MAX_AGE_HOURS) * 60 * 60_000)
      : undefined,
    mcpPublicBase: env.VC_MCP_PUBLIC_BASE,
    applicationFrontends: env.VC_APPLICATION_FRONTENDS ? JSON.parse(env.VC_APPLICATION_FRONTENDS) as Record<string, string> : undefined,
    applicationFrontendsOverride: env.NODE_ENV !== 'production' || env.VC_APPLICATION_FRONTENDS_OVERRIDE === '1',
    imageStudioMode: mode('image-studio', env.VC_IMAGE_STUDIO_MODE),
    imageStudioUrl: env.VC_IMAGE_STUDIO_URL,
    makeMode: mode('make', env.VC_MAKE_MODE),
    makeUrl: env.VC_MAKE_URL,
    makeMcpPublicBase: env.VC_MAKE_MCP_PUBLIC_BASE,
    kanbanMode: mode('projects', env.VC_KANBAN_MODE) === 'remote' ? 'remote' : 'off',
    standProxyPorts: env.VC_STAND_PROXY_PORTS,
    standProxyPublicHost: env.VC_STAND_PROXY_PUBLIC_HOST,
    standProxyPublicScheme,
    kanbanUrl: env.VC_KANBAN_URL,
    kanbanMcpPublicBase: env.VC_KANBAN_MCP_PUBLIC_BASE,
    machinesMode: env.VC_MACHINES_MODE === 'remote' ? 'remote' : 'embedded',
    machinesUrl: env.VC_MACHINES_URL,
    adminMode: env.VC_ADMIN_MODE === 'remote' ? 'remote' : 'embedded',
    adminUrl: env.VC_ADMIN_URL,
    readerMode: mode('web-reader', env.VC_READER_MODE),
    readerUrl: env.VC_READER_URL,
    readerMcpPublicBase: env.VC_READER_MCP_PUBLIC_BASE,
    playwrightReaderMode: mode('playwright-reader', env.VC_PLAYWRIGHT_READER_MODE),
    playwrightReaderUrl: env.VC_PLAYWRIGHT_READER_URL,
    coreUrl: env.VC_CORE_URL,
    componentConfigPath: env.SISLEXA_COMPONENT_CONFIG,
    internalToken: env.VC_INTERNAL_TOKEN,
    mcpSecret: env.VC_MCP_SECRET,
    browserPreviewBase: env.VC_BROWSER_PREVIEW_BASE,
    kbToolEnabled: env.VC_KB_TOOL !== 'off',
    adminPassword: env.VC_ADMIN_PASSWORD ?? '',
    dbUrl: env.VC_DB_URL || null,
    minMemSttBytes: parseBytes(env.VC_MIN_MEM_STT),
    minMemTtsBytes: parseBytes(env.VC_MIN_MEM_TTS),
    githubToken: env.VC_GITHUB_TOKEN,
    llmRunnerClaudeUrl: env.VC_LLM_RUNNER_CLAUDE_URL ?? env.VC_LLM_RUNNER_URL,
    llmRunnerCodexUrl: env.VC_LLM_RUNNER_CODEX_URL ?? env.VC_LLM_RUNNER_URL,
    llmRunnerToken: env.VC_LLM_RUNNER_TOKEN,
    modelApiToolTransit: env.VC_MODEL_API_TOOL_TRANSIT === 'true',
    speechApiProxy: env.VC_SPEECH_API_PROXY === 'true',
    modelApiProviderProxy: env.VC_MODEL_API_PROVIDER_PROXY === 'true',
    modelApiProviderConcurrency: parsePositiveInt(env.VC_MODEL_API_PROVIDER_CONCURRENCY) ?? 8,
    modelApiProviderUrl: env.VC_LLM_RUNNER_URL,
    modelApiConcurrency: parsePositiveInt(env.VC_MODEL_API_CONCURRENCY) ?? 4,
    modelApiRequestsPerMinute: parsePositiveInt(env.VC_MODEL_API_REQUESTS_PER_MINUTE) ?? 60,
    browserWindowRunnerVersion: env.VC_BROWSER_WINDOW_RUNNER_VERSION,
    browserWindowRunnerArchiveUrl: env.VC_BROWSER_WINDOW_RUNNER_ARCHIVE_URL,
    browserRunnerUrl: env.VC_BROWSER_RUNNER_URL,
    browserRunnerToken: env.VC_BROWSER_RUNNER_TOKEN,
    labSandboxRetentionMs: parsePositiveInt(env.VC_LAB_SANDBOX_RETENTION_MS) ?? 0,
    labLimits: {
      lanes: {
        claude: parsePositiveInt(env.VC_LAB_CLAUDE_PARALLEL),
        codex: parsePositiveInt(env.VC_LAB_CODEX_PARALLEL),
        gemma: parsePositiveInt(env.VC_LAB_GEMMA_PARALLEL)
      },
      machine: parsePositiveInt(env.VC_LAB_MACHINE_PARALLEL)
    },
    labCooldownMs: parsePositiveInt(env.VC_LAB_COOLDOWN_MS) ?? 900_000,
    llmRunnerConnectTimeoutMs: parsePositiveInt(env.VC_LLM_RUNNER_TIMEOUT_MS),
    ttsRunnerUrl: env.VC_TTS_RUNNER_URL,
    ttsRunnerToken: env.VC_TTS_RUNNER_TOKEN,
    translateRunnerUrl: env.VC_TRANSLATE_RUNNER_URL,
    translateRunnerToken: env.VC_TRANSLATE_RUNNER_TOKEN,
    sttRunnerUrl: env.VC_STT_RUNNER_URL,
    sttRunnerToken: env.VC_STT_RUNNER_TOKEN,
    sttRunnerConnectTimeoutMs: parsePositiveInt(env.VC_STT_RUNNER_TIMEOUT_MS),
    deployApiSocket: env.VC_DEPLOY_API_SOCKET
  }
}

export function stageSnapshotLimits(env: NodeJS.ProcessEnv = process.env) {
  function limit(raw: string | undefined, fallback: number) {
    const n = Number(raw)
    return Number.isSafeInteger(n) && n > 0 ? n : fallback
  }
  return {
    fieldBytes: limit(env.VC_STAGE_SNAPSHOT_FIELD_BYTES, 256 * 1024),
    conversationBytes: limit(env.VC_STAGE_SNAPSHOT_CONVERSATION_BYTES, 10 * 1024 * 1024),
    ttlMs: limit(env.VC_STAGE_SNAPSHOT_TTL_MS, 7 * 86400_000)
  }
}

export function turnLimits(env: NodeJS.ProcessEnv = process.env) {
  function read(key: string, fallback: number, integer = true) {
    const raw = env[key]?.trim()
    const value = Number(raw)
    return raw && Number.isFinite(value) && value >= 0 && (!integer || Number.isSafeInteger(value)) ? value : fallback
  }
  return {
    maxAttempts: Math.max(1, read('TURN_MAX_ATTEMPTS', 2)),
    maxDurationMs: Math.min(2147483647, read('TURN_MAX_DURATION_MS', 3_600_000)),
    maxToolCalls: read('TURN_MAX_TOOL_CALLS', 500),
    maxCostUsd: read('TURN_MAX_COST_USD', 100, false)
  }
}
