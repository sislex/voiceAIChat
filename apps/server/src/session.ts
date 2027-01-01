import { validDispatchRequest } from './prompt/dispatchRanking.js'
// Per-connection сессия: маршрутизация WS-сообщений в сервисы (Claude, STT;
// TTS — Ф6). Хранит per-connection состояние (микрофон, озвучка, подписки).
// Сами ходы LLM живут в процесс-глобальном TurnManager и переживают обрыв
// соединения: обновление страницы не отменяет генерацию ответа.

import type { ServerMessage, SessionUser, SystemCapabilities, CcItem, CxItem, WidgetSurfaceSnapshot, WidgetUiActionResult } from '@voicechat/shared'
import type { AgentInfo } from '@sislexa/agent-contracts'
import type { PreviewActionResult } from '@voicechat/browser-contracts/previewActions'
import type { WsHandlers } from './ws.js'
import type { VoiceChatDb } from './db/database.js'
import type { TurnManager } from './turns.js'
import type { PtyEvent } from './agents/registry.js'
import type { SttEngine } from './stt/types.js'
import type { SttClient } from './stt/client.js'
import type { DiarizationEngine } from './diarization/types.js'
import { createSttSession, type SttSession } from './stt/sttSession.js'
import type { DownloadEvent } from './stt/downloadManager.js'
import type { TtsClient } from './tts/client/types.js'
import { createTtsSession, type TtsSession } from './tts/ttsSession.js'
import type { KanbanRunFeed } from './kanban/service.js'
import type { KbUsageTracker } from './kb/usage.js'
import type { AuthStatusState } from './auth/statusState.js'

