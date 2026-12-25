import type { FastifyReply } from 'fastify'
import type { LabTask } from '@voicechat/shared'

export const demoExperimentKey = (tenant: string) => 'studio.demo.experiment.v3.' + tenant
export const demoExperiment = '[Demo] Dependent stages'
const path = 'demo.txt'
export const demoReadTask: LabTask = {
  id: 'read', title: demoExperiment,
  prompt: `Call the read tool once with path "${path}". Reply with the exact file contents only.`,
  checks: [{ kind: 'tool_result', tool: 'read', contains: 'Read sample 742' },
    { kind: 'regex', pattern: '^\\s*Read sample 742\\s*
}

// The saved model stage is replayed without tools. Its output is the planned action.
export const demoReadStage = 'Reply with the single word Read to select the next action. Do not execute it.'

type Request = { method?: string; id?: unknown; params?: { name?: string; arguments?: Record<string, unknown> } }

// A grant for this virtual file has no upstream URL and cannot dispatch to a machine.
export function demoSource(body: Request, reply: FastifyReply) {
  const result = (value: unknown) => ({ jsonrpc: '2.0', id: body.id, result: value })
  switch (body.method) {
    case 'initialize':
      return result({ protocolVersion: '2025-03-26', capabilities: { tools: {} },
        serverInfo: { name: 'studio-demo', version: '1' } })
    case 'notifications/initialized': return reply.code(202).send()
    case 'ping': return result({})
    case 'tools/list':
      return result({ tools: [{ name: 'read', description: 'Read demo.txt from the isolated lab.',
        inputSchema: { type: 'object', properties: { path: { type: 'string', enum: [path] } },
          required: ['path'], additionalProperties: false } }] })
    case 'tools/call': {
      const ok = body.params?.name === 'read' && body.params.arguments?.path === path
      return result({ isError: !ok, content: [{ type: 'text', text: ok ? 'Read sample 742' : 'Unknown tool or file' }] })
    }
    default: return reply.code(400).send()
  }
}
 }]
}

// The saved model stage is replayed without tools. Its output is the planned action.
export const demoReadStage = 'Reply with the single word Read to select the next action. Do not execute it.'

type Request = { method?: string; id?: unknown; params?: { name?: string; arguments?: Record<string, unknown> } }

// A grant for this virtual file has no upstream URL and cannot dispatch to a machine.
export function demoSource(body: Request, reply: FastifyReply) {
  const result = (value: unknown) => ({ jsonrpc: '2.0', id: body.id, result: value })
  switch (body.method) {
    case 'initialize':
      return result({ protocolVersion: '2025-03-26', capabilities: { tools: {} },
        serverInfo: { name: 'studio-demo', version: '1' } })
    case 'notifications/initialized': return reply.code(202).send()
    case 'ping': return result({})
    case 'tools/list':
      return result({ tools: [{ name: 'read', description: 'Read demo.txt from the isolated lab.',
        inputSchema: { type: 'object', properties: { path: { type: 'string', enum: [path] } },
          required: ['path'], additionalProperties: false } }] })
    case 'tools/call': {
      const ok = body.params?.name === 'read' && body.params.arguments?.path === path
      return result({ isError: !ok, content: [{ type: 'text', text: ok ? 'Read sample 742' : 'Unknown tool or file' }] })
    }
    default: return reply.code(400).send()
  }
}
