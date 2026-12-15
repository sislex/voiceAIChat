// Реестр загруженных вложений. Файлы сохраняются на диск сервера; клиент шлёт
// байты (base64) по REST, получает id, затем передаёт id в claude.send. Сессия
// резолвит id → абсолютный путь и подкладывает его в промпт (Claude Code читает
// файл своими инструментами, изображения — визуально).

import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join, extname, basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import { managedChatArtifactsPath, managedChatAttachmentsPath, managedChatTemporaryPath, validateStorageRelativePath, type ChatStorageBinding, type MachineStorage } from '@voicechat/shared'

export interface ManagedChatStorageDeps {
  getBinding(userId: string, conversationId: string): Promise<ChatStorageBinding | null>
  listStorages(userId: string, machineId: string): Promise<MachineStorage[]>
  ownsMachine(userId: string, machineId: string): Promise<boolean>
  isOnline(machineId: string): boolean
  /** Подождать возврата офлайн-машины (registry.waitForOnline); нет — отказ сразу. */
  waitOnline?(machineId: string): Promise<boolean>
  verifyRoot(machineId: string, rootPath: string): Promise<unknown>
}

export interface ResolvedManagedChatStorage {
  binding: ChatStorageBinding
  storage: MachineStorage
  chatRoot: string
  attachments: string
  generated: string
  artifacts: string
}

export function machineStoragePath(root: string, relativePath: string): string {
  const normalizedRoot = root.trim().replace(/[/\\]+$/, '')
  if (!normalizedRoot) throw new Error('Корень MachineStorage не задан')
  if (/^(?:[\\/]|[A-Za-z]:[\\/])/.test(relativePath)) throw new Error('Путь MachineStorage должен быть относительным')
  const relative = relativePath.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!relative || relative.split('/').some((part) => !/^[A-Za-z0-9._-]+$/.test(part) || part === '.' || part === '..')) throw new Error('Небезопасный путь внутри MachineStorage')
  const separator = normalizedRoot.includes('\\') && !normalizedRoot.includes('/') ? '\\' : '/'
  return `${normalizedRoot}${separator}${relative.replace(/[/\\]/g, separator)}`
}

export async function resolveManagedChatStorage(userId: string, conversationId: string, deps: ManagedChatStorageDeps): Promise<ResolvedManagedChatStorage | null> {
  const binding = await deps.getBinding(userId, conversationId)
  if (!binding) return null
  if (!await deps.ownsMachine(userId, binding.machineId)) throw new Error('Машина хранилища больше не принадлежит пользователю')
  if (!deps.isOnline(binding.machineId) && !(await deps.waitOnline?.(binding.machineId))) throw new Error('Машина хранилища не в сети')
  const storage = (await deps.listStorages(userId, binding.machineId)).find((item) => item.id === binding.storageId)
  if (!storage) throw new Error('Привязанное хранилище больше недоступно')
  await deps.verifyRoot(binding.machineId, storage.rootPath)
  const relativePath = validateStorageRelativePath(binding.relativePath)
  return {
    binding: { ...binding, relativePath },
    storage,
    chatRoot: machineStoragePath(storage.rootPath, relativePath),
    attachments: machineStoragePath(storage.rootPath, managedChatAttachmentsPath(relativePath)),
    generated: machineStoragePath(storage.rootPath, managedChatTemporaryPath(relativePath)),
    artifacts: machineStoragePath(storage.rootPath, managedChatArtifactsPath(relativePath))
  }
}

export const MACHINE_UPLOAD_DIR = '.voicechat_uploads'

export interface StoredUpload {
  storage?: import('@voicechat/shared').StorageFileRef
  id: string
  name: string
  path: string
  mimeType: string
  size: number
  /** Машина, на которой постоянно хранится файл; undefined — старый серверный режим. */
  agentId?: string
  /** Владелец upload; обязателен для новых записей и серверной привязки к задаче. */
  ownerId?: string
  /** Scope enforced by standalone browser transports before dispatch. */
  tenantId?: string
  conversationId?: string
  /** Upload time; drives the sweep of attachments of abandoned drafts. */
  createdAt?: number
}

/** Durable side of the registry: conversation uploads are stored so that they outlive a restart. */
export interface UploadPersistence {
  save(upload: StoredUpload & { ownerId: string; conversationId: string; createdAt: number }): Promise<void>
  remove(id: string): Promise<void>
}

export function machineUploadDir(root: string): string {
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  return `${root.replace(/[/\\]$/, '')}${sep}${MACHINE_UPLOAD_DIR}`
}

/** Путь постоянного исходника внутри корня проводника пользовательской машины. */
export function machineManagedFilePath(directory: string, id: string, name: string): string {
  const sep = directory.includes('\\') && !directory.includes('/') ? '\\' : '/'
  const ext = extname(basename(name)).replace(/[^.a-zA-Z0-9]/g, '')
  return `${directory.replace(/[/\\]$/, '')}${sep}${id}${ext}`
}

