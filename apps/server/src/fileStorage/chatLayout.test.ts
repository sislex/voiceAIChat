import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { VoiceChatDb } from '../db/database.js'
import { createFileStorageService, type FileStorageService } from '../../../../packages/file-storage/src/service.js'
import { StorageServiceError } from '../../../../packages/file-storage/src/errors.js'
import { ChatLayout } from './chatLayout.js'

let db: VoiceChatDb, raw: FileStorageService, layout: ChatLayout
const conversations = new Map<string, {title: string; assistantKind?: string}>()
const lookup = async (user: string, id: string) => user === 'owner' ? conversations.get(id) ?? null : null
beforeEach(async () => {
  db = new VoiceChatDb(':memory:'); await db.ready
  conversations.clear()
  conversations.set('a', { title: 'План' }); conversations.set('b', { title: 'План' })
  const blobs = new Map<string, Uint8Array>()
  raw = createFileStorageService({
    metadata: db.storageMetadata(), now: Date.now, newId: randomUUID, quota: async () => 1e6,
    nodeInfo: () => [{ id: 'n', online: true, capacityBytes: 1e9, usedBytes: 0, lastSeenAt: 1 }],
    nodes: () => [{ id: 'n', health: async () => { throw Error('unused') },
      put: async (id, bytes) => { blobs.set(id, bytes as Uint8Array) },
      putStream: async (id, source) => { const chunks: Uint8Array[] = []; for await (const chunk of source) chunks.push(chunk); blobs.set(id, Buffer.concat(chunks)) },
      get: async id => { const bytes = blobs.get(id); if (!bytes) throw new StorageServiceError('not_found'); return bytes },
      delete: async id => { blobs.delete(id) } }],
    thumbnail: async () => ({ bytes: Buffer.from('preview'), mimeType: 'image/webp' }),
  })
  layout = new ChatLayout(raw, db.settings, lookup)
})
afterEach(async () => { await db.close() })
const write = (id: string, name = 'note.txt') => layout.write('owner', id, name, Buffer.from(id), { mimeType: 'text/plain' }, 'attached')
const text = async (space: string, path: string) => Buffer.from((await layout.service.readFile('owner', space, path)).bytes).toString()

it('allocates one tool space and distinct named folders across independent Core coordinators', async () => {
  const other = new ChatLayout(raw, db.settings, lookup)
  const [a, b] = await Promise.all([layout.open('owner', 'a', 'План'), other.open('owner', 'b', 'План')])
  expect(a.id).toBe(b.id)
  expect(new Set([a.folder, b.folder])).toEqual(new Set(['План', 'План (2)']))
  expect(await raw.listSpaces('owner')).toMatchObject([{ title: 'Чаты', ref: 'tool:chat' }])
  const file = await write('a')
  expect(file.path).toBe(a.folder + '/note.txt')
  expect(await text(file.spaceId, file.path)).toBe('a')
})

it('reserves duplicate streamed attachment names across coordinators before writing', async () => {
  const other = new ChatLayout(raw, db.settings, lookup)
  const files = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    (i % 2 ? layout : other).write('owner', 'a', 'note.txt', Buffer.from('content'))))
  expect(new Set(files.map(f => f.path)).size).toBe(8)
  expect(files.map(f => f.path)).toContain('План/note (8).txt')
})

it('renames folders, preserves historical URLs, scopes the panel and deletes only one conversation', async () => {
  const a = await write('a'), b = await write('b')
  conversations.set('a', { title: 'Новый/план' })
  await layout.rename('owner', 'a', 'Новый/план')
  expect((await layout.list('owner', 'a')).entries.map(e => e.path)).toEqual(['Новый_план/note.txt'])
  expect(await text(a.spaceId, a.path)).toBe('a')
  layout = new ChatLayout(raw, db.settings, lookup)
  expect(await text(a.spaceId, a.path)).toBe('a')
  expect((await layout.list('owner', 'b')).entries.map(e => e.path)).toEqual([b.path])
  await layout.remove('owner', 'a')
  expect(await text(b.spaceId, b.path)).toBe('b')
  await expect(text(a.spaceId, a.path)).rejects.toMatchObject({ code: 'not_found' })
  expect((await raw.usage('owner')).usedBytes).toBe(1)
  expect(await raw.listSpaces('owner')).toHaveLength(1)
})

