import Fastify from 'fastify'
import sharp from 'sharp'
import { afterEach, describe, expect, it } from 'vitest'
import { VoiceChatDb } from '../db/database.js'
import type { FileStorageService } from '../../../../packages/file-storage/src/service.js'
import { addMember } from '../test/seed.js'
import type { MachinesService } from '../machines/service.js'
import { historyTurnBroker, registerHistoryMcp } from './historyMcp.js'
import { listComputers, machineWith } from './chatComputers.js'
import { asksForCameraRecording, needsComputerTools } from '../prompt/computerMode.js'

describe('Chat computers', () => {
  const close: Array<() => Promise<unknown>> = []
  afterEach(async () => { for (const dispose of close.splice(0)) await dispose() })

  async function setup() {
    const db = new VoiceChatDb(':memory:')
    await db.ready
    close.push(() => db.close())
    await db.identity.createUser('alice', '', 'admin')
    const project = await db.projects.createProject('alice', { name: 'Chat' })
    const conv = await db.chat.createConversation('alice', 'Chat', null, project.id)
    const scope = { userId: 'alice', conversationId: conv.id }
    const offline = new Set<string>()
    const registry = { isOnline: (id: string) => !offline.has(id), platformOf: () => 'darwin' } as unknown as MachinesService
    const add = async (name: string, owner = 'alice') => {
      const { id } = await db.machines.createAgent(owner, name)
      await db.machines.setAgentPolicy(owner, id, { remoteMedia: { camera: true, microphone: true, speaker: true }, remoteScreen: 'control' })
      return id
    }
    return { ports: { db, registry }, scope, add, offline, project }
  }

  it('uses the conversation project and never inherits device grants, even for an admin', async () => {
    const { ports, scope, add, project } = await setup()
    const { db } = ports
    await db.identity.createUser('bob', '', 'developer')
    await addMember(db, 'alice', project.id, 'bob')
    const shared = await add('Shared', 'bob')
    await add('Hidden', 'bob')
    await db.machines.linkMachine('bob', project.id, shared)
    await db.machines.setMachineSharedWithProject('bob', project.id, shared, true)
    expect(await listComputers(ports, scope)).toEqual([{ name: 'Shared', os: 'darwin', online: true, selected: true,
      lastSeen: null, permissions: { camera: false, microphone: false, speaker: false, screen: false, control: false } }])
    await expect(machineWith(ports, scope, 'camera')).rejects.toThrow('Доступ проекта')
    await db.machines.setMachineSharedWithProject('bob', project.id, shared, false)
    await add('Own')
    await expect(machineWith(ports, scope, 'speaker')).rejects.toThrow('больше недоступен')
    expect((await listComputers(ports, scope, 'Own')).map(a => a.name)).toEqual(['Own'])
  })

  it('takes the only suitable computer, asks when several fit, remembers by ID across tools and isolates chats', async () => {
    const { ports, scope, add, offline } = await setup()
    const a = await add('Mac')
    expect((await machineWith(ports, scope, 'screen')).id).toBe(a)
    const b = await add('PC')
    offline.add(b)
    expect((await machineWith(ports, { ...scope }, 'speaker')).id).toBe(a)
    const other = await ports.db.chat.createConversation('alice')
    // The only computer that can do it is taken without a question; two suitable ones need a choice.
    expect((await machineWith(ports, { ...scope, conversationId: other.id }, 'screen')).id).toBe(a)
    offline.clear()
    const third = await ports.db.chat.createConversation('alice')
    await expect(machineWith(ports, { ...scope, conversationId: third.id }, 'screen')).rejects.toThrow('Спроси')
    offline.add(b)
    await expect(machineWith(ports, scope, 'camera', 'pc')).rejects.toThrow('не на связи')
    offline.clear()
    expect((await machineWith(ports, scope, 'microphone')).id).toBe(b)
    expect((await machineWith(ports, scope, 'control', 'mac')).id).toBe(a)
    expect((await ports.db.chat.getConversation('alice', scope.conversationId))?.execTarget).toBeFalsy()
  })

  it('distinguishes exact names and refuses an ambiguous case-insensitive match', async () => {
    const { ports, scope, add } = await setup()
    const first = await add('ПК')
    const second = await add('Пк')
    await expect(machineWith(ports, scope, 'camera', 'пк')).rejects.toThrow('с таким именем')
    expect((await machineWith(ports, scope, 'camera', 'ПК')).id).toBe(first)
    expect((await machineWith(ports, scope, 'camera', 'Пк')).id).toBe(second)
    const request = { text: 'Запиши видео на ПК', selected: null }
    await expect(machineWith(ports, scope, 'camera', 'Пк', request)).rejects.toThrow('Спроси')
    expect((await machineWith(ports, scope, 'camera', 'ПК', request)).id).toBe(first)
  })

  it('requires an explicit request to record, independent of the Computer mode and history', () => {
    for (const text of ['Сними видео на камеру компьютера', 'Запиши 10 секунд видео', 'Сними меня на камеру', 'Please record a video']) {
      expect(asksForCameraRecording(text)).toBe(true)
    }
    for (const text of ['Посмотри в камеру', 'Что видит камера?', 'Не снимай видео', 'Как записать видео?', 'Сделай видео из фото',
      'Сними видео с экрана', 'Сними фото на камеру', 'Запиши видеозвонок', 'Повтори «Запиши видео»', 'да',
      'Запиши звук с камеры', 'Сними камеру', 'Запиши название видео', 'Record audio from the webcam', 'Сними видео,не надо']) {
      expect(asksForCameraRecording(text)).toBe(false)
    }
  })

  it('only advertises device schemas on demand and processes all sequentially without losing selection', async () => {
    const { ports, scope, add, offline } = await setup()
    const a = await add('First'), b = await add('Offline'), c = await add('Last')
    offline.add(b)
    const events: string[] = []
    const data = (await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).jpeg().toBuffer()).toString('base64')
    const machines = { ...ports.registry, remoteMedia: async (id: string) => {
      events.push('start ' + id)
      await new Promise(resolve => setTimeout(resolve, 10))
      events.push('end ' + id)
      return { mimeType: 'image/jpeg', data, width: 2, height: 2 }
    } } as unknown as MachinesService
    const app = Fastify()
    registerHistoryMcp(app, { db: ports.db, machines, secret: 'test', speech: {}, storage: {} as FileStorageService })
    close.unshift(async () => { historyTurnBroker.unregister('batch'); await app.close() })
    const call = async (name?: string, args = {}) => (await app.inject({
      method: 'POST', url: '/mcp/history?k=test&turn=batch', headers: { accept: 'application/json, text/event-stream' },
      payload: { jsonrpc: '2.0', id: 1, method: name ? 'tools/call' : 'tools/list', params: name ? { name, arguments: args } : {} }
    })).json().result
    const start = (prompt: string) => historyTurnBroker.register('batch', {
      ...scope, filesOnly: true, computer: needsComputerTools(new Set(), prompt), cameraRecord: asksForCameraRecording(prompt) ? { text: prompt, selected: null } : undefined,
      output: { files: [], generate: async () => Buffer.alloc(0) }
    })
    start('Сколько будет два плюс два?')
    expect(JSON.stringify(await call())).not.toContain('machine_')
    for (const text of ['Открой TextEdit и напечатай привет', 'Сделай снимок рабочего стола']) expect(needsComputerTools(new Set(), '', text)).toBe(true)
    expect(needsComputerTools(new Set(), 'да, продолжай', '', true)).toBe(true)
    for (const prompt of ['Посмотри через камеру', 'Не записывай видео', 'Как записать видео?', 'Сделай фото', 'Открой видео на компьютере']) {
      start(prompt)
      expect(JSON.stringify(await call())).not.toContain('machine_camera_record')
    }
    start('Запиши видео с камеры')
    offline.add(c)
    const record = (machine?: string) => call('machine_camera_record', { seconds: 2, machine })
    expect(JSON.stringify(await record())).toContain('Спроси')
    expect((await ports.db.chat.computerContext(scope.userId, scope.conversationId))?.computer_agent_id).toBeNull()
    await call('machine_list', { machine: 'First' })
    expect(JSON.stringify(await record())).toContain('Спроси')
    expect(JSON.stringify(await record('First'))).toContain('Спроси')
    expect(JSON.stringify(await record('*'))).toContain('Спроси')
    start('Запиши видео с камеры на First')
    await ports.db.machines.setAgentPolicy('alice', a, { remoteMedia: { camera: false, microphone: true, speaker: false } })
    expect(JSON.stringify(await record('First'))).toContain('камере')
    await ports.db.machines.setAgentPolicy('alice', a, { remoteMedia: { camera: true, microphone: false, speaker: false } })
    expect(JSON.stringify(await record('First'))).toContain('микрофону')
    expect(events).toEqual([])
    offline.delete(c)
    const { tools } = await call()
    for (const name of ['machine_list', 'machine_look', 'machine_act', 'machine_listen', 'machine_say', 'machine_camera_record']) {
      expect(tools).toContainEqual(expect.objectContaining({ name, inputSchema: expect.objectContaining({
        properties: expect.objectContaining({ machine: expect.objectContaining({ type: 'string' }) })
      }) }))
    }
    expect((await call('machine_list', { machine: 'First' })).content[0].text).toContain('First')
    const batch = await call('machine_look', { source: 'camera', machine: '*' })
    expect(batch.content.filter((item: { type: string }) => item.type === 'image')).toHaveLength(2)
    expect(JSON.stringify(batch.content)).toMatch(/First.*Offline.*не на связи.*Last/)
    expect(events).toEqual(['start ' + a, 'end ' + a, 'start ' + c, 'end ' + c])
    expect((await machineWith(ports, scope, 'screen')).id).toBe(a)
  })
})
