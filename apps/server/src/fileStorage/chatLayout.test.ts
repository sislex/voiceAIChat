import { recommendedChatStoragePath, managedChatArtifactsPath, managedChatAttachmentsPath, managedChatTemporaryPath } from '@voicechat/shared'
import Fastify from 'fastify'
import { registerFileStorageRoutes } from './routes.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { VoiceChatDb } from '../db/database.js'
import { createFileStorageService, type FileStorageService } from '../../../../packages/file-storage/src/service.js'
import { StorageServiceError } from '../../../../packages/file-storage/src/errors.js'
import { ChatLayout } from './chatLayout.js'
import { chatFileTarget, readChatImageBytes, writeChatFile, listChatFiles, readChatFile, type ChatOutput } from './chatRead.js'
import { createTurnManager } from '../turns.js'
import * as preview from '../mcp/videoPreview.js'
import type { MachinesService } from '../machines/service.js'
import type { SttClient, SttClientEvent } from '../stt/client.js'
import { registerHistoryMcp, historyTurnBroker, createHistoryTurnBroker } from '../mcp/historyMcp.js'
import sharp from 'sharp'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chatMedia } from '../mcp/chatMedia.js'

let storageQuota: number
let db: VoiceChatDb, raw: FileStorageService, layout: ChatLayout
const conversations = new Map<string, {title: string; projectId?: string; assistantKind?: string}>()
const lookup = async (user: string, id: string) => user === 'owner' ? conversations.get(id) ?? null : null
beforeEach(async () => {
  db = new VoiceChatDb(':memory:'); await db.ready
  conversations.clear()
  conversations.set('a', { title: 'План' }); conversations.set('b', { title: 'План' })
  const blobs = new Map<string, Uint8Array>()
  storageQuota = 1e6
  raw = createFileStorageService({
    metadata: db.storageMetadata(), now: Date.now, newId: randomUUID, quota: async () => storageQuota,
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

const missingMedia = ['ffmpeg', 'ffprobe'].some(cmd => spawnSync(cmd, ['-version']).status !== 0)
it('limits concurrent media jobs across users before reading storage', async () => {
  const ports = { db, storage: layout.service }
  const controller = new AbortController()
  const run = (userId: string) => chatMedia(ports, { userId, conversationId: 'missing' },
    { action: 'look', path: 'storage:missing/audio.wav' }, controller.signal)
  const pending = Promise.allSettled([run('one'), run('two')])
  await expect(run('three')).rejects.toThrow('занята')
  controller.abort()
  expect((await pending).every(result => result.status === 'rejected')).toBe(true)
})

it.skipIf(missingMedia)('bounds audio size and paginates timestamps from the requested offset', async () => {
  await db.identity.createUser('owner', '', 'admin')
  const { id } = await db.chat.createConversation('owner', 'Audio')
  conversations.set(id, { title: 'Audio' })
  const data = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440',
    '-t', '32', '-f', 'wav', 'pipe:1'], { maxBuffer: 4 * 1024 * 1024 })
  storageQuota = 4 * 1024 * 1024
  await layout.write('owner', id, 'voice.wav', data, { mimeType: 'audio/wav' }, 'attached')
  const scope = { userId: 'owner', conversationId: id }
  const start = vi.fn((_, event: (e: SttClientEvent) => void) => ({
    write: vi.fn(), cancel: vi.fn(), end: () => {
      event({ t: 'final', runId: 'audio-test', text: 'Example', segments: [] })
      event({ t: 'completed' } as SttClientEvent)
    }
  }))
  const ports = { db, storage: layout.service, speech: { stt: () => ({ start }) as unknown as SttClient } }
  const run = (from: number) => chatMedia(ports, scope, { action: 'transcribe', from,
    path: 'storage:conversation:' + id + '/attachments/voice.wav' }, new AbortController().signal)
  try {
    vi.stubEnv('VC_CHAT_MEDIA_MAX_MB', '1')
    await expect(run(1)).rejects.toThrow('размера')
    expect(start).not.toHaveBeenCalled()
  } finally { vi.unstubAllEnvs() }
  for (const from of [1, 31]) {
    const first = (await run(from)).content[0]
    if (first.type !== 'text') throw Error('missing metadata')
    expect(JSON.parse(first.text)).toMatchObject({ nextFrom: from === 1 ? 31 : null,
      segments: [{ startMs: from * 1000, endMs: from === 1 ? 31000 : 32000 }] })
  }
})

it.skipIf(missingMedia).each(['mp4', 'webm', 'silent'])('processes scoped %s media and cleans up on cancellation', async mode => {
  await db.identity.createUser('owner', '', 'admin')
  const { id } = await db.chat.createConversation('owner', 'Media')
  conversations.set(id, { title: 'Media' })
  const dir = await mkdtemp(join(tmpdir(), 'media-test-'))
  const format = mode === 'webm' ? 'webm' : 'mp4'
  const name = 'sample.' + format
  const path = 'storage:conversation:' + id + '/attachments/' + name
  const output: ChatOutput = { files: [], generate: vi.fn() }
  const scope = { userId: 'owner', conversationId: id, output }
  const ports = { db, storage: layout.service }
  const signal = new AbortController().signal
  try {
    execFileSync('ffmpeg', ['-nostdin','-v','error','-f','lavfi','-i','color=blue:size=160x90:rate=10',
      ...(mode === 'silent' ? [] : ['-f','lavfi','-i','sine=frequency=440','-c:a', format === 'mp4' ? 'aac' : 'libopus']),
      '-t','2','-c:v',format === 'mp4' ? 'mpeg4' : 'libvpx',join(dir,name)])
    const data = await readFile(join(dir,name))
    if (format === 'mp4') expect(data.indexOf('moov')).toBeGreaterThan(data.indexOf('mdat'))
    await layout.write('owner', id, name, data, { mimeType: 'video/' + format }, 'attached')
    const look = { action: 'look' as const, path, at: [0, 0.5], region: { x: 0, y: 0, width: 80, height: 40 }, size: 800 }
    const result = await chatMedia(ports, scope, look, signal)
    expect(result.content).toHaveLength(5)
    const frame = result.content[2]
    if (frame.type !== 'image') throw Error('missing frame')
    expect(await sharp(Buffer.from(frame.data, 'base64')).metadata()).toMatchObject({ width: 800, height: 400 })
    const speech = { action: 'transcribe' as const, path }
    const fallback = await chatMedia({ ...ports, speech: { stt: () => { throw Error('offline') } } }, scope, speech, signal)
    expect(fallback.content[0]).toMatchObject({ text: expect.stringContaining(mode === 'silent' ? 'нет звуковой' : 'недоступно') })
    expect(fallback.content.some(block => block.type === 'image')).toBe(true)
    if (mode !== 'mp4') return
    const other = await db.chat.createConversation('owner', 'Other')
    await expect(chatMedia(ports, { ...scope, conversationId: other.id }, look, signal)).rejects.toThrow('forbidden')
    await expect(chatMedia(ports, scope, { ...look, at: Array(13).fill(0) }, signal)).rejects.toThrow()
    vi.stubEnv('VC_CHAT_MEDIA_MAX_SECONDS', '1')
    await expect(chatMedia(ports, scope, look, signal)).rejects.toThrow('длительности')
    vi.unstubAllEnvs()
    await write(id, 'broken.mp4')
    await expect(chatMedia(ports, scope, { ...look, path: path.replace(name, 'broken.mp4') }, signal)).rejects.toThrow('целостность')
    const controller = new AbortController()
    const active = chatMedia(ports, scope, look, controller.signal)
    await expect(chatMedia(ports, scope, look, signal)).rejects.toThrow('занята')
    controller.abort()
    await expect(active).rejects.toThrow()
    // Abort after decoding, while the recognizer owns the PCM and the input is still on disk.
    vi.stubEnv('TMPDIR', dir)
    const stop = new AbortController()
    const cancel = vi.fn()
    const pending = { start: () => ({ write: vi.fn(), end: () => stop.abort(), cancel }) } as unknown as SttClient
    await expect(chatMedia({ ...ports, speech: { stt: () => pending } }, scope,
      { ...speech, save: 'txt' }, stop.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancel).toHaveBeenCalledOnce()
    expect(await readdir(dir)).toEqual([name])
    expect(output.files).toHaveLength(0)
    vi.unstubAllEnvs()
    for (const format of ['mp3', 'm4a', 'wav', 'video'] as const) {
      await chatMedia(ports, scope, { action: 'convert', path, format, from: 0.25, to: 0.75 }, signal)
    }
    expect(output.files.map(file => file.name)).toEqual(['clip.mp3','clip.m4a','clip.wav','clip.mp4'])
    for (const file of output.files.slice(0, 3)) {
      const probe = await chatMedia(ports, scope, { action: 'look', path: file.path }, signal)
      const block = probe.content[0]
      if (block.type !== 'text') throw Error('missing metadata')
      const meta = JSON.parse(block.text)
      expect(meta.video).toBeNull()
      expect(meta.audio.codec_type).toBe('audio')
      expect(meta.duration).toBeCloseTo(0.5, 1)
    }
    const silent = await chatMedia(ports, scope, { ...speech, path: path.replace('attachments/sample', 'artifacts/clip') }, signal)
    expect(silent.content[0]).toMatchObject({ text: expect.stringContaining('нет звуковой') })
    const start = vi.fn((_, event: (e: SttClientEvent) => void) => ({
      write: vi.fn(), cancel: vi.fn(), end: () => {
        event({ t: 'final', text: 'Привет', segments: [{ startMs: 20, endMs: 500, speaker: 1, text: 'Привет' }] } as SttClientEvent)
        event({ t: 'completed' } as SttClientEvent)
      }
    }))
    const client = { ...ports, speech: { stt: () => ({ start }) as unknown as SttClient } }
    for (const save of ['txt','srt','vtt'] as const) {
      await chatMedia(client, scope, { ...speech, speakers: true, language: 'en', from: 0.25, save }, signal)
      expect(await text('conversation:' + id, 'artifacts/transcript.' + save)).toContain('Спикер 1: Привет')
    }
    expect(start.mock.calls[0][0]).toMatchObject({ language: 'en', diarization: true })
    expect(await text('conversation:' + id, 'artifacts/transcript.srt')).toContain('00:00:00,270 --> 00:00:00,750')
    vi.spyOn(db.identity, 'getAccountAccess').mockResolvedValueOnce({ capabilities: [] } as never)
    await expect(chatMedia(client, scope, speech, signal)).rejects.toThrow('тариф')
    expect(start).toHaveBeenCalledTimes(3)
  } finally { vi.unstubAllEnvs(); await rm(dir, { recursive: true, force: true }) }
}, 30000)

it.each(['available', 'missing', 'failed', 'silent', 'no-ffmpeg'])('attaches camera video and returns frames with STT %s', async mode => {
  await db.identity.createUser('owner', '', 'admin')
  const { id } = await db.chat.createConversation('owner', 'Camera')
  conversations.set(id, { title: 'Camera' })
  const agent = await db.machines.createAgent('owner', 'Laptop')
  await db.machines.setAgentPolicy('owner', agent.id, { remoteMedia: { camera: true, microphone: true, speaker: false } })
  const data = Buffer.from('original-video').toString('base64')
  const remoteMedia = vi.fn(async () => ({ mimeType: 'video/webm', width: 320, height: 240, durationMs: 2000, data }))
  const machines = { isOnline: () => true, capabilitiesOf: () => ({ mediaRecordVideo: true }), remoteMedia } as unknown as MachinesService
  const frames = Array.from({ length: 7 }, (_, i) => Buffer.from([i]))
  const decode = vi.spyOn(preview, 'videoPreview').mockImplementation(async (_, audio) =>
    ({ frames, pcm: audio ? new Int16Array([42]) : undefined }))
  if (mode === 'no-ffmpeg') {
    decode.mockRestore()
    vi.stubEnv('PATH', '')
  }
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const write = vi.fn()
  const start = vi.fn((_, event: (e: SttClientEvent) => void) => ({
    write, cancel: vi.fn(), end: () => {
      if (mode === 'failed') throw Error('private')
      event({ t: 'final', text: 'Привет' } as SttClientEvent)
      event({ t: 'completed' } as SttClientEvent)
    }
  }))
  const app = Fastify()
  registerHistoryMcp(app, { db, machines, storage: layout.service, secret: 'secret',
    speech: mode === 'missing' ? undefined : { stt: () => ({ start }) as unknown as SttClient, transcribeTimeoutMs: 50 } })
  const output: ChatOutput = { files: [], generate: vi.fn() }
  historyTurnBroker.register(id, { userId: 'owner', conversationId: id, filesOnly: true, cameraRecord: { text: 'Запиши видео', selected: null }, output })
  try {
    const response = await app.inject({
      method: 'POST', url: '/mcp/history?k=secret&turn=' + id,
      headers: { accept: 'application/json, text/event-stream' },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
        name: 'machine_camera_record', arguments: { seconds: 2, ...(mode === 'silent' ? { audio: false } : {}) }
      } }
    })
    const { content } = response.json().result
    expect(content[0].text).toContain(mode === 'available' ? 'Привет' : mode === 'silent' ? 'без звука' : 'Распознавание речи недоступно')
    if (mode === 'no-ffmpeg') {
      expect(content).toHaveLength(1)
      expect(content[0].text).toContain('кадры недоступны: на сервере нет ffmpeg')
      expect(log).toHaveBeenCalledTimes(1)
      expect(log).toHaveBeenCalledWith(expect.stringContaining('ffmpeg'))
      expect(start).not.toHaveBeenCalled()
    } else expect(content.slice(1)).toEqual(frames.slice(0, 6).map(frame => ({ type: 'image', mimeType: 'image/jpeg', data: frame.toString('base64') })))
    expect(response.body).not.toContain(data)
    if (mode === 'available') expect(write).toHaveBeenCalledWith(new Int16Array([42]))
    if (mode === 'silent') expect(start).not.toHaveBeenCalled()
    expect(output.files).toMatchObject([{ name: 'camera.webm', mimeType: 'video/webm', origin: 'generated' }])
    expect(await text('conversation:' + id, 'artifacts/camera.webm')).toBe('original-video')
    expect(await db.machines.listMachineCommands(agent.id)).toMatchObject([{ source: 'chat', conversationId: id, command: 'media.recordVideo', exitCode: 0 }])
  } finally {
    vi.unstubAllEnvs()
    log.mockRestore()
    decode.mockRestore()
    historyTurnBroker.unregister(id)
    await app.close()
  }
})

it('preserves incoming uploads and generated output in the same conversation listing', async () => {
  const space = 'conversation:a'
  await layout.service.writeFile('owner', space, 'input.png', Buffer.from('one'), { labels: ['attached'] })
  await layout.service.writeFile('owner', space, 'output.png', Buffer.from('two'))
  const { entries } = await layout.service.listEntries('owner', space)
  expect(entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: 'attachments/input.png', labels: ['attached'] }),
    expect.objectContaining({ path: 'artifacts/output.png', labels: ['generated'] }),
  ]))
})