it('resumes a partially renamed folder and never reuses historical folder addresses', async () => {
  const first = await write('a'), second = await write('a', 'second.txt')
  const move = raw.move
  let moved = false
  vi.spyOn(raw, 'move').mockImplementation(async (...args) => {
    const result = await move(...args)
    if (!moved) { moved = true; throw Error('crash') }
    return result
  })
  conversations.set('a', { title: 'Renamed' })
  await expect(layout.rename('owner', 'a', 'Renamed')).rejects.toThrow('crash')
  // Both the moved and the still-unmoved file remain readable while recovery is pending.
  expect(await text(first.spaceId, first.path)).toBe('a')
  expect(await text(second.spaceId, second.path)).toBe('a')
  vi.restoreAllMocks()
  layout = new ChatLayout(raw, db.settings, lookup)
  expect((await layout.list('owner', 'a')).entries.map(e => e.path)).toEqual(['Renamed/note.txt', 'Renamed/second.txt'])
  const other = await write('b')
  expect(other.path).toBe('План (2)/note.txt')
  expect(await text(first.spaceId, first.path)).toBe('a')
})

it('uses the same folder functions for Make and dynamically identified applications', async () => {
  conversations.set('make', { title: '', assistantKind: 'make' })
  conversations.set('app', { title: 'Output', assistantKind: 'custom-tool' })
  const make = await layout.service.createSpace('owner', { kind: 'chat', ref: 'make', title: 'ignored' })
  const generated = await layout.service.writeFile('owner', make.id, 'generated.txt', Buffer.from('generated'))
  expect(Buffer.from((await layout.service.readFile('owner', make.id, generated.path)).bytes).toString()).toBe('generated')
  expect((await layout.service.listEntries('owner', make.id)).entries.map(e => e.path)).toEqual(['generated.txt'])
  const view = await layout.list('owner', 'make')
  expect(view).toMatchObject({ prefix: 'Chat files/', space: { title: 'Make', ref: 'tool:make' } })
  expect((await write('app')).path).toBe('Output/note.txt')
  expect((await raw.listSpaces('owner')).map(s => s.ref)).toContain('tool:custom-tool')
  await expect(layout.service.createShare('owner', make.id, { permission: 'read', userId: 'reader' })).rejects.toMatchObject({ code: 'forbidden' })
  await expect(layout.service.readFile('reader', make.id, 'generated.txt')).rejects.toMatchObject({ code: 'not_found' })
})

it('migrates date folders with collisions, keeps old links and previews without any mutation', async () => {
  const old = await raw.createSpace('owner', { kind: 'chat', ref: 'a', title: 'План' })
  await raw.writeFile('owner', old.id, '2026-12-11/photo.png', Buffer.from('one'), { mimeType: 'image/png' })
  await raw.writeFile('owner', old.id, '2026-12-12/photo.png', Buffer.from('two'), { mimeType: 'image/png' })
  const before = await db.settings.readStorageLayout('owner')
  expect((await layout.migrate('owner', true)).spaces).toMatchObject([{ status: 'planned', files: 2 }])
  expect(await db.settings.readStorageLayout('owner')).toBe(before)
  expect(await raw.listSpaces('owner')).toHaveLength(1)
  expect((await layout.migrate('owner')).spaces).toMatchObject([{ status: 'migrated' }])
  expect((await layout.list('owner', 'a')).entries.map(e => e.path).sort()).toEqual(['План/photo (2).png', 'План/photo.png'])
  expect(await text(old.id, '2026-12-11/photo.png')).toBe('one')
  expect(await text(old.id, '2026-12-12/photo.png')).toBe('two')
  const thumbnail = await layout.service.readThumbnail('owner', old.id, '2026-12-11/photo.png', 128)
  expect(Buffer.from(thumbnail.bytes).toString()).toBe('preview')
  const journal = await db.settings.readStorageLayout('owner')
  expect((await layout.migrate('owner')).spaces).toEqual([])
  expect(await db.settings.readStorageLayout('owner')).toBe(journal)
  expect((await raw.usage('owner')).usedBytes).toBe(6)
  await expect(layout.service.readFile('stranger', old.id, '2026-12-11/photo.png')).rejects.toMatchObject({ code: 'not_found' })
})

