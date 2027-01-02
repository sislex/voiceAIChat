import { describe, it, expect, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { promisify } from 'node:util'
import { attachAgentWs } from './wsAgent'
import { AgentRegistry } from './registry'
import { VoiceChatDb } from '../db/database'
import type { WebSocket } from 'ws'
import type { AgentRegister } from '@voicechat/shared'

const served = vi.hoisted(() => ({ version: '0.36.0', sha256: 'ab'.repeat(32) }))
vi.mock('./agentScript.js', () => ({ servedAgent: () => served }))

// Фейковый WebSocket: собираем отправленное и эмулируем входящие сообщения.
function fakeSocket() {
  const handlers = new EventEmitter()
  const sent: Array<{ t: string; reason?: string; version?: string; sha256?: string }> = []
  const socket = {
    OPEN: 1, readyState: 1,
    send: (d: string) => sent.push(JSON.parse(d)),
    close: vi.fn(),
    terminate: vi.fn(),
    ping: vi.fn(),
    on: handlers.on.bind(handlers),
    off: handlers.off.bind(handlers)
  } as unknown as WebSocket
  return { socket, sent, emit: async (event: string, ...args: unknown[]) => {
    for (const listener of handlers.listeners(event)) await listener(...args)
  }, message: async (obj: object) => { await handlers.listeners('message')[0]!(Buffer.from(JSON.stringify(obj)), false) } }
}

describe('attachAgentWs heartbeat and replacement', () => {
  const db = {
    machines: {
      findAgentByTokenHash: async () => ({ id: 'm2', name: 'm2', userId: null, tokenExpiresAt: null }),
      touchAgent: async () => {}
    }
  } as unknown as VoiceChatDb

  async function connect(registry: AgentRegistry) {
    const s = fakeSocket()
    attachAgentWs(s.socket, db, registry)
    await s.message({ t: 'agent.register', token: 'test', version: '0.26.0' })
    return s
  }

  it('uses only the current registration for rooted operations after a downgrade', async () => {
    const registry = new AgentRegistry()
    const modern = fakeSocket()
    attachAgentWs(modern.socket, db, registry)
    await modern.message({ t: 'agent.register', token: 'test', version: '0.36.0', capabilities: { fsRoot: true } })
    expect(registry.capabilitiesOf('m2')).toEqual({ fsRoot: true })
    const pending = [
      registry.fsRead('m2', '/work/a', undefined, '/work'),
      registry.fsRead('m2', '/work', 'prefix', '/work'),
      registry.fsWrite('m2', '/work/a', 'YQ==', '/work')
    ]
    expect(modern.sent.filter(frame => frame.t.startsWith('fs.'))).toMatchObject([
      { t: 'fs.read', root: '/work', path: '/work/a' },
      { t: 'fs.read-prefix', root: '/work', path: '/work' },
      { t: 'fs.write', root: '/work', path: '/work/a' }
    ])
    const settled = Promise.allSettled(pending)
    const legacy = await connect(registry)
    try {
      await modern.emit('close')
      await settled
      expect(registry.versionOf('m2')).toBe('0.26.0')
      expect(registry.capabilitiesOf('m2')).toBeUndefined()
      await expect(registry.fsRead('m2', '/work/a', undefined, '/work')).rejects.toThrow(/папки CLI/)
      expect(legacy.sent.some(frame => frame.t.startsWith('fs.'))).toBe(false)
    } finally {
      await legacy.emit('close')
    }
  })

  it('audits the sixth replacement once and keeps the selected socket during cooldown', async () => {
    const registry = new AgentRegistry()
    const logSecurityEvent = vi.fn(async () => {})
    const logMachineEvent = vi.fn(async () => {})
    const store = {
      identity: { logSecurityEvent },
      machines: { ...db.machines, logMachineEvent,
        findAgentByTokenHash: async () => ({ id: 'm2', name: 'Mac', userId: 'bob', tokenExpiresAt: null }) }
    } as unknown as VoiceChatDb
    const peers = Array.from({ length: 8 }, fakeSocket)
    try {
      for (const [i, peer] of peers.entries()) {
        attachAgentWs(peer.socket, store, registry)
        await peer.message({ t: 'agent.register', token: 'secret', version: '1.0.' + i,
          role: 'service', hostname: 'Mac', instanceId: String(i), pid: 100 + i, startedAt: i })
      }
      expect(logMachineEvent).toHaveBeenCalledTimes(1)
      expect(logMachineEvent).toHaveBeenCalledWith(expect.objectContaining({ state: 'agent_duplicate', machineId: 'm2' }))
      expect(logSecurityEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'agent_duplicate', details: expect.stringContaining('105, 106') }))
      expect(registry.isCurrentSocket('m2', peers[6]!.socket)).toBe(true)
      expect(peers[7]!.socket.close).toHaveBeenCalledWith(4009)
      expect(peers[7]!.sent).toMatchObject([{ t: 'agent.duplicate', action: 'exit' }])
      expect(JSON.stringify(peers[7]!.sent)).not.toContain('secret')
    } finally { for (const peer of peers) await peer.emit('close') }
  })

  it('evicts a silent socket after 60 seconds and rejects work after reconnect grace', async () => {
    vi.useFakeTimers()
    try {
      const registry = new AgentRegistry({ newId: () => 'command' })
      const first = await connect(registry)
      const pending = registry.exec('m2', 'pwd', 120_000).catch(error => error)
      await vi.advanceTimersByTimeAsync(15_000)
      expect(first.socket.ping).toHaveBeenCalledTimes(1)
      // Outbound commands and an unrelated pong must not hide a missing heartbeat reply.
      await first.emit('pong', Buffer.from('unrelated'))
      await vi.advanceTimersByTimeAsync(45_000)
      expect(first.socket.terminate).toHaveBeenCalledTimes(1)
      expect(registry.isOnline('m2')).toBe(false)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(await pending).toBeInstanceOf(Error)
      const second = await connect(registry)
      const result = registry.exec('m2', 'pwd', 120_000)
      await second.message({ t: 'exec.chunk', execId: 'command', data: '/workspace' })
      await second.message({ t: 'exec.done', execId: 'command', exitCode: 0, timedOut: false })
      expect(await result).toMatchObject({ exitCode: 0, output: '/workspace', timedOut: false })
      await second.emit('close')
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it.each([undefined, '12000', 'invalid'])('keeps incoming data alive with delayed pong (timeout %s)', async timeout => {
    vi.useFakeTimers()
    if (timeout !== undefined) vi.stubEnv('VC_AGENT_PONG_TIMEOUT_MS', timeout)
    try {
      const registry = new AgentRegistry()
      const s = await connect(registry)
      await vi.advanceTimersByTimeAsync(15_000)
      for (let i = 0; i < 12; i++) {
        await vi.advanceTimersByTimeAsync(10_000)
        await s.emit('message', Buffer.from('{}'), false)
      }
      expect(s.socket.terminate).not.toHaveBeenCalled()
      await s.emit('pong', Buffer.from(String(vi.mocked(s.socket.ping).mock.calls[0]![0])))
      await vi.advanceTimersByTimeAsync(15_000)
      expect(s.socket.terminate).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(timeout === '12000' ? 12_000 : 45_000)
      expect(s.socket.terminate).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.unstubAllEnvs(); vi.useRealTimers() }
  })

  it.each(['close', 'replacement'])('preserves a running stream through %s without restarting it', async mode => {
    vi.useFakeTimers()
    try {
      const registry = new AgentRegistry({ newId: () => 'command' })
      const first = await connect(registry)
      const chunks: string[] = []
      const result = registry.execStream('m2', 'pwd', 120_000, chunk => chunks.push(chunk))
      await first.message({ t: 'exec.chunk', execId: 'command', data: 'before' })
      if (mode === 'close') {
        await first.emit('close')
        await vi.advanceTimersByTimeAsync(20_000)
      }
      const second = await connect(registry)
      await first.emit('close')
      await first.message({ t: 'exec.error', execId: 'command', message: 'stale' })
      await second.message({ t: 'exec.chunk', execId: 'command', data: 'after' })
      await second.message({ t: 'exec.done', execId: 'command', exitCode: 0 })
      expect(await result).toMatchObject({ exitCode: 0, timedOut: false })
      expect(chunks).toEqual(['before', 'after'])
      expect(second.sent.some(msg => msg.t === 'exec.start')).toBe(false)
      await second.emit('close')
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('keeps responsive sockets online across deadlines and clears timers on close', async () => {
    vi.useFakeTimers()
    try {
      const registry = new AgentRegistry()
      const s = await connect(registry)
      for (let i = 0; i < 4; i++) {
        await vi.advanceTimersByTimeAsync(15_000)
        const payload = vi.mocked(s.socket.ping).mock.calls.at(-1)![0]
        await s.emit('pong', Buffer.from(String(payload)))
      }
      expect(registry.isOnline('m2')).toBe(true)
      expect(s.socket.terminate).not.toHaveBeenCalled()
      await s.emit('close')
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('ignores late close and application messages from the replaced socket', async () => {
    vi.useFakeTimers()
    try {
      const registry = new AgentRegistry({ newId: () => 'command' })
      const first = await connect(registry)
      const second = await connect(registry)
      const result = registry.exec('m2', 'pwd', 120_000)
      await first.message({ t: 'exec.error', execId: 'command', message: 'stale' })
      await first.emit('close')
      expect(registry.isCurrentSocket('m2', second.socket)).toBe(true)
      await second.message({ t: 'exec.done', execId: 'command', exitCode: 0, timedOut: false })
      expect(await result).toMatchObject({ exitCode: 0 })
      await second.emit('close')
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
})

describe('published companion recovery', () => {
  it('reconnects a half-open connection and runs exec without restarting the agent process', async () => {
    const script = `
      import assert from 'node:assert/strict'
      import { once } from 'node:events'
      import { mkdtemp, rm } from 'node:fs/promises'
      import { tmpdir } from 'node:os'
      import { join } from 'node:path'
      import { WebSocketServer } from 'ws'
      import { startConnection } from '@sislexa/agent/connection'
      import { attachAgentWs } from ${JSON.stringify(new URL('./wsAgent.ts', import.meta.url).href)}
      import { AgentRegistry } from ${JSON.stringify(new URL('./registry.ts', import.meta.url).href)}
      const root = await mkdtemp(join(tmpdir(), 'agent-recovery-'))
      const registry = new AgentRegistry()
      const db = { machines: {
        findAgentByTokenHash: async () => ({ id: 'm2', name: 'm2', userId: null, tokenExpiresAt: null }),
        touchAgent: async () => {}
      }}
      let silent = false, registrations = 0, peer
      const server = new WebSocketServer({ host: '127.0.0.1', port: 0, autoPong: false })
      server.on('connection', socket => {
        peer = socket
        socket.on('ping', data => { if (!silent) socket.pong(data) })
        attachAgentWs(socket, db, registry)
      })
      await once(server, 'listening')
      let recovered
      const recovery = new Promise(resolve => { recovered = resolve })
      const agent = startConnection({
        serverUrl: 'ws://127.0.0.1:' + server.address().port,
        token: 'test', rootDir: root
      }, { onRegistered: () => { if (++registrations === 2) recovered() } },
      { heartbeatIntervalMs: 100, heartbeatTimeoutMs: 1000 })
      try {
        while (registrations === 0) await new Promise(resolve => setTimeout(resolve, 10))
        const original = peer
        silent = true
        // Keep the TCP socket open while dropping replies, as a broken tunnel can.
        await once(original, 'close')
        silent = false
        await recovery
        assert.notEqual(peer, original)
        const result = await registry.exec('m2', 'printf heartbeat-ok', 5000)
        assert.equal(result.exitCode, 0)
        assert.equal(result.output, 'heartbeat-ok')
        console.log('reconnected and executed')
      } finally {
        agent.stop()
        for (const socket of server.clients) socket.terminate()
        await new Promise(resolve => server.close(resolve))
        await rm(root, { recursive: true, force: true })
      }
    `
    const { stdout } = await promisify(execFile)(process.execPath,
      ['--unhandled-rejections=strict', '--import', 'tsx', '--input-type=module', '--eval', script],
      { timeout: 15_000 })
    expect(stdout).toContain('reconnected and executed')
  }, 20_000)
})

describe('attachAgentWs dependency failures', () => {
  it('closes and cleans up when Identity fails after sending an update offer', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser('bob', 'x', 'developer')
    const created = await db.machines.createAgent('bob', 'Mac')
    const registry = new AgentRegistry()
    const unregister = vi.spyOn(registry, 'unregister')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const audit = vi.spyOn(db.identity, 'logSecurityEvent')
    audit.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Object.assign(new Error('Identity unavailable'), { statusCode: 503 }))
    const s = fakeSocket()
    try {
      attachAgentWs(s.socket, db, registry)
      await s.message({ t: 'agent.register', token: created.token, version: '0.1.0', supervisor: 'launchd' })
      expect(s.socket.close).toHaveBeenCalledWith(1013, expect.stringContaining('retry'))
      expect(unregister).toHaveBeenCalledWith(created.id, s.socket)
      expect(log).toHaveBeenCalled()
      await s.message({ t: 'agent.register', token: created.token })
      expect(audit).toHaveBeenCalledTimes(2)
    } finally {
      log.mockRestore()
      await db.close()
    }
  })

  it.each(['connected', 'rejected', 'pong', 'close'])('survives %s failure in a strict Node process and serves the next connection', async (failure) => {
    const script = `
      import assert from 'node:assert/strict'
      import { once } from 'node:events'
      import { WebSocket, WebSocketServer } from 'ws'
      import { attachAgentWs } from ${JSON.stringify(new URL('./wsAgent.ts', import.meta.url).href)}
      import { createIdentityStoreClient } from '@sislexa/identity/client/rpc'
      const failure = ${JSON.stringify(failure)}
      const { DependencyUnavailable } = await import('@sislexa/component-runtime')
      const unavailable = new DependencyUnavailable('identity')
      let down = true, registered = 0, unregistered = 0, rpcCalls = 0
      const db = {
        identity: createIdentityStoreClient({ url: 'http://identity.invalid', token: 'test', fetchImpl: async () => {
          rpcCalls++
          if (down) throw unavailable
          return new Response(JSON.stringify({ result: null }))
        }}),
        machines: {
          findAgentByTokenHash: async () => ({ id: 'agent', name: 'Mac', userId: 'bob',
            tokenExpiresAt: failure === 'rejected' && down ? 0 : null, policy: {} }),
          touchAgent: async () => { if (down && (failure === 'pong' || failure === 'close')) throw unavailable }
        }
      }
      const registry = { register: () => { registered++ }, unregister: () => { unregistered++ } }
      const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
      server.on('connection', socket => attachAgentWs(socket, db, registry))
      await once(server, 'listening')
      const url = 'ws://127.0.0.1:' + server.address().port
      async function connect() {
        const socket = new WebSocket(url)
        await once(socket, 'open')
        return socket
      }
      if (failure === 'pong' || failure === 'close') down = false
      const first = await connect()
      const closed = once(first, 'close')
      const message = failure === 'pong' || failure === 'close' ? once(first, 'message') : null
      first.send(JSON.stringify({ t: 'agent.register', token: 'test' }))
      if (message) {
        await message
        down = true
        if (failure === 'pong') first.pong()
        else first.close()
      }
      const [code] = await closed
      if (failure !== 'close') assert.equal(code, 1013)
      await new Promise(resolve => setTimeout(resolve, 30))
      assert.equal(unregistered, registered)
      assert.ok(rpcCalls > 0)
      down = false
      const second = await connect()
      const reply = once(second, 'message')
      second.send(JSON.stringify({ t: 'agent.register', token: 'test' }))
      assert.equal(JSON.parse(String((await reply)[0])).t, 'agent.registered')
      const secondClosed = once(second, 'close')
      second.close()
      await secondClosed
      await new Promise(resolve => setTimeout(resolve, 30))
      assert.equal(unregistered, registered)
      await new Promise(resolve => server.close(resolve))
      console.log('server survived')
    `
    const { stdout, stderr } = await promisify(execFile)(process.execPath,
      ['--unhandled-rejections=strict', '--import', 'tsx', '--input-type=module', '--eval', script],
      { timeout: 15_000 })
    expect(stdout).toContain('server survived')
    expect(stderr).toContain('DependencyUnavailable')
    expect(stderr).toContain('[agent-ws]')
  }, 20_000)
})

describe('attachAgentWs — токены (п.11)', () => {
  it('успешный вход пишет IP и событие; привязка к IP и отзыв отклоняют подключение с событием', async () => {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser('bob', 'x', 'developer')
    const created = await db.machines.createAgent('bob', 'Мак')
    const registry = new AgentRegistry()
    let s = fakeSocket()
    attachAgentWs(s.socket, db, registry, { ip: '10.0.0.5' })
    await s.message({ t: 'agent.register', token: created.token, version: '0.15.0' })
    expect(s.sent[0]?.t).toBe('agent.registered')
    expect((await db.machines.listAgents('bob'))[0]!.lastIp).toBe('10.0.0.5')
    await db.machines.setAgentPinIp('bob', created.id, true)
    s = fakeSocket()
    attachAgentWs(s.socket, db, registry, { ip: '10.0.0.9' })
    await s.message({ t: 'agent.register', token: created.token })
    expect(s.sent[0]).toMatchObject({ t: 'agent.denied' })
    expect(s.sent[0]!.reason).toContain('привязан к IP 10.0.0.5')
    await db.machines.revokeAgentToken(created.id)
    s = fakeSocket()
    attachAgentWs(s.socket, db, registry, { ip: '10.0.0.5' })
    await s.message({ t: 'agent.register', token: created.token })
    expect(s.sent[0]).toMatchObject({ t: 'agent.denied', reason: 'Неверный токен' })
    const types = (await db.identity.listSecurityEvents({ user: 'bob' })).map((e) => e.type)
    expect(types).toContain('agent_connected')
    expect(types).toContain('agent_rejected')
  })
})

describe('attachAgentWs — self-update (stand-https-v1 C01)', () => {
  async function connect(register: Record<string, unknown>) {
    const db = new VoiceChatDb(':memory:')
    await db.identity.createUser('bob', 'x', 'developer')
    const created = await db.machines.createAgent('bob', 'Мак')
    const registry = new AgentRegistry()
    const s = fakeSocket()
    attachAgentWs(s.socket, db, registry)
    await s.message({ t: 'agent.register', token: created.token, ...register })
    const events = (await db.identity.listSecurityEvents({ user: 'bob' })).map((e) => e.type)
    return { s, db, registry, id: created.id, token: created.token, events }
  }

  const windows = { t: 'agent.telemetry', telemetry: { os: { platform: 'win32' } } }

  it('filters untrusted diagnostics and replaces them on a legacy result', async () => {
    const { s, registry, id } = await connect({ version: served.version })
    const result = { t: 'agent.updateResult', status: 'rolled_back', message: 'rollback' }
    const lastFailure = { code: 'candidate_exited', stage: 'handoff', at: 1700000000123 }
    await s.message({ ...result, code: lastFailure.code, lastFailure, nextRetryAt: 1700003600000 })
    expect(registry.updateStatusOf(id)).toMatchObject({ code: lastFailure.code, lastFailure, nextRetryAt: 1700003600000 })
    for (const invalid of [{ code: 'private' }, { stage: '/private' }, { at: -1 }]) {
      await s.message({ ...result, code: 'private', count: -2, nextRetryAt: 'later', lastFailure: { ...lastFailure, ...invalid } })
      expect(registry.updateStatusOf(id)).toEqual({ status: 'rolled_back', message: 'rollback', at: expect.any(Number) })
    }
    await s.message({ ...result, code: 'exec_running', count: 2, status: 'failed' })
    expect(registry.updateStatusOf(id)).toMatchObject({ code: 'exec_running', count: 2 })
    await s.message(result)
    expect(registry.updateStatusOf(id)).toEqual({ status: 'rolled_back', message: 'rollback', at: expect.any(Number) })
  })

  it.each(['0.34.1', '0.35.9'])('offers Windows %s one update even after failure', async (version) => {
    const { s, db, registry, id, token } = await connect({ version })
    expect(s.sent.map(m => m.t)).toEqual(['agent.registered'])
    await s.message(windows)
    expect(s.sent[1]).toEqual({ t: 'agent.update', ...served })
    await s.message({ t: 'agent.updateResult', status: 'failed', message: 'download failed' })
    await s.message({ t: 'agent.register', token, version })
    await s.message(windows)
    expect(registry.updateStatusOf(id)).toMatchObject({ status: 'failed', message: 'download failed' })
    expect(s.sent.filter(m => m.t === 'agent.update')).toHaveLength(1)
    expect(s.socket.close).not.toHaveBeenCalled()
    const updates = (await db.identity.listSecurityEvents({ user: 'bob' })).filter(e => e.type === 'agent_update_sent')
    expect(updates).toHaveLength(1)
    expect(updates[0]!.details).toContain('(windows)')
  })

  it.each(['0.33.1', '0.34.0', served.version, '0.37.0'])('skips Windows %s', async version => {
    const { s } = await connect({ version })
    await s.message(windows)
    expect(s.sent.map(m => m.t)).toEqual(['agent.registered'])
  })

  it.each(['allowNetwork', 'allowWrite'])('respects disabled %s on Windows', async key => {
    const { s, registry, id } = await connect({ version: '0.35.9' })
    registry.updatePolicy(id, { ...registry.policyOf(id)!, [key]: false })
    await s.message(windows)
    expect(s.sent.some(m => m.t === 'agent.update')).toBe(false)
  })

  it('does not update an unsupervised Linux agent', async () => {
    const { s } = await connect({ version: '0.35.9' })
    await s.message({ t: 'agent.telemetry', telemetry: { os: { platform: 'linux' } } })
    expect(s.sent.map(m => m.t)).toEqual(['agent.registered'])
  })

  it('keeps the socket open without retrying a failed Windows dispatch', async () => {
    const { s, registry } = await connect({ version: '0.35.9' })
    const dispatch = vi.spyOn(registry, 'requestUpdate').mockImplementation(() => { throw new Error('send failed') })
    await s.message(windows)
    await s.message(windows)
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(s.socket.close).not.toHaveBeenCalled()
  })

  it.each(['systemd', 'launchd', 'android'] as const)('sends agent.update once to an older %s agent and logs it', async (supervisor) => {
    const registration = { version: '0.24.0', supervisor } satisfies Pick<AgentRegister, 'version' | 'supervisor'>
    const { s, db, registry, id, token, events } = await connect(registration)
    expect(s.sent.map((m) => m.t)).toEqual(['agent.registered', 'agent.update'])
    expect(s.sent[1]).toEqual({ t: 'agent.update', version: '0.36.0', sha256: served.sha256 })
    expect(events).toContain('agent_update_sent')
    await s.message({ t: 'agent.updateResult', status: 'applied', message: 'restarting' })
    expect(registry.updateStatusOf(id)).toMatchObject({ status: 'applied', message: 'restarting' })
    await s.message({ t: 'agent.register', token, ...registration })
    expect(s.sent.filter((m) => m.t === 'agent.update')).toHaveLength(1)
    const updates = (await db.identity.listSecurityEvents({ user: 'bob' })).filter((e) => e.type === 'agent_update_sent')
    expect(updates).toHaveLength(1)
    expect(updates[0]!.details).toContain(`(${supervisor})`)
  })

  it.each([undefined, 'cron'])('keeps the version-gated hint for supervisor %s', async (supervisor) => {
    const { s, registry, id, events } = await connect({ version: '0.1.0', supervisor })
    await expect(registry.fsList(id, '')).rejects.toThrow(/устарел/i)
    expect(s.sent.map((m) => m.t)).toEqual(['agent.registered', 'agent.updateAvailable'])
    expect(events).not.toContain('agent_update_sent')
  })

  it('does not send agent.update for equal/newer versions or unsupervised agents', async () => {
    for (const register of [{ version: '0.36.0', supervisor: 'launchd' }, { version: '0.37.0', supervisor: 'systemd' }, { version: '0.36.0', supervisor: 'android' }, { version: '0.37.0', supervisor: 'android' }, { version: '0.24.0' }, { version: '0.24.0', supervisor: 'cron' }]) {
      const { s, events } = await connect(register)
      expect(s.sent.map((m) => m.t)).toEqual(['agent.registered'])
      expect(events).not.toContain('agent_update_sent')
    }
  })
})
