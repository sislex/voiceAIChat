import { Readable } from 'node:stream'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { chatFilesPrompt, listChatFiles, readChatFile, readChatImageBytes, CHAT_FILE_BYTES, CHAT_FILE_READS, type ChatFileContext } from './chatRead.js'
import type { FileStorageService } from '../../../../packages/file-storage/src/service.js'
import type { VoiceChatDb } from '../db/database.js'

async function fixture() {
  const image = await sharp({ create: { width: 1200, height: 900, channels: 3, background: 'red' } }).png().toBuffer()
  const space = { id: 's', kind: 'chat', ownerId: 'u', ref: 'c' }
  const entry = { path: 'image.png', mimeType: 'image/png', size: image.length }
  const storage = {
    listSpaces: vi.fn(async () => [space]),
    getSpace: vi.fn(async () => space),
    listEntries: vi.fn(async () => ({ entries: [entry] })),
    statFile: vi.fn(async () => entry),
    readFile: vi.fn(async () => ({ bytes: image, entry })),
    readThumbnail: vi.fn(async () => ({ bytes: image, mimeType: 'image/png' })),
    openFile: vi.fn(async () => ({ stream: Readable.from([Buffer.from('hello')]), contentRange: 'bytes 0-4/5' }))
  }
  const db = { chat: { getConversation: vi.fn(async () => ({ id: 'c' })) } }
  const ports = { db: db as unknown as VoiceChatDb, storage: storage as unknown as FileStorageService }
  const context: ChatFileContext = { userId: 'u', conversationId: 'c' }
  return { storage, db, ports, context, entry, space }
}
describe('conversation file reads', () => {
  it('reads original image bytes only within the size limit and current conversation', async () => {
    const f = await fixture()
    const path = 'storage:s/Проект 9/image (5).png'
    await expect(readChatImageBytes(f.ports, f.context, path, f.entry.size - 1)).rejects.toThrow('image_size_limit')
    expect(f.storage.readFile).not.toHaveBeenCalled()
    const data = await readChatImageBytes(f.ports, f.context, path, f.entry.size)
    expect(Buffer.from(data, 'base64').length).toBe(f.entry.size)
    expect(f.storage.readFile).toHaveBeenCalledWith('u', 's', 'Проект 9/image (5).png')
    f.space.ref = 'other'
    await expect(readChatImageBytes(f.ports, f.context, path, f.entry.size)).rejects.toThrow('forbidden')
    expect(f.storage.readFile).toHaveBeenCalledTimes(1)
  })
  it('lists metadata and returns a real bounded image block', async () => {
    const f = await fixture()
    const files = await listChatFiles(f.ports, f.context)
    expect(files).toEqual([{ name: 'image.png', path: 'storage:s/image.png', size: f.entry.size, mimeType: 'image/png' }])
    const result = await readChatFile(f.ports, f.context, files[0].path)
    const block = result.content.find(block => block.type === 'image')!
    expect(block.type).toBe('image')
    if (block.type !== 'image') throw new Error('missing image')
    const metadata = await sharp(Buffer.from(block.data, 'base64')).metadata()
    expect(metadata.width).toBeLessThanOrEqual(1024)
    expect(f.storage.readThumbnail).toHaveBeenCalledWith('u', 's', 'image.png', 512)
    const prompt = chatFilesPrompt(files)
    expect(prompt).toContain('"mimeType":"image/png"')
    expect(prompt).toContain('storage:s/image.png')
    expect(prompt).toContain('Изображения обязательно открой')
    expect(prompt).not.toContain('содержимое недоступно')
  })
  it.each(['storage:other/secret', 'storage:s/../secret', '/etc/passwd'])('refuses foreign or malformed path %s', async path => {
    const f = await fixture()
    f.storage.getSpace.mockImplementation(async () => ({ ...f.space, ref: 'other' }))
    await expect(readChatFile(f.ports, f.context, path)).rejects.toThrow('forbidden')
    expect(f.storage.readThumbnail).not.toHaveBeenCalled()
  })
  it('magnifies original pixels within a bounded region and accounts for the bytes', async () => {
    const f = await fixture()
    const region = { left: 1100, top: 850, width: 100, height: 50 }
    const read = () => readChatFile(f.ports, f.context, 'storage:s/image.png', 0, { region, zoom: 4 })
    const result = await read()
    expect(result.content[0]).toMatchObject({ text: 'Оригинал 1200×900, показано 400×200.' })
    const block = result.content[1]
    if (block.type !== 'image') throw Error('missing image')
    const data = Buffer.from(block.data, 'base64')
    expect(await sharp(data).metadata()).toMatchObject({ width: 400, height: 200 })
    expect(f.context.bytes).toBe(data.length)
    expect(f.storage.readThumbnail).not.toHaveBeenCalled()
    region.left++
    await expect(read()).rejects.toThrow('invalid_region')
    expect(f.context.bytes).toBe(data.length)
  })
  it('rechecks conversation owner and storage ACL on every call', async () => {
    const f = await fixture()
    await readChatFile(f.ports, f.context, 'storage:s/image.png')
    f.storage.getSpace.mockRejectedValueOnce(new Error('forbidden'))
    await expect(readChatFile(f.ports, f.context, 'storage:s/image.png')).rejects.toThrow('forbidden')
    f.db.chat.getConversation.mockResolvedValueOnce(null as never)
    await expect(listChatFiles(f.ports, f.context)).rejects.toThrow('forbidden')
    f.storage.getSpace.mockResolvedValueOnce({ ...f.space, ownerId: 'other' })
    await expect(readChatFile(f.ports, f.context, 'storage:s/image.png')).rejects.toThrow('forbidden')
  })
  it('reads text ranges and stops at the per-turn call limit', async () => {
    const f = await fixture()
    f.entry.mimeType = 'text/plain'; f.entry.size = CHAT_FILE_BYTES + 5
    const result = await readChatFile(f.ports, f.context, 'storage:s/image.png', CHAT_FILE_BYTES)
    expect(f.storage.openFile).toHaveBeenCalledWith('u', 's', 'image.png', 'bytes=65536-65540')
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({ offset: CHAT_FILE_BYTES, nextOffset: null, text: 'hello' }) }])
    f.context.reads = CHAT_FILE_READS
    await expect(readChatFile(f.ports, f.context, 'storage:s/image.png')).rejects.toThrow('turn_file_limit')
  })
  it('does not split a UTF-8 code point between chunks', async () => {
    const f = await fixture()
    f.entry.mimeType = 'text/plain'; f.entry.size = CHAT_FILE_BYTES + 5
    f.storage.openFile.mockImplementationOnce(async () => ({
      stream: Readable.from([Buffer.concat([Buffer.alloc(CHAT_FILE_BYTES - 1, 97), Buffer.from([0xd0])])]),
      contentRange: 'bytes 0-65535/65541'
    }))
    const result = await readChatFile(f.ports, f.context, 'storage:s/text')
    const block = result.content[0]
    if (block.type !== 'text') throw new Error('missing text')
    const decoded = JSON.parse(block.text)
    expect(decoded.nextOffset).toBe(CHAT_FILE_BYTES - 1)
    expect(decoded.text).not.toContain('�')
  })
  it('distinguishes a missing file from an unsupported preview', async () => {
    const f = await fixture()
    f.storage.statFile.mockRejectedValueOnce(new Error('not_found'))
    await expect(readChatFile(f.ports, f.context, 'storage:s/missing')).rejects.toThrow('not_found')
    f.storage.readThumbnail.mockRejectedValueOnce(new Error('unsupported_media_type'))
    await expect(readChatFile(f.ports, f.context, 'storage:s/file.doc')).rejects.toThrow('unsupported_media_type')
  })
  it('identifies document previews as first-page only', async () => {
    const f = await fixture()
    f.entry.mimeType = 'application/pdf'
    const result = await readChatFile(f.ports, f.context, 'storage:s/doc.pdf')
    expect(result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('первая страница') })
  })
})
