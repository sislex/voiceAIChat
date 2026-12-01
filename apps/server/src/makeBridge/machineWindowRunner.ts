// Headed stand windows on the user's own machine.
//
// The server browser-runner has no display, so «Открыть в отдельном окне» used to fall back to a
// plain browser popup. When one of the user's online machines runs a headed browser-runner
// (Playwright's Chrome for Testing), that runner announces its loopback port and token in
// `~/.sislexa/browser-window-runner.json`. Core reads the file through the machine's agent and
// starts the window session on the server runner with an `upstream` pointing at
// `/internal/browser-window/:agentId`; that route relays each runner call to the machine through
// the agent's loopback HTTP bridge. Core and Playwright Reader keep one runner URL.

import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { AgentHttpRequest, AgentHttpResponse, AgentTelemetry, FsResult } from '@sislexa/agent-contracts'

export const MACHINE_WINDOW_RUNNER_FILE = '.sislexa/browser-window-runner.json'
export const MACHINE_WINDOW_ROUTE = '/internal/browser-window'

export interface MachineWindowRunner {
  agentId: string
  port: number
  token: string
}

export interface MachineWindowDeps {
  listOwnedAgentIds(userId: string): Promise<string[]>
  isOnline(agentId: string): boolean
  telemetryOf(agentId: string): AgentTelemetry | undefined
  fsRead(agentId: string, path: string): Promise<FsResult>
  http(agentId: string, request: AgentHttpRequest): Promise<AgentHttpResponse>
}

/** Parses the runner announcement; anything else means "no headed runner here". */
export function parseWindowRunnerAnnouncement(text: string): { port: number; token: string } | null {
  try {
    const value = JSON.parse(text) as { port?: unknown; token?: unknown }
    if (!Number.isInteger(value.port) || (value.port as number) < 1 || (value.port as number) > 65_535) return null
    if (typeof value.token !== 'string' || !value.token) return null
    return { port: value.port as number, token: value.token }
  } catch {
    return null
  }
}

function fileText(result: FsResult): string | null {
  return typeof result.dataBase64 === 'string' ? Buffer.from(result.dataBase64, 'base64').toString('utf8') : null
}

export class MachineWindowRunners {
  /** Per-process secret of the relay route; the server runner receives it with each delegated session. */
  readonly relayToken = randomBytes(24).toString('base64url')
  private readonly runners = new Map<string, MachineWindowRunner>()

  constructor(private readonly deps: MachineWindowDeps) {}

  /** First online machine of the user whose headed runner answers its health check. */
  async find(userId: string, machineId?: string): Promise<MachineWindowRunner | null> {
    for (const agentId of await this.deps.listOwnedAgentIds(userId)) {
      if ((machineId && machineId !== agentId) || !this.deps.isOnline(agentId)) continue
      const home = this.deps.telemetryOf(agentId)?.os.homePath
      if (!home) continue
      try {
        const announced = parseWindowRunnerAnnouncement(fileText(await this.deps.fsRead(agentId, `${home.replace(/\/+$/, '')}/${MACHINE_WINDOW_RUNNER_FILE}`)) ?? '')
        if (!announced) continue
        const runner = { agentId, ...announced }
        const health = await this.call(runner, 'GET', '/v1/health')
        const body = JSON.parse(Buffer.from(health.bodyBase64, 'base64').toString('utf8') || '{}') as { windows?: unknown }
        if (health.status !== 200 || body.windows !== true) continue
        this.runners.set(agentId, runner)
        return runner
      } catch {
        continue
      }
    }
    return null
  }

  upstreamFor(runner: MachineWindowRunner, coreBase: string): { baseUrl: string; token: string } {
    return { baseUrl: `${coreBase.replace(/\/+$/, '')}${MACHINE_WINDOW_ROUTE}/${encodeURIComponent(runner.agentId)}`, token: this.relayToken }
  }

  private call(runner: MachineWindowRunner, method: string, path: string, body?: Buffer): Promise<AgentHttpResponse> {
    return this.deps.http(runner.agentId, {
      method, port: runner.port, path,
      headers: { authorization: `Bearer ${runner.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { bodyBase64: body.toString('base64') } : {})
    })
  }

  private relayAuthorized(header: string | undefined): boolean {
    const expected = Buffer.from(`Bearer ${this.relayToken}`)
    const actual = Buffer.from(header ?? '')
    return actual.length === expected.length && timingSafeEqual(actual, expected)
  }

  /** Relay route used only by the server browser-runner. */
  register(app: FastifyInstance): void {
    app.route({
      method: ['GET', 'POST', 'DELETE'],
      url: `${MACHINE_WINDOW_ROUTE}/:agentId/v1/*`,
      bodyLimit: 8 * 1024 * 1024,
      handler: async (request, reply) => {
        if (!this.relayAuthorized(request.headers.authorization)) return reply.code(401).send({ error: 'unauthorized' })
        const { agentId } = request.params as { agentId: string }
        const runner = this.runners.get(agentId)
        if (!runner || !this.deps.isOnline(agentId)) return reply.code(502).send({ error: 'machine_window_runner_unavailable', message: 'Машина с окном Chromium не в сети' })
        const path = request.url.slice(`${MACHINE_WINDOW_ROUTE}/${encodeURIComponent(agentId)}`.length)
        const body = request.body === undefined || request.method === 'GET' || request.method === 'DELETE'
          ? undefined : Buffer.from(JSON.stringify(request.body))
        try {
          const response = await this.call(runner, request.method, path, body)
          for (const [name, value] of Object.entries(response.headers)) {
            const key = name.toLowerCase()
            if (key === 'content-type' || key.startsWith('x-')) reply.header(key, value)
          }
          return reply.code(response.status).send(Buffer.from(response.bodyBase64, 'base64'))
        } catch (error) {
          return reply.code(502).send({ error: 'machine_window_runner_unavailable', message: error instanceof Error ? error.message : 'relay failed' })
        }
      }
    })
  }
}
