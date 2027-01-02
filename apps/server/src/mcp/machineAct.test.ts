import sharp from 'sharp'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { VoiceChatDb } from '../db/database.js'
import type { MachinesService } from '../machines/service.js'
import { ACTS_PER_TURN, keyChord, machineAct, type MachineStep } from './machineAct.js'
import { machineLook, type LookScope } from './machineLook.js'

let shot: string
beforeAll(async () => { shot = (await sharp({ create: { width: 2000, height: 1000, channels: 3, background: 'white' } }).jpeg().toBuffer()).toString('base64') })
const scope = (): LookScope => ({ userId: 'alice', conversationId: 'c1' })

function setup(mode = 'control', screens?: import('@voicechat/shared').ScreenDisplay[]) {
  const inputs: object[] = [], audit = vi.fn(async () => undefined)
  const remoteScreen = vi.fn(async (_id: string, command: { t: string }) => {
    if (command.t === 'screen.capture') return { mimeType: 'image/jpeg', data: shot, width: 2000, height: 1000 }
    if (command.t === 'screen.capabilities') return { os: 'darwin', capture: 'granted', input: 'granted', hints: [], ...(screens && { screens }) }
    const { t: _t, ...input } = command
    inputs.push(input)
    return { ok: true }
  })
  const policy = { remoteScreen: mode }
  const db = {
    identity: { getUser: async () => ({ role: 'admin', blocked: false }) },
    chat: { computerContext: async () => ({ project_id: null, computer_agent_id: null }), selectComputer: async () => {} },
    machines: { listUsableAgents: async () => [{ userId: 'alice', id: 'a', name: 'ПК', policy }], machinePolicy: async () => ({ owner: 'alice', policy }), addMachineCommand: audit }
  } as unknown as VoiceChatDb
  return { ports: { db, registry: { isOnline: () => true, remoteScreen } as unknown as MachinesService }, inputs, audit, remoteScreen }
}
const live = () => true

