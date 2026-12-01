import Fastify from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import type { AgentHttpRequest, AgentHttpResponse, AgentTelemetry } from '@sislexa/agent-contracts'
import { MachineWindowRunners, parseWindowRunnerAnnouncement, type MachineWindowDeps } from './machineWindowRunner.js'

const json = (status: number, body: unknown): AgentHttpResponse =>
  ({ status, headers: { 'content-type': 'application/json' }, bodyBase64: Buffer.from(JSON.stringify(body)).toString('base64') })

function deps(overrides: Partial<MachineWindowDeps> = {}) {
  const http = vi.fn(async (_agentId: string, request: AgentHttpRequest): Promise<AgentHttpResponse> =>
    request.path === '/v1/health' ? json(200, { ok: true, windows: true }) : json(200, { sessionId: 's1' }))
  const base: MachineWindowDeps = {
    listOwnedAgentIds: async () => ['offline', 'm2'],
    isOnline: (agentId) => agentId === 'm2',
    telemetryOf: () => ({ os: { homePath: '/Users/me' } }) as unknown as AgentTelemetry,
    fsRead: vi.fn(async () => ({ root: '/', cwd: '', dataBase64: Buffer.from(JSON.stringify({ port: 28793, token: 'local' })).toString('base64') })),
    http,
    ...overrides,
  }
  return base
}

describe('parseWindowRunnerAnnouncement', () => {
  it('accepts a port and a token only', () => {
    expect(parseWindowRunnerAnnouncement('{"port":28793,"token":"t","pid":1}')).toEqual({ port: 28793, token: 't' })
    expect(parseWindowRunnerAnnouncement('{"port":0,"token":"t"}')).toBeNull()
    expect(parseWindowRunnerAnnouncement('{"port":1}')).toBeNull()
    expect(parseWindowRunnerAnnouncement('nope')).toBeNull()
  })
})

describe('MachineWindowRunners', () => {
  it('finds the online machine whose announced runner opens windows', async () => {
    const d = deps()
    const runners = new MachineWindowRunners(d)
    expect(await runners.find('admin')).toEqual({ agentId: 'm2', port: 28793, token: 'local' })
    expect(d.fsRead).toHaveBeenCalledWith('m2', '/Users/me/.sislexa/browser-window-runner.json')
    expect(d.http).toHaveBeenCalledWith('m2', expect.objectContaining({ port: 28793, path: '/v1/health', headers: { authorization: 'Bearer local' } }))
  })

  it('ignores a headless runner and a missing announcement', async () => {
    const headless = new MachineWindowRunners(deps({ http: async () => json(200, { ok: true }) }))
    expect(await headless.find('admin')).toBeNull()
    const missing = new MachineWindowRunners(deps({ fsRead: async () => { throw new Error('ENOENT') } }))
    expect(await missing.find('admin')).toBeNull()
  })

  it('relays runner calls of a found machine and rejects foreign callers', async () => {
    const d = deps()
    const runners = new MachineWindowRunners(d)
    const runner = (await runners.find('admin'))!
    const upstream = runners.upstreamFor(runner, 'http://voicechat:8787/')
    expect(upstream.baseUrl).toBe('http://voicechat:8787/internal/browser-window/m2')

    const app = Fastify()
    runners.register(app)
    const denied = await app.inject({ method: 'POST', url: '/internal/browser-window/m2/v1/sessions', payload: { sessionId: 's1' } })
    expect(denied.statusCode).toBe(401)

    const ok = await app.inject({ method: 'POST', url: '/internal/browser-window/m2/v1/sessions',
      headers: { authorization: `Bearer ${upstream.token}` }, payload: { sessionId: 's1' } })
    expect(ok.statusCode).toBe(200)
    expect(ok.json()).toEqual({ sessionId: 's1' })
    const sent = vi.mocked(d.http).mock.calls.at(-1)![1]
    expect(sent).toMatchObject({ method: 'POST', port: 28793, path: '/v1/sessions', headers: { authorization: 'Bearer local' } })
    expect(JSON.parse(Buffer.from(sent.bodyBase64!, 'base64').toString())).toEqual({ sessionId: 's1' })

    const unknown = await app.inject({ method: 'DELETE', url: '/internal/browser-window/other/v1/sessions/s1', headers: { authorization: `Bearer ${upstream.token}` } })
    expect(unknown.statusCode).toBe(502)
    await app.close()
  })
})
