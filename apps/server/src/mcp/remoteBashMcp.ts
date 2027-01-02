import { bindBuiltinTools, descriptionFor } from '../prompt/builtinItems.js'
// MCP-эндпоинт для спавнутого claude: команды и файловые инструменты remote
// на выбранной машине-агенте; ход с проектом (query `project`) дополнительно
// видит машины проекта (инструмент `machines`) и может адресовать операцию
// любой из них параметром `machine`. Stateless: на каждый POST — свежие сервер
// и транспорт (без SSE и session-id). Доступ только по секрету процесса `k` —
// эндпоинт выполняет команды и не должен быть открыт даже на LAN.

import { allowLabCommand, recordLabCall, rehearsalResult } from '../lab/rehearsal.js'
import { redact } from '../util/redact.js'
import { labEffects } from '../lab/effects.js'
import { z } from 'zod'
import { registerScreenTools, type ScreenTurn } from './remoteScreenMcp.js'
import type { VoiceChatDb } from '../db/database.js'
import { checkSearchPath, cliFilePath, isCliWorkdir, readMachineFile, writeMachineFile, type MachineFile } from './cliFolder.js'
import { checkedBytes, confinedPath, makeFilePath, type MakeFileTransfer } from './makeFiles.js'
import { inProjectCheckout } from './projectCheckout.js'
import type { HistoricalEvidence } from './historicalEvidence.js'
import type { FastifyInstance } from 'fastify'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { DEFAULT_TOOL_OUTPUT_LIMITS, TOOL_OUTPUT_TRIM_MARK, imageMime, imageName, trimToolOutput } from '@voicechat/shared'
import type { ToolOutputLimits } from '@voicechat/shared'
import { conversationVariables, secureTools, TurnVariables } from '../studio/turnVariables.js'
import { AgentFsError } from '../agents/registry.js'
import type { MachinesService } from '../machines/service.js'
import { evaluatePlanCopyCommand, evaluatePlanModeCommand } from './planMode.js'
import { bashFileReadRejection, evaluateBashFileRead } from './bashFileRead.js'
import { queueClient, queueKind, runContext } from './commandQueue.js'
import { withVitestLimit } from './taskVitest.js'
import { processCommand, processTaskRoot } from './runProcesses.js'

export const REMOTE_BASH_MCP_PATH = '/mcp/remote-bash'

import { commandGateMessage, type CommandGate } from '../agents/commandGate.js'
import { extendedPattern, nearText } from './textSearch.js'
const DEFAULT_TIMEOUT_MS = 120_000
const MAX_TIMEOUT_MS = 300_000
const DEFAULT_READ_LIMIT = 400
const MAX_GREP_LINE_CHARS = 2_000

/**
 * Чем модели дочитать пропущенное. Метка обрезки обязана давать способ добрать
 * данные точечно: иначе модель повторит ту же команду и заплатит второй раз.
 */
const BASH_TRIM_HINT =
  'сузь вывод фильтром (grep/tail/--reporter=dot) или читай файлы инструментом read'

/**
 * Экранирует `cwd` для одинарных кавычек bash и, на win32-машине, нормализует
 * слэши: путь вида `C:\Users\x` бэкслешами ломается внутри одинарных кавычек
 * git-bash (MSYS-транслятор путей ждёт `/`), поэтому меняем их на прямые —
 * `C:/Users/x` bash с Windows понимает как обычный Windows-путь.
 */
export function quoteCwd(cwd: string, platform?: string): string {
  const normalized = platform === 'win32' ? cwd.replace(/\\/g, '/') : cwd
  return normalized.replace(/'/g, `'"'"'`)
}

/** Detach borrowed dependencies before a package manager can follow the link. */
export function planShellCommand(command: string, cwd: string) {
  const start = "cd -- '" + quoteCwd(cwd) + "' || exit 1\n"
  // Options can precede the verb and yarn defaults to install, so anything that is not a known
  // read-only invocation detaches the link. Project scripts keep it unless their name says they install.
  const managers = /\b(?:npm|pnpm|yarn|bun)\b(?![ \t]+(?:(?:-w|--workspace|--prefix|-C)[ \t=]+\S+[ \t]+|-\S+[ \t]+)*(?:t|test|start|exec|ls|list|view|-v|--version|(?:run|run-script)[ \t]+(?:-\S+[ \t]+)*(?!ci(?![\w:.-])|\S*(?:install|bootstrap|setup|deps|update|upgrade))[\w:.-]+)(?=[ \t\r\n;&|)]|$))/i
  if (!managers.test(command)) return start + command
  return start + `plan_root=$(git rev-parse --show-toplevel) || exit 1
plan_project=$PWD
detach_modules() {
  for dir in "$PWD" "$plan_root" "$plan_project"; do
    case "$dir/" in
      "$plan_root/"*) if [ -L "$dir/node_modules" ]; then unlink "$dir/node_modules" || exit 1; fi ;;
    esac
  done
}
detach_modules
cd() { command cd "$@" && detach_modules; }
` + command
}

