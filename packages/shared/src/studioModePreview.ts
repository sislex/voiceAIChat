import type { BlockOrder } from './blockOrder'
import type { SharedModeInput } from './sharedModes'
import type { ConversationContextSnapshot } from './types'

export const STUDIO_MODE_PREVIEW = '/api/studio/mode-preview'

/** POST. Without a conversation, use account defaults. Without a saved mode,
 * the draft must include a name and assistantMode. No dispatcher model is called. */
export interface StudioModePreviewRequest {
  /** Optional current message for Studio knowledge and deterministic routing. */
  text?: string
  conversationId?: string
  sharedModeId?: string
  draft?: Partial<SharedModeInput>
  /** Omit to keep the saved order, null restores legacy append order. */
  blockOrder?: BlockOrder | null
}

export type StudioModePreviewResponse = ConversationContextSnapshot
