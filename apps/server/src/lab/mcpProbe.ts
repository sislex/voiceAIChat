import type { FastifyInstance } from 'fastify'
import type { LabMcpServer } from '@voicechat/shared'
import { HISTORY_MCP_PATH } from '../mcp/historyMcp.js'
import { REMOTE_BASH_MCP_PATH } from '../mcp/remoteBashMcp.js'
import { CONSOLE_MCP_PATH } from '../mcp/consoleMcp.js'

const paths = { history: HISTORY_MCP_PATH, remote: REMOTE_BASH_MCP_PATH, console: CONSOLE_MCP_PATH }

// Only local Core endpoints, no arbitrary URLs or tool invocations.
export function labMcpProbe(app: FastifyInstance, secret: string) {
  return async (server: LabMcpServer) => {
    const response = await app.inject({ method: 'POST', url: paths[server] + '?' + new URLSearchParams({ k: secret }),
      headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
      payload: { jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'lab', version: '1' } } } })
    return response.statusCode === 200 && !!response.json().result?.serverInfo
  }
}