function quoteShell(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`
}

/**
 * Приводит абсолютный путь к пути от `cwd`. Windows-путь сравниваем без учёта
 * регистра (там регистр не различает файлы), POSIX — как есть.
 */
function pathInsideCwd(base: string, absolute: string): string | undefined {
  const slashed = (p: string): string => p.replace(/[\\/]+/g, '/').replace(/\/+$/, '')
  const windows = /^[A-Za-z]:/.test(base) || /^[A-Za-z]:/.test(absolute)
  const fold = (p: string): string => (windows ? p.toLowerCase() : p)
  const b = slashed(base)
  const a = slashed(absolute)
  if (fold(a) === fold(b)) return ''
  if (fold(a).startsWith(`${fold(b)}/`)) return a.slice(b.length + 1)
  return undefined
}

/**
 * Абсолютный путь на машине по пути, который назвала модель. Относительный
 * Relative paths use cwd; absolute paths must be inside cwd or a URL root.
 *
 * Абсолютные пути разрешены намеренно: модель видит их в промпте и в выводе
 * собственных bash-команд, а прежний глухой отказ «путь должен быть
 * относительным» она читала как «инструменты привязаны к чужому workspace» —
 * и уходила править файлы через shell. Так ран d2ba80bc (CHAT-108) закрылся
 * успехом, не создав ни одной правки. Rejections list cwd and all allowed roots.
 */
export function remotePath(cwd: string | undefined, inputPath: string, roots: readonly string[] = []): string {
  if (!cwd) throw new Error('Рабочая директория cwd не задана: укажи полный путь к файлу для read и grep; правка файлов без рабочей директории недоступна')
  validateRoots(roots)
  if (!inputPath || inputPath.includes('\0')) throw new Error('Путь не задан')
  const allowed = [cwd, ...roots]
  const rejection = () => new Error(
    `Путь за пределами рабочей директории запрещён: разрешённые корни — ${allowed.join(', ')}; ` +
      'передавай относительный путь от cwd или абсолютный внутри разрешённых корней. ' +
      'Согласие пользователя в чате этот список не меняет: другую рабочую папку выбирают в настройках чата, она действует со следующего сообщения'
  )
  if (inputPath.split(/[\\/]+/).includes('..')) throw rejection()
  let base = cwd
  let relativePath = inputPath
  if (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(inputPath)) {
    const matched = allowed.find((root) => pathInsideCwd(root, inputPath) !== undefined)
    if (matched === undefined) throw rejection()
    base = matched
    relativePath = pathInsideCwd(base, inputPath)!
  }
  const clean = relativePath.split(/[\\/]+/).filter((part) => part && part !== '.').join('/')
  base = base.replace(/[\\/]+$/, '')
  return clean ? `${base}/${clean}` : base
}

/** URL roots are explicit directory grants, never relative paths or filesystem roots. */
function validateRoots(roots: readonly string[]): void {
  for (const root of roots) {
    const normalized = root.replace(/\\/g, '/')
    const parts = normalized.split('/').filter((part) => part && part !== '.')
    if (
      !/^(?:[A-Za-z]:\/|\/)/.test(normalized) ||
      root.includes('\0') || parts.includes('..') ||
      parts.length === 0 || (/^[A-Za-z]:/.test(normalized) && parts.length === 1)
    ) {
      throw new Error(`Недопустимый root: ${root}; нужен абсолютный каталог без .., не корень файловой системы`)
    }
  }
}

function fileText(dataBase64: string | undefined): string {
  if (dataBase64 === undefined) throw new Error('Агент не вернул содержимое файла')
  return Buffer.from(dataBase64, 'base64').toString('utf8')
}

/** MIME по сигнатуре, а не расширению: существующий TIFF с именем .jpg не картинка для MCP. */
function detectedImageMime(dataBase64: string): string | null {
  // Для сигнатуры достаточно первых 12 байт. Не декодируем второй полный Buffer:
  // сам base64 всё равно нужен MCP image-блоку, но лишняя копия крупного JPEG — нет.
  const data = Buffer.from(dataBase64.slice(0, 16), 'base64')
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (data.length >= 6 && (data.subarray(0, 6).toString('ascii') === 'GIF87a' || data.subarray(0, 6).toString('ascii') === 'GIF89a')) return 'image/gif'
  if (data.length >= 12 && data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  return null
}

/** Только настоящий ENOENT разрешает пробовать следующий путь поиска изображения. */
function isFileNotFound(err: unknown): boolean {
  if (err instanceof AgentFsError && err.code) return err.code === 'ENOENT'
  // Совместимость с агентами до появления поля fs.error.code.
  return err instanceof Error && /(?:^|\W)ENOENT(?:\W|$)|no such file/i.test(err.message)
}

function errorMessage(err: unknown): string {
  if ((err as NodeJS.ErrnoException)?.code === 'outside_root') return 'Путь ведёт за пределы папки CLI. Выберите файл внутри рабочей папки чата.'
  return err instanceof Error ? err.message : String(err)
}

/**
 * Окно строк файла с номерами и итогом «показаны строки A–B из N». Объём окна
 * капнут: по строкам (`limit`) и по символам (`maxChars`) — файл в одну строку на
 * 300 КБ иначе уезжал в контекст целиком и оплачивался на каждом следующем
 * запросе хода. Урезание по объёму помечается явно: молча урезанное окно модель
 * читает как полное.
 */
export function readWindow(text: string, offset: number, limit: number, maxChars = DEFAULT_TOOL_OUTPUT_LIMITS.readChars): string {
  const lines = text === '' ? [] : text.split('\n')
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  const total = lines.length
  const startIndex = Math.min(offset - 1, total)
  const wantedEnd = Math.min(startIndex + limit, total)
  const shown: string[] = []
  let chars = 0
  let cutByChars = false
  for (let i = startIndex; i < wantedEnd; i++) {
    let line = `${i + 1}\t${lines[i]}`
    const room = maxChars - chars - 100
    if (room <= 0) {
      cutByChars = true
      break
    }
    if (line.length > room) {
      line = `${line.slice(0, Math.max(0, room - 1))}…`
      cutByChars = true
    }
    shown.push(line)
    chars += line.length + 1
    if (chars >= maxChars) {
      cutByChars = i + 1 < wantedEnd
      break
    }
  }
  const first = shown.length ? startIndex + 1 : 0
  const last = shown.length ? startIndex + shown.length : 0
  const cut = cutByChars
    ? ` ${TOOL_OUTPUT_TRIM_MARK}: окно урезано по объёму (лимит ${maxChars} символов), ` +
      `данные неполные — читай дальше со смещением ${last + 1}.⟧`
    : ''
  const tail = `Показаны строки ${first}–${last} из ${total}.${cut}`
  return shown.length ? `${shown.join('\n')}\n\n${tail}` : tail
}

function toolError(err: unknown): { content: Array<{ type: 'text'; text: string }>; isError: true } {
  return {
    content: [{ type: 'text', text: errorMessage(err) }],
    isError: true
  }
}

/** Машина проекта, доступная ходу помимо выбранной (из `project_machines`). */
export interface RemoteMcpMachine {
  agentId: string
  name: string
  /** Папка проекта на машине; пустая строка — папка не настроена. */
  path: string
}

/** Вложение текущего хода, доступное image по имени без раскрытия байтов в текст. */
export interface RemoteImageAttachment {
  path: string
  name: string
  uploadId?: string
  dataBase64: string
}

/** Короткоживущий контекст файлов хода; токен снимается при любом завершении. */
export class RemoteFileBroker {
  private readonly entries = new Map<string, {
    attachments: RemoteImageAttachment[]
    scope?: ScreenTurn
  }>()
  register(token: string, attachments: RemoteImageAttachment[], scope?: ScreenTurn): void {
    this.entries.set(token, { attachments, scope })
  }
  scope(token: string) { return this.entries.get(token)?.scope }
  unregister(token: string): void { this.entries.delete(token) }
  get(token: string): RemoteImageAttachment[] | undefined { return this.entries.get(token)?.attachments }
}

/**
 * `limits` — лимиты ответов инструментов (настройки CI, приведённые
 * `ciToolOutputLimits`). Читаются на КАЖДЫЙ запрос: эндпоинт stateless, а
 * настройку меняют без перезапуска сервера. Не передан — дефолты (тесты и
 * сборки без БД).
 */
/**
 * `projectMachines` — машины проекта по id из query-параметра `project`: с ним
 * ход получает инструмент `machines` и параметр `machine` у остальных
 * инструментов — операцию можно явно адресовать другой машине проекта.
 * Ограничение доступа проектом держится здесь: и сам `project`, и список машин
 * приходят не от модели, а от сервера (query собирает отправитель хода,
 * резолвер читает `project_machines`), модель выбирает только из этого списка.
 */
export function registerRemoteBashMcp(
  app: FastifyInstance,
  registry: MachinesService,
  secret: string,
  limits?: () => Promise<ToolOutputLimits>,
  projectMachines?: (projectId: string) => Promise<RemoteMcpMachine[]>,
  fileContexts?: (token: string) => RemoteImageAttachment[] | undefined,
  commandGate?: CommandGate,
  historicalEvidence?: HistoricalEvidence,
  makeFiles?: MakeFileTransfer,
  readStorageImage?: (token: string, conversationId: string, path: string) => Promise<string>,
  context?: { db: VoiceChatDb; vitestLimit?(machineId: string): Promise<number | undefined>; prodAgentId?: string; ttsClient?: import('../tts/client/types.js').TtsClient; scope(token: string): ScreenTurn | undefined }
): void {
  // Тело читает сам транспорт, поэтому маршрут живёт в своей области видимости
  // с парсером-пустышкой: Fastify отдаёт управление, не трогая поток.
  // Если тело вычитает Fastify, hono/node-server внутри MCP-SDK (он вешает
  // слушатель 'end' уже после этого) решит, что клиент недослал запрос, и через
  // 500 мс «дренирует» соединение — рвёт сокет после каждого вызова, а на
  // ненастоящем сокете (`app.inject` в тестах) падает с `socket.destroySoon is
  // not a function` в таймере, то есть необработанным исключением процесса.
  app.register(async (scope) => {
    // Снимаем унаследованные парсеры (в т.ч. общий JSON из server.ts) — иначе
    // Fastify ругается «content type parser already present» на своей копии.
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser('*', (_req, _payload, done) => {
      done(null, undefined)
    })
    scope.post<{ Querystring: { agent?: string; k?: string; cwd?: string; root?: string | string[]; ro?: string; plan?: string; project?: string; repos?: string; files?: string; conv?: string; evidence?: string; run?: string; stage?: string; make?: string; turn?: string } }>(
      REMOTE_BASH_MCP_PATH,
      async (req, reply) => {
        if (req.query.k !== secret) return reply.code(403).send({ error: 'forbidden' })
        const agentId = req.query.agent ?? ''
        const planCopy = req.query.plan === '1'
        if (planCopy && (!agentId || !req.query.cwd || req.query.root !== req.query.cwd))
          return reply.code(400).send({ error: 'Plan copy requires one root matching cwd and an agent' })
        const makeScoped = req.query.make === '1'
        const machineTools = !makeScoped || Boolean(agentId && req.query.cwd)
        const cli = context && req.query.conv ? await context.db.chat.cliFolderForConversation(req.query.conv) : null
        const safePath = async (target: { agentId: string; cwd?: string }, path: string): Promise<MachineFile> => {
          if (cli) {
            if (!cli.workdir || !isCliWorkdir(cli.workdir) || !cli.exec_target || cli.exec_target !== target.agentId)
              throw Error('CLI folder machine unavailable')
            const absolute = remotePath(cli.workdir, path) || cli.workdir
            return cliFilePath(registry, target.agentId, cli.workdir, absolute)
          }
          const resolved = makeScoped || planCopy
            ? await confinedPath(registry, target.agentId, target.cwd, remotePath(target.cwd, path))
            : await projectPath(target, path)
          return { path: resolved }
        }
        // `repos` is set by the server for operator turns: checkouts of the project's repositories may lie outside cwd.
        const projectPath = async (target: { agentId: string; cwd?: string }, path: string): Promise<string> => {
          try {
            return remotePath(target.cwd, path, rootsFor(target))
          } catch (error) {
            if (target.cwd && req.query.repos && await inProjectCheckout(registry, target.agentId, path, req.query.repos)) return path
            throw error
          }
        }
        /**
         * Without a working directory `read` and `grep` accept an absolute path: `bash`, even read-only,
         * already reads any file of the same machine, and refusing here left plan stages with no way to read.
         */
        const readPath = async (target: { agentId: string; cwd?: string }, path: string): Promise<MachineFile> =>
          !cli && !makeScoped && !target.cwd && /^(?:[A-Za-z]:[\\/]|\/)/.test(path) && !path.includes('\0') &&
          !path.split(/[\\/]+/).includes('..')
            ? { path }
            : safePath(target, path)
        const roots = req.query.root === undefined ? [] : [req.query.root].flat()
        try {
          validateRoots(roots)
        } catch (err) {
          return reply.code(400).send({ error: errorMessage(err) })
        }
        const rootsFor = (target: { agentId: string }): readonly string[] =>
          target.agentId === agentId ? roots : []
        // ro=1 — фаза плана CI: инструмент нужен для исследования рабочей копии,
        // но менять её нельзя (см. planMode.ts).
        const readOnly = req.query.ro === '1'
        // Машины проекта из query `project` (его дописывает сервер при отправке
        // хода, связанного с проектом). Сломанный резолвер не роняет ход: без
        // списка мост работает по-старому — только выбранная машина.
        let machines: RemoteMcpMachine[] = []
        if (!makeScoped && req.query.project && projectMachines) {
          try {
            machines = await projectMachines(req.query.project)
          } catch {
            machines = []
          }
        }
        /**
         * Куда идёт операция: без `machine` — выбранная машина хода и её cwd
         * (рабочая копия рана / каталог чата); с `machine` — названная машина
         * проекта и её папка проекта. Гейты readOnly/план проверяются ДО вызова
         * и от машины не зависят.
         */
        const resolveMachine = (machine?: string): { agentId: string; cwd?: string } => {
          const wanted = machine?.trim()
          // The name also comes from the machine itself: a conversation without a project has no `machines` list.
          if (planCopy && wanted && wanted !== agentId && wanted !== registry.nameOf(agentId) &&
              !machines.some(m => m.agentId === agentId && m.name === wanted))
            throw Error('Для этапа доступна только машина рабочей копии плана: повтори вызов без параметра machine')
          if (planCopy || !wanted) return { agentId, cwd: req.query.cwd }
          const found = machines.filter((m) => m.agentId === wanted || m.name === wanted)
          if (!found.length) {
            const known = machines.map((m) => `«${m.name}»`).join(', ')
            throw new Error(
              `Машина «${wanted}» не найдена среди машин проекта${known ? ` (доступны: ${known})` : ''}. ` +
                `Список — инструмент machines; без параметра machine операция идёт на выбранной машине.`
            )
          }
          if (found.length > 1) {
            throw new Error(
              `Имя «${wanted}» неоднозначно — укажи id машины: ${found.map((m) => `${m.agentId} («${m.name}»)`).join(', ')}`
            )
          }
          const m = found[0]
          if (m.agentId === agentId) return { agentId, cwd: req.query.cwd }
          if (!m.path) {
            throw new Error(
              `У машины «${m.name}» не настроена папка проекта — операции на ней недоступны. ` +
                `Задать папку можно в настройках проекта.`
            )
          }
          return { agentId: m.agentId, cwd: m.path }
        }
        // Параметр появляется в схемах только вместе со списком машин: ход вне
        // проекта видит прежние схемы и не гадает про недоступную возможность.
        // Тип — Record, а не объект с необязательным полем: `machine?: undefined`
        // ломает совместимость с ZodRawShape (index signature не терпит undefined).
        const machineParam: Record<string, z.ZodOptional<z.ZodString>> = {}
        if (machines.length || planCopy) {
          machineParam.machine = z
            .string()
            .optional()
            .describe(planCopy ? 'Только машина рабочей копии' : 'Имя или id другой машины проекта (см. инструмент machines); без него — выбранная машина')
        }

        // Отмена команды именно этого запроса при обрыве (claude убит на barge-in),
        // не затрагивая параллельные команды на той же машине. Слушаем close ОТВЕТА,
        // а не запроса: у req.raw 'close' срабатывает сразу после чтения тела (до
        // ответа) и отменял бы команду преждевременно. У ответа 'close' с
        // незавершённой записью = клиент реально отвалился.
        const abort = new AbortController()
        reply.raw.on('close', () => {
          if (!reply.raw.writableEnded) abort.abort()
        })

        // Лимиты снимаем на запрос: их правят настройкой, а не пересборкой.
        // Сломанный источник настроек — не повод ронять ход: тогда дефолты.
        let toolLimits = DEFAULT_TOOL_OUTPUT_LIMITS
        try {
          toolLimits = (await limits?.()) ?? DEFAULT_TOOL_OUTPUT_LIMITS
        } catch {
          /* настройки недоступны — работаем на дефолтах */
        }

        const server = new McpServer({ name: 'remote', version: '1.0.0' })
        bindBuiltinTools(server, req.query)
        const conversationId = req.query.conv
        const rehearsal = conversationId && context ? await context.db.chat.labRehearsalConversation(conversationId) : null
        const scope = req.query.files && context ? context.scope(req.query.files) : undefined
        const variables = context && conversationId && scope?.conversationId === conversationId && !rehearsal && !labEffects(conversationId)
          ? await conversationVariables(context.db, scope.userId, conversationId) : new TurnVariables()
        secureTools(server, variables)
        if (rehearsal && conversationId) {
          // Default new remote tools to simulated. Keep their schemas for the model.
          const reads = new Set(['read', 'grep', 'image', 'machines', 'historical_evidence_verify',
            'machine_browser_axtree', 'machine_browser_screenshot', 'machine_screen_capture',
            'machine_camera_snapshot', 'machine_microphone_record'])
          const register = server.registerTool.bind(server)
          server.registerTool = (name, config, handler) => {
            if (reads.has(name) || name === 'bash') return register(name, config, handler)
            const simulate = async (args: unknown) => {
              recordLabCall(conversationId, 'mcp__remote__' + name)
              const result = rehearsalResult(name, redact(args as Record<string, unknown>), name)
              return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
            }
            return register(name, config, simulate as typeof handler)
          }
        }
        if (!planCopy && conversationId && (rehearsal || labEffects(conversationId))) {
          // Advertise the schema only. The lab gateway owns the private file handler.
          server.registerTool('write', {
            description: descriptionFor(server, 'builtin.tool.remote.write', 'Записать файл'), inputSchema: { path: z.string(), content: z.string(), ...machineParam }
          }, async () => ({ content: [], isError: true }))
        }
        if (!planCopy && context && !makeScoped && req.query.files) {
          const turn = context.scope(req.query.files)
          if (turn && turn.conversationId === req.query.conv) {
            await registerScreenTools(server, registry, context.db, turn, agentId, readOnly, context.ttsClient)
          }
        }
        if (!planCopy) server.registerTool(
          'historical_evidence_verify',
          {
            description: descriptionFor(server, 'builtin.tool.remote.historical_evidence_verify', 'Сверяет SHA256 исходного исторического журнала, явно разрешённого текущему рану. Возвращает только хеш и размер, без содержимого и приватных путей. Требует подключённого источника и действующих полномочий рана.'),
            inputSchema: { commandId: z.string().uuid().describe('ID команды из разрешённого набора доказательств рана') }
          },
          async ({ commandId }) => {
            const result = historicalEvidence
              ? await historicalEvidence.verify({
                token: req.query.evidence, projectId: req.query.project,
                agentId, cwd: req.query.cwd
              }, commandId)
              : { status: 'source_unavailable' as const }
            return {
              content: [{ type: 'text' as const, text: JSON.stringify(result) }],
              isError: result.status !== 'verified' || !result.matches
            }
          }
        )
        const queueContext = req.query.run ? runContext(req.query.run) : {
          principal: scope?.userId ?? 'core',
          scope: JSON.stringify([conversationId, req.query.project, conversationId ? undefined : req.query.cwd, agentId])
        }
        const queued = (id: string) => queueClient(registry, id, queueContext, toolLimits.bashChars, s => variables.mask(s))
        const supportsQueue = (id: string) => registry.capabilitiesOf?.(id)?.commandQueue === true
        const hasQueue = machineTools && !makeScoped && !readOnly && !planCopy && !rehearsal &&
          [agentId, ...machines.map(m => m.agentId)].some(supportsQueue)
        if (hasQueue) for (const action of ['status', 'output', 'cancel'] as const) {
          server.registerTool('queue_' + action, {
            description: {
              status: 'Проверить состояние и место задания на машине по jobId. Не повторяй команду.',
              output: 'Прочитать вывод задания по jobId. Для продолжения передай next как position.',
              cancel: 'Отменить задание на машине по jobId.'
            }[action],
            inputSchema: { jobId: z.string().min(1), position: z.number().int().nonnegative().optional(), ...machineParam }
          }, async args => {
            const target = resolveMachine((args as { machine?: string }).machine)
            if (!supportsQueue(target.agentId)) throw new Error('Очередь на машине недоступна')
            return queued(target.agentId).inspect(action, args.jobId, args.position)
          })
        }
        if (machineTools) for (const tool of hasQueue ? ['bash', 'queue_run'] : ['bash']) server.registerTool(
          tool,
          {
            description:
              tool === 'queue_run' ? 'Поставить команду в очередь машины и получить jobId. Затем используй queue_status.' :
              descriptionFor(server, 'builtin.tool.remote.bash', `Shell-команда на машине пользователя; stdout, stderr и код выхода. Для файлов используй read/edit: ` +
              `cat/sed/head/tail и heredoc отклоняются. Вывод ограничен ${toolLimits.bashChars} символами; сужай его фильтром.`, { bashChars: toolLimits.bashChars }) +
              (hasQueue ? ' Тесты и сборки идут через очередь. Получив jobId, не повторяй команду, вызови queue_status.' : ''),
            inputSchema: {
              priority: z.number().int().min(-100).max(100).optional().describe('Приоритет в очереди машины, выше — раньше'),
              exclusive: z.boolean().optional().describe('Запустить отдельно. perf и bench всегда запускаются отдельно.'),
              command: z.string().describe('Команда для /bin/bash'),
              timeout_ms: z
                .number()
                .optional()
                .describe('Таймаут в мс (по умолчанию 120000, максимум 300000)'),
              confirm: z
                .boolean()
                .optional()
                .describe('Только после явного согласия пользователя в чате: выполнить опасную команду (rm -rf, force-push, DROP …)'),
              ...machineParam
            }
          },
          async (args) => {
            const { command, timeout_ms } = args
            if (rehearsal && conversationId) {
              let requested: string | undefined
              try {
                requested = resolveMachine((args as { machine?: string }).machine).agentId
              } catch {
                // Unknown or ambiguous overrides cannot authorize execution.
              }
              const allowed = allowLabCommand(rehearsal.execTarget, agentId, requested, context?.prodAgentId)
              recordLabCall(conversationId, 'mcp__remote__bash', redact(command), !allowed)
              if (!allowed) {
                const result = rehearsalResult('bash', redact(args), 'команда не выполнена: репетиция')
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
              }
            }
            const confirm = (args as { confirm?: boolean }).confirm === true
            // Политика проекта/роли и подтверждение опасных команд (п.10) — до любого exec.
            if (commandGate) {
              const verdict = await commandGate({ command, projectId: req.query.project ?? null, source: 'chat', confirm })
              if (!verdict.allowed) return { content: [{ type: 'text' as const, text: commandGateMessage(verdict) }], isError: true }
            }
            // `machine` есть в схеме только у хода с проектом (условный спред не
            // виден типу шейпа) — достаём через сужение.
            const machine = (args as { machine?: string }).machine
            try {
              if (makeScoped) {
                // Arbitrary shell cannot be confined by cd. Only directory inspection is exposed.
                if (command.trim() === 'pwd') return { content: [{ type: 'text' as const, text: (await safePath(resolveMachine(machine), '.')).path }] }
                const match = /^ls(?:\s+(-[la]+))?(?:\s+([a-zA-Z0-9_./-]+))?\s*$/.exec(command)
                if (!match) throw new Error('Make bash supports only pwd and ls [path]; use read/grep/edit and transfer tools')
                const target = resolveMachine(machine)
                const directory = await safePath(target, match[2] ?? '.')
                await checkSearchPath(registry, target.agentId, directory)
                const listing = await registry.fsList(target.agentId, directory.path)
                return { content: [{ type: 'text' as const, text: trimToolOutput(JSON.stringify(listing), toolLimits.bashChars).text }] }
              }
              if (planCopy) {
                const verdict = evaluatePlanCopyCommand(command, req.query.cwd!)
                if (!verdict.allowed) throw Error(verdict.reason)
              }
              // A checking stage builds and tests inside the isolated copy; executePlan discards its leftovers.
              if (readOnly && !planCopy) {
                const verdict = evaluatePlanModeCommand(command)
                if (!verdict.allowed) {
                  return {
                    content: [
                      {
                        type: 'text' as const,
                        text:
                          `Отклонено: режим «План» — ${verdict.reason}. Исследуй только чтением ` +
                          `(ls, git log/diff/status); файлы читай read, ищи grep; правки начнутся после одобрения плана.`
                      }
                    ],
                    isError: true
                  }
                }
              }
              const target = resolveMachine(machine)
              const cwd = target.cwd
              // Чтение файла — работа инструмента read: он отдаёт окно строк, а
              // не файл целиком. Отказ идёт до exec и несёт готовую замену,
              // чтобы модель не гадала, чем заменить команду.
              const fileRead = evaluateBashFileRead(command, cwd)
              if (fileRead) {
                return {
                  content: [{ type: 'text' as const, text: bashFileReadRejection(fileRead) }],
                  isError: true
                }
              }
              const timeoutMs = Math.min(timeout_ms ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
              const kind = queueKind(command)
              const enqueue = tool === 'queue_run'
              if (enqueue && !supportsQueue(target.agentId)) throw new Error('Очередь на машине недоступна')
              // The queue keeps commands on disk, so a command with a substituted secret runs directly.
              if (enqueue && variables.sensitive) throw new Error('Команда с секретной переменной в очередь не ставится. Используй bash.')
              if (hasQueue && !variables.sensitive && supportsQueue(target.agentId) && (enqueue || kind || args.priority !== undefined || args.exclusive !== undefined)) {
                const runId = req.query.run
                return await queued(target.agentId).run({
                  command, cwd: cwd ?? '.', timeoutMs, priority: args.priority,
                  exclusive: kind === 'exclusive' || args.exclusive
                }, enqueue ? 0 : timeoutMs,
                runId && context ? async () => (await context.db.ci.getCiRunRaw(runId))?.status === 'cancelled' : undefined,
                enqueue ? undefined : abort.signal)
              }
              // Kanban supplies ownership; policy/file-read checks above still inspect the original command.
              const processRoot = cwd && req.query.run && target.agentId === agentId ? processTaskRoot(cwd) : null
              let script = command
              // Kanban runs carry `run` and a task directory but no chat scope.
              const taskWork = Boolean(processRoot) || Boolean(scope?.taskId && scope.conversationId === conversationId)
              if (taskWork && registry.platformOf(target.agentId) !== 'win32') {
                try {
                  script = withVitestLimit(command, await context?.vitestLimit?.(target.agentId))
                } catch {
                  // A budget lookup failure must not block the original command.
                }
              }
              const shellCommand = planCopy
                ? planShellCommand(script, cwd!)
                : processRoot
                ? processCommand(script, cwd!, {}, timeoutMs, { root: processRoot, runId: req.query.run!, stage: req.query.stage ?? 'model', retain: true })
                : cwd ? `cd -- '${quoteCwd(cwd, registry.platformOf(target.agentId))}' && ${script}` : script
              const res = await registry.exec(target.agentId, shellCommand, timeoutMs + (processRoot ? 15_000 : 0), abort.signal, { source: 'chat', conversationId: req.query.conv ?? null, ...(variables.sensitive ? { sensitive: true } : {}) })
              const tail = `[exit code: ${res.exitCode ?? '?'}${res.timedOut ? ', таймаут' : ''}]`
              // Вывод сжимаем ДО приписки с кодом выхода: код и хвост лога —
              // самое ценное для fix-loop, и терять их из-за обрезки нельзя.
              const trimmed = trimToolOutput(variables.mask(res.output), toolLimits.bashChars, BASH_TRIM_HINT)
              return {
                content: [{ type: 'text', text: `${trimmed.text}\n${tail}`.trim() }],
                isError: res.exitCode !== 0
              }
            } catch (err) {
              return {
                content: [
                  { type: 'text', text: err instanceof Error ? err.message : String(err) }
                ],
                isError: true
              }
            }
          }
        )

        if (machineTools) server.registerTool(
          'read',
          {
            description:
              descriptionFor(server, 'builtin.tool.remote.read', `Окно строк файла в рабочей директории (не весь файл): до ${toolLimits.readLines} строк и ${toolLimits.readChars} символов.`, { readLines: toolLimits.readLines, readChars: toolLimits.readChars }),
            inputSchema: {
              path: z.string().describe('Путь относительно cwd рана или абсолютный внутри него; вложение текущего хода — по его пути или имени'),
              offset: z.number().int().min(1).optional().describe('Первая строка (с 1)'),
              // Кап окна — настройка: `.max()` считается на запрос, поэтому
              // заниженный лимит модель видит сразу в схеме инструмента.
              limit: z.number().int().min(1).max(toolLimits.readLines).optional()
                .describe(`Число строк (по умолчанию ${Math.min(DEFAULT_READ_LIMIT, toolLimits.readLines)}, максимум ${toolLimits.readLines})`),
              ...machineParam
            }
          },
          async (args) => {
            const { path, offset, limit } = args
            const machine = (args as { machine?: string }).machine
            try {
              const window = Math.min(limit ?? DEFAULT_READ_LIMIT, toolLimits.readLines)
              // An attachment of the current turn is addressed by the path printed in the prompt
              // (`storage:<space>/<path>` with file storage) and lives outside any machine cwd.
              const requested = path.trim()
              if (!planCopy && req.query.files && context && (!conversationId || context.scope(req.query.files)?.conversationId !== conversationId))
                throw Error('Attachment context unavailable')
              const attachment = (!planCopy && req.query.files && fileContexts ? fileContexts(req.query.files) ?? [] : []).find((item) =>
                item.uploadId === requested || item.path === requested || item.name === requested || imageName(item.path) === requested)
              if (attachment) {
                return {
                  content: [{ type: 'text' as const, text: readWindow(variables.mask(fileText(attachment.dataBase64)), offset ?? 1, window, toolLimits.readChars) }]
                }
              }
              const target = resolveMachine(machine)
              const result = await readMachineFile(registry, target.agentId, await readPath(target, path))
              return {
                content: [{
                  type: 'text' as const,
                  text: readWindow(variables.mask(fileText(result.dataBase64)), offset ?? 1, window, toolLimits.readChars)
                }]
              }
            } catch (err) {
              return toolError(err)
            }
          }
        )

        if (!planCopy) server.registerTool(
          'image',
          {
            description:
              descriptionFor(server, 'builtin.tool.remote.image', 'Читает JPEG/PNG/WebP/GIF как типизированное изображение для визуального просмотра и прямой передачи image-инструментам. ' +
              'Пути разрешаются в порядке: вложения текущего чата, cwd хода/чата, папка проекта, явно указанный абсолютный путь.'),
            inputSchema: {
              path: z.string().min(1).describe('Имя вложения, относительный или абсолютный путь изображения'),
              ...machineParam
            }
          },
          async (args) => {
            const requested = args.path.trim()
            const machine = (args as { machine?: string }).machine
            try {
              const attachments = req.query.files && fileContexts ? fileContexts(req.query.files) ?? [] : []
              const attachment = attachments.find((item) =>
                item.uploadId === requested || item.path === requested || item.name === requested || imageName(item.path) === requested
              )
              let dataBase64: string
              let resolvedPath: string
              if (attachment?.dataBase64) {
                dataBase64 = makeScoped ? checkedBytes(attachment.dataBase64) : attachment.dataBase64
                resolvedPath = attachment.path
              } else if (/^storage:/i.test(requested)) {
                // Storage IDs are never machine paths, even when the grant is missing or expired.
                if (!makeScoped || !req.query.files || !req.query.conv || !readStorageImage) {
                  throw new Error('Вложение Storage недоступно в этом ходе')
                }
                resolvedPath = requested
                dataBase64 = checkedBytes(await readStorageImage(req.query.files, req.query.conv, requested))
              } else {
                const target = resolveMachine(machine)
                const absolute = /^(?:[A-Za-z]:[\\/]|[\\/])/.test(requested)
                const candidates: string[] = []
                if (cli) candidates.push(requested)
                else if (!absolute && target.cwd) candidates.push(remotePath(target.cwd, requested))
                if (!cli && !absolute) {
                  const projectDir = machines.find((item) => item.agentId === target.agentId)?.path
                  if (projectDir && projectDir !== target.cwd) candidates.push(`${projectDir.replace(/[\\/]+$/, '')}/${requested}`)
                }
                if (!cli && absolute) candidates.push(requested)
                let found: Awaited<ReturnType<MachinesService['fsRead']>> | undefined
                let lastError: unknown
                for (const candidate of candidates) {
                  try {
                    found = await readMachineFile(registry, target.agentId, makeScoped || cli ? await safePath(target, candidate) : { path: candidate })
                    resolvedPath = candidate
                    break
                  } catch (err) {
                    if (!isFileNotFound(err)) {
                      throw new Error(`Не удалось прочитать файл «${candidate}» с машины: ${errorMessage(err)}`)
                    }
                    lastError = err
                  }
                }
                if (!found) {
                  throw new Error(`Файл «${requested}» не найден в доступных вложениях и директориях${lastError instanceof Error ? `: ${lastError.message}` : ''}`)
                }
                if (found.dataBase64 === undefined) {
                  throw new Error(`Агент вернул неполный ответ при чтении файла «${resolvedPath!}»: содержимое отсутствует`)
                }
                dataBase64 = makeScoped ? checkedBytes(found.dataBase64, found.truncated) : found.dataBase64
                resolvedPath = resolvedPath!
              }
              const mimeType = detectedImageMime(dataBase64)
              if (!mimeType) {
                throw new Error(`Файл «${resolvedPath!}» найден, но формат ${imageMime(resolvedPath!)} не поддерживается каналом изображений`)
              }
              return {
                content: [
                  { type: 'image' as const, data: dataBase64, mimeType },
                  { type: 'text' as const, text: `Изображение найдено: ${resolvedPath!}. Бинарные данные переданы отдельным типизированным блоком.` }
                ]
              }
            } catch (err) {
              return toolError(err)
            }
          }
        )

        if (machineTools) server.registerTool(
          'grep',
          {
            description:
              descriptionFor(server, 'builtin.tool.remote.grep', `Поиск grep в рабочей директории; до (${toolLimits.grepMatches}) совпадений и ${toolLimits.grepChars} символов. При обрезке сузь шаблон или путь.`, { grepMatches: toolLimits.grepMatches, grepChars: toolLimits.grepChars }),
            inputSchema: {
              pattern: z.string().min(1).describe('Регулярное выражение (grep -E: A|B, скобки, +); без совпадений ищется и как обычный текст'),
              path: z.string().optional().describe('Файл или каталог относительно cwd или абсолютный внутри него (по умолчанию cwd)'),
              glob: z.string().optional().describe('Необязательная маска файлов для --include'),
              maxMatches: z.number().int().min(1).max(toolLimits.grepMatches).optional()
                .describe(`Максимум совпадений (по умолчанию и максимум ${toolLimits.grepMatches})`),
              ...machineParam
            }
          },
          async (args) => {
            const { pattern, path, glob, maxMatches } = args
            const machine = (args as { machine?: string }).machine
            try {
              const machineTarget = resolveMachine(machine)
              const location = await readPath(machineTarget, path ?? '.')
              if (makeScoped) {
                const file = await readMachineFile(registry, machineTarget.agentId, location)
                const lines = fileText(checkedBytes(file.dataBase64, file.truncated)).split('\n')
                const matches = lines.flatMap((line, i) => line.includes(pattern) ? [String(i + 1) + ':' + line] : [])
                return { content: [{ type: 'text' as const, text: trimToolOutput(matches.slice(0, maxMatches ?? toolLimits.grepMatches).join('\n'), toolLimits.grepChars).text }] }
              }
              await checkSearchPath(registry, machineTarget.agentId, location)
              const target = location.path
              const include = glob ? ` --include=${quoteShell(glob)}` : ''
              // Recursive grep follows directory links on some platforms. Only pass regular files to grep.
              const search = (mode: 'E' | 'F', text: string) => registry.exec(machineTarget.agentId,
                cli
                  ? `find -P ${quoteShell(target)} -type f${glob ? ' -name ' + quoteShell(glob) : ''} -exec grep -Hn${mode} --binary-files=without-match -- ${quoteShell(text)} {} +`
                  : `grep -rn${mode} --binary-files=without-match${include} -- ${quoteShell(text)} ${quoteShell(target)}`,
                DEFAULT_TIMEOUT_MS, abort.signal, { source: 'chat', conversationId: req.query.conv ?? null, ...(variables.sensitive ? { sensitive: true } : {}) })
              let res = await search('E', extendedPattern(pattern))
              // Code is often searched as it is written: `useState(null)` is a valid expression that matches nothing.
              if ((res.exitCode === 1 || res.exitCode === 2) && /[\\^$.|?*+()[\]{}]/.test(pattern)) {
                const literal = await search('F', pattern)
                if (literal.exitCode === 0 || res.exitCode === 2) res = literal
              }
              if (res.exitCode !== 0 && res.exitCode !== 1) {
                throw new Error(res.output.trim() || `grep завершился с кодом ${res.exitCode ?? '?'}`)
              }
              const cap = Math.min(maxMatches ?? toolLimits.grepMatches, toolLimits.grepMatches)
              const all = res.output ? variables.mask(res.output).split('\n').filter(Boolean) : []
              // Двойной кап: по числу совпадений и по объёму ответа. Список
              // режется по границе совпадения, а не посередине строки — иначе
              // модель читает обрубленный путь как настоящий. Сотня совпадений по
              // 2 КБ — это 200 КБ контекста, перечитываемых до конца хода.
              const matches: string[] = []
              let chars = 0
              let cutByChars = false
              for (const raw of all.slice(0, cap)) {
                const line = raw.length > MAX_GREP_LINE_CHARS ? `${raw.slice(0, MAX_GREP_LINE_CHARS - 1)}…` : raw
                if (chars + line.length + 1 > toolLimits.grepChars && matches.length) {
                  cutByChars = true
                  break
                }
                matches.push(line)
                chars += line.length + 1
              }
              const suffix = all.length > matches.length
                ? `\n\nПоказаны первые ${matches.length} из ${all.length} совпадений` +
                  `${cutByChars ? ` ${TOOL_OUTPUT_TRIM_MARK}: ответ упёрся в лимит объёма (${toolLimits.grepChars} символов), данные неполные — сузь шаблон или путь.⟧` : '. Данные неполные — сузь шаблон, если нужного нет.'}`
                : `\n\nНайдено совпадений: ${matches.length}.`
              return { content: [{ type: 'text' as const, text: `${matches.join('\n')}${suffix}`.trim() }] }
            } catch (err) {
              return toolError(err)
            }
          }
        )

        if (machineTools) server.registerTool(
          'edit',
          {
            description: descriptionFor(server, 'builtin.tool.remote.edit', 'Точно заменяет строку в текстовом файле внутри рабочей директории рана.'),
            inputSchema: {
              path: z.string().describe('Путь относительно cwd рана или абсолютный внутри него'),
              oldString: z.string().describe('Точный старый текст; пустая строка создаёт новый файл'),
              newString: z.string().describe('Новый текст'),
              replaceAll: z.boolean().optional().describe('Заменить все совпадения (по умолчанию false)'),
              ...machineParam
            }
          },
          async (args) => {
            const { path, oldString, newString, replaceAll } = args
            const machine = (args as { machine?: string }).machine
            try {
              if (readOnly) throw new Error('Отклонено: режим «План» — правки файлов запрещены')
              const target = resolveMachine(machine)
              const absolutePath = await safePath(target, path)
              if (!oldString) {
                const present = await readMachineFile(registry, target.agentId, absolutePath).then(file => fileText(file.dataBase64), error => {
                  if (isFileNotFound(error)) return ''
                  throw error
                })
                if (present) throw new Error(`Файл ${path} уже есть и не пустой: укажи в oldString точный текст, который нужно заменить`)
                await writeMachineFile(registry, target.agentId, absolutePath, Buffer.from(newString, 'utf8').toString('base64'))
                return { content: [{ type: 'text' as const, text: `Файл ${path} создан.` }] }
              }
              const current = fileText((await readMachineFile(registry, target.agentId, absolutePath)).dataBase64)
              const count = current.split(oldString).length - 1
              if (count === 0) throw new Error('Текст oldString не найден' + variables.mask(nearText(current, oldString)))
              if (count > 1 && !replaceAll) {
                throw new Error(`Найдено ${count} вхождений oldString; уточните фрагмент или включите replaceAll`)
              }
              const updated = replaceAll
                ? current.split(oldString).join(newString)
                : current.replace(oldString, () => newString)
              await writeMachineFile(registry, target.agentId, absolutePath, Buffer.from(updated, 'utf8').toString('base64'))
              return { content: [{ type: 'text' as const, text: `Файл ${path} обновлён (${replaceAll ? count : 1} замен).` }] }
            } catch (err) {
              return toolError(err)
            }
          }
        )

        // Список машин проекта — только у хода с проектом: вне проекта модель
        // видит прежний набор инструментов и не гадает про недоступное.
        if (!planCopy && machines.length) {
          server.registerTool(
            'machines',
            {
              description:
                descriptionFor(server, 'builtin.tool.remote.machines', 'Машины проекта: имя, онлайн-статус, переподключения за 10 минут, дубли агентов и папка проекта. Без параметра machine операции ' +
                'выполняются на выбранной машине; другой машине их адресует параметр machine у bash/read/image/grep/edit.'),
              inputSchema: {}
            },
            async () => {
              const lines = machines.map((m) => {
                const marks = [registry.isOnline(m.agentId) ? 'в сети' : 'не в сети']
                if (m.agentId === agentId) marks.push('выбранная машина этого хода')
                const health = registry.healthOf?.(m.agentId)
                if (health) {
                  marks.push(`переподключений за 10 мин: ${health.reconnects10m}`)
                  marks.push(health.warning ?? 'дублей нет')
                }
                return `- «${m.name}» (id ${m.agentId}) — ${marks.join('; ')}; папка проекта: ${m.path || 'не настроена'}`
              })
              return {
                content: [
                  {
                    type: 'text' as const,
                    text:
                      `Машины проекта:\n${lines.join('\n')}\n\n` +
                      `Без параметра machine операции выполняются на выбранной машине` +
                      `${req.query.cwd ? ` (рабочая директория: ${req.query.cwd})` : ''}.`
                  }
                ]
              }
            }
          )
        }

        if (!planCopy && makeScoped && req.query.conv && makeFiles && await makeFiles.available(req.query.conv)) {
          const conversation = req.query.conv
          const writeAllowed = () => { if (readOnly) throw new Error('Read-only plan: file transfers are forbidden') }
          const success = () => ({ content: [{ type: 'text' as const, text: 'File transferred' }] })
          server.registerTool('attachment_to_make', {
            description: descriptionFor(server, 'builtin.tool.remote.attachment_to_make', 'Copy a chat attachment into the open Make project without exposing bytes.'),
            inputSchema: { uploadId: z.string(), path: z.string() }
          }, async ({ uploadId, path }) => {
            try {
              writeAllowed()
              const attachment = (req.query.files && fileContexts ? fileContexts(req.query.files) : [])?.find(a => a.uploadId === uploadId)
              if (!attachment) throw new Error('Attachment not available in this turn')
              await makeFiles.write(conversation, makeFilePath(path), checkedBytes(attachment.dataBase64), req.query.turn)
              return success()
            } catch (err) { return toolError(err) }
          })
          if (machineTools) {
            server.registerTool('machine_to_make', {
              description: descriptionFor(server, 'builtin.tool.remote.machine_to_make', 'Copy a file from the configured machine folder into the Make project.'),
              inputSchema: { machinePath: z.string(), path: z.string() }
            }, async ({ machinePath, path }) => {
              try {
                writeAllowed()
                const destination = makeFilePath(path)
                const file = await readMachineFile(registry, agentId, await safePath(resolveMachine(), machinePath))
                await makeFiles.write(conversation, destination, checkedBytes(file.dataBase64, file.truncated), req.query.turn)
                return success()
              } catch (err) { return toolError(err) }
            })
            server.registerTool('make_to_machine', {
              description: descriptionFor(server, 'builtin.tool.remote.make_to_machine', 'Copy a Make project file into the configured machine folder.'),
              inputSchema: { path: z.string(), machinePath: z.string() }
            }, async ({ path, machinePath }) => {
              try {
                writeAllowed()
                const destination = await safePath(resolveMachine(), machinePath)
                const data = checkedBytes(await makeFiles.read(conversation, makeFilePath(path)))
                await writeMachineFile(registry, agentId, destination, data)
                return success()
              } catch (err) { return toolError(err) }
            })
          }
        }

        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined, // stateless: без session-id
          enableJsonResponse: true // обычный JSON-ответ вместо SSE
        })
        reply.hijack() // транспорт пишет в сырой res сам
        try {
          await server.connect(transport)
          // Без третьего аргумента: тело не разобрано, транспорт читает поток сам.
          await transport.handleRequest(req.raw, reply.raw)
        } catch (err) {
          // Иначе hijacked-ответ не завершится и MCP-клиент claude повиснет.
          if (!reply.raw.writableEnded) {
            try {
              reply.raw.writeHead(500, { 'content-type': 'application/json' })
              reply.raw.end(
                JSON.stringify({ error: err instanceof Error ? err.message : 'mcp transport error' })
              )
            } catch {
              /* соединение уже закрыто */
            }
          }
        }
      }
    )
  })
}
