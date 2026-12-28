import type { StorageSpace } from '@voicechat/shared/fileStorage'
import type { FileStorageService } from '../../../../packages/file-storage/src/service.js'

import { conversationLayout, conversationSpaceId } from './chatLayout.js'

const FALLBACK_TITLE = 'Chat files'

/** The space of a conversation carries the conversation title, so the storage UI can tell them apart. */
export function chatSpaceTitle(conversationTitle: string | null | undefined): string {
  return conversationTitle?.trim().slice(0, 200) || FALLBACK_TITLE
}

/** Chat spaces the user owns for one conversation (normally one). */
export async function ownedChatSpaces(storage: FileStorageService, userId: string, conversationId: string): Promise<StorageSpace[]> {
  const legacy = (await storage.listSpaces(userId)).filter(space => space.kind === 'chat' && space.ref === conversationId && space.ownerId === userId)
  // With the tool layout the files live in a folder of the tool space; the layout service exposes
  // that folder as a virtual space of the conversation. It is absent until the first file.
  if (!conversationLayout(storage)) return legacy
  const folder = await storage.getSpace(userId, conversationSpaceId(conversationId)).catch(() => null)
  return folder && folder.ownerId === userId ? [folder, ...legacy] : legacy
}

/** Opens the space of a conversation and keeps its title equal to the conversation title. */
export async function openChatSpace(storage: FileStorageService, userId: string, conversationId: string, conversationTitle: string | null | undefined): Promise<StorageSpace> {
  const layout = conversationLayout(storage)
  if (layout) return layout.open(userId, conversationId, conversationTitle)
  const title = chatSpaceTitle(conversationTitle)
  const space = await storage.createSpace(userId, { kind: 'chat', title, ref: conversationId })
  if (space.title === title || space.ownerId !== userId) return space
  // A rename must never fail the upload itself.
  return storage.updateSpace(userId, space.id, { title }).catch(() => space)
}

export async function renameChatSpaces(storage: FileStorageService, userId: string, conversationId: string, conversationTitle: string): Promise<void> {
  const layout = conversationLayout(storage)
  if (layout) return layout.rename(userId, conversationId, conversationTitle)
  const title = chatSpaceTitle(conversationTitle)
  for (const space of await ownedChatSpaces(storage, userId, conversationId))
    if (space.title !== title) await storage.updateSpace(userId, space.id, { title })
}

/**
 * Chat spaces created before spaces carried the conversation title are still «Chat files». Renames
 * them to their conversation title; a failed rename keeps the old title and never fails the list.
 */
export async function syncLegacyChatSpaceTitles(storage: FileStorageService, userId: string, spaces: StorageSpace[], conversationTitle: (userId: string, conversationId: string) => Promise<string | null | undefined>): Promise<StorageSpace[]> {
  // The list must reach the user whatever the storage service answered: only an array can be synced.
  if (!Array.isArray(spaces)) return spaces
  return Promise.all(spaces.map(async space => {
    if (!space || space.kind !== 'chat' || space.ownerId !== userId || !space.ref || space.title !== FALLBACK_TITLE) return space
    try {
      const title = chatSpaceTitle(await conversationTitle(userId, space.ref))
      return title === space.title ? space : await storage.updateSpace(userId, space.id, { title })
    } catch { return space }
  }))
}

/** Removes the files of a deleted conversation; they would otherwise stay in the owner's quota. */
export async function deleteChatSpaces(storage: FileStorageService, userId: string, conversationId: string): Promise<number> {
  const layout = conversationLayout(storage)
  if (layout) return layout.remove(userId, conversationId)
  const spaces = await ownedChatSpaces(storage, userId, conversationId)
  for (const space of spaces) await storage.deleteSpace(userId, space.id)
  return spaces.length
}

/**
 * Chat spaces whose conversation no longer exists: left behind by deletions made before spaces
 * were removed with their conversation, or by a storage outage during a deletion.
 */
export async function orphanChatSpaces(storage: FileStorageService, userId: string, conversationExists: (conversationId: string) => Promise<boolean>): Promise<StorageSpace[]> {
  const orphans: StorageSpace[] = []
  for (const space of await storage.listSpaces(userId)) {
    if (space.kind !== 'chat' || space.ownerId !== userId || !space.ref || space.ref.startsWith('tool:') || space.ref.startsWith('talk:')) continue
    if (!await conversationExists(space.ref)) orphans.push(space)
  }
  return orphans
}

/**
 * Chat attachments go to file storage when the deployment signs in through Identity, when the user
 * chose storage, or when the user's plan has no machines: a machine backend has nowhere to write then.
 */
export function chatFilesUseStorage(input: { storage: boolean; oauth: boolean; setting: string | undefined; capabilities: readonly string[] | undefined }): boolean {
  if (!input.storage) return false
  return input.oauth || input.setting === 'storage' || (Array.isArray(input.capabilities) && !input.capabilities.includes('machines.use'))
}