it.each(['after-copy', 'after-delete'])('resumes migration after a crash %s without duplicate copies', async failure => {
  const old = await raw.createSpace('owner', { kind: 'chat', ref: 'a', title: 'План' })
  await raw.writeFile('owner', old.id, '2026-12-11/a.txt', Buffer.from('first'))
  await raw.writeFile('owner', old.id, '2026-12-12/a.txt', Buffer.from('second'))
  const originalWrite = raw.writeFile, originalDelete = raw.deleteFile
  let failed = false
  if (failure === 'after-copy') vi.spyOn(raw, 'writeFile').mockImplementation(async (...args) => {
    const result = await originalWrite(...args)
    if (!failed) { failed = true; throw Error('crash') }
    return result
  })
  else vi.spyOn(raw, 'deleteFile').mockImplementation(async (...args) => {
    await originalDelete(...args)
    if (!failed) { failed = true; throw Error('crash') }
  })
  await expect(layout.migrate('owner')).rejects.toThrow('crash')
  vi.restoreAllMocks()
  layout = new ChatLayout(raw, db.settings, lookup)
  expect((await layout.migrate('owner')).spaces).toMatchObject([{ status: 'migrated' }])
  expect((await layout.list('owner', 'a')).entries).toHaveLength(2)
  expect(await text(old.id, '2026-12-11/a.txt')).toBe('first')
  expect(await text(old.id, '2026-12-12/a.txt')).toBe('second')
  expect((await layout.migrate('owner')).spaces).toEqual([])
})

it('reports unsupported folder grants and preserves the old ACL and data', async () => {
  const old = await raw.createSpace('owner', { kind: 'chat', ref: 'a', title: 'Shared' })
  await raw.writeFile('owner', old.id, '2026-12-12/a.txt', Buffer.from('shared'))
  const share = await raw.createShare('owner', old.id, { userId: 'reader', permission: 'read' })
  const result = await layout.migrate('owner')
  expect(await layout.panel('owner', 'b')).toBeNull()
  await write('a')
  expect(await layout.panel('owner', 'a')).toMatchObject({
    entries: [{ path: 'План/note.txt' }],
    legacySpaces: [{ space: { id: old.id }, entries: [{ path: '2026-12-12/a.txt' }] }],
  })
  expect(result.spaces).toMatchObject([{ status: 'shared-space-retained', shares: [share.id] }])
  expect(Buffer.from((await layout.service.readFile('reader', old.id, '2026-12-12/a.txt')).bytes).toString()).toBe('shared')
  expect(await raw.listSpaces('owner')).toHaveLength(2)
})

it('lets the chat file reader list and read an attachment stored in the conversation folder', async () => {
  const { listChatFiles, readChatFile } = await import('./chatRead.js')
  await write('a')
  await write('b', 'other.txt')
  const ports = { db: { chat: { getConversation: async (user: string, id: string) => user === 'owner' && conversations.has(id) ? { id, tenantId: null } : null } }, storage: layout.service } as unknown as Parameters<typeof listChatFiles>[0]
  const context = { userId: 'owner', conversationId: 'a' }
  const files = await listChatFiles(ports, context)
  expect(files.map(f => f.name)).toEqual(['note.txt'])
  const result = await readChatFile(ports, context, files[0].path)
  expect(JSON.parse(result.content[0].text as string)).toMatchObject({ text: 'a' })
  // A conversation without files has no folder yet.
  conversations.set('c', { title: 'Пусто' })
  expect(await listChatFiles(ports, { userId: 'owner', conversationId: 'c' })).toEqual([])
})