export interface SessionDeps {
  /** Standalone browser transports subscribe only to chat events. */
  chatOnly?: boolean
  delegation?: import('@voicechat/shared').ChatDelegationReference
  billingSession?: import('@voicechat/shared').LlmBillingSession
  db: VoiceChatDb
  /** Пользователь этого соединения (изоляция данных/ходов). */
  user: SessionUser
  /** Sid сессии этого соединения; null — токен без записи (старый клиент). */
  sid?: string | null
  /** Живые изменения списка сессий пользователя. */
  sessions?: { onChange(listener: (event: { user: string; revokedSid?: string }) => void): () => void }
  /** Процесс-глобальный реестр ходов LLM (ходы переживают reconnect). */
  turns: TurnManager
  sttEngine?: SttEngine
  sttClient?: SttClient
  getWhisperModel?: () => Promise<import('@voicechat/shared').WhisperModel>
  ttsClient: TtsClient
  diarization?: DiarizationEngine
  /** Возможности системы по ресурсам контейнера (блокировка STT/TTS при нехватке памяти). */
  capabilities: () => Promise<SystemCapabilities>
  language?: string
  /** Процесс-глобальный менеджер скачивания модели Whisper (переживает переподключения). */
  modelDownload?: {
    start(): void
    subscribe(listener: (ev: DownloadEvent) => void): () => void
  }
  /** Скачивание голоса Piper по id с прогрессом. */
  downloadVoice?: (id: string, onProgress: (percent: number) => void) => Promise<void>
  /** Живой список машин с онлайн-статусом + подписка на изменения (пуш веб-клиенту). */
  agentsFeed?: {
    list(): Promise<AgentInfo[]>
    subscribe(cb: () => Promise<void>): () => void
  }
  /** Live board of a project: membership check + change subscriptions. */
  board?: {
    canAccess(projectId: string): Promise<boolean>
    subscribe(cb: (projectId: string) => void): () => void
    subscribePreparationRuns(cb: (update: { userId: string; projectId: string; taskId: string; runId: string }) => void): () => void
    subscribeTaskRepositories(cb: (update: { projectId: string; taskId: string }) => Promise<void>): () => void
    subscribeQaStages(cb: (update: { projectId: string; taskId: string; stage: import('@voicechat/shared').QaRunStage | 'manual_qa' }) => Promise<void>): () => void
    subscribeImprovements(cb: (projectId: string) => void): () => void
    subscribeReleases?(cb: (update: { projectId: string; releaseId: string; status: import('@voicechat/shared').ReleaseStatus }) => Promise<void>): () => void
  }
  /** Адресная инвалидизация HTTP-снимка уведомлений подготовки. */
  preparationNotifications?: {
    canAccess(projectId: string): Promise<boolean>
    subscribe(cb: (event: { projectId: string; userId?: string; kind?: 'membership' }) => Promise<void>): () => void
  }
  /** Authenticated per-user SSE subscriptions to the configured runner. */
  observerTail?: {
    watchCc(userId: string, slug: string, id: string, onItems: (items: CcItem[]) => void): () => void
    watchCx(userId: string, id: string, onItems: (items: CxItem[]) => void): () => void
  }
  /** Релей живого PTY-терминала по машине (отдельно от однострочного exec). */
  pty?: PtyRelay
  /** Процесс-глобальный менеджер CI-ранов (события переживают reconnect). */
  /** Лента кадров ранов канбана (порт `KanbanService.runs`). */
  ci?: KanbanRunFeed
  /** Шина кадров самого ядра: журнал команд машины, watchdog, снимки проверки. */
  frames?: { subscribe(listener: (m: ServerMessage, ownerUserId: string) => void): () => void }
  /** Телеметрия обращений к базе знаний (кадры kb.usage своему пользователю). */
  kbUsage?: KbUsageTracker
  /** Единый per-user auth-снимок и изменения CLI. */
  authStatus?: AuthStatusState
  /**
   * Relay действий веб-превью (mcp__browser__*): подписка доставляет клиенту
   * кадры preview.action его пользователя, resolve возвращает preview.result.
   */
  preview?: {
    subscribe(userId: string, sink: (m: ServerMessage) => void): () => void
    resolve(userId: string, requestId: string, outcome: { ok: boolean; result?: PreviewActionResult; error?: string }, conversationId?: string): void
  }
  /** Make: кадры make.changed своего пользователя (файлы проекта изменились). */
  make?: { subscribe(userId: string, sink: (m: ServerMessage) => void): () => void }
  /**
   * Действия канбан-ассистента в интерфейсе (mcp__kanban__ui_*): подписка
   * доставляет клиенту кадры widget.action, resolve принимает widget.result.
   */
  widgetUi?: {
    subscribe(userId: string, sink: (m: ServerMessage) => void): () => void
    resolve(userId: string, requestId: string, outcome: { ok: boolean; result?: WidgetUiActionResult; error?: string }, conversationId?: string): void
    /** Экран пользователя сменился во время хода — обновить снимок инструментов. */
    surfaceChanged(userId: string, conversationId: string, surface: WidgetSurfaceSnapshot): void
  }
}

/** Минимальный релей PTY для сессии (реализует AgentRegistry). */
export interface PtyRelay {
  start(agentId: string, ptyId: string, cols: number, rows: number, cwd: string | undefined, emit: (e: PtyEvent) => void): void
  input(ptyId: string, data: string): void
  resize(ptyId: string, cols: number, rows: number): void
  /** Отвязать WS-клиента, сохранив shell для повторного подключения. */
  detach(ptyId: string): void
  kill(ptyId: string): void
}