export function machineUploadPath(root: string, id: string, name: string): string {
  return machineManagedFilePath(machineUploadDir(root), id, name)
}

/** True when a message attachment points at this upload: by id, or by the same stored file. */
export function attachmentUsesUpload(
  attachment: { uploadId?: string; path?: string; agentId?: string; storage?: { spaceId: string; path: string } },
  upload: StoredUpload
): boolean {
  if (attachment.uploadId && attachment.uploadId === upload.id) return true
  if (upload.storage) return attachment.storage?.spaceId === upload.storage.spaceId && attachment.storage.path === upload.storage.path
  return attachment.path === upload.path && (attachment.agentId ?? undefined) === (upload.agentId ?? undefined)
}

export class UploadStore {
  private readonly byId = new Map<string, StoredUpload>()

  constructor(private readonly dir: string, private readonly persistence?: UploadPersistence, private readonly now: () => number = Date.now) {
    mkdirSync(dir, { recursive: true })
  }

  /** Remote Storage migration runs after authentication, possibly after hydration. */
  refreshStorageRefs(owner: string, resolve: (id: string, space: string, path: string) => { spaceId: string; path: string } | null) {
    for (const upload of this.byId.values()) {
      if (upload.ownerId !== owner || !upload.conversationId || !upload.storage) continue
      const ref = resolve(upload.conversationId, upload.storage.spaceId, upload.storage.path)
      if (!ref) continue
      upload.storage = { ...upload.storage, ...ref }
      upload.path = 'storage:' + ref.spaceId + '/' + ref.path
    }
  }

  /** Puts back the records stored before a restart. A record already in memory wins. */
  hydrate(records: StoredUpload[]): void {
    for (const record of records) if (!this.byId.has(record.id)) this.byId.set(record.id, record)
  }

  /**
   * Stores the record of a conversation upload once all its fields are set. Uploads without an
   * owner or a conversation (task attachments, widgets) stay in memory as before.
   */
  track(record: StoredUpload): void {
    record.createdAt ??= this.now()
    if (!this.persistence || !record.ownerId || !record.conversationId) return
    void this.persistence.save(record as StoredUpload & { ownerId: string; conversationId: string; createdAt: number })
      .catch(error => console.error('[uploads] record not stored:', error instanceof Error ? error.message : error))
  }

  /** Every known record, oldest first. */
  list(): StoredUpload[] {
    return [...this.byId.values()].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
  }

  /** Forgets the record and keeps the file: the upload is now owned by a sent message. */
  forget(id: string): void {
    if (!this.byId.delete(id)) return
    void this.persistence?.remove(id).catch(() => undefined)
  }

  /** Сохраняет файл, возвращает метаданные (id — для передачи в claude.send). */
  save(name: string, data: Buffer, mimeType = 'application/octet-stream', ownerId?: string): StoredUpload {
    const id = randomUUID()
    // Санитизируем имя, сохраняем расширение (важно для распознавания изображений).
    const safeBase = basename(name).replace(/[^\w.\- ]+/g, '_') || 'file'
    const ext = extname(safeBase)
    const path = join(this.dir, ext ? `${id}${ext}` : `${id}-${safeBase}`)
    writeFileSync(path, data)
    const rec: StoredUpload = { id, name: basename(name) || safeBase, path, mimeType, size: data.byteLength, ...(ownerId ? { ownerId } : {}) }
    this.byId.set(id, rec)
    return rec
  }

  /** Регистрирует уже записанный на пользовательскую машину файл. */
  saveRemote(name: string, path: string, agentId: string, size: number, mimeType = 'application/octet-stream', ownerId?: string): StoredUpload {
    const id = randomUUID()
    const safeName = basename(name) || 'file'
    const rec: StoredUpload = { id, name: safeName, path, agentId, size, mimeType, ...(ownerId ? { ownerId } : {}) }
    this.byId.set(id, rec)
    return rec
  }

  saveStorage(name: string, storage: import('@voicechat/shared').StorageFileRef, size: number, mimeType: string, ownerId: string, conversationId: string): StoredUpload {
    const rec: StoredUpload = { id: randomUUID(), name: basename(name) || 'file',
      path: 'storage:' + (storage.spaceId.startsWith('conversation:') ? storage.spaceId : encodeURIComponent(storage.spaceId)) + '/' + storage.path,
      storage, size, mimeType, ownerId, conversationId }
    this.byId.set(rec.id, rec)
    return rec
  }

  get(id: string): StoredUpload | undefined {
    return this.byId.get(id)
  }

  /** Абсолютный путь по id (или undefined, если id неизвестен). */
  pathById(id: string): string | undefined {
    return this.byId.get(id)?.path
  }

  /** Удаляет файл и запись (напр. при чистке). */
  remove(id: string): void {
    const rec = this.byId.get(id)
    if (!rec) return
    if (!rec.agentId && !rec.storage) rmSync(rec.path, { force: true })
    this.byId.delete(id)
    void this.persistence?.remove(id).catch(error => console.error('[uploads] record not removed:', error instanceof Error ? error.message : error))
  }
}
