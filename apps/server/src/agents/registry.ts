import { maskGithubSecrets } from '../github/security.js'
import type { AgentCapabilities, FsOp, AgentInstance, AgentHealth, AgentDuplicate } from '@voicechat/shared'
import { MediaFailure } from './mediaError.js'
import { DEFAULT_AGENT_POLICY, mediaNotice, allowsRemoteMedia, type RemoteMediaCommand, type RemoteMediaResult, type RemoteMediaResponse, allowsRemoteScreen, type RemoteScreenCommand, type RemoteScreenResponse, type RemoteScreenResult, type AgentPolicy, type ServerToAgent, screenNotice } from '@voicechat/shared'
import type { AgentUninstallReport, AgentUninstallResult, GitRunRequest, GitRunResult, GitRunResponseMessage } from '@voicechat/shared'
import { parseWindowStatus, supportsWindowEnsure, type AgentWindowFrame, type AgentWindowStatus, type WindowRunnerRelease } from './browserWindowProtocol.js'
import { CoreTunnel } from './coreTunnel.js'
import type { VpnService, VpnEnvironment } from '../machines/vpn/service.js'
import { vpnAddress } from '../machines/vpn/telemetry.js'
import type { LinkManager } from './linkManager.js'
import type { EnvironmentLinkInput } from '../db/repos/environments.js'
// In-memory реестр подключённых машин-агентов и выполнение команд на них.
// Не зависит от ws: сокет — минимальный интерфейс {send, close} (тестируемо).

import { randomUUID } from 'node:crypto'
import { sanitizeVpnObservation, type VpnAgentRequest, type VpnObservation } from '@sislexa/agent-contracts'
import { UPDATE_FAILURE_CODES, UPDATE_FAILURE_STAGES, type AgentToServer, type AgentUpdateResult } from '@voicechat/shared'
import { AGENT_UPDATE_PHASES, type AgentUpdateProgress, type AgentUpdateStatus, DEV_PROCESS_RESPONSE_TYPES, type DevProcessMethod, type DevProcessResponseMessage, type DevProcessRpc } from '@voicechat/shared'
import { compareVersions, evaluateAgentCommand, isToolAllowed, requiredVersion, AGENT_VERSION, type AgentHttpRequest, type AgentHttpResponse, type AgentImageHost, type AgentTelemetry, type FsResult, type GitAccessRequest, type GitAccessResult, type MachineCommandRecord, type MachineCommandSource } from '@sislexa/agent-contracts'

/** Минимальный интерфейс сокета агента (реальный ws.WebSocket ему соответствует). */
export interface AgentSocket {
  send(data: string): void
  close(code?: number): void
  /** Bytes queued for sending (ws.WebSocket); drives tunnel relay backpressure. */
  readonly bufferedAmount?: number
}

export interface ExecResult {
  exitCode: number | null
  output: string
  timedOut: boolean
}

/** События PTY, уходящие клиенту (подмножество ServerMessage). */
export type PtyEvent =
  | { t: 'pty.output'; ptyId: string; data: string }
  | { t: 'pty.exit'; ptyId: string; exitCode: number | null }
  | { t: 'pty.error'; ptyId: string; message: string }

/** Активная PTY-сессия: процесс живёт независимо от браузерской подписки. */
interface PtySession {
  agentId: string
  emit: ((e: PtyEvent) => void) | null
  output: string[]
  outputBytes: number
  /** Таймер простоя: тикает, пока к сеансу никто не подписан. */
  idleTimer: NodeJS.Timeout | null
  /** Последний живой контекст сессии (cwd/foreground/altScreen) — для консоли с ассистентом. */
  context: import('@voicechat/shared').PtyContext | null
  /** Таймер простоя по вводу (политика ptyIdleMinutes) — тикает и при подписанном браузере. */
  inputIdleTimer: NodeJS.Timeout | null
  /** Набираемая строка (по нажатиям) — чтобы поймать `sudo …` перед Enter. */
  line: string
  /** Команда с sudo ждёт подтверждения y/N; Enter к shell ещё не ушёл. */
  pendingSudo: string | null
}

/** Кап кольцевого буфера PTY: достаточно для восстановления экрана, но без роста памяти. */
const PTY_OUTPUT_CAP_BYTES = 200 * 1024
/**
 * Сколько сеанс живёт без подписчика: вкладку закрыли/браузер отвалился, и через
 * это время shell убивается сам, иначе забытые PTY копились бы до перезапуска.
 */
const PTY_IDLE_TTL_MS = 30 * 60_000
/** Кап буфера вывода одной команды — результат уходит в контекст модели. */
const OUTPUT_CAP_BYTES = 200 * 1024
/** Запас серверного страховочного таймаута сверх таймаута агента. */
const GUARD_EXTRA_MS = 10_000
/**
 * Таймаут файловой операции проводника. 30 секунд оставляют запас на чтение и
 * base64-передачу файла максимального разрешённого размера (32 MiB) по WS.
 */
export const FS_TIMEOUT_MS = 30_000
/** Сообщение, когда агент не ответил на fs-операцию (частая причина — устаревший агент). */
const FS_NO_REPLY = `Машина не ответила на файловую операцию за ${FS_TIMEOUT_MS / 1000} с. Возможно, агент устарел — обновите его на машине.`

/** Ошибка fs.error агента с машиночитаемым кодом Node.js (ENOENT, EACCES и т. п.). */
export class AgentFsError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message)
    this.name = 'AgentFsError'
  }
}

interface PendingExec {
  reconnectTimer?: NodeJS.Timeout
  agentId: string
  chunks: string[]
  bytes: number
  truncated: boolean
  timer: NodeJS.Timeout
  resolve(result: ExecResult): void
  reject(err: Error): void
  /** Стриминговый режим: каждый chunk уходит сюда, не копится в буфере. */
  onChunk?: (data: string) => void
}

interface PendingGitAccess {
  agentId: string
  timer: NodeJS.Timeout
  resolve(result: GitAccessResult): void
  reject(error: Error): void
}

interface PendingFs {
  agentId: string
  timer: NodeJS.Timeout
  resolve(result: FsResult): void
  reject(err: Error): void
}

interface PendingHttp {
  agentId: string
  timer: NodeJS.Timeout
  resolve(response: AgentHttpResponse): void
  reject(err: Error): void
}

/** Таймаут loopback HTTP-моста: чуть больше 10-секундного лимита агента. */
export const HTTP_PROXY_REPLY_TIMEOUT_MS = 15_000

const LIVE_WINDOW = 45_000
const HEALTH_WINDOW = 600_000

interface ConnectionHistory {
  reconnects: number[]
  replacements: number[]
  blockedUntil: number
  winnerId?: string
  warning?: string
  duplicateUntil: number
  refresh?: ReturnType<typeof setTimeout>
}

function notifyDuplicate(socket: AgentSocket, action: AgentDuplicate['action'], other: AgentInstance, version: string): void {
  try {
    socket.send(JSON.stringify({ t: 'agent.duplicate', action, other: { ...other, version } } satisfies AgentDuplicate))
  } catch { /* A failed notification must not prevent closing the loser. */ }
}

function challengerWins(current: AgentInstance, version: string, next: AgentInstance, nextVersion: string): boolean {
  const priority = Number(next.role === 'service') - Number(current.role === 'service')
  return (priority || compareVersions(nextVersion, version) || current.startedAt - next.startedAt) > 0
}

interface OnlineAgent {
  capabilities?: AgentCapabilities
  instance?: AgentInstance
  lastActivity: number
  name: string
  socket: AgentSocket
  policy: AgentPolicy
  /** Версия подключённого агента (legacy без рапорта → '0.1.0'). */
  version: string
  imageHost?: AgentImageHost
}

interface TunnelSession {
  id: string
  sourceAgentId: string
  targetAgentId: string
  targetPort: number
  localPort: number | null
  resolve?: (port: number) => void
  reject?: (error: Error) => void
  timer: NodeJS.Timeout
  idleTimer?: NodeJS.Timeout
  persistent?: boolean
  /** Serializes frame handling of this tunnel (see handleMessage). */
  queue?: Promise<void>
  /** Connections whose producer Core paused because the receiving agent socket is backlogged. */
  relayPaused?: Map<string, { producer: string; consumer: string }>
  /** Connections whose producer the receiving agent paused (relayed tunnel.pause). */
  peerPaused?: Set<string>
  relayTimer?: NodeJS.Timeout
  /** Called for every tunnel frame with its type; callers may cache only data frames. */
  authorize: (frame: string) => Promise<boolean>
  onClose?: () => void
}
const TUNNEL_START_TIMEOUT_MS = 10_000
const TUNNEL_IDLE_TTL_MS = 30 * 60_000
/**
 * Core relays tunnel data between two agent sockets. A fast producer (a LAN snapshot server) and a
 * slow consumer link would otherwise queue the whole stream in Core memory, so Core pauses the
 * producer above the high-water mark and resumes it once the consumer socket drains.
 */
export const TUNNEL_RELAY_HIGH_WATER_MARK = 8 * 1024 * 1024
export const TUNNEL_RELAY_LOW_WATER_MARK = 2 * 1024 * 1024
const TUNNEL_RELAY_POLL_MS = 25

export type { AgentUpdateStatus } from '@voicechat/shared'

const updateResultCodes = new Set<string>([
  ...UPDATE_FAILURE_CODES, 'rate_limited', 'not_available_in_portable',
  'embedded', 'exec_running', 'git_running', 'terminal_open'
])

function validTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15
}

function updateDiagnostics({ code, count, lastFailure, nextRetryAt }: AgentUpdateResult) {
  const fields: Pick<AgentUpdateStatus, 'code' | 'count' | 'lastFailure' | 'nextRetryAt'> = {}
  if (code && updateResultCodes.has(code)) fields.code = code
  if (count !== undefined && Number.isSafeInteger(count) && count >= 0) fields.count = count
  if (lastFailure && UPDATE_FAILURE_CODES.includes(lastFailure.code) &&
      UPDATE_FAILURE_STAGES.includes(lastFailure.stage) && validTimestamp(lastFailure.at)) {
    fields.lastFailure = { code: lastFailure.code, stage: lastFailure.stage, at: lastFailure.at }
  }
  if (validTimestamp(nextRetryAt)) fields.nextRetryAt = nextRetryAt
  return fields
}

