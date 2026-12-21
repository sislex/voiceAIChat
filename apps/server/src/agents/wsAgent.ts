// WS-маршрут /agent: подключение компаньон-агента с машины пользователя.
// Первое сообщение — agent.register {token}; после успешной авторизации
// сообщения exec.* уходят в реестр. Heartbeat tolerates backlogged pong frames.

import type { WebSocket } from 'ws'
import { compareVersions } from '@sislexa/agent-contracts'
import { mediaNotice, screenNotice, type AgentInstance, type AgentRegister, type AgentToServer, type ServerToAgent } from '@voicechat/shared'
import { servedAgent } from './agentScript.js'
import { hashAgentToken, type VoiceChatDb } from '../db/database.js'
import type { AgentRegistry } from './registry.js'

/** Check both directions; outgoing traffic alone is not evidence of liveness. */
export function monitorAgentSocket(socket: WebSocket, onTimeout: () => void, onActivity?: () => void): () => void {
  const configured = Number(process.env.VC_AGENT_PONG_TIMEOUT_MS)
  const timeoutMs = Number.isFinite(configured) && configured > 0 && configured <= 2_147_483_647 ? configured : 45_000
  let pending: string | null = null
  let sequence = 0
  let deadline: ReturnType<typeof setTimeout> | null = null
  const stop = (): void => {
    clearInterval(interval)
    if (deadline) clearTimeout(deadline)
    deadline = null
    socket.off('message', activity)
    socket.off('pong', pong)
    socket.off('close', stop)
  }
  const fail = (): void => { stop(); onTimeout() }
  // Run directly on receipt, before asynchronous application-message processing.
  const activity = (): void => {
    onActivity?.()
    if (pending !== null) deadline?.refresh()
  }
  const pong = (data: Buffer): void => {
    if (pending === null || data.toString() !== pending) return
    onActivity?.()
    pending = null
    if (deadline) clearTimeout(deadline)
    deadline = null
  }
  const interval = setInterval(() => {
    if (pending !== null) return
    pending = String(++sequence)
    deadline = setTimeout(fail, timeoutMs)
    try { socket.ping(pending) } catch { fail() }
  }, 15_000)
  socket.on('message', activity)
  socket.on('pong', pong)
  socket.on('close', stop)
  return stop
}

function registrationInstance(msg: AgentRegister): AgentInstance | undefined {
  const { instanceId, pid, startedAt, hostname, role } = msg
  if (typeof instanceId !== 'string' || !instanceId || typeof hostname !== 'string' ||
      typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0 ||
      typeof startedAt !== 'number' || !Number.isSafeInteger(startedAt) || startedAt < 0 ||
      (role !== 'service' && role !== 'handoff' && role !== 'manual')) return
  // Only forward instance metadata. The registration frame also contains a token.
  return { instanceId, pid, startedAt, hostname, role }
}

export interface AgentWsMeta {
  /** IP подключения (x-forwarded-for / remoteAddress) — для привязки токена и журнала безопасности. */
  ip?: string
}

