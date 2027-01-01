import { createHash } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import { ensureUserInputForm, parseQuestions, type HttpTurnState } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { TurnProgress } from '../turns.js'

type Snapshot = Omit<HttpTurnState, 'revision' | 'question'>

async function stored(db: VoiceChatDb, userId: string, conversationId: string, turnId: string) {
  const data = await db.chat.storedTurn(userId, conversationId, turnId)
  if (!data) return
  const { answer, stages, receipt } = data
  const last = stages.filter(s => s.kind !== 'tool').at(-1)
  const meta = answer?.meta
  const status: HttpTurnState['status'] = answer
    ? meta?.interrupted || meta?.planRun?.status === 'cancelled' ? 'cancelled' : 'completed'
    : receipt?.rejection || receipt?.status === 'failed' ? 'error'
    : receipt?.status === 'queued' ? 'queued'
    : last?.status === 'cancelled' ? 'cancelled'
    // A receipt without a live owner, queue entry or answer cannot resume after a Core restart.
    : last?.status === 'error' || receipt ? 'error' : 'queued'
  const startedAt = stages[0]?.start ?? (answer && meta?.durationMs != null ? answer.created_at - meta.durationMs : null)
  return {
    conversationId, turnId, status, stage: last?.kind ?? null,
    tools: stages.filter(s => s.kind === 'tool').map(s => ({
      name: s.toolName, status: s.status, startedAt: s.startedAt, durationMs: s.durationMs
    })),
    startedAt, durationMs: meta?.durationMs ?? last?.durationMs ?? null,
    costUsd: answer ? meta?.costUsd ?? null : last?.costUsd ?? null,
    text: answer?.text ?? '', messageId: answer?.id ?? null
  }
}

export async function turnState(db: VoiceChatDb, progress: TurnProgress, userId: string, conversationId: string,
  turnId: string): Promise<HttpTurnState | undefined> {
  const live = () => progress.live(userId, conversationId, turnId)
  let current = live()
  const saved = current ? undefined : await stored(db, userId, conversationId, turnId)
  current ??= live()
  let snapshot: Snapshot
  let messageId: string | null = null
  if (current) {
    snapshot = { conversationId, turnId, status: 'running', ...current,
      durationMs: current.startedAt == null ? null : Math.max(0, Date.now() - current.startedAt) }
  } else if (saved) {
    const { messageId: id, ...fields } = saved
    messageId = id
    snapshot = fields
  } else return
  const form = parseQuestions(messageId ? ensureUserInputForm(snapshot.text) : snapshot.text)
  const question = form ? { messageId, questions: form.questions } : null
  // Wall time alone must never invalidate a long poll.
  const revision = createHash('sha256').update(JSON.stringify({
    ...snapshot, durationMs: snapshot.status === 'running' ? null : snapshot.durationMs, question
  })).digest('hex')
  return { ...snapshot, question, revision }
}

export async function waitForTurn(progress: TurnProgress, userId: string, conversationId: string,
  turnId: string, response: ServerResponse, read: () => Promise<HttpTurnState | undefined>, after: string, waitMs: number) {
  const deadline = Date.now() + waitMs
  while (!response.destroyed) {
    // Subscribe before reading so even a change during the database lookup is observed.
    let wake!: () => void
    const changed = new Promise<void>(resolve => { wake = resolve })
    const remove = progress.subscribe(userId, conversationId, turnId, wake)
    response.once('close', wake)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const state = await read()
      const remaining = deadline - Date.now()
      if (response.destroyed || !state || state.revision !== after || remaining <= 0 ||
          (state.status !== 'running' && state.status !== 'queued')) return state
      timer = setTimeout(wake, remaining)
      await changed
    } finally {
      clearTimeout(timer)
      response.off('close', wake)
      remove()
    }
  }
}