/** Кто и откуда запустил команду — попадает в журнал команд машины. */
export interface ExecMeta { sensitive?: boolean; source: MachineCommandSource; userId?: string; conversationId?: string | null }

export class AgentRegistry {
  private readonly handoffs = new Map<string,{agentId:string;resolve:(status:'switched'|'failed')=>void}>()
  switchOperator(agentId:string, request:{serverUrl:string;token:string;timeoutMs:number}): Promise<'switched'|'failed'> {
    const agent=this.online.get(agentId)
    if(!agent) return Promise.reject(new Error('Agent is offline'))
    const requestId=this.newId()
    return new Promise(resolve=>{
      const timer=setTimeout(()=>{this.handoffs.delete(requestId);resolve('failed')},request.timeoutMs+5000)
      this.handoffs.set(requestId,{agentId,resolve:status=>{clearTimeout(timer);this.handoffs.delete(requestId);resolve(status)}})
      agent.socket.send(JSON.stringify({t:'agent.switchOperator',requestId,...request}))
    })
  }

  private readonly uninstalls = new Map<string, { agentId: string; finish: (report: AgentUninstallReport | Error) => void }>()
  /** The agent answers after its files are gone and leaves right away; losing it earlier is a failure. */
  uninstallAgent(agentId: string, timeoutMs = 60_000): Promise<AgentUninstallReport> {
    const agent = this.online.get(agentId)
    if (!agent) return Promise.reject(new Error('agent_offline'))
    const requestId = this.newId()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.uninstalls.get(requestId)?.finish(new Error('uninstall_timeout')), timeoutMs)
      this.uninstalls.set(requestId, { agentId, finish: report => {
        clearTimeout(timer)
        this.uninstalls.delete(requestId)
        if (report instanceof Error) reject(report)
        else resolve(report)
      } })
      agent.socket.send(JSON.stringify({ t: 'agent.uninstall', requestId } satisfies ServerToAgent))
    })
  }

  private readonly online = new Map<string, OnlineAgent>()
  private readonly pending = new Map<string, PendingExec>()
  private readonly pendingFs = new Map<string, PendingFs>()
  private readonly pendingHttp = new Map<string, PendingHttp>()
  private readonly pendingWindows = new Map<string, { agentId: string; timer: NodeJS.Timeout; finish: (status: AgentWindowStatus) => void }>()
  private readonly windowListeners = new Set<(agentId: string, status: AgentWindowStatus) => void>()
  onBrowserWindowStatus(cb: (agentId: string, status: AgentWindowStatus) => void): () => void {
    this.windowListeners.add(cb)
    return () => { this.windowListeners.delete(cb) }
  }
  async ensureBrowserWindow(agentId: string, release: WindowRunnerRelease): Promise<AgentWindowStatus> {
    const agent = this.online.get(agentId)
    if (!agent || !supportsWindowEnsure(agent.version, agent.policy)) throw new Error('browser_window_unsupported')
    return new Promise(resolve => {
      const requestId = this.newId()
      const finish = (status: AgentWindowStatus) => {
        if (status.state === 'ready' || status.state === 'error') {
          clearTimeout(timer)
          this.pendingWindows.delete(requestId)
          resolve(status)
        }
        for (const listener of this.windowListeners) { try { listener(agentId, status) } catch { /* isolate subscribers */ } }
      }
      const timer = setTimeout(() => finish({ state: 'error', message: 'browser_window_timeout' }), 10 * 60_000)
      timer.unref?.()
      this.pendingWindows.set(requestId, { agentId, timer, finish })
      try { agent.socket.send(JSON.stringify({ t: 'browserWindow.ensure', requestId, ...release })) }
      catch { finish({ state: 'error', message: 'machine_unavailable' }) }
    })
  }
  private readonly pendingGitAccess = new Map<string, PendingGitAccess>()
  private readonly pendingQueue = new Map<string, {
    agentId: string
    finish(result?: unknown, error?: string): void
  }>()

  async queue(agentId: string, context: import('@sislexa/agent-contracts').QueueContext, action: import('@sislexa/agent-contracts').QueueAction): Promise<unknown> {
    const agent = this.online.get(agentId)
    if (!agent?.capabilities?.commandQueue) throw new Error('Command queue unavailable')
    const requestId = randomUUID()
    return new Promise((resolve, reject) => {
      const finish = (result?: unknown, error?: string) => {
        clearTimeout(timer)
        this.pendingQueue.delete(requestId)
        if (error || result === undefined) reject(new Error(error || 'Unknown queue result'))
        else resolve(result)
      }
      const timer = setTimeout(() => finish(undefined, 'Unknown queue result'), action.action === 'wait' ? (action.waitMs ?? 20_000) + 5000 : 5000)
      this.pendingQueue.set(requestId, { agentId, finish })
      try {
        agent.socket.send(JSON.stringify({ ...action, context, requestId, t: 'queue.request' } satisfies ServerToAgent))
      } catch {
        finish(undefined, 'Command queue unavailable')
      }
    })
  }

  private readonly pendingMedia = new Map<string, {
    agentId: string
    command: RemoteMediaCommand['t']
    audio?: boolean
    finish(result?: RemoteMediaResult, error?: string | MediaFailure): void
  }>()

  remoteMedia(agentId: string, command: RemoteMediaCommand): Promise<RemoteMediaResult> {
    const agent = this.online.get(agentId)
    if (!agent) return Promise.reject(new Error('agent_offline'))
    const audio = command.t === 'media.recordVideo' ? command.audio : undefined
    if (!allowsRemoteMedia(agent.policy.remoteMedia, command.t, audio)) {
      return Promise.reject(new Error('media_forbidden'))
    }
    if (command.t === 'media.recordVideo' && agent.capabilities?.mediaRecordVideo !== true) {
      return Promise.reject(new Error('video_unsupported'))
    }
    const requestId = this.newId()
    return new Promise((resolve, reject) => {
      const finish = (result?: RemoteMediaResult, error?: string | MediaFailure) => {
        clearTimeout(timer)
        this.pendingMedia.delete(requestId)
        if (result && !error) resolve(result)
        else reject(error instanceof MediaFailure ? error : new Error(error ?? 'media_failed'))
      }
      const timer = setTimeout(() => finish(undefined, 'media_timeout'), 60_000)
      this.pendingMedia.set(requestId, { agentId, command: command.t, audio, finish })
      try {
        agent.socket.send(JSON.stringify({ ...command, requestId }))
      } catch {
        finish(undefined, 'agent_offline')
      }
    })
  }

  private readonly pendingScreen = new Map<string, {
    agentId: string
    command: RemoteScreenCommand['t']
    finish(result?: RemoteScreenResult, error?: string): void
  }>()

  remoteScreen(agentId: string, command: RemoteScreenCommand): Promise<RemoteScreenResult> {
    const agent = this.online.get(agentId)
    if (!agent) return Promise.reject(new Error('agent_offline'))
    if (!allowsRemoteScreen(agent.policy.remoteScreen, command.t)) {
      return Promise.reject(new Error('screen_forbidden'))
    }
    const requestId = this.newId()
    return new Promise((resolve, reject) => {
      const finish = (result?: RemoteScreenResult, error?: string) => {
        clearTimeout(timer)
        this.pendingScreen.delete(requestId)
        if (result && !error) resolve(result)
        else reject(new Error(error ?? 'screen_failed'))
      }
      const timer = setTimeout(() => finish(undefined, 'screen_timeout'), 60_000)
      this.pendingScreen.set(requestId, { agentId, command: command.t, finish })
      try {
        agent.socket.send(JSON.stringify({ ...command, requestId }))
      } catch {
        finish(undefined, 'agent_offline')
      }
    })
  }

  private readonly pendingGitRun = new Map<string, { agentId: string; secret: string; timer: NodeJS.Timeout; resolve: (v: GitRunResult) => void; reject: (e: Error) => void }>()
  // Dev stand processes (dev-lane-v1): start waits for dependencies and readiness on the agent.
  private readonly pendingDev = new Map<string, { agentId: string; method: DevProcessMethod; timer: NodeJS.Timeout; resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private readonly pendingVpn = new Map<string, { agentId: string; timer: NodeJS.Timeout; resolve: (o: VpnObservation) => void; reject: (e: Error) => void }>()
  private readonly ptys = new Map<string, PtySession>()
  private readonly telemetry = new Map<string, AgentTelemetry>()
  // Kept across reconnects: an applied update restarts the agent, so the result outlives the connection.
  private readonly updateStatuses = new Map<string, AgentUpdateStatus>()
  private readonly coreTunnels = new Map<string, { agentId: string; stream: CoreTunnel }>()
  private readonly tunnels = new Map<string, TunnelSession>()
  private readonly newId: () => string
  private readonly changeListeners = new Set<() => unknown>()
  /** Подписчики изменений PTY-сессий (старт, выход, контекст) — зеркало отдельного процесса ядра. */
  private readonly ptyListeners = new Set<() => void>()

  /** Сколько ждать возврата офлайн-машины перед отказом (0 — отказывать сразу, как раньше). */
  readonly offlineGraceMs: number
  private readonly onlineWaiters = new Map<string, Set<() => void>>()

  constructor(deps: { newId?: () => string; offlineGraceMs?: number } = {}) {
    this.newId = deps.newId ?? (() => randomUUID())
    this.offlineGraceMs = Math.max(0, deps.offlineGraceMs ?? 0)
  }

  /**
   * Ждёт, пока машина выйдет в сеть (агент переподключается после рестарта за секунды).
   * true — в сети (сразу или дождались), false — таймаут. Так команда/сохранение из чата
   * не падает «Не удалось сохранить» на первом же обрыве соединения.
   */
  waitForOnline(agentId: string, timeoutMs = this.offlineGraceMs): Promise<boolean> {
    if (this.online.has(agentId)) return Promise.resolve(true)
    if (timeoutMs <= 0) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      const waiters = this.onlineWaiters.get(agentId) ?? new Set<() => void>()
      this.onlineWaiters.set(agentId, waiters)
      const timer = setTimeout(() => { waiters.delete(done); resolve(false) }, timeoutMs)
      const done = (): void => { clearTimeout(timer); waiters.delete(done); resolve(true) }
      waiters.add(done)
    })
  }
  private offlineError(_agentId: string): Error {
    return new Error(this.offlineGraceMs > 0 ? `Машина не в сети (ждали ${Math.round(this.offlineGraceMs / 1000)} с)` : 'Машина не в сети')
  }

  private readonly histories = new Map<string, ConnectionHistory>()

  noteActivity(agentId: string, socket: AgentSocket): void {
    const current = this.online.get(agentId)
    if (current?.socket === socket) current.lastActivity = Date.now()
  }

  healthOf(agentId: string): AgentHealth {
    const history = this.histories.get(agentId)
    const now = Date.now()
    const duplicate = !!history && history.duplicateUntil > now
    return {
      reconnects10m: history?.reconnects.filter(at => at > now - HEALTH_WINDOW).length ?? 0,
      duplicate,
      ...(duplicate ? { warning: history.warning } : {})
    }
  }

  // Refresh pushed lists and the remote machines mirror as entries age out.
  private scheduleHealthRefresh(agentId: string, history: ConnectionHistory): void {
    clearTimeout(history.refresh)
    const now = Date.now()
    history.reconnects = history.reconnects.filter(at => at > now - HEALTH_WINDOW)
    const first = history.reconnects[0]
    const expiry = Math.min(first === undefined ? Infinity : first + HEALTH_WINDOW,
      history.duplicateUntil > now ? history.duplicateUntil : Infinity)
    if (!this.changeListeners.size || !Number.isFinite(expiry)) return
    history.refresh = setTimeout(() => {
      this.scheduleHealthRefresh(agentId, history)
      this.emitChange()
    }, expiry - now)
    history.refresh.unref()
  }

  register(
    agentId: string,
    name: string,
    socket: AgentSocket,
    policy: AgentPolicy = DEFAULT_AGENT_POLICY,
    version = '0.1.0',
    imageHost?: AgentImageHost,
    instance?: AgentInstance,
    capabilities?: AgentCapabilities
  ): { accepted: boolean; incident?: string } {
    const now = Date.now()
    const prev = this.online.get(agentId)
    const existing = this.histories.get(agentId)
    const history: ConnectionHistory = existing ?? { reconnects: [], replacements: [], blockedUntil: 0, duplicateUntil: 0 }
    this.histories.set(agentId, history)
    const live = prev && now - prev.lastActivity < LIVE_WINDOW
    const distinct = live && prev.instance?.instanceId !== instance?.instanceId
    const blocked = now < history.blockedUntil && (!instance || instance.instanceId !== history.winnerId)
    let incident: string | undefined
    if (distinct && prev.instance && instance) {
      const wins = !blocked && challengerWins(prev.instance, prev.version, instance, version)
      notifyDuplicate(prev.socket, wins ? 'exit' : 'stay', instance, version)
      notifyDuplicate(socket, wins ? 'stay' : 'exit', prev.instance, prev.version)
      if (!blocked) {
        history.warning = `На машине два агента с одним токеном: pid ${prev.instance.pid}, ${instance.pid}`
        history.duplicateUntil = now + HEALTH_WINDOW
      }
      if (!wins) {
        socket.close(4009)
        if (!blocked) {
          this.scheduleHealthRefresh(agentId, history)
          this.emitChange()
        }
        return { accepted: false }
      }
    } else if (blocked) {
      socket.close(1013)
      return { accepted: false }
    }

    // Legacy peers cannot arbitrate. Count live replacements even without metadata.
    if (live && (!instance || !prev.instance || distinct)) {
      history.replacements = history.replacements.filter(at => at > now - 60_000)
      history.replacements.push(now)
      if (history.replacements.length > 5) {
        history.blockedUntil = now + 30_000
        history.winnerId = instance?.instanceId
        history.duplicateUntil = now + HEALTH_WINDOW
        incident = history.warning = `На машине два агента с одним токеном: pid ${prev.instance?.pid ?? '?'}, ${instance?.pid ?? '?'}`
        console.warn('[agent_duplicate]', agentId, incident)
      }
    }
    if (prev) {
      this.unregister(agentId, prev.socket)
      try {
        if (distinct && prev.instance && instance) prev.socket.close(4009)
        else prev.socket.close()
      } catch { /* Already closed. */ }
    }
    if (existing) history.reconnects.push(now)
    this.scheduleHealthRefresh(agentId, history)
    this.online.set(agentId, { name, socket, policy, version, capabilities, imageHost, instance, lastActivity: now })
    for (const p of this.pending.values()) {
      if (p.agentId !== agentId) continue
      clearTimeout(p.reconnectTimer)
      p.reconnectTimer = undefined
    }
    for (const done of this.onlineWaiters.get(agentId) ?? []) done()
    this.emitChange()
    return { accepted: true, incident }
  }

  /** Раздача картинок машиной (undefined — офлайн или агент её не умеет). */
  imageHostOf(agentId: string): AgentImageHost | undefined {
    return this.online.get(agentId)?.imageHost
  }

  /** Обновляет данные раздачи (порт/адреса меняются на живом соединении). */
  setImageHost(agentId: string, imageHost: AgentImageHost): void {
    const a = this.online.get(agentId)
    if (!a) return
    a.imageHost = imageHost
    this.emitChange()
  }

  capabilitiesOf(agentId: string): AgentCapabilities | undefined {
    return this.online.get(agentId)?.capabilities
  }

  /** Версия подключённого агента (undefined — офлайн). */
  versionOf(agentId: string): string | undefined {
    return this.online.get(agentId)?.version
  }

  /** Dispatch once per active handoff. A new request resets the previous attempt. */
  requestUpdate(agentId: string, version: string, sha256: string): AgentUpdateStatus {
    const agent = this.online.get(agentId)
    if (!agent) throw new Error('Машина не в сети')
    const previous = this.updateStatuses.get(agentId)
    // Coalesce double clicks and reconnects during the bounded download/check/handoff.
    if (previous?.status === 'updating' && Date.now() - previous.at < 150_000) return previous
    const next: AgentUpdateStatus = { status: 'updating', targetVersion: version, at: Date.now(), phases: [], message: '' }
    agent.socket.send(JSON.stringify({ t: 'agent.update', version, sha256 } satisfies ServerToAgent))
    this.updateStatuses.set(agentId, next)
    this.emitChange()
    return next
  }

  updateStatusOf(agentId: string): AgentUpdateStatus | undefined {
    return this.updateStatuses.get(agentId)
  }

  /** Последняя телеметрия онлайн-агента (undefined — нет данных/офлайн). */
  telemetryOf(agentId: string): AgentTelemetry | undefined {
    return this.telemetry.get(agentId)
  }

  /**
   * Платформа машины (`os.platform()` из последней телеметрии): 'win32' | 'linux' | …
   * undefined — телеметрия ещё не пришла (старый агент или первые секунды после
   * реконнекта). Нужно для MCP `bash`, чтобы правильно завернуть `cwd` под shell
   * машины (см. `mcp/remoteBashMcp.ts`).
   */
  platformOf(agentId: string): string | undefined {
    return this.telemetry.get(agentId)?.os.platform
  }

  /** Сохраняет свежую телеметрию агента и уведомляет подписчиков (пуш веб-клиенту). */
  private setTelemetry(agentId: string, t: AgentTelemetry): void {
    if (!this.online.has(agentId)) return
    const first = !this.telemetry.has(agentId)
    this.telemetry.set(agentId, t)
    this.emitChange()
    // Первая телеметрия после подключения — момент, когда известен homePath: сервер заводит каталог Sislexa по умолчанию.
    if (first) for (const cb of this.onlineListeners) { try { cb(agentId) } catch { /* слушатель не должен ронять реестр */ } }
  }

  private readonly onlineListeners = new Set<(agentId: string) => void>()
  /** Подписка «машина подключилась и прислала телеметрию». */
  onAgentReady(cb: (agentId: string) => Promise<void>): () => void {
    this.onlineListeners.add(cb)
    return () => { this.onlineListeners.delete(cb) }
  }

  /**
   * Проверяет, что версия агента достаточна для тула. Если нет — шлёт агенту
   * сигнал об обновлении и возвращает ошибку (иначе null). Офлайн — null
   * (это обработают проверки «не в сети» в exec/runFs).
   */
  private versionError(agentId: string, tool: string): Error | null {
    const a = this.online.get(agentId)
    if (!a || isToolAllowed(a.version, tool)) return null
    this.send(agentId, { t: 'agent.updateAvailable', version: AGENT_VERSION })
    return new Error(
      `Агент на «${a.name}» устарел (v${a.version}). Нужна ≥ v${requiredVersion(tool)}. ` +
        `Обновите приложение на машине (в трее — «Проверить обновления»).`
    )
  }

  isCurrentSocket(agentId: string, socket: AgentSocket): boolean {
    return this.online.get(agentId)?.socket === socket
  }

  /** Remove online state; transport loss preserves exec IDs briefly, explicit removal fails immediately. */
  unregister(agentId: string, socket?: AgentSocket): void {
    // A delayed close from a replaced connection must not evict its successor.
    if (socket && !this.isCurrentSocket(agentId, socket)) return
    for (const tunnel of this.coreTunnels.values()) if (tunnel.agentId === agentId) tunnel.stream.destroy(new Error('Machine disconnected'))
    for (const pending of this.pendingWindows.values()) if (pending.agentId === agentId) pending.finish({ state: 'error', message: 'machine_disconnected' })
    const had = this.online.delete(agentId)
    this.telemetry.delete(agentId)
    for (const tunnel of [...this.tunnels.values()]) if (tunnel.sourceAgentId === agentId || tunnel.targetAgentId === agentId) this.closeTunnel(tunnel.id)
    for (const [execId, p] of this.pending) {
      if (p.agentId !== agentId) continue
      const fail = (): void => {
        this.pending.delete(execId)
        clearTimeout(p.timer)
        p.reject(new Error('Машина отключилась во время выполнения команды'))
      }
      if (socket) {
        const configured = Number(process.env.VC_AGENT_EXEC_RECONNECT_GRACE_MS)
        const graceMs = Number.isFinite(configured) && configured >= 0 && configured <= 2_147_483_647 ? configured : 30_000
        // Never resend exec.start: a command may already have caused side effects.
        if (graceMs > 0) {
          p.reconnectTimer = setTimeout(fail, graceMs)
          p.reconnectTimer.unref?.()
          continue
        }
      }
      fail()
    }
    for (const p of this.pendingQueue.values()) {
      if (p.agentId === agentId) p.finish(undefined, 'Unknown queue result after disconnect')
    }
    for (const p of this.pendingMedia.values()) {
      if (p.agentId === agentId) p.finish(undefined, 'agent_offline')
    }
    for (const p of this.pendingScreen.values()) {
      if (p.agentId === agentId) p.finish(undefined, 'agent_offline')
    }
    for (const [requestId, p] of this.pendingGitRun) {
      if (p.agentId !== agentId) continue
      this.pendingGitRun.delete(requestId); clearTimeout(p.timer); p.reject(new Error('agent_offline'))
    }
    for (const [requestId, p] of this.pendingDev) {
      if (p.agentId !== agentId) continue
      this.pendingDev.delete(requestId); clearTimeout(p.timer); p.reject(new Error('machine_unavailable: agent disconnected'))
    }
    for (const [requestId, p] of this.pendingVpn) {
      if (p.agentId !== agentId) continue
      this.pendingVpn.delete(requestId); clearTimeout(p.timer); p.reject(new Error('offline'))
    }
    for (const [requestId, p] of this.pendingGitAccess) {
      if (p.agentId !== agentId) continue
      this.pendingGitAccess.delete(requestId)
      clearTimeout(p.timer)
      p.reject(new Error('Машина отключилась'))
    }
    for (const [opId, p] of this.pendingFs) {
      if (p.agentId !== agentId) continue
      this.pendingFs.delete(opId)
      clearTimeout(p.timer)
      p.reject(new Error('Машина отключилась'))
    }
    for (const [requestId, p] of this.pendingHttp) {
      if (p.agentId !== agentId) continue
      this.pendingHttp.delete(requestId)
      clearTimeout(p.timer)
      p.reject(new Error('Машина отключилась'))
    }
    let ptysClosed = false
    for (const [ptyId, sess] of this.ptys) {
      if (sess.agentId !== agentId) continue
      this.ptys.delete(ptyId)
      ptysClosed = true
      if (sess.idleTimer) clearTimeout(sess.idleTimer)
      try {
        sess.emit?.({ t: 'pty.error', ptyId, message: 'Машина отключилась' })
      } catch {
        /* слушатель не должен ронять реестр */
      }
    }
    if (had) {
      clearTimeout(this.histories.get(agentId)?.refresh)
      this.emitChange()
    }
    if (ptysClosed) this.emitPtyChange()
  }

  /** Обновляет политику онлайн-агента и шлёт её ему. */
  updatePolicy(agentId: string, policy: AgentPolicy): void {
    const agent = this.online.get(agentId)
    if (!agent) return
    for (const p of this.pendingScreen.values()) {
      if (p.agentId === agentId && !allowsRemoteScreen(policy.remoteScreen, p.command)) {
        p.finish(undefined, 'screen_forbidden')
      }
    }
    for (const p of this.pendingMedia.values()) {
      if (p.agentId === agentId && !allowsRemoteMedia(policy.remoteMedia, p.command, p.audio)) {
        p.finish(undefined, 'media_forbidden')
      }
    }
    agent.policy = policy
    this.send(agentId, { t: 'agent.policy', policy, ...screenNotice(policy), ...mediaNotice(policy) })
  }

  /** Подписка на изменения онлайн-состава (register/unregister). */
  onChange(cb: () => unknown): () => void {
    const first = !this.changeListeners.size
    this.changeListeners.add(cb)
    if (first) {
      for (const [id, history] of this.histories) if (this.online.has(id)) this.scheduleHealthRefresh(id, history)
    }
    return () => this.changeListeners.delete(cb)
  }

  private emitChange(): void {
    for (const cb of this.changeListeners) {
      try {
        void Promise.resolve(cb()).catch(error => console.error('[agents] change listener failed:', error))
      } catch (error) {
        console.error('[agents] change listener failed:', error)
      }
    }
  }

  isOnline(agentId: string): boolean {
    return this.online.has(agentId)
  }

  onPtyChange(cb: () => void): () => void {
    this.ptyListeners.add(cb)
    return () => this.ptyListeners.delete(cb)
  }

  private emitPtyChange(): void {
    for (const cb of this.ptyListeners) {
      try { cb() } catch { /* слушатель не должен ронять реестр */ }
    }
  }

  /** Живые PTY-сессии: id, машина и последний контекст — для зеркала в отдельном процессе. */
  ptySnapshot(): Array<{ ptyId: string; agentId: string; context: import('@voicechat/shared').PtyContext | null }> {
    return [...this.ptys.entries()].map(([ptyId, sess]) => ({ ptyId, agentId: sess.agentId, context: sess.context }))
  }

  rename(agentId: string, name: string): void {
    const agent = this.online.get(agentId)
    if (agent) agent.name = name
    this.emitChange()
  }

  nameOf(agentId: string): string | undefined {
    return this.online.get(agentId)?.name
  }

  policyOf(agentId: string): AgentPolicy | undefined {
    return this.online.get(agentId)?.policy
  }

  onlineIds(): Set<string> {
    return new Set(this.online.keys())
  }

  /** Закрывает сокет агента (при удалении машины). */
  disconnect(agentId: string): void {
    const a = this.online.get(agentId)
    this.unregister(agentId)
    this.histories.delete(agentId)
    try {
      a?.socket.close()
    } catch {
      /* уже закрыт */
    }
  }

  /**
   * Выполняет команду на агенте: шлёт exec.start, копит вывод (с капом),
   * резолвится по exec.done/exec.error, дисконнекту или страховочному таймауту.
   * `signal` отменяет только эту команду (напр., оборвался HTTP-запрос claude).
   */
  /** Кто и откуда запустил команду — для журнала команд машины. */
  private readonly commandListeners = new Set<(rec: Omit<MachineCommandRecord, 'id'> & { output: string }) => void>()
  /** Подписка на завершённые команды; `output` — полный вывод (в журнал идёт только выдержка). */
  onCommand(cb: (rec: Omit<MachineCommandRecord, 'id'> & { output: string }) => Promise<void>): () => void {
    this.commandListeners.add(cb)
    return () => { this.commandListeners.delete(cb) }
  }
  private recordCommand(rec: Omit<MachineCommandRecord, 'id'> & { output: string }): void {
    for (const cb of this.commandListeners) { try { cb(rec) } catch { /* журнал не должен ронять exec */ } }
  }

  exec(
    agentId: string,
    command: string,
    timeoutMs: number,
    signal?: AbortSignal,
    meta?: ExecMeta
  ): Promise<ExecResult> {
    const startedAt = Date.now()
    const promise = this.online.has(agentId) || this.offlineGraceMs <= 0
      ? this.execInner(agentId, command, timeoutMs, signal)
      : this.waitForOnline(agentId).then((ok) => (ok ? this.execInner(agentId, command, timeoutMs, signal) : Promise.reject(this.offlineError(agentId))))
    // Never pass expanded commands or their output to command listeners.
    const base = { machineId: agentId, userId: meta?.userId ?? '', source: meta?.source ?? 'system', command: meta?.sensitive ? '[secret]' : command, startedAt, conversationId: meta?.conversationId ?? null } as const
    promise.then(
      (r) => this.recordCommand({ ...base, exitCode: r.exitCode, timedOut: r.timedOut, error: null, durationMs: Date.now() - startedAt, outputExcerpt: meta?.sensitive ? '' : r.output.slice(0, 500), output: meta?.sensitive ? '' : r.output }),
      (err: unknown) => this.recordCommand({ ...base, exitCode: null, timedOut: false, error: meta?.sensitive ? '[secret]' : err instanceof Error ? err.message : String(err), durationMs: Date.now() - startedAt, outputExcerpt: '', output: '' })
    )
    return promise
  }

  private execInner(
    agentId: string,
    command: string,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<ExecResult> {
    const agent = this.online.get(agentId)
    if (!agent) return Promise.reject(new Error('Машина не в сети'))
    if (signal?.aborted) return Promise.reject(new Error('Команда отменена'))
    const ve = this.versionError(agentId, 'exec')
    if (ve) return Promise.reject(ve)

    // Серверная проверка политики (первый барьер; агент проверяет ещё раз локально).
    const verdict = evaluateAgentCommand(agent.policy, command)
    if (!verdict.allowed) {
      return Promise.reject(new Error(`Запрещено политикой машины: ${verdict.reason}`))
    }

    const execId = this.newId()
    return new Promise<ExecResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        // Агент не ответил даже со своим таймаутом — считаем команду зависшей.
        this.pending.delete(execId)
        clearTimeout(entryRef.reconnectTimer)
        signal?.removeEventListener('abort', onAbort)
        this.send(agentId, { t: 'exec.cancel', execId })
        resolve({ exitCode: null, output: this.output(entryRef), timedOut: true })
      }, timeoutMs + GUARD_EXTRA_MS)
      // Отмена только этой команды (без затрагивания других на той же машине).
      const onAbort = (): void => {
        if (!this.pending.delete(execId)) return
        clearTimeout(entryRef.reconnectTimer)
        clearTimeout(timer)
        this.send(agentId, { t: 'exec.cancel', execId })
        reject(new Error('Команда отменена'))
      }
      const entryRef: PendingExec = {
        agentId,
        chunks: [],
        bytes: 0,
        truncated: false,
        timer,
        resolve: (r) => {
          clearTimeout(entryRef.reconnectTimer)
          signal?.removeEventListener('abort', onAbort)
          resolve(r)
        },
        reject: (e) => {
          clearTimeout(entryRef.reconnectTimer)
          signal?.removeEventListener('abort', onAbort)
          reject(e)
        }
      }
      this.pending.set(execId, entryRef)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.send(agentId, { t: 'exec.start', execId, command, timeoutMs })
    })
  }

  /**
   * Стриминговый exec: как exec(), но каждый chunk вывода уходит в onChunk по мере
   * поступления (агент уже шлёт exec.chunk потоком — здесь их не буферизуем, а
   * форвардим, как PTY-релей). Возвращает финальный exitCode/timedOut; output пуст
   * (полный лог собирает вызывающий из onChunk). Для потокового CI-лога.
   */
  execStream(
    agentId: string,
    command: string,
    timeoutMs: number,
    onChunk: (data: string) => void,
    signal?: AbortSignal
  ): Promise<ExecResult> {
    const agent = this.online.get(agentId)
    if (!agent) return Promise.reject(new Error('Машина не в сети'))
    if (signal?.aborted) return Promise.reject(new Error('Команда отменена'))
    const ve = this.versionError(agentId, 'exec')
    if (ve) return Promise.reject(ve)
    const verdict = evaluateAgentCommand(agent.policy, command)
    if (!verdict.allowed) {
      return Promise.reject(new Error(`Запрещено политикой машины: ${verdict.reason}`))
    }
    const execId = this.newId()
    return new Promise<ExecResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(execId)
        clearTimeout(entryRef.reconnectTimer)
        signal?.removeEventListener('abort', onAbort)
        this.send(agentId, { t: 'exec.cancel', execId })
        resolve({ exitCode: null, output: '', timedOut: true })
      }, timeoutMs + GUARD_EXTRA_MS)
      const onAbort = (): void => {
        if (!this.pending.delete(execId)) return
        clearTimeout(entryRef.reconnectTimer)
        clearTimeout(timer)
        this.send(agentId, { t: 'exec.cancel', execId })
        reject(new Error('Команда отменена'))
      }
      const entryRef: PendingExec = {
        agentId,
        chunks: [],
        bytes: 0,
        truncated: false,
        timer,
        onChunk,
        resolve: (r) => {
          clearTimeout(entryRef.reconnectTimer)
          signal?.removeEventListener('abort', onAbort)
          resolve(r)
        },
        reject: (e) => {
          clearTimeout(entryRef.reconnectTimer)
          signal?.removeEventListener('abort', onAbort)
          reject(e)
        }
      }
      this.pending.set(execId, entryRef)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.send(agentId, { t: 'exec.start', execId, command, timeoutMs })
    })
  }

  vpn(agentId: string, request: VpnAgentRequest): Promise<VpnObservation> {
    if (!this.online.has(agentId)) return Promise.reject(new Error('offline'))
    if (!isToolAllowed(this.versionOf(agentId) ?? '0.1.0', 'vpn')) return Promise.reject(new Error('unsupported'))
    const requestId = this.newId()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pendingVpn.delete(requestId); reject(new Error('offline')) }, 60_000)
      timer.unref?.()
      this.pendingVpn.set(requestId, { agentId, timer, resolve, reject })
      try { this.send(agentId, { t: 'vpn.request', requestId, request }) }
      catch { clearTimeout(timer); this.pendingVpn.delete(requestId); reject(new Error('offline')) }
    })
  }

  /**
   * Forward a dev stand process request to the agent. Errors carry the stable dev stand code as a
   * `<code>: <message>` prefix so callers behind RPC (Kanban) can branch on it.
   */
  devProcess<M extends DevProcessMethod>(agentId: string, method: M, request: DevProcessRpc[M]['request']): Promise<DevProcessRpc[M]['result']> {
    if (!this.online.has(agentId)) return Promise.reject(new Error('machine_unavailable: machine is offline'))
    const requestId = this.newId()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingDev.delete(requestId)
        reject(new Error(method === 'devProcess.start' ? 'readiness_timeout: dev process did not become ready' : 'machine_unavailable: no answer from the agent'))
      }, method === 'devProcess.start' ? 10 * 60_000 : 60_000)
      timer.unref?.()
      this.pendingDev.set(requestId, { agentId, method, timer, resolve: resolve as (v: unknown) => void, reject })
      try { this.send(agentId, { t: method, requestId, ...withCloneUrl(request) } as unknown as ServerToAgent) }
      catch { clearTimeout(timer); this.pendingDev.delete(requestId); reject(new Error('machine_unavailable: send failed')) }
    })
  }

  gitRun(agentId: string, request: GitRunRequest): Promise<GitRunResult> {
    if (!this.online.has(agentId)) return Promise.reject(new Error('agent_offline'))
    if (!request || typeof request.cwd !== 'string' || !request.cwd || request.cwd.includes('\0')
      || !Array.isArray(request.args) || request.args.length > 200 || request.args.some(a => typeof a !== 'string' || a.includes('\0'))
      || !Number.isInteger(request.timeoutMs) || request.timeoutMs < 1 || request.timeoutMs > 300_000
      || request.credential?.host !== 'github.com' || request.credential.username !== 'x-access-token'
      || typeof request.credential.password !== 'string' || !request.credential.password
      || request.args.some(a => a.includes(request.credential.password)))
      return Promise.reject(new Error('invalid_git_request'))
    const requestId = this.newId()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingGitRun.delete(requestId); reject(new Error('agent_offline: git timeout'))
      }, request.timeoutMs + 5000)
      timer.unref?.()
      this.pendingGitRun.set(requestId, { agentId, secret: request.credential.password, timer, resolve, reject })
      // Direct wire transport: never create a machine command, event, or log containing credentials.
      try { this.online.get(agentId)!.socket.send(JSON.stringify({ t: 'git.run', requestId,
        cwd: request.cwd, args: request.args, credential: request.credential, timeoutMs: request.timeoutMs })) }
      catch { clearTimeout(timer); this.pendingGitRun.delete(requestId); reject(new Error('agent_offline')) }
    })
  }

  gitAccess(agentId: string, request: GitAccessRequest): Promise<GitAccessResult> {
    if (!this.online.has(agentId)) return Promise.reject(new Error('machine_offline'))
    const requestId = this.newId()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingGitAccess.delete(requestId)
        reject(new Error('machine_offline'))
      }, 45_000)
      this.pendingGitAccess.set(requestId, { agentId, timer, resolve, reject })
      this.send(agentId, { t: 'git.access', requestId, request })
    })
  }

  // --- Файловый проводник по машине (по образцу exec, корреляция по opId) ---

  /** Отправляет файловую операцию агенту и ждёт fs.result/fs.error (по opId). */
  private runFs(agentId: string, make: (opId: string) => FsOp, tool = 'fs'): Promise<FsResult> {
    if (!this.online.has(agentId)) {
      if (this.offlineGraceMs <= 0) return Promise.reject(new Error('Машина не в сети'))
      return this.waitForOnline(agentId).then((ok) => (ok ? this.runFs(agentId, make, tool) : Promise.reject(this.offlineError(agentId))))
    }
    const ve = this.versionError(agentId, tool)
    if (ve) return Promise.reject(ve)
    const opId = this.newId()
    const op = make(opId)
    // A reconnect or a stale remote mirror must never send a bounded request to a legacy agent.
    if ('root' in op && op.root !== undefined && this.capabilitiesOf(agentId)?.fsRoot !== true) {
      return Promise.reject(new Error('Агент сменился и не поддерживает ограничение папки CLI. Повторите запрос.'))
    }
    return new Promise<FsResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingFs.delete(opId)
        reject(new Error(FS_NO_REPLY))
      }, FS_TIMEOUT_MS)
      this.pendingFs.set(opId, { agentId, timer, resolve, reject })
      this.send(agentId, op)
    })
  }

  fsList(agentId: string, path: string): Promise<FsResult> {
    return this.runFs(agentId, (opId) => ({ t: 'fs.list', opId, path }))
  }

  fsDeleteFileSafe(agentId: string, path: string): Promise<FsResult> {
    return this.runFs(agentId, (opId) => ({ t: 'fs.delete-file-safe', opId, path }), 'fs-safe-delete')
  }
  fsRead(agentId: string, path: string, mode?: 'prefix', root?: string): Promise<FsResult> {
    if (mode === 'prefix') return this.runFs(agentId, (opId) => ({ t: 'fs.read-prefix', opId, path, root }), 'fs-preview')
    return this.runFs(agentId, (opId) => ({ t: 'fs.read', opId, path, root }))
  }
  fsWrite(agentId: string, path: string, dataBase64: string, root?: string): Promise<FsResult> {
    return this.runFs(agentId, (opId) => ({ t: 'fs.write', opId, path, root, dataBase64 }))
  }
  fsTrash(agentId: string, path: string): Promise<FsResult> {
    return this.runFs(agentId, (opId) => ({ t: 'fs.trash', opId, path }), 'fs-trash')
  }
  fsDelete(agentId: string, path: string): Promise<FsResult> {
    return this.runFs(agentId, (opId) => ({ t: 'fs.delete', opId, path }))
  }
  fsRename(agentId: string, from: string, to: string): Promise<FsResult> {
    return this.runFs(agentId, (opId) => ({ t: 'fs.rename', opId, from, to }))
  }
  fsMkdir(agentId: string, path: string): Promise<FsResult> {
    return this.runFs(agentId, (opId) => ({ t: 'fs.mkdir', opId, path }))
  }

  /**
   * Loopback HTTP-запрос к машине (мост тестовых окружений Web Reader):
   * шлёт http.request, ждёт http.result/http.error по requestId.
   */
  http(agentId: string, request: AgentHttpRequest): Promise<AgentHttpResponse> {
    if (!this.online.has(agentId)) return Promise.reject(new Error('Машина не в сети'))
    const ve = this.versionError(agentId, 'http-proxy')
    if (ve) return Promise.reject(ve)
    const requestId = this.newId()
    return new Promise<AgentHttpResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingHttp.delete(requestId)
        reject(new Error('Машина не ответила на запрос тестового окружения'))
      }, HTTP_PROXY_REPLY_TIMEOUT_MS)
      this.pendingHttp.set(requestId, { agentId, timer, resolve, reject })
      this.send(agentId, { t: 'http.request', requestId, request })
    })
  }

  // --- Живой PTY-терминал по машине (релей, БЕЗ накопления вывода) ---

  /** Открывает PTY на агенте; вывод/выход/ошибки уходят через emit клиенту. */
  ptyStart(
    agentId: string,
    ptyId: string,
    cols: number,
    rows: number,
    cwd: string | undefined,
    emit: (e: PtyEvent) => void
  ): void {
    const existing = this.ptys.get(ptyId)
    if (existing) {
      if (existing.agentId !== agentId) {
        emit({ t: 'pty.error', ptyId, message: 'Идентификатор уже занят другим сеансом' })
        return
      }
      // Переподписка после закрытия модалки или reconnect браузера: shell не стартуем снова.
      existing.emit = emit
      if (existing.idleTimer) {
        clearTimeout(existing.idleTimer)
        existing.idleTimer = null
      }
      for (const data of existing.output) emit({ t: 'pty.output', ptyId, data })
      this.ptyResize(ptyId, cols, rows)
      return
    }
    if (!this.online.has(agentId)) {
      emit({ t: 'pty.error', ptyId, message: 'Машина не в сети' })
      return
    }
    const ve = this.versionError(agentId, 'pty')
    if (ve) {
      emit({ t: 'pty.error', ptyId, message: ve.message })
      return
    }
    const policy = this.online.get(agentId)?.policy
    const max = policy?.ptyMaxSessions ?? 0
    if (max > 0) {
      const count = [...this.ptys.values()].filter((s) => s.agentId === agentId).length
      if (count >= max) {
        emit({ t: 'pty.error', ptyId, message: `Лимит одновременных терминалов на машине — ${max}. Закройте другой сеанс или поднимите лимит в политике.` })
        return
      }
    }
    this.ptys.set(ptyId, { agentId, emit, output: [], outputBytes: 0, idleTimer: null, context: null, inputIdleTimer: null, line: '', pendingSudo: null })
    this.send(agentId, { t: 'pty.start', ptyId, cols, rows, ...(cwd ? { cwd } : {}) })
    this.emitPtyChange()
    this.armPtyInputIdle(ptyId)
  }

  /** Политика ptyIdleMinutes: сеанс без ввода дольше N минут убивается, даже если вкладка открыта. */
  private armPtyInputIdle(ptyId: string): void {
    const sess = this.ptys.get(ptyId)
    if (!sess) return
    if (sess.inputIdleTimer) clearTimeout(sess.inputIdleTimer)
    sess.inputIdleTimer = null
    const minutes = this.online.get(sess.agentId)?.policy.ptyIdleMinutes ?? 0
    if (minutes <= 0) return
    sess.inputIdleTimer = setTimeout(() => {
      sess.emit?.({ t: 'pty.output', ptyId, data: `\r\n\x1b[33m[Голос·Чат] Сеанс закрыт: нет ввода ${minutes} мин (политика машины).\x1b[0m\r\n` })
      this.ptyKill(ptyId)
    }, minutes * 60_000)
    sess.inputIdleTimer.unref?.()
  }

  /** Ввод пользователя (нажатия клавиш) в PTY. */
  ptyInput(ptyId: string, data: string): void {
    const sess = this.ptys.get(ptyId)
    if (!sess) return
    this.armPtyInputIdle(ptyId)
    const confirmSudo = this.online.get(sess.agentId)?.policy.ptyConfirmSudo === true
    if (!confirmSudo) {
      this.send(sess.agentId, { t: 'pty.input', ptyId, data })
      return
    }
    // Ответ на вопрос «выполнить sudo?»: y — отправляем задержанный Enter, иначе стираем строку (Ctrl-U).
    if (sess.pendingSudo !== null) {
      const yes = /^[yYдД]$/.test(data)
      sess.pendingSudo = null
      sess.line = ''
      sess.emit?.({ t: 'pty.output', ptyId, data: yes ? 'y\r\n' : 'n\r\n' })
      this.send(sess.agentId, { t: 'pty.input', ptyId, data: yes ? '\r' : '\x15' })
      return
    }
    // Ведём набираемую строку по нажатиям; Enter с `sudo …` в начале строки задерживаем до подтверждения.
    let forward = ''
    for (let i = 0; i < data.length; i++) {
      const ch = data[i]!
      if (ch === '\r' || ch === '\n') {
        if (/^\s*sudo\b/.test(sess.line)) {
          sess.pendingSudo = sess.line
          if (forward) this.send(sess.agentId, { t: 'pty.input', ptyId, data: forward })
          sess.emit?.({ t: 'pty.output', ptyId, data: '\r\n\x1b[33m[Голос·Чат] Команда с sudo — выполнить? (y/N) \x1b[0m' })
          return
        }
        sess.line = ''
      } else if (ch === '\x7f' || ch === '\b') sess.line = sess.line.slice(0, -1)
      else if (ch === '\x15' || ch === '\x03') sess.line = ''
      else if (ch === '\x1b') { const m = /^\x1b\[[0-9;]*[A-Za-z~]/.exec(data.slice(i)); if (m) { forward += m[0]; i += m[0].length - 1; continue } }
      else if (ch >= ' ') sess.line += ch
      forward += ch
    }
    if (forward) this.send(sess.agentId, { t: 'pty.input', ptyId, data: forward })
  }

  /** Изменение размеров терминала. */
  ptyResize(ptyId: string, cols: number, rows: number): void {
    const sess = this.ptys.get(ptyId)
    if (sess) this.send(sess.agentId, { t: 'pty.resize', ptyId, cols, rows })
  }

  /**
   * Снимает только браузерскую подписку; процесс на машине и его буфер остаются
   * живы `PTY_IDLE_TTL_MS`, чтобы к сеансу можно было вернуться. Не вернулись —
   * сеанс убивается по таймеру простоя.
   */
  ptyDetach(ptyId: string): void {
    const sess = this.ptys.get(ptyId)
    if (!sess || !sess.emit) return
    sess.emit = null
    if (sess.idleTimer) clearTimeout(sess.idleTimer)
    sess.idleTimer = setTimeout(() => this.ptyKill(ptyId), PTY_IDLE_TTL_MS)
    sess.idleTimer.unref?.()
  }

  private appendPtyOutput(sess: PtySession, data: string): void {
    sess.output.push(data)
    sess.outputBytes += Buffer.byteLength(data)
    while (sess.outputBytes > PTY_OUTPUT_CAP_BYTES && sess.output.length > 1) {
      const removed = sess.output.shift()
      if (removed) sess.outputBytes -= Buffer.byteLength(removed)
    }
  }

  /** Закрытие PTY-сессии: явное действие пользователя или таймер простоя. */
  ptyKill(ptyId: string): void {
    const sess = this.ptys.get(ptyId)
    if (!sess) return
    this.ptys.delete(ptyId)
    if (sess.idleTimer) clearTimeout(sess.idleTimer)
    if (sess.inputIdleTimer) clearTimeout(sess.inputIdleTimer)
    this.send(sess.agentId, { t: 'pty.kill', ptyId })
    this.emitPtyChange()
  }

  /** Есть ли живая PTY-сессия с таким id (для консольного MCP ассистента). */
  ptyLive(ptyId: string): boolean {
    return this.ptys.has(ptyId)
  }

  /** Сырой текст кольцевого буфера сессии (последние ~200 KiB вывода) или null. */
  ptyBufferText(ptyId: string): string | null {
    const sess = this.ptys.get(ptyId)
    return sess ? sess.output.join('') : null
  }

  /** Последний известный контекст сессии (cwd/foreground/altScreen) или null. */
  ptyContextOf(ptyId: string): import('@voicechat/shared').PtyContext | null {
    return this.ptys.get(ptyId)?.context ?? null
  }

  private currentVpnService?: VpnService
  private unsubscribeVpn?: () => void
  get vpnService(): VpnService | undefined { return this.currentVpnService }
  set vpnService(service: VpnService | undefined) {
    this.unsubscribeVpn?.()
    this.currentVpnService = service
    this.unsubscribeVpn = service?.onChange?.(() => this.emitChange())
    this.emitChange()
  }
  vpnAddressOf(id: string) { return this.isOnline(id) ? vpnAddress(this.telemetryOf(id)) : undefined }
  ensureEnvironmentGrant(owner: string, environment: VpnEnvironment, machines: string[], ports: number[]) {
    if (!this.vpnService) throw new Error('VPN service unavailable')
    return this.vpnService.ensureEnvironmentGrant(owner, environment, machines, ports)
  }
  removeEnvironmentGrant(owner: string, environment: VpnEnvironment) {
    if (!this.vpnService) throw new Error('VPN service unavailable')
    return this.vpnService.removeEnvironmentGrant(owner, environment)
  }
  environmentGrantState(owner: string, environment: VpnEnvironment) {
    if (!this.vpnService) throw new Error('VPN service unavailable')
    return this.vpnService.environmentGrantState(owner, environment)
  }
  linkManager?: LinkManager
  ensureLink(input: EnvironmentLinkInput) { if (!this.linkManager) throw new Error('Link manager unavailable'); return this.linkManager.ensureLink(input) }
  deleteLink(projectId: string, environmentId: string, id: string) { if (!this.linkManager) throw new Error('Link manager unavailable'); return this.linkManager.deleteLink(projectId, environmentId, id) }
  listLinks(projectId: string, environmentId: string) { if (!this.linkManager) throw new Error('Link manager unavailable'); return this.linkManager.listLinks(projectId, environmentId) }

  connectCoreTunnel(agentId: string, port: number): CoreTunnel {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid tunnel port')
    if (!this.isOnline(agentId)) throw new Error('Machine unavailable')
    const error = this.versionError(agentId, 'tunnel')
    if (error) throw error
    const id = randomUUID()
    const stream = new CoreTunnel(frame => this.send(agentId, { ...frame, tunnelId: id, connectionId: id } as never),
      () => this.bufferedAmount(agentId), () => {
        this.coreTunnels.delete(id)
        this.send(agentId, { t: 'tunnel.close', tunnelId: id })
      })
    this.coreTunnels.set(id, { agentId, stream })
    this.send(agentId, { t: 'tunnel.connect', tunnelId: id, connectionId: id, port })
    return stream
  }

  createTunnel(id: string, sourceAgentId: string, targetAgentId: string, targetPort: number, authorize: (frame: string) => Promise<boolean> = async () => true, onClose?: () => Promise<void>, listener?: { host: 'docker-host'; port: number }): Promise<number> {
    const existing = this.tunnels.get(id)
    if (existing?.localPort) return Promise.resolve(existing.localPort)
    if (!this.online.has(sourceAgentId)) return Promise.reject(new Error('Требуется локальный агент'))
    if (!this.online.has(targetAgentId)) return Promise.reject(new Error('Preview-машина не в сети'))
    const versionError = this.versionError(sourceAgentId, 'tunnel') ?? this.versionError(targetAgentId, 'tunnel')
    if (versionError) return Promise.reject(versionError)
    return new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => { this.closeTunnel(id); reject(new Error('Туннель не создан: агент не ответил')) }, TUNNEL_START_TIMEOUT_MS)
      const idleTimer = listener ? undefined : setTimeout(() => this.closeTunnel(id), TUNNEL_IDLE_TTL_MS); idleTimer?.unref?.()
      this.tunnels.set(id, { id, sourceAgentId, targetAgentId, targetPort, localPort: null, resolve, reject, timer, idleTimer, persistent: !!listener, authorize, onClose })
      this.send(sourceAgentId, { t: 'tunnel.listen', tunnelId: id, ...listener })
    })
  }

  tunnelPort(id: string): number | null { return this.tunnels.get(id)?.localPort ?? null }

  closeTunnel(id: string): boolean {
    const tunnel = this.tunnels.get(id)
    if (!tunnel) return false
    this.tunnels.delete(id); clearTimeout(tunnel.timer); clearTimeout(tunnel.idleTimer); clearInterval(tunnel.relayTimer)
    this.send(tunnel.sourceAgentId, { t: 'tunnel.close', tunnelId: id })
    this.send(tunnel.targetAgentId, { t: 'tunnel.close', tunnelId: id })
    tunnel.reject?.(new Error('Туннель закрыт'))
    tunnel.onClose?.()
    return true
  }

  closeTunnelsForTarget(agentId: string): void {
    for (const tunnel of [...this.tunnels.values()]) if (tunnel.targetAgentId === agentId) this.closeTunnel(tunnel.id)
  }

  /** Отменяет все незавершённые команды агента (напр., ход Claude прерван). */
  cancelAll(agentId: string): void {
    for (const [execId, p] of this.pending) {
      if (p.agentId !== agentId) continue
      this.pending.delete(execId)
      clearTimeout(p.timer)
      this.send(agentId, { t: 'exec.cancel', execId })
      p.reject(new Error('Команда отменена'))
    }
  }

  private sendFlow(agentId: string, tunnelId: string, connectionId: string, t: 'tunnel.pause' | 'tunnel.resume'): void {
    this.send(agentId, { t, tunnelId, connectionId } as never)
  }

  private bufferedAmount(agentId: string): number {
    return this.online.get(agentId)?.socket.bufferedAmount ?? 0
  }

  /** Pauses the producer of a relayed connection while the consumer socket is backlogged. */
  private throttleRelay(tunnel: TunnelSession, producer: string, consumer: string, connectionId: string): void {
    const key = `${producer}:${connectionId}`
    if (tunnel.relayPaused?.has(key) || this.bufferedAmount(consumer) < TUNNEL_RELAY_HIGH_WATER_MARK) return
    tunnel.relayPaused ??= new Map()
    tunnel.relayPaused.set(key, { producer, consumer })
    this.sendFlow(producer, tunnel.id, connectionId, 'tunnel.pause')
    tunnel.relayTimer ??= setInterval(() => this.releaseRelay(tunnel), TUNNEL_RELAY_POLL_MS)
    tunnel.relayTimer.unref?.()
  }

  private releaseRelay(tunnel: TunnelSession): void {
    for (const [key, { producer, consumer }] of tunnel.relayPaused ?? []) {
      if (this.bufferedAmount(consumer) > TUNNEL_RELAY_LOW_WATER_MARK) continue
      tunnel.relayPaused!.delete(key)
      if (!tunnel.peerPaused?.has(key)) this.sendFlow(producer, tunnel.id, key.slice(producer.length + 1), 'tunnel.resume')
    }
    if (!tunnel.relayPaused?.size) { clearInterval(tunnel.relayTimer); tunnel.relayTimer = undefined }
  }

  /** One tunnel frame, after the frames received before it (see handleMessage). */
  private async handleTunnelFrame(agentId: string, tunnel: TunnelSession, msg: Extract<AgentToServer, { tunnelId: string }>): Promise<void> {
    const authorized = await tunnel.authorize(msg.t).catch(() => false)
    if (this.tunnels.get(tunnel.id) !== tunnel) return
    if (!authorized) { this.closeTunnel(tunnel.id); return }
    clearTimeout(tunnel.idleTimer)
    if (!tunnel.persistent) tunnel.idleTimer = setTimeout(() => this.closeTunnel(tunnel.id), TUNNEL_IDLE_TTL_MS); tunnel.idleTimer?.unref?.()
    if (msg.t === 'tunnel.listening' && agentId === tunnel.sourceAgentId) {
      tunnel.localPort = msg.port; clearTimeout(tunnel.timer); tunnel.resolve?.(msg.port); tunnel.resolve = undefined; tunnel.reject = undefined
    } else if (msg.t === 'tunnel.open' && agentId === tunnel.sourceAgentId) {
      this.send(tunnel.targetAgentId, { t: 'tunnel.connect', tunnelId: tunnel.id, connectionId: msg.connectionId, port: tunnel.targetPort })
    } else if (msg.t === 'tunnel.connected' && agentId === tunnel.targetAgentId) {
      // TCP accept on the source is already waiting; data can flow now.
    } else if (msg.t === 'tunnel.data') {
      const consumer = agentId === tunnel.sourceAgentId ? tunnel.targetAgentId : tunnel.sourceAgentId
      this.send(consumer, msg)
      this.throttleRelay(tunnel, agentId, consumer, msg.connectionId)
    } else if ((msg as { t: string }).t === 'tunnel.pause' || (msg as { t: string }).t === 'tunnel.resume') {
      // Agent 0.21.0 backpressure: the slow side asks its peer to stop or resume reading.
      const flow = msg as unknown as { t: 'tunnel.pause' | 'tunnel.resume'; connectionId: string }
      const producer = agentId === tunnel.sourceAgentId ? tunnel.targetAgentId : tunnel.sourceAgentId
      const key = `${producer}:${flow.connectionId}`
      tunnel.peerPaused ??= new Set()
      if (flow.t === 'tunnel.pause') tunnel.peerPaused.add(key)
      else tunnel.peerPaused.delete(key)
      // A peer resume must not release a producer Core still holds for its own backlog.
      if (flow.t === 'tunnel.pause' || !tunnel.relayPaused?.has(key)) this.sendFlow(producer, tunnel.id, flow.connectionId, flow.t)
    } else if (msg.t === 'tunnel.end' || msg.t === 'tunnel.connectionError') {
      tunnel.relayPaused?.delete(`${agentId}:${msg.connectionId}`)
      this.send(agentId === tunnel.sourceAgentId ? tunnel.targetAgentId : tunnel.sourceAgentId, { t: 'tunnel.end', tunnelId: tunnel.id, connectionId: msg.connectionId })
    } else if (msg.t === 'tunnel.error') {
      tunnel.reject?.(new Error(msg.message)); this.closeTunnel(tunnel.id)
    }
  }

  /** Обрабатывает сообщение от агента (exec.* и fs.result/fs.error). */
  async handleMessage(agentId: string, msg: AgentToServer | AgentUpdateProgress | AgentUninstallResult | RemoteMediaResponse | RemoteScreenResponse | GitRunResponseMessage | AgentWindowFrame | {t:'agent.switchOperatorResult';requestId:string;status:'switched'|'failed'}): Promise<void> {
    if (msg.t === 'agent.updateProgress' || msg.t === 'agent.updateResult') {
      const progress = msg.t === 'agent.updateProgress'
      if (progress && !AGENT_UPDATE_PHASES.includes(msg.phase)) return
      if (!progress && !['applied', 'failed', 'rolled_back', 'skipped_unsupervised'].includes(msg.status)) return

      const phase = progress ? msg.phase
        : msg.status === 'rolled_back' ? 'rolled_back' : msg.status === 'failed' ? 'error' : undefined
      const status = !progress ? msg.status
        : phase === 'error' ? 'failed' : phase === 'rolled_back' ? 'rolled_back'
        : phase === 'old_stopped' ? 'applied' : 'updating'
      const previous = this.updateStatuses.get(agentId)
      // A failure may be followed by rollback, and a final result can repeat a phase.
      const continuing = previous?.status === 'updating' || previous?.status === status ||
        (previous?.status === 'failed' && status === 'rolled_back')
      const attempt = continuing ? previous : undefined
      const phases = attempt?.phases ?? (progress ? [] : undefined)
      const detail = typeof msg.message === 'string' ? msg.message.slice(0, 2000) : ''
      const message = detail || (attempt?.status !== 'updating' ? attempt?.message : undefined) || ''
      this.updateStatuses.set(agentId, {
        ...(progress ? attempt : attempt && { targetVersion: attempt.targetVersion, phases }),
        ...(!progress && (status === 'failed' || status === 'rolled_back') ? updateDiagnostics(msg) : {}),
        status, message, at: Date.now(),
        ...(phase && phases ? { phases: [...new Set([...phases, phase])] } : {})
      })
      this.emitChange()
      return
    }
    if (msg.t === 'agent.uninstallResult') {
      const pending = this.uninstalls.get(msg.requestId)
      const paths = (value: unknown): string[] => Array.isArray(value) ? value.filter(item => typeof item === 'string').slice(0, 100).map(item => item.slice(0, 1000)) : []
      if (pending?.agentId === agentId) {
        pending.finish({
          ok: msg.ok === true, kept: paths(msg.kept), adminRequired: paths(msg.adminRequired), deferred: paths(msg.deferred),
          ...(typeof msg.code === 'string' ? { code: msg.code } : {}),
          ...(typeof msg.message === 'string' ? { message: msg.message.slice(0, 1000) } : {})
        })
      }
      return
    }
    if (msg.t === 'browserWindow.status') {
      const pending = this.pendingWindows.get(msg.requestId)
      const status = parseWindowStatus(msg)
      if (pending?.agentId === agentId && status) pending.finish(status)
      return
    }
    if(msg.t==='agent.switchOperatorResult'){
      const pending=this.handoffs.get(msg.requestId)
      if(pending?.agentId===agentId && ['switched','failed'].includes(msg.status)) pending.resolve(msg.status)
      return
    }
    if (msg.t === 'agent.register') return // повторная регистрация — игнор
    if (msg.t === 'agent.setPolicy') return // обрабатывается в wsAgent (нужен owner/БД)
    if (msg.t === 'agent.telemetry') {
      this.setTelemetry(agentId, msg.telemetry)
      return
    }
    if (msg.t === 'agent.imageHost') {
      this.setImageHost(agentId, msg.imageHost)
      return
    }
    if ('tunnelId' in msg) {
      const core = this.coreTunnels.get(msg.tunnelId)
      if (core) {
        if (core.agentId === agentId && (!('connectionId' in msg) || msg.connectionId === msg.tunnelId)) core.stream.frame(msg)
        return
      }
      const tunnel = this.tunnels.get(msg.tunnelId)
      if (!tunnel || (agentId !== tunnel.sourceAgentId && agentId !== tunnel.targetAgentId)) return
      // Frames of one tunnel are handled strictly in arrival order: authorization is async and
      // can be cached for data frames, so without the queue a fast data frame (an HTTP request)
      // overtook tunnel.open and reached the target before tunnel.connect, which dropped it.
      tunnel.queue = (tunnel.queue ?? Promise.resolve()).then(() => this.handleTunnelFrame(agentId, tunnel, msg)).catch(() => undefined)
      return tunnel.queue
    }
    if (msg.t === 'queue.result') {
      const pending = this.pendingQueue.get(msg.requestId)
      if (pending?.agentId === agentId) pending.finish(msg.result, msg.error)
      return
    }
    if (msg.t === 'media.result') {
      const pending = this.pendingMedia.get(msg.requestId)
      if (pending?.agentId !== agentId) return
      if (msg.ok === true && !('error' in msg)) pending.finish(msg.result)
      else pending.finish(undefined, msg.ok === false
        ? MediaFailure.fromAgent(msg, pending.command === 'media.snapshot')
        : 'media_failed')
      return
    }
    if (msg.t === 'remoteScreen.result' || msg.t === 'remoteScreen.error') {
      const pending = this.pendingScreen.get(msg.requestId)
      if (pending?.agentId === agentId) pending.finish(msg.t === 'remoteScreen.result' ? msg.result : undefined)
      return
    }
    // Agent 0.31 (agent-contracts browser.ts/screen.ts) answers with browser.* and screen.result.
    if (msg.t === 'browser.result' || msg.t === 'browser.error' || msg.t === 'screen.result') {
      const pending = this.pendingScreen.get(msg.requestId)
      if (pending?.agentId !== agentId) return
      if (msg.t === 'browser.result') pending.finish(msg.result as RemoteScreenResult)
      else if (msg.t === 'browser.error') pending.finish(undefined, msg.message || 'screen_failed')
      else if (msg.ok) pending.finish(msg.result as RemoteScreenResult)
      else pending.finish(undefined, msg.error || 'screen_failed')
      return
    }
    // The agent owner contract (agent-contracts 1.7) answers git.run with git.result.
    if (msg.t === 'git.result') {
      const pending = this.pendingGitRun.get(msg.requestId)
      if (!pending || pending.agentId !== agentId) return
      this.pendingGitRun.delete(msg.requestId); clearTimeout(pending.timer)
      const mask = (text: unknown) => maskGithubSecrets(typeof text === 'string' ? text : '', [pending.secret])
      if (msg.error === 'agent_git_missing' || msg.error === 'cwd_forbidden' || msg.error === 'timeout') pending.reject(new Error(msg.error))
      else if (!Number.isInteger(msg.exitCode)) pending.reject(new Error('invalid_git_response'))
      else pending.resolve({ exitCode: msg.exitCode as number, stdout: mask(msg.stdout), stderr: mask(msg.stderr) })
      return
    }
    if (msg.t === 'git.run.result' || msg.t === 'git.run.error') {
      const pending = this.pendingGitRun.get(msg.requestId)
      if (!pending || pending.agentId !== agentId) return
      this.pendingGitRun.delete(msg.requestId); clearTimeout(pending.timer)
      if (msg.t === 'git.run.error') {
        const code = ['agent_git_missing', 'push_rejected', 'agent_offline'].includes(msg.code) ? msg.code : 'agent_offline'
        pending.reject(new Error(code))
      } else if (!msg.result || !Number.isInteger(msg.result.exitCode) || typeof msg.result.stdout !== 'string' || typeof msg.result.stderr !== 'string') {
        pending.reject(new Error('invalid_git_response'))
      } else pending.resolve({ exitCode: msg.result.exitCode,
        stdout: maskGithubSecrets(msg.result.stdout, [pending.secret]), stderr: maskGithubSecrets(msg.result.stderr, [pending.secret]) })
      return
    }
    if (isDevProcessResponse(msg)) {
      const dev = msg
      const pending = this.pendingDev.get(dev.requestId)
      if (!pending || pending.agentId !== agentId) return
      this.pendingDev.delete(dev.requestId); clearTimeout(pending.timer)
      if (dev.t === 'devProcess.error') pending.reject(new Error(`${dev.code}: ${dev.message}`))
      else if (dev.t === `${pending.method}.result`) pending.resolve(dev.result)
      else pending.reject(new Error('internal_error: unexpected dev process response'))
      return
    }
    if (msg.t === 'vpn.result') {
      const pending = this.pendingVpn.get(msg.requestId)
      if (!pending || pending.agentId !== agentId) return
      this.pendingVpn.delete(msg.requestId); clearTimeout(pending.timer)
      const observation = sanitizeVpnObservation(msg.observation)
      if (observation) pending.resolve(observation)
      else pending.reject(new Error('apply'))
      return
    }
    if (msg.t === 'git.access.result') {
      const pending = this.pendingGitAccess.get(msg.requestId)
      if (!pending || pending.agentId !== agentId) return
      this.pendingGitAccess.delete(msg.requestId)
      clearTimeout(pending.timer)
      pending.resolve(msg.result)
      return
    }
    if (msg.t === 'http.result' || msg.t === 'http.error') {
      const ph = this.pendingHttp.get(msg.requestId)
      if (!ph || ph.agentId !== agentId) return
      this.pendingHttp.delete(msg.requestId)
      clearTimeout(ph.timer)
      if (msg.t === 'http.result') ph.resolve(msg.response)
      else ph.reject(new Error(msg.message))
      return
    }
    if (msg.t === 'fs.result' || msg.t === 'fs.error') {
      const pf = this.pendingFs.get(msg.opId)
      if (!pf || pf.agentId !== agentId) return
      this.pendingFs.delete(msg.opId)
      clearTimeout(pf.timer)
      if (msg.t === 'fs.result') pf.resolve(msg.result)
      else pf.reject(new AgentFsError(msg.message, msg.code))
      return
    }
    if (msg.t === 'pty.context') {
      const sess = this.ptys.get(msg.ptyId)
      if (sess && sess.agentId === agentId) { sess.context = msg.context; this.emitPtyChange() }
      return
    }
    if (msg.t === 'pty.output' || msg.t === 'pty.exit' || msg.t === 'pty.error') {
      const sess = this.ptys.get(msg.ptyId)
      if (!sess || sess.agentId !== agentId) return
      if (msg.t === 'pty.output') {
        this.appendPtyOutput(sess, msg.data)
        sess.emit?.({ t: 'pty.output', ptyId: msg.ptyId, data: msg.data })
      } else if (msg.t === 'pty.exit') {
        this.ptys.delete(msg.ptyId)
        if (sess.idleTimer) clearTimeout(sess.idleTimer)
        sess.emit?.({ t: 'pty.exit', ptyId: msg.ptyId, exitCode: msg.exitCode })
        this.emitPtyChange()
      } else {
        this.ptys.delete(msg.ptyId)
        if (sess.idleTimer) clearTimeout(sess.idleTimer)
        sess.emit?.({ t: 'pty.error', ptyId: msg.ptyId, message: msg.message })
        this.emitPtyChange()
      }
      return
    }
    // Agent 0.24.0 reports dev stand recovery after a restart; Core has no consumer yet
    // (stand reconciliation belongs to Kanban), so the events are not exec traffic.
    if (isDevProcessRecovery(msg)) return
    // Other owner-contract messages (migrate-layout.result, agent.recovery, ...) are not exec traffic.
    if (!('execId' in msg)) return
    const p = this.pending.get(msg.execId)
    if (!p || p.agentId !== agentId) return
    switch (msg.t) {
      case 'exec.chunk': {
        if (p.onChunk) {
          // Стриминговый ран: чанк уходит в лог сразу, буфер не растёт.
          p.onChunk(msg.data)
          return
        }
        if (p.truncated) return
        p.bytes += Buffer.byteLength(msg.data)
        if (p.bytes > OUTPUT_CAP_BYTES) {
          p.truncated = true
          p.chunks.push('\n…[вывод обрезан]')
          return
        }
        p.chunks.push(msg.data)
        return
      }
      case 'exec.done': {
        this.pending.delete(msg.execId)
        clearTimeout(p.timer)
        p.resolve({
          exitCode: msg.exitCode,
          output: this.output(p),
          timedOut: msg.timedOut === true
        })
        return
      }
      case 'exec.error': {
        this.pending.delete(msg.execId)
        clearTimeout(p.timer)
        p.reject(new Error(msg.message))
        return
      }
    }
  }

  private output(p: PendingExec): string {
    return p.chunks.join('')
  }

  private send(agentId: string, msg: ServerToAgent): void {
    const agent = this.online.get(agentId)
    if (!agent) return
    try {
      agent.socket.send(JSON.stringify(msg))
    } catch {
      /* сокет умер — дисконнект придёт своим чередом */
    }
  }
}

