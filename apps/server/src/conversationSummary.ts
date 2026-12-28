import { redact } from './operator/operatorMcp.js'
import { errorReason } from './turnRecovery.js'
import { runUsage } from './llm/runUsage.js'
import type { TurnStages } from './turnStages.js'
import type { Conversation, LlmClient, Message } from '@voicechat/shared'
import type { VoiceChatDb } from './db/database.js'

export const SUMMARY_MESSAGE_THRESHOLD = 40
export const SUMMARY_PROMPT_CHARS = 32_000
/** About 1,100 Russian words: the prompt asks for 900, so the end is not cut off. */
const SUMMARY_TEXT_CHARS = 8_000
const MESSAGE_CHARS = 2_000
const HISTORY_CHARS = 20_000
/** A full batch (27k characters) took both runners longer than 30 s, so long conversations never got a real summary. */
const BACKGROUND_TIMEOUT_MS = 120_000
/** The user waits for this one: a thread reset or a turn that starts a new thread. */
const FOREGROUND_TIMEOUT_MS = 60_000

function excerpt(message: Message): string {
  return `[${message.id}] ${message.role}: ${message.text.slice(0, MESSAGE_CHARS)}`
}

/** Deterministic emergency context: prior facts followed by newest messages first. */
export function fallbackSummary(previous: Conversation['summary'], messages: Message[]): NonNullable<Conversation['summary']> {
  // The previous text may itself be a fallback: its headers must not pile up.
  const known = previous?.text.replace(/^(?:PREVIOUS SUMMARY:\s*)+/, '').slice(0, 6_000)
  let text = `PREVIOUS SUMMARY:\n${known || '(none)'}\n\nRECENT MESSAGES (newest first):\n`
  for (let index = messages.length - 1; index >= 0 && text.length < 12_000; index--) {
    text += excerpt(messages[index]!) + '\n\n'
  }
  return {
    text: text.slice(0, 12_000),
    coversUntilMessageId: messages.at(-1)!.id,
    updatedAt: Date.now(),
    source: 'fallback'
  }
}

export interface SummaryFailure {
  event: 'conversation_summary_failed'
  conversationId: string
  model: string
  reason: string
  error: string
  messageCount: number
  promptChars: number
}

export function logSummaryFailure(event: SummaryFailure): void {
  console.log(JSON.stringify(event))
}

function* chunks(messages: Message[]): Generator<Message[]> {
  let batch: Message[] = []
  let size = 0
  for (const message of messages) {
    const chars = excerpt(message).length + 2
    if (batch.length && size + chars > HISTORY_CHARS) {
      yield batch
      batch = []
      size = 0
    }
    batch.push(message)
    size += chars
  }
  if (batch.length) yield batch
}

export interface ConversationSummaryService {
  consider(userId: string, conversationId: string, stages?: TurnStages): void
  refresh(userId: string, conversationId: string, stages?: TurnStages): Promise<Conversation | null>
}

const SUMMARY_INSTRUCTIONS = `Update the rolling conversation summary below using the new messages. Preserve useful prior facts.
Include decisions, chosen styles and tokens, open tasks, and names of files and components. Be factual and concise.
Return only the updated summary, at most 900 words. Do not use tools.`

function summaryPrompt(previous: Conversation['summary'], messages: Message[]): string {
  const history = messages.map(excerpt).join('\n\n')
  return `PREVIOUS SUMMARY:
${previous?.text.slice(0, SUMMARY_TEXT_CHARS) ?? '(none)'}

NEW MESSAGES:
${history}`
}

function atMost1500Words(text: string): string {
  const words = text.trim().split(/\s+/).filter(Boolean)
  return words.length <= 1500 ? text.trim() : words.slice(0, 1500).join(' ')
}