describe('machineAct', () => {
  it('maps the seen picture to the agent frame, runs the steps in order and returns a new picture', async () => {
    const s = setup(), turn = scope()
    await machineLook(s.ports, turn, { source: 'screen' })
    expect(turn.screen).toEqual({ agentId: 'a', width: 1920, height: 960, frameWidth: 2000, frameHeight: 1000 })
    const result = await machineAct(s.ports, turn, { steps: [
      { do: 'click', x: 960, y: 480, count: 2 }, { do: 'text', text: 'Привет' }, { do: 'key', key: 'Enter' }, { do: 'scroll', x: 0, y: 0, dy: 3 },
      { do: 'drag', x: 96, y: 96, toX: 192, toY: 192 }, { do: 'move', x: 1919, y: 959 }, { do: 'wait', ms: 50 }
    ] }, live)
    expect(result).toMatchObject({ machine: 'ПК', done: 7 })
    expect((await sharp(result.image).metadata()).width).toBe(1920)
    const click = { type: 'click', x: 1000, y: 500, button: 'left' }
    expect(s.inputs).toEqual([click, click, { type: 'text', text: 'Привет' }, { type: 'key', key: 'Enter' }, { type: 'scroll', x: 0, y: 0, dx: 0, dy: 3 },
      { type: 'down', x: 100, y: 100, button: 'left' }, { type: 'move', x: 200, y: 200 }, { type: 'up', x: 200, y: 200, button: 'left' }, { type: 'move', x: 1999, y: 999 }])
    expect(result).not.toHaveProperty('screens')
    expect(s.remoteScreen).toHaveBeenLastCalledWith('a', { t: 'screen.capture', format: 'jpeg', quality: 85, maxWidth: 1920 })
    expect(s.audit).toHaveBeenCalledTimes(s.inputs.length + 4)
  })

  it('lists displays, binds input to the seen one and keeps it across actions', async () => {
    const screens = [
      { id: 'one', name: 'Main', primary: true, width: 2000, height: 1000 },
      { id: 'DP-2', name: 'Side', primary: false, width: 2000, height: 1000 }
    ]
    const s = setup('control', screens), turn = scope()
    const steps: MachineStep[] = [{ do: 'click', x: 96, y: 96 }]
    const first = await machineLook(s.ports, turn, { source: 'screen' })
    expect(first.screens).toEqual(screens)
    expect(first.screenId).toBe('one')
    await expect(machineAct(s.ports, turn, { screenId: 'DP-2', steps }, live)).rejects.toThrow('machine_look')
    expect(s.inputs).toEqual([])
    await machineLook(s.ports, turn, { source: 'screen', screenId: 'DP-2' })
    for (const screenId of ['DP-2', undefined]) {
      expect(s.remoteScreen).toHaveBeenLastCalledWith('a', expect.objectContaining({ t: 'screen.capture', screenId: 'DP-2' }))
      const result = await machineAct(s.ports, turn, { screenId, steps }, live)
      expect(result.screenId).toBe('DP-2')
      expect(result.screens).toEqual(screens)
    }
    expect(s.remoteScreen).toHaveBeenLastCalledWith('a', expect.objectContaining({ t: 'screen.capture', screenId: 'DP-2' }))
    expect(s.inputs).toEqual(Array(2).fill({ type: 'click', x: 100, y: 100, button: 'left' }))
  })

  it('never silently selects the primary display on an older agent', async () => {
    const s = setup()
    await expect(machineLook(s.ports, scope(), { source: 'screen', screenId: 'other' })).rejects.toThrow('Экран недоступен')
    expect(s.remoteScreen).toHaveBeenCalledTimes(1)
    expect(s.remoteScreen).toHaveBeenCalledWith('a', { t: 'screen.capabilities' })
  })

  it.each([
    ['view only', 'view', [{ do: 'key', key: 'Enter' }], 'Доступ к управлению мышью и клавиатурой выключен'],
    ['no picture yet', 'control', [{ do: 'click', x: 1, y: 1 }], 'Сначала посмотри на экран']
  ] as [string, string, MachineStep[], string][])('refuses input: %s', async (_name, mode, steps, reason) => {
    const s = setup(mode)
    await expect(machineAct(s.ports, scope(), { steps }, live)).rejects.toThrow(reason)
    expect(s.remoteScreen).not.toHaveBeenCalled()
  })

  it('accepts the key names models write and refuses an unknown one before any step', async () => {
    expect(['cmd+space', 'CTRL+Shift+C', 'return', 'Page Down', 'up', 'f5', 'Command + N'].map(keyChord))
      .toEqual(['Meta+Space', 'Control+Shift+c', 'Enter', 'PageDown', 'ArrowUp', 'F5', 'Meta+n'])
    const s = setup()
    await expect(machineAct(s.ports, scope(), { steps: [{ do: 'text', text: 'x' }, { do: 'key', key: 'cmd+ж' }] }, live)).rejects.toThrow('Неизвестная клавиша «cmd+ж»')
    expect(s.inputs).toEqual([])
  })

  it.each([['granted', 'Разрешение на ввод есть'], ['missing', 'Универсальный доступ']])('explains a refused step: input %s', async (input, reason) => {
    const s = setup(), real = s.remoteScreen.getMockImplementation()!
    s.remoteScreen.mockImplementation(async (id: string, command: { t: string }) => {
      if (command.t === 'screen.input') throw new Error('refused')
      return command.t === 'screen.capabilities' ? { os: 'darwin', capture: 'granted', input, hints: [] } as never : real(id, command)
    })
    await expect(machineAct(s.ports, scope(), { steps: [{ do: 'key', key: 'Enter' }] }, live)).rejects.toThrow(reason)
  })

  it('checks every point before the first step', async () => {
    const s = setup(), turn = scope()
    await machineLook(s.ports, turn, { source: 'screen' })
    await expect(machineAct(s.ports, turn, { steps: [{ do: 'key', key: 'a' }, { do: 'drag', x: 1, y: 1, toX: 1920, toY: 1 }] }, live)).rejects.toThrow('вне снимка')
    expect(s.inputs).toEqual([])
  })

  it('stops between steps with the turn, releases a dragged button and asks for a new picture', async () => {
    const s = setup(), turn = scope()
    await machineLook(s.ports, turn, { source: 'screen' })
    let left = 1
    await expect(machineAct(s.ports, turn, { steps: [{ do: 'key', key: 'a' }, { do: 'key', key: 'B' }] }, () => left-- > 0)).rejects.toThrow('Выполнено шагов: 1 из 2. Ход остановлен.')
    expect(s.inputs).toEqual([{ type: 'key', key: 'a' }])
    expect(turn.screen).toBeUndefined()
    await machineLook(s.ports, turn, { source: 'screen' })
    const real = s.remoteScreen.getMockImplementation()!
    s.remoteScreen.mockImplementation(async (id, command) => { if ((command as { type?: string }).type === 'move') throw new Error('boom'); return real(id, command) })
    await expect(machineAct(s.ports, turn, { steps: [{ do: 'drag', x: 0, y: 0, toX: 5, toY: 5 }] }, live)).rejects.toThrow('Разрешение на ввод есть')
    expect(s.inputs.at(-1)).toMatchObject({ type: 'up' })
  })

  it('bounds a turn', async () => {
    const turn = { ...scope(), acts: ACTS_PER_TURN }
    await expect(machineAct(setup().ports, turn, { steps: [{ do: 'key', key: 'a' }] }, live)).rejects.toThrow('Лимит хода')
  })
})
