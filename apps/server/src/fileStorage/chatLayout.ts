import { createHash, randomUUID } from 'node:crypto'
import { recommendedChatStoragePath, managedChatAttachmentsPath, managedChatArtifactsPath, managedChatTemporaryPath } from '@voicechat/shared'
import { storageTenant } from './remote.js'
import { normalizeStoragePath, type SavedConversation, type StorageSpace } from '@voicechat/shared/fileStorage'
import type { FileStorageService, WriteStorageFileOptions } from '../../../../packages/file-storage/src/service.js'
import type { StorageBody } from '../../../../packages/file-storage/src/client.js'
import { StorageServiceError } from '../../../../packages/file-storage/src/errors.js'

export interface LayoutStore {
  readStorageLayout(userId: string): Promise<string | null>
  compareStorageLayout(userId: string, previous: string | null, next: string): Promise<boolean>
}
type Conversation = { projectId?: string | null; title?: string | null; assistantKind?: string | null }
type Folder = { tenantId?: string; customTitle?: boolean; spaceId: string; folder: string; title: string; tool: string; previous?: string; pending?: Record<string, string>; deleting?: boolean }
type Target = { conversationId: string; name: string }
type Transfer = { target: Target; revision: number }
type State = { version: 1; nonce: string; folders: Record<string, Folder>; aliases: Record<string, Target>; transfers: Record<string, Transfer> }
export type LayoutReport = { userId: string; dryRun: boolean; spaces: Array<{ spaceId: string; conversationId: string; files: number; from?: string; to?: string; shares: string[]; status: 'planned' | 'migrated' | 'shared-space-retained' | 'conversation-missing' }> }
const empty = (): State => ({ version: 1, nonce: '', folders: {}, aliases: {}, transfers: {} })
const key = (space: string, path: string) => JSON.stringify([space, path])
const virtualId = (id: string) => 'conversation:' + encodeURIComponent(id)
/** Id under which the layout service exposes the folder of one conversation as a space. */
export const conversationSpaceId = virtualId
const virtualConversation = (id: string) => id.startsWith('conversation:') ? decodeURIComponent(id.slice(13)) : null
const missing = (e: unknown) => e instanceof StorageServiceError && e.code === 'not_found'
const layouts = new WeakMap<FileStorageService, ChatLayout>()
export const conversationLayout = (storage: FileStorageService) => layouts.get(storage)
export const safeChatName = (name: string) => name.trim().replace(/[/\\\x00-\x1f\x7f]/g, '_').replace(/^\.+$/, '_').slice(0, 200).replace(/[\uD800-\uDBFF]$/, '') || 'Chat files'
export function conversationTool(kind?: string | null): string {
  return !kind || kind === 'chat' ? 'chat' : kind === 'console-reader' ? 'console' : kind
}
const toolTitle = (tool: string) => ({ chat: 'Чаты', make: 'Make', console: 'Консоль', conversations: 'Разговоры' } as Record<string, string>)[tool] ?? tool
function chatRoot(conversationId: string, projectId?: string | null) {
  return recommendedChatStoragePath(projectId ? { kind: 'project', projectId, conversationId } : { kind: 'chat', conversationId })
}
function outputDir(root: string, origin: 'attached' | 'generated' | 'temporary') {
  if (origin === 'temporary') return managedChatTemporaryPath(root)
  return origin === 'attached' ? managedChatAttachmentsPath(root) : managedChatArtifactsPath(root)
}
function migratedName(root: string, name: string, labels?: readonly string[]) {
  if (/^(attachments|artifacts|\.generated)\//.test(name)) return name
  const dir = outputDir(root, labels?.includes('generated') ? 'generated' : 'attached')
  return dir.slice(root.length + 1) + '/' + name
}
function suffix(name: string, n: number): string {
  if (n === 1) return name
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) + ` (${n})` + name.slice(dot) : name + ` (${n})`
}

