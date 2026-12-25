import type { VoiceChatDb } from '../db/database.js'
import { executeChecks } from './studioChecks.js'

export async function recordedChecks(db: VoiceChatDb, user: string, tenant: string | undefined,
  id: string, marker: string, steps: Parameters<typeof executeChecks>[0], input?: string) {
  const chat = await db.chat.getConversation(user, id)
  if (!chat || chat.title !== marker || chat.projectId || (chat.tenantId && chat.tenantId !== tenant)) {
    return { status: 404, error: 'item_not_found' } as const
  }
  const rows = await db.chat.listMessages(user, id)
  const answer = rows.at(-1)
  if (answer?.role !== 'ai' || rows.filter(m => m.role === 'ai').length !== 1) {
    return { status: 409, error: 'missing_answer' } as const
  }
  if (input !== undefined && (rows.length !== 2 || rows[0]?.role !== 'u0' || rows[0].text !== input)) {
    return { status: 409, error: 'input_mismatch' } as const
  }
  const activity = answer.meta?.activity
  if (!activity?.length && steps.some(s => s.kind === 'ordered' || s.kind === 'forbidden')) {
    return { status: 422, error: 'no_activity' } as const
  }
  const tools = (activity ?? []).filter(a => a.kind === 'tool_use').map(a => a.tool || '')
  return { status: 200, value: { ...executeChecks(steps, answer.text, tools), messageId: answer.id,
    model: answer.meta?.resolvedModel || answer.meta?.model, tools } } as const
}
