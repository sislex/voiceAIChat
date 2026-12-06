import type { FastifyInstance } from 'fastify'
import type { VoiceChatDb } from '../db/database.js'

export const DESKTOP_PREVIEW_ONLY = 'desktop_preview_only: В Sislexa Make превью доступно только в боковой панели'
export const DESKTOP_HEADER = 'x-sislexa-make-desktop'
const key = (user: string, conversation: string) => 'make.desktop-preview:' + JSON.stringify([user, conversation])

/** A restrictive, persistent policy: disconnecting a desktop must never enable runner fallback. */
export async function desktopPreviewOnly(db: VoiceChatDb, user: string, conversation: string): Promise<boolean> {
  return await db.settings.getAppConfig(key(user, conversation)) === '1'
}

export async function markDesktopPreview(db: VoiceChatDb, user: string, conversation: unknown): Promise<void> {
  if (typeof conversation !== 'string' || conversation.length > 128) return
  const owned = await db.chat.getConversation(user, conversation)
  if (owned?.assistantKind !== 'make' || await desktopPreviewOnly(db, user, conversation)) return
  await db.settings.setAppConfig(key(user, conversation), '1')
}

/** Desktop's authenticated proxy supplies this restriction; it grants no authority or capability. */
export function registerDesktopPreviewPolicy(app: FastifyInstance, db: VoiceChatDb): void {
  app.addHook('preHandler', async request => {
    if (request.headers[DESKTOP_HEADER] !== '1' || !request.user) return
    const match = /^\/api\/(?:make|conversations)\/([^/?]+)(?:[/?]|$)/.exec(request.url)
    if (match) await markDesktopPreview(db, request.user.name, decodeURIComponent(match[1]!))
  })
}
