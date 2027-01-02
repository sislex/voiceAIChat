import Fastify from 'fastify'
import sharp from 'sharp'
import type { MachinesService } from '../machines/service.js'
import { registerHistoryMcp, historyTurnBroker } from './historyMcp.js'
import type { FileStorageService } from '../../../../packages/file-storage/src/service.js'
import { afterEach, describe, expect, it } from 'vitest'
import { VoiceChatDb } from '../db/database.js'
import { createHistoryTurnBroker, historyGet, historySearch, HISTORY_GET_MESSAGE_CHARS, HISTORY_SEARCH_SNIPPET_CHARS } from './historyMcp.js'

const databases: VoiceChatDb[] = []
async function database() {
  const db = new VoiceChatDb(':memory:')
  databases.push(db)
  await db.ready
  await db.identity.createUser('alice', '', 'admin')
  return db
}
afterEach(async () => { await Promise.all(databases.splice(0).map((db) => db.close())) })

describe('history MCP data adapter', () => {
  it('advertises only conversation file tools and revokes their authority at turn end', async () => {
    const db = await database()
    const conv = await db.chat.createConversation('alice', 'files')
    const app = Fastify()
    registerHistoryMcp(app, { db, secret: 'secret', storage: {
      listSpaces: async () => [{ id: 's', kind: 'chat', ownerId: 'alice', ref: conv.id }],
      getSpace: async () => ({ id: 's', kind: 'chat', ownerId: 'alice', ref: conv.id }),
      statFile: async () => ({ mimeType: 'image/png', size: 100 }),
      readFile: async () => ({ bytes: await sharp({ create: { width: 10, height: 8, channels: 3, background: 'red' } }).png().toBuffer() }),
      listEntries: async () => ({ entries: [{ path: 'image.png', mimeType: 'image/png', size: 12 }] })
    } as unknown as FileStorageService })
    const url = await app.listen({ port: 0, host: '127.0.0.1' })
    historyTurnBroker.register('files-test', { userId: 'alice', conversationId: conv.id, filesOnly: true, output: { files: [], generate: async () => Buffer.alloc(0) } })
    const call = async (method: string, params = {}) => {
      const response = await fetch(url + '/mcp/history?k=secret&turn=files-test', { method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
      return response.json() as Promise<{ result?: { tools?: Array<{ name: string }>; isError?: boolean; content?: unknown[] }; error?: unknown }>
    }
    try {
      expect((await call('tools/list')).result?.tools?.map(tool => tool.name).sort()).toEqual(['chat_files_list', 'chat_files_read', 'chat_files_write', 'chat_image_generate'])
      const listed = await call('tools/call', { name: 'chat_files_list', arguments: {} })
      expect(JSON.stringify(listed)).toContain('storage:s/image.png')
      const detail = (zoom: number) => call('tools/call', { name: 'chat_files_read', arguments: {
        path: 'storage:s/image.png', region: { left: 1, top: 2, width: 3, height: 4 }, zoom
      } })
      expect((await detail(3)).result?.content).toMatchObject([{ text: 'Оригинал 10×8, показано 9×12.' }, { type: 'image' }])
      expect((await detail(9)).result?.isError).toBe(true)
      expect((await call('tools/call', { name: 'history_search', arguments: { query: 'secret' } })).result?.isError).toBe(true)
      const grant = historyTurnBroker.get('files-test')!
      grant.mediaPaths = []
      const inventory = async () => (await call('tools/list')).result?.tools?.map(t => t.name).sort()
      const media = ['chat_media_convert', 'chat_media_look', 'chat_media_transcribe']
      expect(await inventory()).toEqual(expect.arrayContaining(media))
      grant.mediaOnly = true
      expect(await inventory()).toEqual(media)
      expect((await call('tools/call', { name: 'chat_media_look', arguments: { path: 'storage:s/other.mp4' } })).result?.isError).toBe(true)
      historyTurnBroker.unregister('files-test')
      const revoked = await call('tools/call', { name: 'chat_files_list', arguments: {} })
      expect(revoked.result?.isError).toBe(true)
    } finally { historyTurnBroker.unregister('files-test'); await app.close() }
  })

  it('returns the camera warning alongside the machine_look image only when present', async () => {
    const db = await database()
    const conv = await db.chat.createConversation('alice', 'camera')
    const { id } = await db.machines.createAgent('alice', 'Laptop')
    await db.machines.setAgentPolicy('alice', id, { remoteMedia: { camera: true, microphone: false, speaker: false } })
    const data = (await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).jpeg().toBuffer()).toString('base64')
    let warning: string | undefined
    const machines = {
      isOnline: () => true,
      remoteMedia: async () => ({ mimeType: 'image/jpeg', data, width: 2, height: 2, warning })
    } as unknown as MachinesService
    const app = Fastify()
    registerHistoryMcp(app, { db, secret: 'secret', storage: {} as FileStorageService, machines })
    historyTurnBroker.register('camera-test', { userId: 'alice', conversationId: conv.id, filesOnly: true })
    try {
      for (warning of [undefined, 'camera_unchanged_frames']) {
        const response = await app.inject({
          method: 'POST', url: '/mcp/history?k=secret&turn=camera-test',
          headers: { accept: 'application/json, text/event-stream' },
          payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'machine_look', arguments: { source: 'camera' } } }
        })
        const { content } = response.json().result
        expect(content[1]).toMatchObject({ type: 'image', mimeType: 'image/jpeg' })
        expect(/один и тот же кадр.*шторка.*клавишей/.test(content[0].text)).toBe(Boolean(warning))
      }
    } finally { historyTurnBroker.unregister('camera-test'); await app.close() }
  })

  it('offers machine_look only with a machines service and reports a missing computer', async () => {
    const db = await database()
    const conv = await db.chat.createConversation('alice', 'look')
    const app = Fastify()
    registerHistoryMcp(app, { db, secret: 'secret', storage: {} as FileStorageService, machines: { isOnline: () => false } as unknown as MachinesService })
    const url = await app.listen({ port: 0, host: '127.0.0.1' })
    historyTurnBroker.register('look-test', { userId: 'alice', conversationId: conv.id, filesOnly: true })
    const call = async (method: string, params = {}) => (await fetch(url + '/mcp/history?k=secret&turn=look-test', { method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).text()
    try {
      expect(await call('tools/list')).toContain('machine_look')
      const answer = await call('tools/call', { name: 'machine_look', arguments: { source: 'camera' } })
      expect(answer).toMatch(/isError":true/)
      expect(answer).toMatch(/не подключён|forbidden/)
      historyTurnBroker.unregister('look-test')
      expect(await call('tools/call', { name: 'machine_look', arguments: { source: 'camera' } })).toMatch(/isError":true|not found/)
    } finally { historyTurnBroker.unregister('look-test'); await app.close() }
  })

  it('adds the look to an operator turn beside the history tools and to no other workspace turn', async () => {
    const db = await database()
    const conv = await db.chat.createConversation('alice', 'operator')
    const app = Fastify()
    registerHistoryMcp(app, { db, secret: 'secret', storage: {} as FileStorageService, machines: { isOnline: () => false } as unknown as MachinesService })
    const url = await app.listen({ port: 0, host: '127.0.0.1' })
    const names = async (turn: string) => {
      const response = await fetch(url + '/mcp/history?k=secret&turn=' + turn, { method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) })
      return ((await response.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map(tool => tool.name).sort()
    }
    historyTurnBroker.register('operator-look', { userId: 'alice', conversationId: conv.id, look: true })
    historyTurnBroker.register('plain-turn', { userId: 'alice', conversationId: conv.id })
    try {
      expect(await names('operator-look')).toEqual(['history_get', 'history_search', 'machine_look'])
      expect(await names('plain-turn')).toEqual(['history_get', 'history_search'])
    } finally { historyTurnBroker.unregister('operator-look'); historyTurnBroker.unregister('plain-turn'); await app.close() }
  })

  it('searches only the scoped conversation and returns newest published matches first', async () => {
    const db = await database()
    const first = await db.chat.createConversation('alice', 'first')
    const second = await db.chat.createConversation('alice', 'second')
    await db.chat.addMessage('alice', first.id, 'u1', 'needle oldest', '10:00')
    await db.chat.addMessage('alice', second.id, 'u1', 'needle foreign', '10:01')
    const newest = await db.chat.addMessage('alice', first.id, 'ai', 'needle newest', '10:02')

    const hits = await historySearch(db, { userId: 'alice', conversationId: first.id }, 'needle', 20)
    expect(hits.map((hit) => hit.messageId)).toEqual([newest.id, expect.any(String)])
    expect(hits.every((hit) => !hit.snippet.includes('foreign'))).toBe(true)
  })

  it('returns short snippets around distant matches through history_search', async () => {
    const db = await database()
    const conv = await db.chat.createConversation('alice', 'snippets')
    const middle = await db.chat.addMessage('alice', conv.id, 'u1', `маркерный ${'а'.repeat(2_000)} слева МАРКЕР справа ${'б'.repeat(2_000)}`, '10:00')
    const end = await db.chat.addMessage('alice', conv.id, 'ai', `${'в'.repeat(2_000)} маркер`, '10:01')
    const short = await db.chat.addMessage('alice', conv.id, 'u1', 'короткий маркер', '10:02')
    const app = Fastify()
    registerHistoryMcp(app, { db, secret: 'secret' })
    const url = await app.listen({ port: 0, host: '127.0.0.1' })
    historyTurnBroker.register('snippets-test', { userId: 'alice', conversationId: conv.id })
    try {
      const response = await fetch(url + '/mcp/history?k=secret&turn=snippets-test', { method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
          params: { name: 'history_search', arguments: { query: 'маркер.' } } }) })
      const { result } = await response.json() as { result: { content: Array<{ text: string }> } }
      const hits = JSON.parse(result.content[0].text)
      expect(hits).toEqual([
        { messageId: short.id, role: short.role, time: short.time, snippet: short.text },
        { messageId: end.id, role: end.role, time: end.time, snippet: expect.stringMatching(/^…в+ маркер$/) },
        { messageId: middle.id, role: middle.role, time: middle.time, snippet: expect.stringMatching(/^…а{130,150} слева МАРКЕР справа б{130,150}…$/) }
      ])
      expect(hits[1].snippet).toHaveLength(300)
      expect(hits[2].snippet).toHaveLength(300)
    } finally { historyTurnBroker.unregister('snippets-test'); await app.close() }
  })

  it('caps search snippets and full messages and returns at most requested neighbours', async () => {
    const db = await database()
    const conversation = await db.chat.createConversation('alice', 'long')
    await db.chat.addMessage('alice', conversation.id, 'u1', 'before', '10:00')
    const center = await db.chat.addMessage('alice', conversation.id, 'ai', `needle ${'x'.repeat(5_000)}`, '10:01')
    await db.chat.addMessage('alice', conversation.id, 'u1', 'after', '10:02')
    await db.chat.addMessage('alice', conversation.id, 'u1', 'outside', '10:03')

    const [hit] = await historySearch(db, { userId: 'alice', conversationId: conversation.id }, 'needle', 1)
    expect(hit.snippet).toHaveLength(HISTORY_SEARCH_SNIPPET_CHARS)
    expect(hit.snippet).toMatch(/^needle x+…$/)
    const around = await historyGet(db, { userId: 'alice', conversationId: conversation.id }, center.id, 1)
    expect(around.map((message) => message.text)).toEqual(['before', expect.stringMatching(/^needle /), 'after'])
    expect(around[1].text).toHaveLength(HISTORY_GET_MESSAGE_CHARS)
  })

  it('revokes a turn token synchronously', () => {
    const broker = createHistoryTurnBroker()
    broker.register('turn', { userId: 'alice', conversationId: 'conversation' })
    expect(broker.get('turn')).toBeDefined()
    broker.unregister('turn')
    expect(broker.get('turn')).toBeUndefined()
  })
})
