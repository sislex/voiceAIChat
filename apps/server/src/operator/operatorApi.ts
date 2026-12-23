import type { FastifyInstance } from 'fastify'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { uid } from '@sislexa/identity/server/users/auth'
import { operatorToolLevel } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { registerOperatorTools, type OperatorDeps } from './operatorMcp.js'

type Reply = { content: Array<{ type: 'text'; text: string }>; isError?: boolean }
interface Tool { description: string; inputSchema: Record<string, z.ZodTypeAny>; handler: (args: Record<string, unknown>) => Promise<Reply> }

/**
 * Operator tools over REST, for API clients: the same registrations, guard and journal as the MCP
 * tools of an operator conversation. The caller is an administrator who owns the project; an
 * operator conversation of the caller may be named to act on it (machine selection).
 */
export function registerOperatorApi(app: FastifyInstance, deps: OperatorDeps): void {
  const toolsFor = async (userId: string, projectId: string, conversationId: string | null): Promise<Map<string, Tool> | null> => {
    const user = await deps.db.identity.getUser(userId)
    if (!user || user.blocked || user.mustChangePassword || user.role !== 'admin') return null
    if (!await deps.db.projects.isProjectOwner(userId, projectId)) return null
    if (conversationId) {
      const conversation = await deps.db.chat.getConversation(userId, conversationId)
      if (!conversation || conversation.assistantMode !== 'operator' || conversation.projectId !== projectId) return null
    }
    const tools = new Map<string, Tool>()
    const collector = { registerTool(name: string, config: { description?: string; inputSchema?: Record<string, z.ZodTypeAny> }, handler: Tool['handler']) {
      tools.set(name, { description: config.description ?? '', inputSchema: config.inputSchema ?? {}, handler })
    } } as unknown as McpServer
    // API calls are explicit requests of the administrator: no second confirmation.
    registerOperatorTools(collector, deps, { userId, projectId, conversationId, confirmations: false })
    return tools
  }
  const conversationOf = (value: unknown) => typeof value === 'string' && value ? value : null

  app.get<{ Params: { projectId: string }; Querystring: { conversationId?: string } }>('/api/projects/:projectId/operator/tools', async (req, reply) => {
    const tools = await toolsFor(uid(req), req.params.projectId, conversationOf(req.query.conversationId))
    if (!tools) return reply.code(403).send({ error: 'operator_unavailable' })
    return { tools: [...tools].map(([name, tool]) => ({ name, level: operatorToolLevel(name) ?? null, description: tool.description, arguments: Object.keys(tool.inputSchema) })) }
  })

  app.post<{ Params: { projectId: string; name: string }; Body: { arguments?: unknown; conversationId?: unknown } }>(
    '/api/projects/:projectId/operator/tools/:name', { bodyLimit: 256 * 1024 }, async (req, reply) => {
      const tools = await toolsFor(uid(req), req.params.projectId, conversationOf(req.body?.conversationId))
      if (!tools) return reply.code(403).send({ error: 'operator_unavailable' })
      const tool = tools.get(req.params.name)
      if (!tool) return reply.code(404).send({ error: 'unknown_tool' })
      const args = z.object(tool.inputSchema).strict().safeParse(req.body?.arguments ?? {})
      if (!args.success) return reply.code(400).send({ error: 'invalid_arguments', detail: args.error.issues.slice(0, 5).map(issue => `${issue.path.join('.')}: ${issue.message}`) })
      const answer = await tool.handler(args.data)
      const text = answer.content.map(item => item.text).join('\n')
      let result: unknown = text
      try { result = JSON.parse(text) } catch { /* A tool may answer with plain text. */ }
      return { ok: !answer.isError, result }
    })
}