/** Core owns conversation identities and the restartable journal; Storage owns ACLs, bytes and quota. */
export class ChatLayout {
  readonly service: FileStorageService
  private queues = new Map<string, Promise<unknown>>()
  constructor(readonly raw: FileStorageService, readonly store: LayoutStore,
    readonly lookup: (user: string, id: string) => Promise<Conversation | null>) {
    const resolve = (u: string, s: string, p: string) => this.resolve(u, s, p)
    this.service = {
      ...raw,
      createSpace: async (u, request) => {
        if (request.kind !== 'chat' || !request.ref || request.ref.startsWith('tool:')) return raw.createSpace(u, request)
        const conversation = await lookup(u, request.ref)
        if (!conversation) throw new StorageServiceError('not_found')
        await this.open(u, request.ref, conversation.title, conversationTool(conversation.assistantKind))
        return this.service.getSpace(u, virtualId(request.ref))
      },
      updateSpace: async (u, s, request) => {
        const id = virtualConversation(s)
        if (!id) return raw.updateSpace(u, s, request)
        await this.rename(u, id, request.title)
        return this.service.getSpace(u, s)
      },
      getSpace: async (u, s) => {
        const id = virtualConversation(s)
        if (!id) return raw.getSpace(u, s)
        const folder = (await this.state(u)).folders[id]
        if (!folder || folder.deleting) throw new StorageServiceError('not_found')
        return { ...await raw.getSpace(u, folder.spaceId), id: s, kind: 'chat' as const, title: folder.title, ref: id }
      },
      listEntries: async (u, s, prefix, content) => {
        const id = virtualConversation(s)
        if (!id) return raw.listEntries(u, s, prefix, content)
        const target = await resolve(u, s, prefix || '')
        const result = await raw.listEntries(u, target.spaceId, target.path, content)
        const folder = (await this.state(u)).folders[id]
        return { ...result, space: await this.service.getSpace(u, s), entries: result.entries.map(e => ({ ...e, path: e.path.slice(folder.folder.length + 1) })) }
      },
      statFile: async (u, s, p) => { const t = await resolve(u, s, p); return raw.statFile(u, t.spaceId, t.path) },
      openFile: async (u, s, p, range) => { const t = await resolve(u, s, p); return raw.openFile(u, t.spaceId, t.path, range) },
      readFile: async (u, s, p) => { const t = await resolve(u, s, p); return raw.readFile(u, t.spaceId, t.path) },
      readFileStream: async (u, s, p) => {
        const t = await resolve(u, s, p)
        const entry = await raw.statFile(u, t.spaceId, t.path)
        return { entry, bytes: (await raw.openFile(u, t.spaceId, t.path)).stream }
      },
      checkBatch: async (u, s, operations, payloads) => {
        if (!virtualConversation(s)) return raw.checkBatch(u, s, operations, payloads)
        const target = await resolve(u, s, '')
        const mapped = await Promise.all(operations.map(async op => ({
          ...op, path: (await resolve(u, s, op.path)).path,
          ...(op.to ? { to: (await resolve(u, s, op.to)).path } : {}),
        })))
        return raw.checkBatch(u, target.spaceId, mapped, payloads)
      },
      readThumbnail: async (u, s, p, size) => { const t = await resolve(u, s, p); return raw.readThumbnail(u, t.spaceId, t.path, size) },
      writeFile: async (u, s, p, bytes, options) => {
        const id = virtualConversation(s)
        if (id) {
          const result = await this.write(u, id, p, bytes, options, options?.labels?.includes('attached') ? 'attached' : 'generated')
          const folder = (await this.state(u)).folders[id]
          return { ...result.entry, path: result.path.slice(folder.folder.length + 1) }
        }
        return raw.writeFile(u, s, p, bytes, options)
      },
      deleteFile: async (u, s, p, options) => { const t = await resolve(u, s, p); return raw.deleteFile(u, t.spaceId, t.path, options) },
      fileUrl: async (u, s, r) => { const t = await resolve(u, s, r.path); return raw.fileUrl(u, t.spaceId, { ...r, path: t.path }) },
      createUpload: async (u, s, r) => { const t = await resolve(u, s, r.path); return raw.createUpload(u, t.spaceId, { ...r, path: t.path }) },
      getUpload: async (u, s, id) => { const t = await resolve(u, s, ''); return raw.getUpload(u, t.spaceId, id) },
      putUploadPart: async (u, s, id, n, bytes) => { const t = await resolve(u, s, ''); return raw.putUploadPart(u, t.spaceId, id, n, bytes) },
      completeUpload: async (u, s, id) => { const t = await resolve(u, s, ''); return raw.completeUpload(u, t.spaceId, id) },
      abortUpload: async (u, s, id) => { const t = await resolve(u, s, ''); return raw.abortUpload(u, t.spaceId, id) },
      move: async (u, s, from, to, options) => {
        const a = await resolve(u, s, from), b = await resolve(u, s, to)
        if (a.spaceId !== b.spaceId) throw new StorageServiceError('invalid_path')
        return raw.move(u, a.spaceId, a.path, b.path, options)
      },
      copy: async (u, s, from, to, options) => {
        const a = await resolve(u, s, from), b = await resolve(u, s, to)
        if (a.spaceId !== b.spaceId) throw new StorageServiceError('invalid_path')
        return raw.copy(u, a.spaceId, a.path, b.path, options)
      },
      deleteSpace: async (u, s) => {
        const id = virtualConversation(s)
        if (id) { await this.remove(u, id); return }
        await raw.deleteSpace(u, s)
      },
      // Folder ACLs are unsupported: never widen a conversation grant to the whole tool.
      createShare: async (u, s, r) => {
        if (virtualConversation(s)) throw new StorageServiceError('forbidden')
        return raw.createShare(u, s, r)
      },
    }
    layouts.set(this.service, this)
  }
  private decode(value: string | null): State {
    const state = value ? JSON.parse(value) as State : empty()
    if (state.version !== 1) throw Error('Unsupported chat storage layout')
    // Conversation IDs are keys supplied by applications, never inherited properties.
    Object.setPrototypeOf(state.folders, null)
    return state
  }
  private async state(user: string): Promise<State> {
    return this.decode(await this.store.readStorageLayout(user))
  }
  private async change<T>(user: string, update: (state: State) => T): Promise<T> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const previous = await this.store.readStorageLayout(user)
      const state = this.decode(previous)
      const result = update(state)
      state.nonce = randomUUID()
      if (await this.store.compareStorageLayout(user, previous, JSON.stringify(state))) return result
    }
    throw new StorageServiceError('revision_conflict')
  }
  private serial<T>(user: string, action: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(user) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(action)
    this.queues.set(user, next)
    void next.finally(() => { if (this.queues.get(user) === next) this.queues.delete(user) }).catch(() => {})
    return next
  }
  async open(user: string, id: string, title?: string | null, tool = 'chat'): Promise<StorageSpace & { folder: string }> {
    return this.serial(user, async () => {
      const folder = await this.ensure(user, id, title, tool)
      return { ...await this.raw.getSpace(user, folder.spaceId), folder: folder.folder }
    })
  }
  private async ensure(user: string, id: string, title?: string | null, tool = 'chat'): Promise<Folder> {
    const existing = (await this.state(user)).folders[id]
    if (existing?.deleting) throw new StorageServiceError('not_found')
    if (existing) {
      const present = await this.raw.getSpace(user, existing.spaceId).catch(error => {
        if (missing(error)) return null
        throw error
      })
      if (present) {
        await this.renameFolder(user, id, title ?? existing.title)
        return (await this.state(user)).folders[id]
      }
      // Preserve the tool and old file aliases. A new upload must never reuse a stale reference.
      tool = existing.tool
      title ??= existing.title
    }
    const space = await this.raw.createSpace(user, { kind: 'chat', ref: 'tool:' + tool, title: toolTitle(tool) })
    const conversation = await this.lookup(user, id)
    if (!conversation) throw new StorageServiceError('not_found')
    const folder = chatRoot(id, conversation.projectId)
    const occupied = (await this.raw.listEntries(user, space.id, folder + '/')).entries.length > 0
    const name = safeChatName(title ?? '')
    return this.change(user, state => {
      const current = state.folders[id]
      if (current?.deleting) throw new StorageServiceError('not_found')
      if (current && current.spaceId !== existing?.spaceId) return current
      if (occupied || Object.values(state.folders).some(f => f.spaceId === space.id && (f.folder === folder || f.previous === folder)))
        throw new StorageServiceError('revision_conflict')
      return state.folders[id] = { spaceId: space.id, folder, title: name, tool }
    })
  }
  // Embedded Storage keys spaces by owner and ref. Never expose a tool space
  // or its virtual folders through the Storage page in a different tenant.
  private hiddenTalkSpaces(folders: State['folders']) {
    const hidden = new Set<string>()
    for (const [id, folder] of Object.entries(folders)) {
      if (folder.tool !== 'conversations' || folder.tenantId === storageTenant()) continue
      hidden.add(folder.spaceId)
      hidden.add(virtualId(id))
    }
    return hidden
  }
  async checkStorageSpace(user: string, spaceId: string) {
    const hidden = this.hiddenTalkSpaces((await this.state(user)).folders)
    const id = virtualConversation(spaceId)
    if (hidden.has(id ? virtualId(id) : spaceId)) throw new StorageServiceError('not_found')
  }

  /** Talk folders belong to the browser tool. Only the journal knows their titles. */
  async withTalk<T>(user: string, uuid: string, mode: 'create' | 'existing' | 'record',
    run: (folder: Folder, key: string) => Promise<T>): Promise<T> {
    return this.serial(user, async () => {
      const id = 'talk:' + uuid
      const { folders } = await this.state(user)
      let folder = folders[id]
      if (folder && (folder.tool !== 'conversations' || folder.tenantId !== storageTenant()))
        throw new StorageServiceError('not_found')
      if (!folder && mode !== 'create') throw new StorageServiceError(mode === 'record' ? 'revision_conflict' : 'not_found')
      const space = folder ? await this.raw.getSpace(user, folder.spaceId)
        : await this.raw.createSpace(user, { kind: 'chat', ref: 'tool:conversations', title: toolTitle('conversations') })
      if (space.ownerId !== user || space.access !== 'owner' || space.ref !== 'tool:conversations')
        throw new StorageServiceError('forbidden')
      if (!folder) {
        const path = 'conversations/' + uuid
        if ((await this.raw.listEntries(user, space.id, path + '/')).entries.length)
          throw new StorageServiceError('revision_conflict')
        folder = await this.change(user, state => {
          if (this.hiddenTalkSpaces(state.folders).has(space.id)) throw new StorageServiceError('not_found')
          if (state.folders[id]) throw new StorageServiceError('revision_conflict')
          return state.folders[id] = { tenantId: storageTenant(), tool: 'conversations', spaceId: space.id,
            folder: path, title: 'Разговор' }
        })
      }
      try {
        return await run(folder, id)
      } catch (error) {
        // Release an empty first-write reservation only after Storage confirms
        // that no transcript was committed (a timeout may follow a commit).
        if (!folders[id] && await this.raw.statFile(user, folder.spaceId, folder.folder + '/transcript.json').then(() => false, missing))
          await this.change(user, state => { delete state.folders[id] })
        throw error
      }
    })
  }
  async listTalks(user: string): Promise<SavedConversation[]> {
    const { folders } = await this.state(user)
    const result: SavedConversation[] = []
    for (const space of await this.raw.listSpaces(user)) {
      if (space.ownerId !== user || space.ref !== 'tool:conversations' || space.access !== 'owner') continue
      const items = new Map<string, SavedConversation>()
      const saved = new Set<string>()
      for (const entry of (await this.raw.listEntries(user, space.id)).entries) {
        const [root, id, name, recording] = entry.path.split('/')
        const folder = folders['talk:' + id]
        if (root !== 'conversations' || !folder || folder.spaceId !== space.id || folder.tenantId !== storageTenant()) continue
        const item = items.get(id) ?? { id, title: folder.title, updatedAt: 0, size: 0, hasAudio: false }
        item.size += entry.size
        item.updatedAt = Math.max(item.updatedAt, entry.updatedAt)
        if (name === 'audio' && recording) item.hasAudio = true
        if (name === 'transcript.json' && !recording) saved.add(id)
        items.set(id, item)
      }
      for (const id of saved) result.push(items.get(id)!)
    }
    return result.sort((a, b) => b.updatedAt - a.updatedAt)
  }
  async setTalkTitle(user: string, id: string, title: string, custom: boolean) {
    await this.change(user, state => {
      const folder = state.folders[id]
      if (!folder || folder.tenantId !== storageTenant()) throw new StorageServiceError('not_found')
      if (custom || !folder.customTitle) folder.title = safeChatName(title)
      if (custom) folder.customTitle = true
    })
  }
  async deleteTalkFolder(user: string, id: string, folder: Folder) {
    const prefix = folder.folder + '/'
    const { entries } = await this.raw.listEntries(user, folder.spaceId, prefix)
    // Keep the transcript until the end so a partial deletion can be retried.
    const transcript = prefix + 'transcript.json'
    entries.sort((a, b) => Number(a.path === transcript) - Number(b.path === transcript))
    for (const entry of entries) {
      if (!entry.path.startsWith(prefix)) throw new StorageServiceError('invalid_path')
      await this.raw.deleteFile(user, folder.spaceId, entry.path, { ifMatch: entry.revision })
    }
    await this.change(user, state => { delete state.folders[id] })
  }

  /** Read-only lookup. A turn must never create a folder or rename it. */
  async existingFolder(user: string, id: string) {
    const folder = (await this.state(user)).folders[id]
    return folder && !folder.deleting ? folder : undefined
  }

  async resolve(user: string, spaceId: string, path: string): Promise<{ spaceId: string; path: string }> {
    const state = await this.state(user)
    const id = virtualConversation(spaceId)
    const alias = state.aliases[key(spaceId, path)]
    if (!id && !alias) return { spaceId, path }
    const target = alias ?? { conversationId: id!, name: path }
    const folder = state.folders[target.conversationId]
    if (!folder || folder.deleting) throw new StorageServiceError('not_found')
    if (target.name && !normalizeStoragePath(target.name)) throw new StorageServiceError('invalid_path')
    const destination = folder.folder + '/' + target.name
    if (folder.previous && target.name) {
      const current = await this.raw.statFile(user, folder.spaceId, destination).catch(e => { if (missing(e)) return null; throw e })
      if (!current) return { spaceId: folder.spaceId, path: folder.previous + '/' + (folder.pending?.[target.name] ?? target.name) }
    }
    return { spaceId: folder.spaceId, path: destination }
  }
  /** Resolve persisted addresses only through this owner's journal or an exact folder prefix. */
  async referenceMapper(user: string) {
    const state = await this.state(user)
    return (id: string, spaceId: string, path: string) => {
      const folder = state.folders[id]
      if (!folder || folder.deleting) return null
      const alias = state.aliases[key(spaceId, path)]
      let name: string | undefined
      if (alias) {
        if (alias.conversationId !== id) return null
        name = alias.name
      } else if (spaceId === folder.spaceId) {
        const prefix = [folder.folder, folder.previous].find(p => p && path.startsWith(p + '/'))
        if (prefix) name = path.slice(prefix.length + 1)
      } else if (spaceId === virtualId(id)) name = path
      if (!name || normalizeStoragePath(name) !== name) return null
      return { spaceId: virtualId(id), path: name }
    }
  }

  /** Reserve a unique path and label the file at creation. */
  async write(user: string, id: string, name: string, bytes: StorageBody | AsyncIterable<Uint8Array>, options: WriteStorageFileOptions = {}, origin: 'attached' | 'generated' | 'temporary' = 'generated') {
    return this.serial(user, async () => {
      const conversation = await this.lookup(user, id)
      if (!conversation) throw new StorageServiceError('not_found')
      const folder = await this.ensure(user, id, conversation.title, conversationTool(conversation.assistantKind))
      const safe = safeChatName(name)
      const root = chatRoot(id, conversation.projectId)
      const directory = folder.folder + outputDir(root, origin).slice(root.length)
      const entries = (await this.raw.listEntries(user, folder.spaceId, folder.folder + '/')).entries
      const occupied = new Set(entries.map(e => e.path))
      const path = await this.change(user, state => {
        for (const target of Object.values(state.aliases)) if (target.conversationId === id) occupied.add(folder.folder + '/' + target.name)
        for (const t of Object.values(state.transfers)) if (t.target.conversationId === id) occupied.add(folder.folder + '/' + t.target.name)
        for (let n = 1; ; n++) {
          const candidate = directory + '/' + suffix(safe, n)
          if (occupied.has(candidate)) continue
          state.aliases[key(folder.spaceId, candidate)] = { conversationId: id, name: candidate.slice(folder.folder.length + 1) }
          return candidate
        }
      })
      const entry = await this.raw.writeFile(user, folder.spaceId, path, bytes, { ...options, labels: [origin === 'temporary' ? 'generated' : origin], createOnly: true })
        .catch(async error => {
          // A timeout may happen after a successful write. Only release an
          // unused reservation when Storage confirms there is no such file.
          const absent = await this.raw.statFile(user, folder.spaceId, path).then(() => false, missing)
          if (absent) await this.change(user, state => {
            const address = key(folder.spaceId, path)
            if (state.aliases[address]?.conversationId === id) delete state.aliases[address]
          })
          throw error
        })
      return { entry, spaceId: folder.spaceId, path,
        ref: { spaceId: virtualId(id), path: path.slice(folder.folder.length + 1) } }
    })
  }
  async rename(user: string, id: string, title: string): Promise<void> {
    return this.serial(user, () => this.renameFolder(user, id, title))
  }
  private async renameFolder(user: string, id: string, title: string): Promise<void> {
    const current = (await this.state(user)).folders[id]
    if (!current || current.deleting) return
    // Only resume a physical move left by a previous version.
    if (current.previous) await this.finishRename(user, id)
    const label = safeChatName(title)
    if (current.customTitle || current.title === label) return
    await this.change(user, state => {
      const folder = state.folders[id]
      if (folder && !folder.deleting) folder.title = label
    })
  }
  private async finishRename(user: string, id: string): Promise<void> {
    const folder = (await this.state(user)).folders[id]
    if (!folder?.previous) return
    const destinations = folder.pending && new Map(Object.entries(folder.pending).map(([name, old]) => [old, name]))
    for (const entry of (await this.raw.listEntries(user, folder.spaceId, folder.previous + '/')).entries) {
      const oldName = entry.path.slice(folder.previous.length + 1)
      const name = destinations ? destinations.get(oldName) : oldName
      if (!name) throw new StorageServiceError('revision_conflict')
      // Older rename journals did not reserve all aliases up front.
      if (!destinations) await this.change(user, s => { s.aliases[key(folder.spaceId, entry.path)] = { conversationId: id, name } })
      await this.raw.move(user, folder.spaceId, entry.path, folder.folder + '/' + name, { ifMatch: entry.revision })
    }
    await this.change(user, s => { delete s.folders[id].previous; delete s.folders[id].pending })
  }
  /** A conversation is addressed by virtual ID. Other directories use a path relative to the space. */
  async manageFolder(user: string, spaceId: string, action: string, path: string, value: string, count: number) {
    return this.serial(user, async () => {
      const bad = () => new StorageServiceError('invalid_path')
      const conflict = () => new StorageServiceError('revision_conflict')
      const trash = '.sislexa-trash-v1'
      const state = await this.state(user)
      const id = virtualConversation(spaceId)
      const folder = id ? state.folders[id] : undefined
      if (id && (!folder || folder.deleting || folder.previous)) throw new StorageServiceError('not_found')
      if (folder?.tool === 'conversations' && folder.tenantId !== storageTenant()) throw new StorageServiceError('not_found')
      const whole = !!folder && !path
      if (id?.startsWith('talk:') && (!whole || action === 'move')) throw bad()
      if (!whole && (!path || normalizeStoragePath(path) !== path || path.split('/')[0] === trash)) throw bad()
      if (!['rename', 'move', 'delete'].includes(action)) throw bad()
      const owned = async (key: string) => {
        const space = await this.raw.getSpace(user, key)
        if (space.ownerId !== user || space.access !== 'owner') throw new StorageServiceError('forbidden')
        return space
      }
      const source = await owned(folder?.spaceId ?? spaceId)
      const from = folder ? folder.folder + (path ? '/' + path : '') : path
      const reserved = (space: string, name: string) => Object.values(state.folders).some(f =>
        f.spaceId === space && [f.folder, f.previous].some(root => root && (root === name || root.startsWith(name + '/') || name.startsWith(root + '/'))))
      if (!folder && reserved(source.id, from)) throw new StorageServiceError('forbidden')
      const prefix = from + '/'
      const entries = (await this.raw.listEntries(user, source.id, prefix)).entries
      if (!entries.length || entries.some(e => !e.path.startsWith(prefix)) || entries.length !== count) throw conflict()
      if (whole && id!.startsWith('talk:') && action === 'delete')
        return this.deleteTalkFolder(user, id!, folder!)
      const title = whole ? folder!.title : from.split('/').pop()!
      const name = action === 'rename' ? value.trim() : title
      if (action !== 'delete' && (!name || safeChatName(name) !== name || name === trash)) throw bad()
      const target = action === 'move' ? await owned(value) : source
      if (action === 'move') {
        if (target.id === source.id) throw bad()
        // Future attachments follow a linked folder. Never redirect them into a shared space.
        if (whole && (await this.raw.listShares(user, target.id)).length) throw new StorageServiceError('forbidden')
      }
      if (action !== 'delete' && (whole || action === 'move') &&
          Object.values(state.folders).some(f => f !== folder && f.spaceId === target.id && !f.deleting && f.title === name)) throw conflict()
      if (whole && action === 'rename') {
        await this.change(user, s => {
          const current = s.folders[id!]
          if (!current || current.deleting || current.spaceId !== source.id) throw conflict()
          current.title = name
          current.customTitle = true
        })
        return
      }
      const destination = action === 'move' ? (whole ? folder!.folder : name)
        : action === 'rename' ? from.slice(0, from.lastIndexOf('/') + 1) + name : ''
      if (destination) {
        if ((!folder || action === 'move') && reserved(target.id, destination)) throw conflict()
        const occupied = await this.raw.listEntries(user, target.id)
        if (occupied.entries.some(e => e.path === destination || e.path.startsWith(destination + '/'))) throw conflict()
      }
      const plans = entries.map(entry => {
        const relative = entry.path.slice(prefix.length)
        const to = action === 'delete'
          ? trash + '/' + Date.now() + '-' + randomUUID().replaceAll('-', '') + '/' + entry.path
          : destination + '/' + relative
        const alias = state.aliases[key(target.id, to)]
        if (alias && (!whole || alias.conversationId !== id || alias.name !== relative)) throw conflict()
        if (normalizeStoragePath(to) !== to) throw bad()
        return { entry, to, relative }
      })
      const undo: Array<() => Promise<unknown>> = []
      try {
        for (const { entry, to } of plans) {
          if (source.id === target.id) {
            const moved = await this.raw.move(user, source.id, entry.path, to, { ifMatch: entry.revision })
            undo.push(() => this.raw.move(user, source.id, to, entry.path, { ifMatch: moved.revision }))
          } else {
            const opened = await this.raw.openFile(user, source.id, entry.path)
            const copy = await this.raw.writeFile(user, target.id, to, opened.stream, {
              size: entry.size, mimeType: entry.mimeType, labels: entry.labels, createOnly: true
            })
            undo.push(() => this.raw.deleteFile(user, target.id, to, { ifMatch: copy.revision }))
            if (copy.size !== entry.size || await this.digest(user, source.id, entry.path) !== await this.digest(user, target.id, to)) throw conflict()
          }
        }
        if (action !== 'move') return
        const latest = (await this.raw.listEntries(user, source.id, prefix)).entries
        const revisions = new Map(entries.map(e => [e.path, e.revision]))
        if (latest.length !== entries.length || latest.some(e => revisions.get(e.path) !== e.revision)) throw conflict()
        if (whole) await this.change(user, s => {
          const current = s.folders[id!]
          if (s.nonce !== state.nonce || !current || current.deleting) throw conflict()
          current.spaceId = target.id
          for (const { entry, to, relative } of plans) {
            const ref = { conversationId: id!, name: relative }
            s.aliases[key(source.id, entry.path)] = ref
            s.aliases[key(target.id, to)] = ref
          }
        })
      } catch (error) {
        for (const revert of undo.reverse()) await revert().catch(() => undefined)
        throw error
      }
      // Never roll back verified destination files once source cleanup has begun.
      for (const { entry } of plans) await this.raw.deleteFile(user, source.id, entry.path, { ifMatch: entry.revision })
    })
  }

  async spacesWithFolders(user: string, spaces: StorageSpace[]) {
    if (spaces.some(space => space.ref === 'tool:conversations')) {
      const hidden = this.hiddenTalkSpaces((await this.state(user)).folders)
      spaces = spaces.filter(space => !hidden.has(space.id))
    }
    const folders = await this.conversationSpaces(user, spaces)
    return spaces.map(space => {
      const children = folders.filter(child => child.parentSpaceId === space.id)
      return children.length ? { ...space, folders: children } : space
    })
  }
  /** Folder references are navigation targets, never independent quota owners. */
  async conversationSpaces(user: string, spaces: StorageSpace[]) {
    type View = StorageSpace & { parentSpaceId: string; folder: string }
    const tools = spaces.filter(s => s.ownerId === user && (s.kind === 'personal' || s.ref === 'tool:chat' || s.ref === 'tool:make' || s.ref === 'tool:conversations'))
    if (!tools.length) return []
    const { folders } = await this.state(user)
    const result: View[] = []
    for (const space of tools) {
      const byFolder = new Map<string, View>()
      for (const [id, folder] of Object.entries(folders)) {
        if (folder.tool === 'conversations' && folder.tenantId !== storageTenant()) continue
        if (folder.deleting || folder.spaceId !== space.id || !['chat', 'make', 'conversations'].includes(folder.tool)) continue
        byFolder.set(folder.folder, { ...space, kind: 'chat', parentSpaceId: space.id, folder: folder.folder, id: virtualId(id), ref: id, title: folder.title, usedBytes: 0, fileCount: 0 })
      }
      if (!byFolder.size) continue
      const { entries } = await this.raw.listEntries(user, space.id)
      for (const entry of entries) {
        const parts = entry.path.split('/')
        const depth = parts[0] === 'projects' ? 4 : ['chats', 'conversations'].includes(parts[0]) ? 2 : 1
        const chat = byFolder.get(parts.slice(0, depth).join('/')) ?? byFolder.get(parts[0])
        if (chat) { chat.fileCount++; chat.usedBytes += entry.size }
      }
      const labels = new Set<string>()
      for (const chat of byFolder.values()) {
        if (!chat.fileCount) continue
        const base = chat.title
        for (let n = 2; labels.has(chat.title); n++) chat.title = base + ' (' + n + ')'
        labels.add(chat.title)
        result.push(chat)
      }
    }
    return result
  }
  async panel(user: string, id: string) {
    const legacy = (await this.raw.listSpaces(user)).filter(space =>
      space.ownerId === user && space.kind === 'chat' && space.ref === id && !id.startsWith('tool:'))
    if (!legacy.length && !(await this.state(user)).folders[id]) return null
    const view = await this.list(user, id)
    if (!legacy.length) return view
    const legacySpaces = await Promise.all(legacy.map(space => this.raw.listEntries(user, space.id)))
    return { ...view, legacySpaces }
  }
  async list(user: string, id: string) {
    return this.serial(user, async () => {
      const conversation = await this.lookup(user, id)
      if (!conversation) throw new StorageServiceError('not_found')
      const folder = await this.ensure(user, id, conversation.title, conversationTool(conversation.assistantKind))
      return { backend: 'storage' as const, conversationId: id, spaceId: folder.spaceId, prefix: folder.folder + '/',
        ...await this.raw.listEntries(user, folder.spaceId, folder.folder + '/') }
    })
  }
  async remove(user: string, id: string): Promise<number> {
    if (id.startsWith('talk:') || id.startsWith('tool:')) return 0
    return this.serial(user, async () => {
      const folder = (await this.state(user)).folders[id]
      if (folder) {
        await this.change(user, s => { s.folders[id].deleting = true })
        for (const prefix of [folder.folder, folder.previous].filter(Boolean))
          for (const entry of (await this.raw.listEntries(user, folder.spaceId, prefix + '/')).entries)
            await this.raw.deleteFile(user, folder.spaceId, entry.path, { ifMatch: entry.revision })
      }
      for (const space of await this.raw.listSpaces(user))
        if (space.ownerId === user && space.kind === 'chat' && space.ref === id && !id.startsWith('tool:')) await this.raw.deleteSpace(user, space.id)
      // Tombstones prevent historical links from binding to a reused folder.
      return folder ? 1 : 0
    })
  }
  private async digest(user: string, space: string, path: string): Promise<string> {
    const opened = await this.raw.openFile(user, space, path)
    const hash = createHash('sha256')
    for await (const chunk of opened.stream) hash.update(chunk)
    return hash.digest('hex')
  }
  /** Move entries inside their current ACL boundary. Commit the complete address map
   * before the first move so both physical and virtual links survive interruption. */
  private async migrateFolders(user: string, report: LayoutReport) {
    const { folders } = await this.state(user)
    for (const [id, folder] of Object.entries(folders)) {
      if (folder.deleting || id.startsWith('talk:')) continue
      const conversation = await this.lookup(user, id)
      const root = conversation && chatRoot(id, conversation.projectId)
      if (root === folder.folder && !folder.previous) continue
      const space = await this.raw.getSpace(user, folder.spaceId).catch(error => {
        if (missing(error)) return null
        throw error
      })
      if (!space || space.ownerId !== user) continue
      const entries = (await this.raw.listEntries(user, space.id, folder.folder + '/')).entries
      const remaining = folder.previous ? (await this.raw.listEntries(user, space.id, folder.previous + '/')).entries : []
      const shares = (await this.raw.listShares(user, space.id)).map(s => s.id)
      const item: LayoutReport['spaces'][number] = {
        spaceId: space.id, conversationId: id, files: entries.length + remaining.length, shares,
        from: folder.previous ?? folder.folder, to: root ?? undefined, status: root ? 'planned' : 'conversation-missing'
      }
      report.spaces.push(item)
      if (!root || report.dryRun) continue
      if (folder.previous) await this.finishRename(user, id)
      if (folder.folder !== root) {
        const source = folder.previous ? (await this.raw.listEntries(user, space.id, folder.folder + '/')).entries : entries
        if (root.startsWith(folder.folder + '/') || folder.folder.startsWith(root + '/') ||
            (await this.raw.listEntries(user, space.id, root + '/')).entries.length)
          throw new StorageServiceError('revision_conflict')
        await this.change(user, state => {
          const current = state.folders[id]
          if (!current || current.deleting || current.previous || current.spaceId !== space.id || current.folder !== folder.folder)
            throw new StorageServiceError('revision_conflict')
          const pending: Record<string, string> = {}
          const targets = new Map<string, string>()
          for (const entry of source) {
            const oldName = entry.path.slice(folder.folder.length + 1)
            const base = migratedName(root, oldName, entry.labels)
            let name = base
            for (let n = 2; pending[name]; n++) name = suffix(base, n)
            pending[name] = oldName
            targets.set(oldName, name)
          }
          // A legacy copy may have reached this folder before its source was deleted.
          for (const { target } of Object.values(state.transfers)) {
            if (target.conversationId === id) target.name = targets.get(target.name) ?? migratedName(root, target.name)
          }
          for (const target of Object.values(state.aliases)) {
            if (target.conversationId === id) target.name = targets.get(target.name) ?? target.name
          }
          for (const [oldName, name] of targets) {
            const target = { conversationId: id, name }
            state.aliases[key(space.id, folder.folder + '/' + oldName)] = target
            state.aliases[key(virtualId(id), oldName)] = target
            state.aliases[key(space.id, root + '/' + name)] = target
          }
          current.previous = folder.folder
          current.folder = root
          current.pending = pending
        })
        await this.finishRename(user, id)
      }
      item.status = 'migrated'
    }
  }

  async migrate(user: string, dryRun = false): Promise<LayoutReport> {
    return this.serial(user, async () => {
      const report: LayoutReport = { userId: user, dryRun, spaces: [] }
      await this.migrateFolders(user, report)
      const owned = (await this.raw.listSpaces(user)).filter(s => s.ownerId === user)
      const spaces = owned.filter(s => s.kind === 'chat' && s.ref && !s.ref.startsWith('tool:') && !s.ref.startsWith('talk:'))
      for (const space of spaces) {
        const id = space.ref!, conversation = await this.lookup(user, id)
        const entries = (await this.raw.listEntries(user, space.id)).entries
        const shares = (await this.raw.listShares(user, space.id)).map(s => s.id)
        if (conversation && !shares.length) {
          const linked = (await this.state(user)).folders[id]
          const destination = owned.find(s => linked ? s.id === linked.spaceId :
            s.kind === 'chat' && s.ref === 'tool:' + conversationTool(conversation.assistantKind))
          if (destination) shares.push(...(await this.raw.listShares(user, destination.id)).map(s => s.id))
        }
        const item: LayoutReport['spaces'][number] = { spaceId: space.id, conversationId: id, files: entries.length, shares,
          status: !conversation ? 'conversation-missing' : shares.length ? 'shared-space-retained' : 'planned' }
        report.spaces.push(item)
        if (dryRun || !conversation || shares.length) continue
        const folder = await this.ensure(user, id, conversation.title, conversationTool(conversation.assistantKind))
        // Copying a private legacy chat into a shared destination would widen its ACL.
        const destinationShares = await this.raw.listShares(user, folder.spaceId)
        if (destinationShares.length) {
          item.shares = destinationShares.map(share => share.id)
          item.status = 'shared-space-retained'
          continue
        }
        for (const entry of entries) {
          const transferKey = key(space.id, entry.path)
          let transfer = (await this.state(user)).transfers[transferKey]
          if (!transfer) {
            const name = migratedName(folder.folder, entry.path.replace(/^\d{4}-\d{2}-\d{2}\//, ''), entry.labels)
            const taken = new Set((await this.raw.listEntries(user, folder.spaceId, folder.folder + '/')).entries.map(e => e.path))
            transfer = await this.change(user, s => {
              if (s.transfers[transferKey]) return s.transfers[transferKey]
              for (const t of Object.values(s.transfers)) if (t.target.conversationId === id) taken.add(folder.folder + '/' + t.target.name)
              for (const t of Object.values(s.aliases)) if (t.conversationId === id) taken.add(folder.folder + '/' + t.name)
              let target = name
              for (let n = 2; taken.has(folder.folder + '/' + target); n++) target = suffix(name, n)
              return s.transfers[transferKey] = { revision: entry.revision, target: { conversationId: id, name: target } }
            })
          }
          if (transfer.revision !== entry.revision) throw new StorageServiceError('revision_conflict')
          const targetPath = folder.folder + '/' + transfer.target.name
          let destination = await this.raw.statFile(user, folder.spaceId, targetPath).catch(e => { if (missing(e)) return null; throw e })
          if (!destination) {
            const opened = await this.raw.openFile(user, space.id, entry.path)
            destination = await this.raw.writeFile(user, folder.spaceId, targetPath, opened.stream, { mimeType: entry.mimeType, size: entry.size, labels: entry.labels, createOnly: true })
          }
          // Recover a crash between copying and journaling only after verifying the reserved destination.
          if (destination.size !== entry.size || await this.digest(user, space.id, entry.path) !== await this.digest(user, folder.spaceId, targetPath))
            throw new StorageServiceError('revision_conflict')
          await this.change(user, s => {
            s.aliases[transferKey] = transfer.target
            s.aliases[key(folder.spaceId, targetPath)] = transfer.target
          })
          await this.raw.deleteFile(user, space.id, entry.path, { ifMatch: transfer.revision })
          await this.change(user, s => { delete s.transfers[transferKey] })
        }
        if ((await this.raw.listEntries(user, space.id)).entries.length) throw new StorageServiceError('revision_conflict')
        await this.raw.deleteSpace(user, space.id)
        item.status = 'migrated'
      }
      return report
    })
  }
}