export function attachAgentWs(socket: WebSocket, db: VoiceChatDb, registry: AgentRegistry, meta: AgentWsMeta = {}): void {
  let agentId: string | null = null
  let owner: string | null = null
  let stopHeartbeat = (): void => {}
  let updateOffered = false

  const send = (msg: ServerToAgent): void => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg))
  }

  let stopped = false
  let registered = false
  const cleanup = (): void => {
    stopped = true
    stopHeartbeat()
    if (registered && agentId) {
      registered = false
      registry.unregister(agentId, socket)
    }
  }
  const failed = (event: string, error: unknown): void => {
    console.error(`[agent-ws] ${event} failed:`, error)
    cleanup()
    // 1013 asks the companion to reconnect; do not report a permanent token denial.
    try { socket.close(1013, 'Service temporarily unavailable; retry later') }
    catch { /* The transport may already be gone. */ }
  }

  const handleMessage = async (data: Buffer, isBinary: boolean): Promise<void> => {
    if (stopped) return
    if (isBinary) return
    let msg: AgentToServer
    try {
      msg = JSON.parse(data.toString()) as AgentToServer
    } catch {
      return
    }

    if (!agentId) {
      // До регистрации принимаем только agent.register.
      if (msg.t !== 'agent.register' || typeof msg.token !== 'string') {
        send({ t: 'agent.denied', reason: 'Сначала agent.register с токеном' })
        socket.close()
        return
      }
      const rec = await db.machines.findAgentByTokenHash(hashAgentToken(msg.token))
      const ip = meta.ip ?? ''
      const deny = async (reason: string): Promise<void> => {
        if (rec?.userId) await db.identity.logSecurityEvent({ user: rec.userId, type: 'agent_rejected', ip, details: `${rec.name}: ${reason}` })
        send({ t: 'agent.denied', reason })
        socket.close()
      }
      if (!rec) return deny('Неверный токен')
      // Срок токена и привязка к IP (machines-roadmap п.11).
      if (rec.tokenExpiresAt !== null && rec.tokenExpiresAt <= Date.now()) return deny('Токен истёк — перевыпустите его в списке машин')
      if (rec.pinIp && rec.lastIp && ip && rec.lastIp !== ip) return deny(`Токен привязан к IP ${rec.lastIp}, подключение с ${ip} отклонено`)
      if (stopped) return
      const version = typeof msg.version === 'string' ? msg.version : '0.1.0'
      const result = registry.register(rec.id, rec.name, socket, rec.policy, version, msg.imageHost, registrationInstance(msg))
      if (result && !result.accepted) { stopped = true; return }
      agentId = rec.id
      owner = rec.userId
      registered = true
      if (result?.incident && owner) {
        const writes = await Promise.allSettled([
          db.machines.logMachineEvent({ machineId: rec.id, userId: owner, state: 'agent_duplicate', at: Date.now(), offlineForMs: 0 }),
          db.identity.logSecurityEvent({ user: owner, type: 'agent_duplicate', ip, details: `${rec.name}: ${result.incident}` })
        ])
        for (const write of writes) if (write.status === 'rejected') console.error('[agent_duplicate] audit failed', write.reason)
      }
      if (ip) await db.machines.recordAgentIp(rec.id, ip)
      if (owner) await db.identity.logSecurityEvent({ user: owner, type: 'agent_connected', ip, details: `${rec.name} v${version}` })
      await db.machines.touchAgent(rec.id)
      if (stopped || socket.readyState !== socket.OPEN) return
      send({ t: 'agent.registered', id: rec.id, name: rec.name, policy: rec.policy, ...screenNotice(rec.policy), ...mediaNotice(rec.policy) })
      stopHeartbeat = monitorAgentSocket(socket, () => {
        // Remove online state immediately; running execs get a reconnect grace period.
        cleanup()
        socket.terminate()
      }, () => registry.noteActivity(rec.id, socket))
      // Self-update (stand-https-v1 C01): only a supervised agent (systemd/launchd/Android restarts it) older
      // than the served bundle gets agent.update, once per connection. Unsupervised and legacy agents
      // keep the agent.updateAvailable hint sent by the registry version checks.
      if ((msg.supervisor === 'systemd' || msg.supervisor === 'launchd' || msg.supervisor === 'android') && !updateOffered) {
        let served: ReturnType<typeof servedAgent> | null = null
        try { served = servedAgent() } catch { /* bundle unreadable: no update offer */ }
        if (served && compareVersions(served.version, version) > 0) {
          updateOffered = true
          registry.requestUpdate(rec.id, served.version, served.sha256)
          if (rec.userId) await db.identity.logSecurityEvent({ user: rec.userId, type: 'agent_update_sent', ip, details: `${rec.name} v${msg.version ?? '0.1.0'} → v${served.version} (${msg.supervisor})` })
        }
      }
      return
    }

    if (!registry.isCurrentSocket(agentId, socket)) return

    // Registration is handled only once per connection.
    if (msg.t === 'agent.register') return

    // Смена политики с машины: сохраняем у владельца и раздаём (эхо агенту).
    if (msg.t === 'agent.setPolicy') {
      const policy: Partial<import('@voicechat/shared').AgentPolicy> = { ...msg.policy }
      delete policy.remoteScreen
      delete policy.remoteMedia
      const saved = owner && await db.machines.setAgentPolicy(owner, agentId, policy)
      if (saved) registry.updatePolicy(agentId, saved)
      return
    }

    await registry.handleMessage(agentId, msg)
  }

  // EventEmitter does not await listeners. Own every rejection and serialize registration.
  let messages: Promise<void> = Promise.resolve()
  socket.on('message', (data: Buffer, isBinary: boolean) => {
    messages = messages.then(() => handleMessage(data, isBinary)).catch(error => failed('message', error))
    return messages
  })

  socket.on('pong', () => {
    if (!stopped && agentId) return db.machines.touchAgent(agentId).catch(error => failed('pong', error))
  })

  socket.on('close', () => {
    cleanup()
    if (agentId) return db.machines.touchAgent(agentId).catch(error => {
      console.error('[agent-ws] close failed:', error)
    })
  })
}
