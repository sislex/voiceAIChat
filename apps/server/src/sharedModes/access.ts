import { sharedModeAvailable, type Conversation, type SharedMode, type SharedModeViewer } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'

export async function sharedModeViewer(db: VoiceChatDb, userId: string): Promise<SharedModeViewer & { active: boolean }> {
  const user = await db.identity.getUser(userId)
  return {
    userId,
    systemAdmin: user?.role === 'admin',
    active: !!user && !user.blocked && !user.mustChangePassword,
    projectIds: new Set(await db.projects.listMemberProjectIds(userId))
  }
}

/**
 * Operator tools come only from an administrator: a system administrator always, anyone else
 * through an operator mode an active administrator owns and shared with them.
 */
export async function operatorModeAllowed(db: VoiceChatDb, mode: SharedMode | null, viewer: SharedModeViewer & { active: boolean }): Promise<boolean> {
  if (!viewer.active || !await db.settings.operatorModesEnabled()) return false
  if (!mode) return viewer.systemAdmin
  if (mode.assistantMode !== 'operator' || !sharedModeAvailable(mode, viewer)) return false
  // Only administrators edit the built-in mode, so its shares are administrator shares.
  if (viewer.systemAdmin || mode.builtin) return true
  const owner = await db.identity.getUser(mode.createdBy)
  return !!owner && owner.role === 'admin' && !owner.blocked
}

/** Whether the conversation owner may run the conversation in operator mode right now. */
export async function conversationOperatorAllowed(db: VoiceChatDb, userId: string, conversation: Pick<Conversation, 'sharedModeId'> | null): Promise<boolean> {
  const viewer = await sharedModeViewer(db, userId)
  const mode = conversation?.sharedModeId ? await db.settings.getSharedMode(conversation.sharedModeId) : null
  if (conversation?.sharedModeId && !mode) return false
  return operatorModeAllowed(db, mode, viewer)
}

/** The shared mode of the conversation while it is still shared with the user; null once the share is gone. */
export async function activeSharedMode(db: VoiceChatDb, userId: string, conversation: Pick<Conversation, 'sharedModeId'> | null | undefined): Promise<SharedMode | null> {
  if (!conversation?.sharedModeId) return null
  const mode = await db.settings.getSharedMode(conversation.sharedModeId)
  return mode && sharedModeAvailable(mode, await sharedModeViewer(db, userId)) ? mode : null
}

/** Options of the shared mode applied to the conversation; defaults when none. */
export async function conversationSharedMode(db: VoiceChatDb, conversation: Pick<Conversation, 'sharedModeId'> | null): Promise<SharedMode | null> {
  return conversation?.sharedModeId ? await db.settings.getSharedMode(conversation.sharedModeId) : null
}