it('checks authority, quota, paths and combined turn limits before publishing output', async () => {
  await db.identity.createUser('owner', '', 'admin')
  const { id } = await db.chat.createConversation('owner', 'Results')
  conversations.set(id, { title: 'Results' })
  const output: ChatOutput = { files: [], generate: vi.fn() }
  const save = (name: string, value: string, userId = 'owner') => writeChatFile({ db, storage: layout.service },
    { userId, conversationId: id }, output, { name, text: value, mimeType: 'text/plain' }, () => true)
  await expect(save('note.txt', 'x', 'stranger')).rejects.toThrow('forbidden')
  await expect(save('../note.txt', 'x')).rejects.toThrow('invalid_name')
  await expect(save('large.txt', 'a'.repeat(1000001))).rejects.toMatchObject({ message: 'Недостаточно места в хранилище.' })
  expect(output.files).toHaveLength(0)
  output.bytes = 20 * 1024 * 1024 - 1
  await expect(save('note.txt', 'я')).rejects.toThrow('20 МиБ')
  output.bytes = 0
  const results = await Promise.allSettled(Array.from({ length: 11 }, () => save('note.txt', 'ok')))
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(10)
  expect(output.files.map(file => file.name)).toContain('note (2).txt')
  expect((await layout.list('owner', id)).entries.every(entry => entry.labels?.includes('generated'))).toBe(true)
})

