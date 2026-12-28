import { buildConversationPromptWithin, type Conversation, type PromptMessage } from '@voicechat/shared'

/** Shared by turn execution and the context inspector, including retry cold starts. */
export function coldStartPrompt(messages: PromptMessage[], attachmentPaths: string[] = [], summary?: string,
  onRetained?: (count: number) => void, onHistory?: (history: string) => void, onTruncated?: () => void, budget = Number(process.env.VC_COLD_START_PROMPT_CHARS)): string {
  // An answer stopped before its first text is stored empty for its note; it is not a reply.
  return buildConversationPromptWithin(messages.filter(message => message.text.trim() !== ''), budget, { attachmentPaths, summary, onRetained, onHistory, onTruncated })
}

/** Use published messages, stop notes and the same summary boundary for both paths. */
export async function conversationHistory(
  repo: Pick<import('../db/repos/chat.js').ChatRepo,'historyText'>,
  userId: string, conversationId: string,
  conversation: Pick<Conversation,'assistantKind'|'summary'> | null | undefined,
  untilMessageId?: string, attachmentPaths: string[] = [], budget?: number
) {
  const summary=conversation?.summary
  const since=conversation?.assistantKind==='make' && summary
    ? {afterMessageId:summary.coversUntilMessageId,minMessages:4} : undefined
  const messages=await repo.historyText(userId,conversationId,untilMessageId,since)
  let truncated = false
  let retained = 0
  let history = ''
  const text = coldStartPrompt(messages, attachmentPaths, summary?.text, count => { retained = count }, value => { history = value }, () => { truncated = true }, budget)
  return { count: messages.length, text, retained, history, truncated }
}