export function createSession(deps: SessionDeps): WsHandlers {
  let stt: SttSession | null = null
  let tts: TtsSession | null = null
  let unsubDownload: (() => void) | null = null
  let unsubAgents: (() => void) | null = null
  let unsubBoard: (() => void) | null = null
  let unsubSessions: (() => void) | null = null
  let unsubPreparationRuns: (() => void) | null = null
  let unsubTaskRepositories: (() => void) | null = null
  let unsubQaStages: (() => void) | null = null
  let unsubReleases: (() => void) | null = null
  let unsubImprovements: (() => void) | null = null
  let unsubPreparationNotifications: (() => void) | null = null
  let boardProjectId: string | null = null
  /** Просит ли подписчик отдавать и давно завершённые задачи («Показать завершённые»). */
  let unsubTurns: (() => void) | null = null
  let unsubCi: (() => void) | null = null
  let unsubFrames: (() => void) | null = null
  let unsubKbUsage: (() => void) | null = null
  let unsubPreview: (() => void) | null = null
  let unsubMake: (() => void) | null = null
  let unsubWidgetUi: (() => void) | null = null
  let unsubAuthStatus: (() => void) | null = null
  let ccTailStop: (() => void) | null = null
  let cxTailStop: (() => void) | null = null
  const ptyIds = new Set<string>()

  function pcmFromBinary(data: Buffer): Int16Array {
    const copy = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
    return new Int16Array(copy)
  }

  return {
    async onOpen(ctx) {
      // A delegated socket is a conversation transport, not a user session.  Do
      // not attach it to account-wide feeds (machines, projects, CI, previews,
      // auth status, or another browser's queued work).  Conversation frames
      // still pass through the per-event grant check installed by server.ts.
      if (deps.delegation || deps.chatOnly) {
        unsubTurns = deps.turns.subscribe((message, ownerUserId) => {
          if (ownerUserId === deps.user.name) ctx.send(message)
        })
        return
      }
      if (deps.authStatus) {
        let delivered = ''
        unsubAuthStatus = deps.authStatus.subscribe((status, userId) => {
          if (userId !== deps.user.name) return
          delivered = JSON.stringify(status)
          ctx.send({ t: 'auth.status', v: 1, status })
        })
        void deps.authStatus.get(deps.user.name, true).then((status) => {
          if (JSON.stringify(status) !== delivered) ctx.send({ t: 'auth.status', v: 1, status })
        }).catch(() => undefined)
      }
      unsubDownload = deps.modelDownload?.subscribe((ev) => ctx.send(ev)) ?? null
      unsubTurns = deps.turns.subscribe((m, ownerUserId) => {
        if (ownerUserId === deps.user.name) ctx.send(m)
      })
      ctx.send({ t: 'claude.active', turns: deps.turns.active(deps.user.name) })
      // Подписки на ленты — до первого ожидания базы: кадр, пришедший пока resumeQueues ходит в Postgres,
      // иначе потерялся бы (relay превью и kb.usage отвечали «клиент не подключён»).
      if (deps.ci) {
        unsubCi = deps.ci.subscribe((m, ownerUserId) => {
          if (ownerUserId === deps.user.name) ctx.send(m)
        })
      }
      if (deps.frames) {
        unsubFrames = deps.frames.subscribe((m, ownerUserId) => {
          if (ownerUserId === deps.user.name) ctx.send(m)
        })
      }
      if (deps.kbUsage) {
        unsubKbUsage = deps.kbUsage.subscribe((m, ownerUserId) => {
          if (ownerUserId === deps.user.name) ctx.send(m)
        })
      }
      if (deps.preview) {
        unsubPreview = deps.preview.subscribe(deps.user.name, (m) => ctx.send(m))
      }
      if (deps.make) {
        unsubMake = deps.make.subscribe(deps.user.name, (m) => ctx.send(m))
      }
      if (deps.widgetUi) {
        unsubWidgetUi = deps.widgetUi.subscribe(deps.user.name, (m) => ctx.send(m))
      }
      await deps.turns.resumeQueues(deps.user.name, frame => ctx.send(frame))
      if (deps.agentsFeed) {
        ctx.send({ t: 'agents', agents: await deps.agentsFeed.list() })
        unsubAgents = deps.agentsFeed.subscribe(async () =>
          ctx.send({ t: 'agents', agents: await deps.agentsFeed!.list() })
        )
      }
      if (deps.preparationNotifications) {
        unsubPreparationNotifications = deps.preparationNotifications.subscribe(async (event) => {
          if (event.userId ? event.userId !== deps.user.name : !await deps.preparationNotifications!.canAccess(event.projectId)) return
          // Смена состава участников меняет и доступные уведомления, и роль, поэтому
          // кадра нужно два: старый инвалидирует список уведомлений, новый говорит
          // перечитать сам проект. Обратной дороги нет — по кадру уведомлений
          // проект перечитывать нельзя, он приходит на каждое событие рана.
          if (event.kind === 'membership') ctx.send({ t: 'project.membership', v: 1, projectId: event.projectId })
          ctx.send({ t: 'task-preparation.notifications.invalidate', v: 1, projectId: event.projectId })
          // Адресное событие может касаться приглашения — а приглашённый ещё не
          // участник проекта, и по членству его не найти.
          if (event.userId) ctx.send({ t: 'invitations.invalidate', v: 1 })
        })
      }
      if (deps.sessions) {
        unsubSessions = deps.sessions.onChange((event) => {
          if (event.user !== deps.user.name) return
          // Завершили именно это соединение — говорим об этом адресно: иначе
          // вкладка узнает о потере доступа только на следующем запросе к API.
          if (event.revokedSid && deps.sid && event.revokedSid === deps.sid) ctx.send({ t: 'session.revoked', v: 1, sid: event.revokedSid })
          else ctx.send({ t: 'sessions.update', v: 1 })
        })
      }
      if (deps.board) {
        unsubBoard = deps.board.subscribe((projectId) => {
          if (projectId !== boardProjectId) return
          ctx.send({ t: 'board.changed', projectId })
        })
        unsubPreparationRuns = deps.board.subscribePreparationRuns((update) => {
          if (update.userId !== deps.user.name) return
          ctx.send({ t: 'preparation.run.updated', projectId: update.projectId, taskId: update.taskId, runId: update.runId })
        })
        unsubTaskRepositories = deps.board.subscribeTaskRepositories(async (update) => {
          if (!await deps.board?.canAccess(update.projectId)) return
          ctx.send({ t: 'task.repositories.updated', projectId: update.projectId, taskId: update.taskId })
        })
        // Улучшения смотрят на открытой доске — адресуем кадр её подписчику.
        unsubImprovements = deps.board.subscribeImprovements((projectId) => {
          if (projectId !== boardProjectId) return
          ctx.send({ t: 'project.improvements.updated', projectId })
        })
        // Гейт тот же, что у репозиториев: кадр уходит только тем, кому доска видна.
        unsubQaStages = deps.board.subscribeQaStages(async (update) => {
          if (!await deps.board?.canAccess(update.projectId)) return
          ctx.send({ t: 'qa.stage.updated', projectId: update.projectId, taskId: update.taskId, stage: update.stage })
        })
        // Release Center открыт у участников проекта — тот же гейт видимости доски.
        unsubReleases = deps.board.subscribeReleases?.(async (update) => {
          if (!await deps.board?.canAccess(update.projectId)) return
          ctx.send({ t: 'release.updated', projectId: update.projectId, releaseId: update.releaseId, status: update.status })
        }) ?? null
      }
    },
    async onMessage(msg, ctx) {
      switch (msg.t) {
        case 'claude.send':
          if (msg.messageId) ctx.send({ t: 'claude.accepted', conversationId: msg.conversationId, messageId: msg.messageId })
          if (msg.queueOnly === true && !msg.messageId) {
            ctx.send({ t: 'claude.error', conversationId: msg.conversationId, message: 'message_not_found' })
            break
          }
          void deps.turns.start({
            delegation: deps.delegation,
            ...(deps.billingSession ? { billingSession: deps.billingSession } : {}),
            userId: deps.user.name,
            conversationId: msg.conversationId,
            messageId: msg.messageId,
            answerQuestionId: msg.answerQuestionId,
            ...(msg.runPlan !== undefined ? { runPlan: msg.runPlan } : {}),
            ...(msg.answerWithModel !== undefined ? { answerWithModel: msg.answerWithModel } : {}),
            ...(validDispatchRequest(msg.dispatch) ? { dispatch: msg.dispatch } : {}),
            ...(msg.queueOnly === true ? { queueOnly: true } : {}),
            segments: msg.segments,
            attachments: msg.attachments,
            ...(msg.thin === true ? { thin: true } : {}),
            verbose: msg.verbose,
            execTarget: msg.execTarget,
            skipProjectSync: msg.skipProjectSync,
            assistantContext: msg.assistantContext
          })
          break
        case 'claude.cancel': {
          // Legacy cancel-all applies only to this user and selected tenant.
          // Never pass an absent ID to the process-global cancellation method.
          const ids = msg.conversationId ? [msg.conversationId]
            : deps.turns.active(deps.user.name).map(turn => turn.conversationId)
          for (const id of ids) {
            const conversation = await deps.db.chat.getConversation(deps.user.name, id)
            if (!conversation || (conversation.tenantId && conversation.tenantId !== deps.user.account?.tenantId)) continue
            await deps.turns.cancel(id)
          }
          break
        }
        case 'claude.queue.control':
          // The UI reads the selected conversation on reconnect, including an empty queue.
          if (msg.action === 'read') await deps.turns.queueSnapshot(deps.user.name, msg.conversationId, frame => ctx.send(frame))
          else await deps.turns.queueControl(deps.user.name, msg)
          break
        case 'claude.queue.edit':
          await deps.turns.editQueued(deps.user.name, msg.conversationId, msg.id, msg.text, msg.segments)
          break
        case 'claude.queue.delete':
          await deps.turns.deleteQueued(deps.user.name, msg.conversationId, msg.id)
          break
        case 'claude.queue.reorder':
          await deps.turns.reorderQueued(deps.user.name, msg.conversationId, msg.ids)
          break
        case 'claude.queue.now':
          await deps.turns.sendQueuedNow(deps.user.name, msg.conversationId, msg.id)
          break

        case 'audio.start': {
          const sttCap = (await deps.capabilities()).stt
          if (!sttCap.available) {
            ctx.send({ t: 'stt.error', message: sttCap.reason, code: sttCap.code, retryable: sttCap.retryable })
            break
          }
          stt?.dispose()
          stt = createSttSession({
            engine: deps.sttEngine,
            client: deps.sttClient,
            getModel: deps.getWhisperModel,
            send: ctx.send,
            language: deps.language,
            diarization: deps.diarization,
            isDiarizationEnabled: async () => (await deps.db.settings.getSettings(deps.user.name)).diarization
          })
          await stt.start(msg.sampleRate)
          break
        }
        case 'audio.stop':
          stt?.stop()
          break

        case 'stt.download':
          deps.modelDownload?.start()
          break

        case 'tts.speak': {
          const ttsCap = (await deps.capabilities()).tts
          if (!ttsCap.available) {
            ctx.send({ t: 'tts.error', message: ttsCap.reason, code: ttsCap.code, retryable: ttsCap.retryable })
            break
          }
          if (!tts) tts = createTtsSession({ client: deps.ttsClient, send: ctx.send, ownerId: deps.user.name })
          tts.speak(msg.text, msg.voice)
          break
        }
        case 'tts.cancel':
          tts?.cancel()
          break
        case 'tts.downloadVoice':
          if (deps.downloadVoice) {
            const id = msg.id
            void deps
              .downloadVoice(id, (percent) => ctx.send({ t: 'tts.voiceProgress', id, percent }))
              .then(() => ctx.send({ t: 'tts.voiceDone', id }))
              .catch((err) =>
                ctx.send({
                  t: 'tts.voiceError',
                  id,
                  message: err instanceof Error ? err.message : String(err)
                })
              )
          }
          break

        case 'cc.tail.start': {
          ccTailStop?.()
          const { slug, id } = msg
          ccTailStop = deps.observerTail?.watchCc(deps.user.name, slug, id, (items) =>
            ctx.send({ t: 'cc.tail', slug, id, items })
          ) ?? null
          break
        }
        case 'cc.tail.stop':
          ccTailStop?.()
          ccTailStop = null
          break

        case 'cx.tail.start': {
          cxTailStop?.()
          const { id } = msg
          cxTailStop = deps.observerTail?.watchCx(deps.user.name, id, (items) => ctx.send({ t: 'cx.tail', id, items })) ?? null
          break
        }
        case 'cx.tail.stop':
          cxTailStop?.()
          cxTailStop = null
          break

        case 'pty.start': {
          const allowed = await deps.db.machines.canUseAgent(deps.user.name, msg.agentId, msg.projectId)
          if (!allowed) {
            ctx.send({ t: 'pty.error', ptyId: msg.ptyId, message: 'Машина не найдена' })
            break
          }
          // Живой shell — это полный доступ: машине, предоставленной «только для чтения», терминал не открываем (п.18).
          if (!await deps.db.machines.canWriteAgent(deps.user.name, msg.agentId, msg.projectId)) {
            ctx.send({ t: 'pty.error', ptyId: msg.ptyId, message: 'Машина предоставлена проекту только для чтения: терминал недоступен' })
            break
          }
          ptyIds.add(msg.ptyId)
          deps.pty?.start(msg.agentId, msg.ptyId, msg.cols, msg.rows, msg.cwd, (e) => ctx.send(e))
          break
        }
        case 'pty.input':
          deps.pty?.input(msg.ptyId, msg.data)
          break
        case 'pty.resize':
          deps.pty?.resize(msg.ptyId, msg.cols, msg.rows)
          break
        case 'pty.kill':
          ptyIds.delete(msg.ptyId)
          deps.pty?.kill(msg.ptyId)
          break

        case 'board.subscribe': {
          // Membership only: the snapshot is never sent over WS, and building it for a check starves the database pool.
          if (!await deps.board?.canAccess(msg.projectId)) break
          boardProjectId = msg.projectId
          break
        }
        case 'board.unsubscribe':
          boardProjectId = null
          break
        case 'ci.subscribe': {
          const snap = await deps.ci?.snapshot(deps.user.name, msg.runId)
          if (snap) ctx.send(snap)
          break
        }
        case 'ci.unsubscribe':
          break
        case 'widget.surface':
          deps.widgetUi?.surfaceChanged(deps.user.name, msg.conversationId, msg.surface)
          break
        case 'widget.result':
          // Ответ на действие ассистента в UI: релей сам сверит пользователя.
          deps.widgetUi?.resolve(deps.user.name, msg.requestId, {
            ok: msg.ok === true,
            ...(msg.result !== undefined ? { result: msg.result } : {}),
            ...(typeof msg.error === 'string' ? { error: msg.error } : {})
          }, msg.conversationId)
          break
        case 'preview.result':
          // Ответ на действие превью: relay сам сверит пользователя и requestId.
          deps.preview?.resolve(deps.user.name, msg.requestId, {
            ok: msg.ok === true,
            ...(msg.result !== undefined ? { result: msg.result } : {}),
            ...(typeof msg.error === 'string' ? { error: msg.error } : {})
          }, msg.conversationId)
          break

        default:
          break
      }
    },
    onBinary(data) {
      stt?.chunk(pcmFromBinary(data))
    },
    onClose() {
      stt?.dispose()
      stt = null
      tts?.dispose()
      tts = null
      unsubDownload?.()
      unsubDownload = null
      unsubAgents?.()
      unsubAgents = null
      unsubBoard?.()
      unsubBoard = null
      unsubSessions?.()
      unsubSessions = null
      unsubPreparationRuns?.()
      unsubPreparationRuns = null
      unsubTaskRepositories?.()
      unsubTaskRepositories = null
      unsubQaStages?.()
      unsubQaStages = null
      unsubReleases?.()
      unsubReleases = null
      unsubImprovements?.()
      unsubImprovements = null
      unsubPreparationNotifications?.()
      unsubPreparationNotifications = null
      boardProjectId = null
      unsubTurns?.()
      unsubTurns = null
      unsubCi?.()
      unsubCi = null
      unsubFrames?.()
      unsubFrames = null
      unsubKbUsage?.()
      unsubKbUsage = null
      unsubPreview?.()
      unsubMake?.()
      unsubWidgetUi?.()
      unsubWidgetUi = null
      unsubMake = null
      unsubAuthStatus?.()
      unsubPreview = null
      ccTailStop?.()
      ccTailStop = null
      cxTailStop?.()
      cxTailStop = null
      for (const id of ptyIds) deps.pty?.detach(id)
      ptyIds.clear()
    }
  }
}