it('crops, rotates clockwise, resizes and converts a copy without drawing', async () => {
  await db.identity.createUser('owner', '', 'admin')
  const { id } = await db.chat.createConversation('owner', 'Pixels')
  conversations.set(id, { title: 'Pixels' })
  const photo = await sharp(Buffer.from([0,0,0, 255,0,0, 0,255,0]), { raw: { width: 3, height: 1, channels: 3 } }).png().toBuffer()
  const stored = await layout.write('owner', id, 'pixels.png', photo, { mimeType: 'image/png' }, 'attached')
  const source = 'storage:' + stored.ref.spaceId + '/' + stored.ref.path
  const ports = { db, storage: layout.service }
  const context = { userId: 'owner', conversationId: id }
  const output: ChatOutput = { files: [], generate: vi.fn() }
  const crop = { left: 1, top: 0, width: 2, height: 1 }
  await writeChatFile(ports, context, output, { source, transform: { crop, rotate: 90 } }, () => true)
  const read = async (path: string) => Buffer.from(await readChatImageBytes(ports, context, path, 1024 * 1024), 'base64')
  const rotated = await read(output.files[0].path)
  expect(await sharp(rotated).metadata()).toMatchObject({ width: 1, height: 2 })
  expect([...await sharp(rotated).raw().toBuffer()]).toEqual([255,0,0, 0,255,0])
  await writeChatFile(ports, context, output, { source, transform: { width: 30, format: 'webp' } }, () => true)
  expect(await sharp(await read(output.files[1].path)).metadata()).toMatchObject({ width: 30, height: 10, format: 'webp' })
  expect(await read(source)).toEqual(photo)
  // A phone photo: pixels are stored sideways with an EXIF orientation; the user sees red on the left, blue on the right.
  const seen = await sharp({ create: { width: 400, height: 200, channels: 3, background: '#f00' } })
    .composite([{ input: { create: { width: 200, height: 200, channels: 3, background: '#00f' } }, left: 200, top: 0 }]).png().toBuffer()
  const phone = await sharp(seen).rotate(270).withMetadata({ orientation: 6 }).jpeg({ quality: 100 }).toBuffer()
  const phoneRef = (await layout.write('owner', id, 'phone.jpg', phone, { mimeType: 'image/jpeg' }, 'attached')).ref
  await writeChatFile(ports, context, output, { source: 'storage:' + phoneRef.spaceId + '/' + phoneRef.path,
    transform: { crop: { left: 100, top: 0, width: 200, height: 100 }, rotate: 90, width: 50 } }, () => true)
  const { data, info } = await sharp(await read(output.files[2].path)).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  expect([info.width, info.height]).toEqual([50, 100])
  const at = (y: number) => [...data.subarray((y * 50 + 25) * 3, (y * 50 + 25) * 3 + 3)].map(value => value > 128)
  expect([at(10), at(90)]).toEqual([[true, false, false], [false, false, true]])
  expect(output.generate).not.toHaveBeenCalled()
})

