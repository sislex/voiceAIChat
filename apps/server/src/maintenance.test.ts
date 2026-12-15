import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import Fastify from 'fastify'
import { EventEmitter } from 'node:events'
import type { WebSocket } from 'ws'
import type { ComponentRuntime } from '@sislexa/component-runtime'
import { Maintenance } from './maintenance.js'
import { registerInternalRoutes, type InternalRoutesDeps } from './routes/internal.js'
import { attachWs } from './ws.js'

const apps: ReturnType<typeof Fastify>[] = []
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())) })
function fixture(component?: ComponentRuntime) {
  const fixtureToken = randomUUID()
  const app = Fastify(); apps.push(app)
  const maintenance = new Maintenance()
  maintenance.register(app)
  const write = vi.fn(async () => ({ ok: true }))
  app.route({ method: ['POST', 'PUT', 'PATCH', 'DELETE'], url: '/api/write', handler: write })
  app.get('/api/read', async () => ({ value: 42 }))
  registerInternalRoutes(app, { maintenance, token: fixtureToken, component,
    makeCore: {} as InternalRoutesDeps['makeCore'], authenticate: vi.fn() })
  const toggle = (readOnly: unknown, reason: unknown = 'cutover', token = fixtureToken) => app.inject({
    method: 'POST', url: '/internal/maintenance', headers: { authorization: `Bearer ${token}` },
    payload: { readOnly, reason }
  })
  return { app, maintenance, write, toggle, fixtureToken }
}

it('requires the service credential, validates input, blocks all REST mutations and supports rollback', async () => {
  const { app, maintenance, write, toggle } = fixture()
  expect((await toggle(true, 'cutover', randomUUID())).statusCode).toBe(401)
  expect((await toggle('true')).statusCode).toBe(400)
  expect((await toggle(true, null)).statusCode).toBe(400)
  expect(maintenance.snapshot().readOnly).toBe(false)
  expect((await toggle(true)).statusCode).toBe(200)
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
    const response = await app.inject({ method, url: '/api/write?x=1', payload: {} })
    expect(response.statusCode).toBe(503)
    expect(response.json()).toEqual({ error: 'read_only', reason: 'cutover' })
  }
  expect(write).not.toHaveBeenCalled()
  expect((await app.inject('/api/read')).json()).toEqual({ value: 42 })
  expect((await app.inject({ method: 'HEAD', url: '/api/read' })).statusCode).toBe(200)
  expect((await toggle(false)).json()).toEqual({ readOnly: false, reason: '' })
  expect((await app.inject({ method: 'POST', url: '/api/write' })).statusCode).toBe(200)
  expect(write).toHaveBeenCalledTimes(1)
  maintenance.set(true, 'another cutover')
  expect(new Maintenance().snapshot()).toEqual({ readOnly: false, reason: '' })
})

it('requires the managed admin service grant, without falling back to a user token', async () => {
  const authorize = vi.fn().mockReturnValue({ ok: false, status: 403 })
  const { toggle, fixtureToken } = fixture({ authorize, config: { legacyScopes: [] } } as unknown as ComponentRuntime)
  expect((await toggle(true)).statusCode).toBe(403)
  expect(authorize).toHaveBeenCalledWith(`Bearer ${fixtureToken}`, 'admin.rpc')
  authorize.mockReturnValue({ ok: true })
  expect((await toggle(true)).statusCode).toBe(200)
})

it('gates existing WS connections, binary frames and unknown writes while subscriptions and output work', async () => {
  const maintenance = new Maintenance()
  const socket = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, bufferedAmount: 0, send: vi.fn() })
  const onMessage = vi.fn(), onBinary = vi.fn()
  const ctx = await attachWs(socket as unknown as WebSocket, { onMessage, onBinary }, { maintenance })
  maintenance.set(true, 'cutover')
  for (const t of ['claude.send', 'pty.input', 'audio.start', 'future.write']) {
    socket.emit('message', Buffer.from(JSON.stringify({ t })), false)
  }
  socket.emit('message', Buffer.from('audio'), true)
  await vi.waitFor(() => expect(socket.send).toHaveBeenCalledTimes(5))
  expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({ status: 503, error: 'read_only', reason: 'cutover' })
  expect(onMessage).not.toHaveBeenCalled(); expect(onBinary).not.toHaveBeenCalled()
  socket.emit('message', Buffer.from('{"t":"board.subscribe","projectId":"p"}'), false)
  await vi.waitFor(() => expect(onMessage).toHaveBeenCalledTimes(1))
  ctx.send({ t: 'board.changed', projectId: 'p' })
  expect(socket.send).toHaveBeenCalledTimes(6)
  maintenance.set(false, '')
  socket.emit('message', Buffer.from('{"t":"claude.send"}'), false)
  socket.emit('message', Buffer.from('audio'), true)
  await vi.waitFor(() => expect(onBinary).toHaveBeenCalledTimes(1))
  expect(onMessage).toHaveBeenCalledTimes(2)
})

// @testCase TC-1
// @testCase TC-2
it('exposes live process-local maintenance state through Core health without caching', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { applicationRuntimeMetadata } = await import('@voicechat/shared')
  const { loadConfig } = await import('./config.js')
  const directory = mkdtempSync(join(tmpdir(), 'maintenance-'))
  let app: Awaited<ReturnType<typeof import('./server.js').buildServer>> | undefined
  const fixtureToken = randomUUID()
  try {
    vi.stubEnv('VC_RELEASE_VERSION', ' 1.2.3 ')
    vi.stubEnv('VC_RELEASED_AT', ' 2026-10-14T00:00:00.000Z ')
    vi.stubEnv('VC_RELEASE_COMMIT', ' abc123 ')
    vi.stubEnv('VC_RELEASE_TASK', ' ')
    const { buildServer } = await import('./server.js')
    app = await buildServer({ config: loadConfig({ VC_DATA_DIR: directory, VC_INTERNAL_TOKEN: fixtureToken }) })
    const health = await app.inject('/api/health')
    expect(health.statusCode).toBe(200)
    expect(health.headers['cache-control']).toBe('no-store')
    expect(health.json()).toEqual({
      readOnly: false,
      reason: '',
      application: applicationRuntimeMetadata('core', process.env),
      ok: true,
      version: '1.2.3',
      releasedAt: '2026-10-14T00:00:00.000Z',
      commit: 'abc123',
      task: null,
      // Core records when it started running this release.
      updatedAt: expect.any(String)
    })
    expect((await app.inject({ method: 'POST', url: '/internal/maintenance',
      headers: { authorization: `Bearer ${fixtureToken}` }, payload: { readOnly: true, reason: 'migration' }
    })).statusCode).toBe(200)
    const maintenanceHealth = await app.inject('/api/health')
    expect(maintenanceHealth.statusCode).toBe(200)
    expect(maintenanceHealth.headers['cache-control']).toBe('no-store')
    expect(maintenanceHealth.json()).toEqual({ ...health.json(), readOnly: true, reason: 'migration' })
    expect((await app.inject({ method: 'POST', url: '/api/conversations', payload: {} })).statusCode).toBe(503)
  } finally {
    vi.unstubAllEnvs()
    await app?.close()
    rmSync(directory, { recursive: true, force: true })
  }
}, 30000)
