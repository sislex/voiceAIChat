import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { OperatorChats } from './operatorChats.js'
import type { operatorGuard } from './operatorMcp.js'
import { redact } from '../util/redact.js'

export function registerChatTools(server: McpServer, chats: OperatorChats, user: string, parent: string, guard: ReturnType<typeof operatorGuard>) {
  const chatId = z.string().min(1)
  const message = z.string().trim().min(1).max(16000)
  const run = async (name: string, args: Record<string, unknown>, work: () => Promise<unknown>) => {
    const stop = await guard.before(name, args, name)
    if (stop) return stop
    let value: unknown
    let isError = false
    try { value = redact(await work()) }
    catch (error) {
      isError = true
      value = { error: error instanceof Error && error.message.startsWith('operator_') ? error.message : 'operator_chat_failed' }
    }
    const result = { content: [{ type: 'text' as const, text: JSON.stringify(value) }], isError }
    await guard.after(name, args, result)
    return result
  }
  server.registerTool('operator_chat_start', {
    description: 'Создай отдельный чат направления и отправь первое поручение. По умолчанию текущий проект. До шести одновременно. Итоги придут автоматически. При повторе сохрани requestId.',
    inputSchema: { title: z.string().trim().min(1).max(200), direction: message, projectId: chatId.optional(), requestId: z.string().min(1).max(200).optional() }
  }, args => run('operator_chat_start', args, () => chats.assign(user, parent, args)))
  server.registerTool('operator_chat_send', {
    description: 'Отправь следующее поручение свободному дочернему чату.', inputSchema: { chatId, message }
  }, args => run('operator_chat_send', args, () => chats.assign(user, parent, args)))
  server.registerTool('operator_chat_status', {
    description: 'Все дочерние чаты, ход, время, стоимость в USD и последние ответы.', inputSchema: {}
  }, () => run('operator_chat_status', {}, () => chats.status(user, parent)))
  server.registerTool('operator_chat_read', {
    description: 'Прочитай историю дочернего чата. before — ID сообщения.', inputSchema: { chatId, limit: z.number().int().min(1).max(50).optional(), before: chatId.optional() }
  }, args => run('operator_chat_read', args, () => chats.read(user, parent, args.chatId, args.limit, args.before)))
  server.registerTool('operator_chat_stop', {
    description: 'Останови текущий ход дочернего чата.', inputSchema: { chatId }
  }, args => run('operator_chat_stop', args, () => chats.stop(user, parent, args.chatId)))
}