it('gives the drawing tool a conversation picture as the source of a change', async () => {
  await db.identity.createUser('owner', '', 'admin')
  const { id } = await db.chat.createConversation('owner', 'Photo')
  conversations.set(id, { title: 'Photo' })
  const photo = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: 'red' } }).jpeg().toBuffer()
  const stored = await layout.write('owner', id, 'photo.jpg', photo, { mimeType: 'image/jpeg' }, 'attached')
  const result = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } }).png().toBuffer()
  const generate = vi.fn(async () => result)
  const output: ChatOutput = { files: [], generate }
  const ports = { db, storage: layout.service }
  const source = 'storage:' + stored.ref.spaceId + '/' + stored.ref.path
  await writeChatFile(ports, { userId: 'owner', conversationId: id }, output, { prompt: 'add a frame', source }, () => true)
  const [prompt, size, given] = generate.mock.calls[0] as unknown as [string, { width: number; height: number }, { data: Buffer; preview?: { dataBase64: string; preserveServerPath?: boolean } }]
  // The result keeps the proportions of the picture; the copy for the model is a small JPEG.
  expect([prompt, size]).toEqual(['add a frame', { width: 2048, height: 1024 }])
  expect((await sharp(given.data).metadata())).toMatchObject({ format: 'png', width: 2048, height: 1024 })
  expect(given.preview).toMatchObject({ preserveServerPath: true })
  expect(given.preview!.dataBase64.startsWith('/9j/')).toBe(true)
  expect(output.files).toHaveLength(1)
  await expect(writeChatFile(ports, { userId: 'owner', conversationId: id }, output, { prompt: 'x', source: 'storage:conversation:other/attachments/photo.jpg' }, () => true))
    .rejects.toThrow(/forbidden|not_found/)
  expect(generate).toHaveBeenCalledTimes(1)
})

it.each(['chat','workspace','video','empty','disabled'])('grants media tools in %s', async mode => {
  const userId = 'owner'
  await db.identity.createUser(userId, '', 'admin')
  const { id } = await db.chat.createConversation(userId, 'Media')
  conversations.set(id, { title: 'Media' })
  await db.chat.setConversationAssistantMode(userId, id, mode === 'workspace' ? 'workspace' : 'chat')
  if (mode === 'video') {
    await db.chat.setConversationContextEnabled(userId, id, 'required-only', false)
    await db.chat.setConversationContextEnabled(userId, id, 'video-mode', false)
  }
  if (mode === 'disabled') await db.chat.setConversationContextEnabled(userId, id, 'instruction-video', false)
  if (mode !== 'empty' && mode !== 'video') await write(id, 'test.mp4')
  const broker = createHistoryTurnBroker()
  let paths: string[] | undefined
  let prompt = ''
  const turns = createTurnManager({ db, historyTool: broker, historyMcpBaseUrl: 'http://local/mcp/history?k=key',
    chatFileStorage: layout.service, claude: { send(request, handlers) {
      prompt = (request.systemPrompt ?? '') + request.prompt
      if (request.historyMcpUrl) paths = broker.get(new URL(request.historyMcpUrl).searchParams.get('turn')!)?.mediaPaths
      void handlers.onDone('OK')
      return { cancel() {} }
    } }
  })
  await turns.start({ userId, conversationId: id, segments: [{ speakerId: 1, text: 'Посмотри видео' }] })
  await turns.idle()
  expect(paths).toEqual(['empty','disabled'].includes(mode) ? undefined : mode === 'video' ? [] : ['storage:conversation:' + id + '/attachments/test.mp4'])
  expect(prompt.includes('Переводи сам по расшифровке')).toBe(mode !== 'disabled')
})