// Agent contracts 1.3.0 include dev process responses in the agent message union; the guard
// narrows them out so the exec handling below keeps its `execId` messages.
type AgentDevProcessResponse = DevProcessResponseMessage | Extract<AgentToServer, { t: `devProcess.${string}`; requestId: string }>
const DEV_PROCESS_RESPONSES = new Set<string>(DEV_PROCESS_RESPONSE_TYPES)
function isDevProcessResponse(msg: { t: string }): msg is AgentDevProcessResponse {
  return DEV_PROCESS_RESPONSES.has(msg.t) && 'requestId' in msg
}

type DevProcessRecovery = Extract<AgentToServer, { t: 'devProcess.recovered' | 'devProcess.recoveryFailed' }>
function isDevProcessRecovery(msg: AgentToServer): msg is DevProcessRecovery {
  return msg.t === 'devProcess.recovered' || msg.t === 'devProcess.recoveryFailed'
}

// The dev stand contract names repositories as `owner/name` (DEV_COMPONENT_REGISTRY); the agent runs
// `git clone` with the value, so the GitHub shorthand becomes an HTTPS clone URL. Full URLs, scp-style
// remotes and local paths pass through unchanged.
const GITHUB_SHORTHAND = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
function withCloneUrl<T>(request: T): T {
  const repository = (request as { repository?: unknown }).repository
  if (typeof repository !== 'string' || !GITHUB_SHORTHAND.test(repository) || repository.startsWith('.')) return request
  return { ...request, repository: `https://github.com/${repository.replace(/\.git$/, '')}.git` }
}