export function createConversationSummaryService(deps: {
  db: VoiceChatDb
  client: LlmClient
  model: string
  fallback?: { client: LlmClient; model: string }
  publish?: (userId: string, conversation: Conversation) => void | Promise<void>
  now?: () => number
  logError?: (event: SummaryFailure) => void
}): ConversationSummaryService {
  const active = new Map<string, Promise<Conversation | null>>()
  const retryAt = new Map<string, number>()
  const now = deps.now ?? Date.now

  const run = async (userId: string, conversationId: string, force: boolean, stages?: TurnStages): Promise<Conversation | null> => {
    const snapshot = await deps.db.chat.summaryMessages(userId, conversationId)
    if (!snapshot || snapshot.messages.length === 0) return snapshot ? await deps.db.chat.getConversation(userId, conversationId) : null
    const minimum = retryAt.get(conversationId) ?? SUMMARY_MESSAGE_THRESHOLD
    if (!force && snapshot.messages.length < minimum) return await deps.db.chat.getConversation(userId, conversationId)
    let left = snapshot.messages.length
    try {
      let previous = snapshot.summary
      let conversation: Conversation | null = null
      for (const batch of chunks(snapshot.messages)) {
        let summaryText = ''
        const prompt = summaryPrompt(previous, batch).slice(0, SUMMARY_PROMPT_CHARS)
        let succeeded = false
        const observe = stages?.summaryBatch()
        let attempt = 0
        const budget = stages?.budget
        for (const runner of [deps, ...(deps.fallback ? [deps.fallback] : [])]) {
          if (budget && (budget.stopped || budget.limit() || ++attempt > budget.snapshot().configured.maxAttempts)) break
          const observation = observe?.(runner.client, runner.model)
          if (observation) observation.row.inputBytes = Buffer.byteLength(prompt) + Buffer.byteLength(SUMMARY_INSTRUCTIONS)
          try {
            const text = await new Promise<string>((resolve, reject) => {
              let handle: ReturnType<LlmClient['send']> | undefined
              const signal = budget?.cancellation.signal
              const abort = () => {
                clearTimeout(timer)
                reject(new Error('cancelled'))
                try { handle?.cancel() } catch { /* Already closed. */ }
              }
              const timer = setTimeout(() => {
                signal?.removeEventListener('abort', abort)
                const error = new Error('summary runner timed out')
                error.name = 'SummaryTimeout'
                reject(error)
                try { handle?.cancel() } catch { /* Timeout already rejected the attempt. */ }
              }, Math.min(force ? FOREGROUND_TIMEOUT_MS : BACKGROUND_TIMEOUT_MS, budget?.remaining ?? Infinity))
              signal?.addEventListener('abort', abort, { once: true })
              try {
                handle = runner.client.send({
                  userId, prompt, sessionId: null, model: runner.model,
                  systemPrompt: SUMMARY_INSTRUCTIONS, systemPromptMode: 'replace',
                  permissionMode: 'plan', textOnly: true, executionDisabled: true
                }, {
                  onDelta: () => {}, onSession: () => {},
                  onUsage: data => observation?.usage(runUsage(data)),
                  onDone: (text, meta) => {
                    signal?.removeEventListener('abort', abort)
                    clearTimeout(timer)
                    observation?.usage(runUsage(meta))
                    if (observation) observation.row.outputBytes = Buffer.byteLength(text)
                    resolve(text)
                  },
                  onError: (message) => { signal?.removeEventListener('abort', abort); clearTimeout(timer); reject(new Error(message)) }
                })
              } catch (error) {
                signal?.removeEventListener('abort', abort)
                clearTimeout(timer)
                reject(error)
              }
            })
            summaryText = atMost1500Words(text).slice(0, SUMMARY_TEXT_CHARS)
            if (!summaryText) throw new Error('summary runner returned empty text')
            observation?.finish('completed')
            succeeded = true
            break
          } catch (error) {
            const message = redact(error instanceof Error ? error.message : String(error))
            if (observation) observation.row.errorMessage = message.slice(0, 2048)
            const reason = budget?.limit() ?? (error instanceof Error && error.name === 'SummaryTimeout' ? 'timeout' : errorReason(message))
            observation?.finish(budget?.stopped ? 'cancelled' : 'error', reason)
            const logFailure = deps.logError ?? logSummaryFailure
            logFailure({
              event: 'conversation_summary_failed', conversationId, model: runner.model,
              reason: error instanceof Error ? error.name : 'runner_error',
              error: message,
              messageCount: batch.length, promptChars: prompt.length
            })
          }
        }
        if (!succeeded) throw new Error('summary runners failed')
        previous = { text: summaryText, coversUntilMessageId: batch.at(-1)!.id, updatedAt: now() }
        // Saved per batch: a later failure keeps what is already summarized.
        conversation = await deps.db.chat.setConversationSummary(userId, conversationId, previous)
        left -= batch.length
      }
      retryAt.delete(conversationId)
      if (conversation) await deps.publish?.(userId, conversation)
      return conversation
    } catch {
      retryAt.set(conversationId, left + SUMMARY_MESSAGE_THRESHOLD)
      return await deps.db.chat.getConversation(userId, conversationId)
    }
  }

  const refresh = (userId: string, conversationId: string, force = true, stages?: TurnStages): Promise<Conversation | null> => {
    const key = `${userId}\0${conversationId}`
    const current = active.get(key)
    if (current) return current
    const promise = run(userId, conversationId, force, stages).finally(() => active.delete(key))
    active.set(key, promise)
    return promise
  }
  return {
    consider(userId, conversationId, stages) { void refresh(userId, conversationId, false, stages) },
    refresh: (userId, conversationId, stages) => refresh(userId, conversationId, true, stages)
  }
}