it('creates files on an empty minimal Chat turn and restores the answer from SQL', async () => {
  const userId = 'owner'
  await db.identity.createUser(userId, '', 'admin')
  const { id: conversationId } = await db.chat.createConversation(userId, 'Draw')
  conversations.set(conversationId, { title: 'Draw' })
  await db.chat.setConversationAssistantMode(userId, conversationId, 'chat')
  const ports = { db, storage: layout.service }
  const broker = createHistoryTurnBroker()
  let done!: () => void
  let grant = ''
  const turns = createTurnManager({
    db, chatTextOnly: true, chatModelApi: true, modelApiTools: () => true,
    historyTool: broker, historyMcpBaseUrl: 'http://local/mcp/history?k=key', chatFileStorage: layout.service,
    claude: { send(request, handlers) {
      if (request.historyMcpUrl) {
        expect(request.prompt).toContain('chat_image_generate')
        const instructions = (request.systemPrompt ?? '') + request.prompt
        for (const hint of ['Описывай только видимое', 'Для сравнения', 'Таблицы', 'не угадывай', 'region', 'zoom', 'transform']) {
          expect(instructions).toContain(hint)
        }
        grant = new URL(request.historyMcpUrl).searchParams.get('turn')!
        done = () => { void handlers.onDone('') }
      } else {
        expect(request).toMatchObject({ textOnly: true, executionDisabled: true, sessionId: null })
        void handlers.onDone('<svg width="64" height="64"><circle cx="32" cy="32" r="28" fill="red"/></svg>')
      }
      return { cancel() {} }
    } }
  })
  await turns.start({ userId, conversationId, segments: [{ speakerId: 1, text: 'Draw' }] })
  const context = broker.get(grant)!
  const live = () => broker.get(grant) === context
  await writeChatFile(ports, context, context.output!, {
    name: 'notes.txt', base64: Buffer.from('one\ntwo\nthree').toString('base64'), mimeType: 'text/plain'
  }, live)
  await writeChatFile(ports, context, context.output!, { prompt: 'red circle', size: '64x64' }, live)
  done()
  await turns.idle()
  expect(live()).toBe(false)
  const files = (await db.chat.listMessages(userId, conversationId)).at(-1)?.attachments!
  expect(files.map(file => file.name)).toEqual(['notes.txt', 'image.png'])
  expect(files[1]).toMatchObject({ origin: 'generated', storage: { spaceId: 'conversation:' + conversationId, path: 'artifacts/image.png' }, thumbnailAvailable: true })
  expect(await text(files[0].storage!.spaceId, files[0].storage!.path)).toBe('one\ntwo\nthree')
  const data = (await layout.service.readFile(userId, files[1].storage!.spaceId, files[1].storage!.path)).bytes
  expect(await sharp(data).metadata()).toMatchObject({ width: 64, height: 64, format: 'png' })
  expect((await listChatFiles(ports, context)).map(file => file.path)).toContain(files[1].path)
  // Chat reads resolve the conversation folder and then use the underlying storage.
  vi.spyOn(raw, 'readThumbnail').mockResolvedValue({ bytes: data, mimeType: 'image/png' } as never)
  expect((await readChatFile(ports, context, files[1].path)).content[1].type).toBe('image')
})

it('allocates one tool space and distinct named folders across independent Core coordinators', async () => {
  const other = new ChatLayout(raw, db.settings, lookup)
  const [a, b] = await Promise.all([layout.open('owner', 'a', 'План'), other.open('owner', 'b', 'План')])
  expect(a.id).toBe(b.id)
  expect(new Set([a.folder, b.folder])).toEqual(new Set(['chats/a', 'chats/b']))
  expect(await raw.listSpaces('owner')).toMatchObject([{ title: 'Чаты', ref: 'tool:chat' }])
  const file = await write('a')
  expect(file.path).toBe(a.folder + '/attachments/note.txt')
  expect(await text(file.spaceId, file.path)).toBe('a')
})

it('groups same-title chat folders under one physical space after the first upload', async () => {
  await layout.open('owner', 'a', 'План')
  const spaces = () => raw.listSpaces('owner').then(items => layout.conversationSpaces('owner', items))
  expect(await spaces()).toEqual([])
  await write('a')
  await write('b')
  await write('a', 'second.txt')
  const views = await spaces()
  expect(views).toHaveLength(2)
  const roots = await layout.spacesWithFolders('owner', await raw.listSpaces('owner'))
  expect(roots).toHaveLength(1)
  expect(roots[0]).toMatchObject({ ref: 'tool:chat', folders: views })
  expect(views.find(s => s.ref === 'a')).toMatchObject({ parentSpaceId: roots[0].id, folder: 'chats/a' })
  expect(views.find(s => s.ref === 'a')).toMatchObject({ title: 'План', fileCount: 2, usedBytes: 2 })
  const other = views.find(s => s.ref === 'b')!
  expect(other).toMatchObject({ title: 'План (2)', fileCount: 1, usedBytes: 1 })
  expect((await layout.service.listEntries('owner', other.id)).entries.map(e => e.path)).toEqual(['attachments/note.txt'])
  expect(await text(other.id, 'attachments/note.txt')).toBe('b')
  expect(await layout.conversationSpaces('stranger', await raw.listSpaces('owner'))).toEqual([])
})

it('reserves duplicate streamed attachment names across coordinators before writing', async () => {
  const other = new ChatLayout(raw, db.settings, lookup)
  const files = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    (i % 2 ? layout : other).write('owner', 'a', 'note.txt', Buffer.from('content'))))
  expect(new Set(files.map(f => f.path)).size).toBe(8)
  expect(files.map(f => f.path)).toContain('chats/a/artifacts/note (8).txt')
})

