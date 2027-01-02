import sharp from 'sharp'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { MediaFailure } from '../agents/mediaError.js'
import type { VoiceChatDb } from '../db/database.js'
import type { MachinesService } from '../machines/service.js'
import { LOOKS_PER_TURN, machineLook, type LookScope } from './machineLook.js'

const scope = (): LookScope => ({ userId: 'alice', conversationId: 'c1' })
let big: string
beforeAll(async () => {
  big = (await sharp({ create: { width: 3000, height: 2000, channels: 3, background: 'white', noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).jpeg({ quality: 100 }).toBuffer()).toString('base64')
})

type Machine = { id: string; name: string; policy?: object; online?: boolean }
function ports(machines: Machine[], user: object = { role: 'admin', blocked: false }) {
  const audit = vi.fn(async () => undefined)
  const remoteMedia = vi.fn(async () => ({ mimeType: 'image/jpeg', data: big, width: 3000, height: 2000 }))
  const remoteScreen = vi.fn(async () => ({ mimeType: 'image/jpeg', data: big, width: 3000, height: 2000 }))
  const db = {
    identity: { getUser: async () => user },
    chat: { computerContext: async () => ({ project_id: null, computer_agent_id: null }), selectComputer: async () => {} },
    machines: {
      listUsableAgents: async (owner: string) => owner === 'alice' ? machines.map(m => ({ ...m, userId: owner, policy: m.policy ?? {} })) : [],
      machinePolicy: async (id: string) => { const m = machines.find(x => x.id === id); return m && { owner: 'alice', policy: m.policy ?? {} } },
      addMachineCommand: audit
    }
  } as unknown as VoiceChatDb
  const registry = { isOnline: (id: string) => machines.find(m => m.id === id)?.online !== false, remoteMedia, remoteScreen } as unknown as MachinesService
  return { ports: { db, registry }, audit, remoteMedia, remoteScreen }
}
const media = { camera: true, microphone: false, speaker: false }

describe('machineLook', () => {
  it('takes a reduced camera photo and a readable screenshot and journals both', async () => {
    const p = ports([{ id: 'a', name: 'Ноутбук', policy: { remoteMedia: media, remoteScreen: 'view' } }])
    const photo = await machineLook(p.ports, scope(), { source: 'camera' })
    const screen = await machineLook(p.ports, scope(), { source: 'screen' })
    expect(screen).not.toHaveProperty('screens')
    expect(photo.machine).toBe('Ноутбук')
    expect((await sharp(photo.image).metadata()).width).toBeLessThanOrEqual(1280)
    expect((await sharp(screen.image).metadata()).width).toBeLessThanOrEqual(1920)
    for (const { image } of [photo, screen]) expect(image.length).toBeLessThanOrEqual(900 * 1024)
    expect(p.audit.mock.calls.map(([row]: any) => [row.command, row.userId, row.conversationId])).toEqual([
      ['media.snapshot', 'alice', 'c1'], ['screen.capabilities', 'alice', 'c1'], ['screen.capture', 'alice', 'c1']])
  })

  it.each([
    ['no computer', [], 'не подключён'],
    ['offline', [{ id: 'a', name: 'ПК', online: false, policy: { remoteMedia: media } }], 'не на связи'],
    ['camera off', [{ id: 'a', name: 'ПК', policy: { remoteScreen: 'control' } }], 'Доступ к камере выключен'],
    ['two computers', [{ id: 'a', name: 'ПК', policy: { remoteMedia: media } }, { id: 'b', name: 'Мак', policy: { remoteMedia: media } }], 'ПК, Мак']
  ] as [string, Machine[], string][])('explains why it cannot look: %s', async (_name, machines, reason) => {
    const p = ports(machines)
    await expect(machineLook(p.ports, scope(), { source: 'camera' })).rejects.toThrow(reason)
    expect(p.remoteMedia).not.toHaveBeenCalled()
  })

  it('needs the screen permission and picks the named computer', async () => {
    const p = ports([{ id: 'a', name: 'ПК', policy: { remoteScreen: 'browser' } }, { id: 'b', name: 'Мак', policy: { remoteScreen: 'view' } }])
    await expect(machineLook(p.ports, scope(), { source: 'screen', machine: 'пк' })).rejects.toThrow('Доступ к просмотру экрана выключен')
    expect((await machineLook(p.ports, scope(), { source: 'screen', machine: 'мак' })).machine).toBe('Мак')
    await expect(machineLook(p.ports, scope(), { source: 'screen', machine: 'чужой' })).rejects.toThrow('Нет такого компьютера')
  })

  it('stops a blocked user and a loop of looks', async () => {
    const machines = [{ id: 'a', name: 'ПК', policy: { remoteMedia: media } }]
    await expect(machineLook(ports(machines, { role: 'admin', blocked: true }).ports, scope(), { source: 'camera' })).rejects.toThrow('forbidden')
    const p = ports(machines), turn = scope()
    for (let i = 0; i < LOOKS_PER_TURN; i++) await machineLook(p.ports, turn, { source: 'camera' })
    await expect(machineLook(p.ports, turn, { source: 'camera' })).rejects.toThrow('Лимит хода')
  })

  it('turns an agent error into advice', async () => {
    const p = ports([{ id: 'a', name: 'ПК', policy: { remoteMedia: media } }])
    p.remoteMedia.mockRejectedValueOnce(new Error('camera_no_frames'))
    await expect(machineLook(p.ports, scope(), { source: 'camera' })).rejects.toThrow('Камера не даёт изображения')
  })

  it.each([
    ['camera_busy', 'Камера занята другой программой. Закройте Teams, Zoom или другое приложение с камерой и повторите.'],
    ['camera_unchanged_frames', 'Камера всё время отдаёт один и тот же кадр. Проверьте, открыта ли шторка, не выключена ли камера клавишей и не занята ли она другой программой.'],
    ['media_failed', 'Компьютер не смог выполнить действие.']
  ] as const)('explains %s', async (code, reason) => {
    const p = ports([{ id: 'a', name: 'ПК', policy: { remoteMedia: media } }])
    p.remoteMedia.mockRejectedValueOnce(new MediaFailure(code))
    await expect(machineLook(p.ports, scope(), { source: 'camera' })).rejects.toThrow(reason)
  })

  it.each([
    ['camera_open', 'NotReadableError', 'stage=camera_open, browserError=NotReadableError'],
    ['frame_read', undefined, 'stage=frame_read'],
    [undefined, 'TimeoutError', 'browserError=TimeoutError']
  ])('includes available safe diagnostics for media_failed', async (stage, browserError, details) => {
    const p = ports([{ id: 'a', name: 'ПК', policy: { remoteMedia: media } }])
    p.remoteMedia.mockRejectedValueOnce(new MediaFailure('media_failed', stage, browserError))
    await expect(machineLook(p.ports, scope(), { source: 'camera' })).rejects.toThrow(`Компьютер не смог выполнить действие. (${details})`)
  })

  it('names the reason of a failed screenshot for the right system', async () => {
    const p = ports([{ id: 'w', name: 'w1', policy: { remoteScreen: 'view' } }])
    p.remoteScreen.mockResolvedValueOnce({ os: 'win32', capture: 'missing', input: 'missing', hints: [] } as never)
      .mockRejectedValueOnce(new Error('screen_failed')).mockResolvedValueOnce({ os: 'win32', capture: 'missing', input: 'missing',
      hints: [{ permission: 'desktop', text: 'Windows said: The handle is invalid' }] } as never)
    const message = await machineLook(p.ports, scope(), { source: 'screen' }).catch((error: Error) => error.message)
    expect(message).toContain('должен быть разблокирован')
    expect(message).toContain('The handle is invalid')
    expect(message).not.toContain('Mac')
  })
})
