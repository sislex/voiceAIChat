import { randomUUID } from 'node:crypto'
import { LAB_LIMITS, sharedModeEditable, type LabTask, type TurnActionReason, type TurnActionSelection,
  type TurnActionsResponse, type TurnActionState, type TurnSnapshotRef } from '@voicechat/shared'
import type { VoiceChatDb } from './db/database.js'
import { replayInput } from './lab/stageReplay.js'
import { redact } from './operator/operatorMcp.js'
import { sharedModeViewer } from './sharedModes/access.js'

export async function taskFromConversation(db: VoiceChatDb, userId: string, conversationId: string, messageId: string) {
  // listMessages checks ownership and returns published rows in conversation order.
  const messages = await db.chat.listMessages(userId, conversationId)
  const index = messages.findIndex(message => message.id === messageId)
  const current = messages[index]
  if (!current) return 'not_found'
  if (current.role === 'ai' || !current.text.trim()) return 'invalid_user_message'
  const prompt = redact(current.text)
  if (prompt.length > LAB_LIMITS.promptChars) return 'prompt_too_long'

  const history: NonNullable<LabTask['history']> = []
  let truncated = false
  for (let i = index - 1; i >= 0; i--) {
    const message = messages[i]!
    if (!message.text.trim()) continue
    if (history.length === LAB_LIMITS.historyMessages) {
      truncated = true
      break
    }
    const clean = redact(message.text)
    const text = clean.slice(-LAB_LIMITS.historyMessageChars).replace(/^[\uDC00-\uDFFF]/, '')
    truncated ||= text.length < clean.length
    if (text.trim()) history.push({ role: message.role === 'ai' ? 'ai' : 'user', text })
  }
  return { id: randomUUID(), title: prompt.trim().slice(0, 120), prompt,
    history: history.reverse(), truncated, checks: [] } satisfies LabTask
}

export async function canDraft(db: VoiceChatDb, userId: string, modeId?: string) {
  const viewer = await sharedModeViewer(db, userId)
  if (!viewer.active) return false
  if (!modeId) return (await db.settings.listSharedModes()).some(mode => sharedModeEditable(mode, viewer))
  const mode = await db.settings.getSharedMode(modeId)
  return !!mode && sharedModeEditable(mode, viewer)
}

export async function turnSource(db: VoiceChatDb, userId: string, conversationId: string, turnId: string,
  selection: TurnActionSelection) {
  if (!await db.chat.ownsConversation(userId, conversationId)) return 'not_owner'
  const saved = await db.chat.turnSnapshot(userId, conversationId, turnId, selection.attempt)
  if (!saved) return 'no_snapshot'
  const { stageId } = selection
  const ref: TurnSnapshotRef = { conversationId, turnId, attempt: saved.attempt, ...(stageId && { stageId }) }
  const answer = saved.after?.response ?? ''
  let text = answer
  if (stageId && stageId !== 'model') {
    const stage = await db.chat.stageSnapshot(userId, conversationId, turnId, stageId, saved.attempt)
    const call = saved.after?.calls.find(item => item.stageId === stageId)
    if (!stage && !call) return 'stage_not_replayable'
    text = stage?.kind === 'dispatcher' ? stage.choice.value : stage?.kind === 'tool' ? stage.result.value
      : stage?.kind === 'model' ? stage.response.value : call!.result
  }
  return { ref, answer, text, messageId: saved.before.history.lastMessageId }
}

export type TurnSource = Awaited<ReturnType<typeof turnSource>>

function state(reason?: TurnActionReason): TurnActionState {
  return reason ? { available: false, reason } : { available: true }
}

export async function turnActions(db: VoiceChatDb, userId: string, source: TurnSource,
  targetModeId?: string): Promise<TurnActionsResponse> {
  if (typeof source === 'string') {
    const denied = state(source)
    return { actions: { 'open-in-studio': denied, replay: denied, test: denied, reference: denied,
      skill: denied, instruction: denied, scenario: denied } }
  }
  const { ref, answer, text, messageId } = source
  const admin = (await db.identity.getUser(userId))?.role === 'admin'
  const lab = !admin ? 'not_admin' : !answer.trim() ? 'no_result' : undefined
  const task = !lab && messageId ? await taskFromConversation(db, userId, ref.conversationId, messageId) : null
  const draft = state(!await canDraft(db, userId, targetModeId) ? 'no_editable_mode' : !text.trim() ? 'no_result' : undefined)
  const stageId = ref.stageId ?? 'model'
  const history = await db.chat.turnStages(userId, ref.conversationId, ref.turnId)
  const model = history?.stages.some(s => s.kind === 'model' && s.stageId === stageId && s.attempt === ref.attempt)
  const replayable = model && typeof replayInput(await db.chat.replaySnapshot(userId, { ...ref, stageId })) !== 'string'
  return { actions: {
    'open-in-studio': state(), replay: state(replayable ? undefined : 'stage_not_replayable'),
    test: state(lab ?? (task === 'prompt_too_long' ? task : !task || typeof task === 'string' ? 'no_user_message' : undefined)),
    reference: state(lab), instruction: draft, skill: draft, scenario: draft
  } }
}