it('changes labels without moving files, preserves historical URLs, scopes the panel and deletes only one conversation', async () => {
  const a = await write('a'), b = await write('b')
  conversations.set('a', { title: 'Новый/план' })
  await layout.rename('owner', 'a', 'Новый/план')
  expect((await layout.list('owner', 'a')).entries.map(e => e.path)).toEqual(['chats/a/attachments/note.txt'])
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
  // Simulate a rename journal written by an older Core.
  const before = await db.settings.readStorageLayout('owner')
  const state = JSON.parse(before!)
  state.folders.a.previous = state.folders.a.folder
  state.folders.a.folder = 'Renamed'
  await db.settings.compareStorageLayout('owner', before, JSON.stringify(state))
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
  expect((await layout.list('owner', 'a')).entries.map(e => e.path).sort()).toEqual(['Renamed/attachments/note.txt', 'Renamed/attachments/second.txt'])
  const other = await write('b')
  expect(other.path).toBe('chats/b/attachments/note.txt')
  expect(await text(first.spaceId, first.path)).toBe('a')
})

it('uses the same folder functions for Make and dynamically identified applications', async () => {
  conversations.set('make', { title: '', assistantKind: 'make' })
  conversations.set('app', { title: 'Output', assistantKind: 'custom-tool' })
  const make = await layout.service.createSpace('owner', { kind: 'chat', ref: 'make', title: 'ignored' })
  const generated = await layout.service.writeFile('owner', make.id, 'generated.txt', Buffer.from('generated'))
  expect(Buffer.from((await layout.service.readFile('owner', make.id, generated.path)).bytes).toString()).toBe('generated')
  expect((await layout.service.listEntries('owner', make.id)).entries.map(e => e.path)).toEqual(['artifacts/generated.txt'])
  const roots = await layout.spacesWithFolders('owner', await raw.listSpaces('owner'))
  expect(roots.find(s => s.ref === 'tool:make')).toMatchObject({ folders: [{ ref: 'make', folder: 'chats/make' }] })
  const view = await layout.list('owner', 'make')
  expect(view).toMatchObject({ prefix: 'chats/make/', space: { title: 'Make', ref: 'tool:make' } })
  expect((await write('app')).path).toBe('chats/app/attachments/note.txt')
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
  expect((await layout.list('owner', 'a')).entries.map(e => e.path).sort()).toEqual(['chats/a/attachments/photo (2).png', 'chats/a/attachments/photo.png'])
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

it('keeps private legacy files out of a shared destination on report and apply', async () => {
  const { spaceId } = await write('b')
  const share = await raw.createShare('owner', spaceId, { userId: 'reader', permission: 'read' })
  const old = await raw.createSpace('owner', { kind: 'chat', ref: 'a', title: 'Private' })
  await raw.writeFile('owner', old.id, 'private.txt', Buffer.from('secret'))
  for (const dryRun of [true, false]) {
    expect((await layout.migrate('owner', dryRun)).spaces).toMatchObject([{ status: 'shared-space-retained', shares: [share.id] }])
    expect(await text(old.id, 'private.txt')).toBe('secret')
    expect((await raw.listEntries('reader', spaceId)).entries).toHaveLength(1)
  }
})

it('reports unsupported folder grants and preserves the old ACL and data', async () => {
  const old = await raw.createSpace('owner', { kind: 'chat', ref: 'a', title: 'Shared' })
  await raw.writeFile('owner', old.id, '2026-12-12/a.txt', Buffer.from('shared'))
  const share = await raw.createShare('owner', old.id, { userId: 'reader', permission: 'read' })
  const result = await layout.migrate('owner')
  expect(await layout.panel('owner', 'b')).toBeNull()
  await write('a')
  expect(await layout.panel('owner', 'a')).toMatchObject({
    entries: [{ path: 'chats/a/attachments/note.txt' }],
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

it('recreates a missing tool space and separates conversations with equal titles', async () => {
  const first = await write('a')
  await write('b')
  await raw.deleteSpace('owner', first.spaceId)
  const next = await write('a', 'new.txt')
  const other = await write('b', 'other.txt')
  expect(next.spaceId).not.toBe(first.spaceId)
  expect(next.path).toBe('chats/a/attachments/new.txt')
  expect(other.spaceId).toBe(next.spaceId)
  expect(other.path).toBe('chats/b/attachments/other.txt')
  expect(await raw.listSpaces('owner')).toMatchObject([{ ref: 'tool:chat' }])
})

it('does not replace a chat space on permission errors', async () => {
  const first = await write('a')
  vi.spyOn(raw, 'getSpace').mockRejectedValueOnce(new StorageServiceError('forbidden'))
  await expect(write('a')).rejects.toMatchObject({ code: 'forbidden' })
  expect((await layout.existingFolder('owner', 'a'))?.spaceId).toBe(first.spaceId)
})

it('keeps an image in Files, previews and model scope after automatic and repeated manual titles', async () => {
  const png = await sharp({ create: { width: 3, height: 3, channels: 3, background: 'red' } }).png().toBuffer()
  vi.spyOn(raw, 'readThumbnail').mockResolvedValue({ bytes: png, mimeType: 'image/png' } as never)
  const file = await layout.write('owner', 'a', 'photo.png', png, { mimeType: 'image/png' }, 'attached')
  const same = await layout.write('owner', 'b', 'photo.png', Buffer.from('other'))
  const move = vi.spyOn(raw, 'move')
  const { spaceId, path } = file.ref
  expect(file.ref).toEqual({ spaceId: 'conversation:a', path: 'attachments/photo.png' })
  for (const title of ['План', 'Автоматическое название', 'Вручную', 'План']) {
    conversations.set('a', { title })
    await layout.rename('owner', 'a', title)
    layout = new ChatLayout(raw, db.settings, lookup)
    const spaces = await layout.conversationSpaces('owner', await raw.listSpaces('owner'))
    expect(spaces.find(s => s.ref === 'a')).toMatchObject({ id: spaceId, fileCount: 1, title })
    expect((await layout.service.listEntries('owner', spaceId)).entries.map(e => e.path)).toEqual([path])
    expect(Buffer.from((await layout.service.readFile('owner', spaceId, path)).bytes)).toEqual(png)
    expect((await layout.service.readThumbnail('owner', spaceId, path, 128)).mimeType).toBe('image/png')
    const context = { userId: 'owner', conversationId: 'a' }
    expect(await chatFileTarget(layout.service, context, spaceId, path)).toMatchObject({ path: file.path })
    expect(await chatFileTarget(layout.service, context, same.ref.spaceId, path)).toBeNull()
    const ports = { storage: layout.service, db: { chat: { getConversation: lookup } } } as unknown as Parameters<typeof readChatImageBytes>[0]
    const address = 'storage:' + spaceId + '/' + path
    expect(await readChatImageBytes(ports, context, address, png.length)).toBe(png.toString('base64'))
    expect((await readChatFile(ports, context, address)).content[1].type).toBe('image')
    await expect(readChatImageBytes(ports, { ...context, conversationId: 'b' }, address, png.length)).rejects.toThrow('forbidden')
  }
  expect(move).not.toHaveBeenCalled()
  expect((await raw.usage('owner')).usedBytes).toBe(png.length + 5)
})

it.each([undefined, 'p1'])('matches machine paths before and after a rename (project %s)', async projectId => {
  const conversationId = 'a'
  conversations.set(conversationId, { title: 'Before', projectId })
  const root = recommendedChatStoragePath(projectId ? { kind: 'project', projectId, conversationId } : { kind: 'chat', conversationId })
  const input = await write('a')
  const output = await layout.write('owner', 'a', 'note.txt', Buffer.from('result'))
  const temp = await layout.write('owner', 'a', 'preview', Buffer.from('tmp'), {}, 'temporary')
  expect(input.path).toBe(managedChatAttachmentsPath(root) + '/note.txt')
  expect(output.path).toBe(managedChatArtifactsPath(root) + '/note.txt')
  expect(temp.path).toBe(managedChatTemporaryPath(root) + '/preview')
  conversations.set(conversationId, { title: 'After', projectId })
  await layout.rename('owner', 'a', 'After')
  expect((await layout.list('owner', 'a')).entries.map(e => e.path).sort()).toEqual([input.path, output.path, temp.path].sort())
  expect(await layout.conversationSpaces('owner', await raw.listSpaces('owner'))).toMatchObject([{ title: 'After', fileCount: 3 }])
})

it.each(['chat-a', 'Old title'])('journals a shared folder migration from %s and resumes after interruption', async folder => {
  conversations.set('a', { title: 'A', projectId: 'p' })
  const { id } = await raw.createSpace('owner', { kind: 'chat', ref: 'tool:chat', title: 'Chats' })
  const grant = await raw.createShare('owner', id, { userId: 'reader', permission: 'read' })
  await raw.writeFile('owner', id, folder + '/one', Buffer.from('a'), { labels: ['attached'] })
  await raw.writeFile('owner', id, folder + '/two', Buffer.from('b'), { labels: ['generated'] })
  const journal = JSON.stringify({ version: 1, nonce: '', transfers: {},
    folders: { a: { spaceId: id, title: 'A', tool: 'chat', folder } },
    aliases: { [JSON.stringify([id, 'older/two'])]: { conversationId: 'a', name: 'two' } } })
  await db.settings.compareStorageLayout('owner', null, journal)
  expect((await layout.migrate('owner', true)).spaces).toMatchObject([{ from: folder, to: 'projects/p/chats/a', files: 2, shares: [grant.id], status: 'planned' }])
  expect(await db.settings.readStorageLayout('owner')).toBe(journal)
  const move = raw.move
  vi.spyOn(raw, 'move').mockImplementationOnce(async (...args) => { await move(...args); throw Error('crash') })
  await expect(layout.migrate('owner')).rejects.toThrow('crash')
  layout = new ChatLayout(raw, db.settings, lookup)
  expect(await text('conversation:a', 'one')).toBe('a')
  expect(await text(id, 'older/two')).toBe('b')
  expect((await layout.migrate('owner')).spaces).toMatchObject([{ status: 'migrated' }])
  expect((await layout.migrate('owner')).spaces).toEqual([])
  expect(await text(id, folder + '/one')).toBe('a')
  expect(await text(id, 'older/two')).toBe('b')
  expect(await raw.listShares('owner', id)).toMatchObject([{ id: grant.id, permission: 'read' }])
  expect((await raw.listEntries('reader', id)).entries.map(e => e.path).sort()).toEqual([
    'projects/p/chats/a/artifacts/two', 'projects/p/chats/a/attachments/one'
  ])
  await expect(raw.listEntries('stranger', id)).rejects.toThrow()
})

it('repairs message and upload references from old aliases once without copying bytes', async () => {
  await db.identity.createUser('owner', '', 'admin')
  const { id } = await db.chat.createConversation('owner', 'План')
  conversations.set(id, { title: 'План' })
  const file = await write(id)
  const before = await db.settings.readStorageLayout('owner')
  const state = JSON.parse(before!)
  const storage = { spaceId: file.spaceId, path: 'Старое название/note.txt' }
  state.aliases[JSON.stringify([storage.spaceId, storage.path])] = { conversationId: id, name: file.ref.path }
  await db.settings.compareStorageLayout('owner', before, JSON.stringify(state))
  const attachment = { uploadId: 'u', name: 'note.txt', size: id.length, mimeType: 'text/plain', storage,
    path: 'storage:' + storage.spaceId + '/' + storage.path }
  await db.chat.addMessage('owner', id, 'u1', 'file', '10:00', undefined, undefined, undefined, [attachment])
  await db.chat.saveUploadRecord({ userId: 'owner', conversationId: id, id: 'u', createdAt: 1, record: JSON.stringify(attachment) })
  const mapper = await layout.referenceMapper('owner')
  expect(mapper('b', storage.spaceId, storage.path)).toBeNull()
  expect(mapper(id, storage.spaceId, 'unknown/note.txt')).toBeNull()
  const repair = (dry = false) => db.chat.repairStorageReferences('owner', mapper, dry)
  expect(await repair(true)).toMatchObject({ messages: 1, uploads: 1 })
  expect((await db.chat.conversationAttachments('owner', id))[0].storage).toEqual(storage)
  expect(await repair()).toMatchObject({ messages: 1, uploads: 1 })
  expect(await repair()).toMatchObject({ messages: 0, uploads: 0 })
  expect((await db.chat.conversationAttachments('owner', id))[0].storage).toEqual(file.ref)
  expect(JSON.parse((await db.chat.listUploadRecords())[0].record).storage).toEqual(file.ref)
  expect(await text(file.ref.spaceId, file.ref.path)).toBe(id)
  expect((await raw.usage('owner')).usedBytes).toBe(id.length)
})

it('releases the reserved name when the write failed without creating an entry', async () => {
  vi.spyOn(raw, 'writeFile').mockRejectedValueOnce(new Error('failed upload'))
  await expect(write('a')).rejects.toThrow('failed upload')
  expect((await write('a')).ref.path).toBe('attachments/note.txt')
  expect((await layout.list('owner', 'a')).entries).toHaveLength(1)
})

it('renames and moves a linked folder, preserving references and subsequent uploads', async () => {
  const first = await write('a')
  const target = await raw.createSpace('owner', { kind: 'personal', title: 'Документы' })
  await layout.manageFolder('owner', 'conversation:a', 'rename', '', 'Архив', 1)
  await layout.manageFolder('owner', 'conversation:a', 'move', '', target.id, 1)
  expect(await text(first.spaceId, first.path)).toBe('a')
  expect(await text('conversation:a', first.ref.path)).toBe('a')
  expect((await raw.listEntries('owner', first.spaceId)).entries).toHaveLength(0)
  expect((await write('a', 'other.txt')).spaceId).toBe(target.id)
  expect(await layout.conversationSpaces('owner', await raw.listSpaces('owner'))).toMatchObject([
    { title: 'Архив', fileCount: 2, parentSpaceId: target.id }
  ])
  await layout.manageFolder('owner', 'conversation:a', 'delete', '', '', 2)
  expect((await raw.listEntries('owner', target.id)).entries.every(e => e.path.startsWith('.sislexa-trash-v1/'))).toBe(true)
  expect((await write('a', 'new.txt')).entry.size).toBe(1)
})

it('rejects stale counts and collisions, and moves nested paths together', async () => {
  const a = await raw.createSpace('owner', { kind: 'personal', title: 'A' })
  const b = await raw.createSpace('owner', { kind: 'personal', title: 'B' })
  for (const path of ['one/a', 'one/sub/b', 'two/c']) await raw.writeFile('owner', a.id, path, Buffer.from(path))
  await expect(layout.manageFolder('owner', a.id, 'delete', 'one', '', 1)).rejects.toMatchObject({ code: 'revision_conflict' })
  await expect(layout.manageFolder('owner', a.id, 'rename', 'one', 'two', 2)).rejects.toMatchObject({ code: 'revision_conflict' })
  await layout.manageFolder('owner', a.id, 'rename', 'one', 'three', 2)
  await layout.manageFolder('owner', a.id, 'move', 'three', b.id, 2)
  expect(await text(b.id, 'three/sub/b')).toBe('one/sub/b')
  expect(await text(a.id, 'two/c')).toBe('two/c')
})

it('accepts folder actions via the authenticated route and protects another owner', async () => {
  const app = Fastify()
  app.addHook('onRequest', async req => { req.user = { name: req.headers.authorization!, role: 'developer' } })
  registerFileStorageRoutes(app, layout.service)
  await write('a')
  try {
    const rename = (user: string) => app.inject({ method: 'POST', url: '/api/storage/spaces/conversation%3Aa/folder',
      headers: { authorization: user }, payload: { path: '', action: 'rename', count: 1, value: 'Смета' } })
    expect((await rename('other')).statusCode).toBe(404)
    expect((await rename('owner')).statusCode).toBe(204)
    expect((await layout.service.getSpace('owner', 'conversation:a')).title).toBe('Смета')
  } finally { await app.close() }
})

it('removes partial copies without deleting originals after an interrupted transfer', async () => {
  const source = await write('a')
  await write('a', 'other.txt')
  const target = await raw.createSpace('owner', { kind: 'personal', title: 'Документы' })
  const save = raw.writeFile.bind(raw)
  let calls = 0
  vi.spyOn(raw, 'writeFile').mockImplementation(async (...args) => {
    if (++calls === 2) throw new StorageServiceError('quota_exceeded')
    return save(...args)
  })
  await expect(layout.manageFolder('owner', 'conversation:a', 'move', '', target.id, 2)).rejects.toMatchObject({ code: 'quota_exceeded' })
  expect((await raw.listEntries('owner', source.spaceId)).entries).toHaveLength(2)
  expect((await raw.listEntries('owner', target.id)).entries).toHaveLength(0)
})
