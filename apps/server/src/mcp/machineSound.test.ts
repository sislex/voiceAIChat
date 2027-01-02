import { describe, expect, it, vi } from 'vitest'
import type { VoiceChatDb } from '../db/database.js'
import type { MachinesService } from '../machines/service.js'
import type { SttClient, SttClientEvent } from '../stt/client.js'
import type { TtsClient } from '../tts/client/types.js'
import { machineListen, machineSay, SOUNDS_PER_TURN, speechPcm, type SoundScope } from './machineSound.js'

const scope = (): SoundScope => ({ userId: 'alice', conversationId: 'c1' })
function wav(samples: number[]) {
  const b = Buffer.alloc(44 + samples.length * 2)
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVEfmt ', 8, 'latin1'); b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34)
  b.write('data', 36, 'latin1'); b.writeUInt32LE(samples.length * 2, 40)
  samples.forEach((value, i) => b.writeInt16LE(value, 44 + i * 2))
  return b
}

function setup(options: { events?: object[]; media?: object; capabilities?: string[]; policy?: object } = {}) {
  const audit = vi.fn(async () => undefined), written: number[] = [], cancel = vi.fn()
  const remoteMedia = vi.fn(async (_id: string, command: { t: string }) => command.t === 'media.play' ? { ok: true }
    : options.media ?? { mimeType: 'audio/wav', data: wav([1, 2, 3]).toString('base64'), durationMs: 1000 })
  const policy = options.policy ?? { remoteMedia: { camera: false, microphone: true, speaker: true } }
  const db = {
    chat: { computerContext: async () => ({ project_id: null, computer_agent_id: null }), selectComputer: async () => {}, getConversation: async () => ({ tenantId: 't' }) },
    identity: { getUser: async () => ({ blocked: false }), getAccountAccess: async () => ({ capabilities: options.capabilities ?? ['voice.stt', 'voice.tts'] }) },
    settings: { getSettings: async () => ({ voice: 'ruslan' }) },
    machines: { listUsableAgents: async () => [{ userId: 'alice', id: 'a', name: 'Ноутбук', policy }], machinePolicy: async () => ({ owner: 'alice', policy }), addMachineCommand: audit }
  } as unknown as VoiceChatDb
  const start = vi.fn((_input: { language: string }, onEvent: (event: SttClientEvent) => void) => ({
    write: (pcm: Int16Array) => { written.push(...pcm) }, cancel,
    end: () => { for (const event of options.events ?? [{ t: 'final', text: ' включи свет ' }, { t: 'completed' }]) onEvent(event as SttClientEvent) }
  }))
  const create = vi.fn(async () => ({ runId: 'r' }))
  const speech = { stt: () => ({ start }) as unknown as SttClient, transcribeTimeoutMs: 20,
    tts: { create, audio: async () => new Uint8Array(wav([5])).buffer } as unknown as TtsClient }
  return { ports: { db, registry: { isOnline: () => true, remoteMedia } as unknown as MachinesService, speech }, audit, remoteMedia, written, cancel, start, create }
}

describe('machine sound', () => {
  it('turns a recording into text and journals it without storing audio', async () => {
    const s = setup()
    await expect(machineListen(s.ports, scope(), { seconds: 5 })).resolves.toEqual({ machine: 'Ноутбук', text: 'включи свет' })
    expect(s.remoteMedia).toHaveBeenCalledWith('a', { t: 'media.record', seconds: 5, format: 'wav' })
    expect(s.written).toEqual([1, 2, 3])
    expect(s.start.mock.calls[0][0].language).toBe('ru')
    expect((s.audit.mock.calls as any)[0][0].command).toBe('media.record')
  })

  it('speaks through the speakers with the chosen voice', async () => {
    const s = setup()
    await expect(machineSay(s.ports, scope(), { text: 'Готово' })).resolves.toEqual({ machine: 'Ноутбук' })
    expect(s.create).toHaveBeenCalledWith(expect.objectContaining({ text: 'Готово', voice: 'ruslan', ownerId: 'alice' }))
    expect(s.remoteMedia).toHaveBeenCalledWith('a', { t: 'media.play', mimeType: 'audio/wav', data: wav([5]).toString('base64') })
  })

  it.each([
    ['old agent', { media: { mimeType: 'audio/webm', data: 'b3B1cw==', durationMs: 5 } }, 'Обновите агент'],
    ['recognition error', { events: [{ t: 'error' }] }, 'Не удалось записать или распознать'],
    ['silent recognition service', { events: [] }, 'Не удалось записать или распознать'],
    ['tariff', { capabilities: [] }, 'не входит в тариф'],
    ['microphone off', { policy: { remoteMedia: { camera: true, microphone: false, speaker: true } } }, 'Доступ к микрофону выключен']
  ] as [string, Parameters<typeof setup>[0], string][])('explains a failed listen: %s', async (_name, options, reason) => {
    await expect(machineListen(setup(options).ports, scope(), { seconds: 1 })).rejects.toThrow(reason)
  })

  it('passes on the agent reason and bounds a turn', async () => {
    const s = setup(), turn = scope()
    s.remoteMedia.mockRejectedValueOnce(new Error('permission_denied'))
    await expect(machineSay(s.ports, turn, { text: 'Раз' })).rejects.toThrow('Операционная система запретила')
    for (let i = 1; i < SOUNDS_PER_TURN; i++) await machineSay(s.ports, turn, { text: 'Раз' })
    await expect(machineSay(s.ports, turn, { text: 'Раз' })).rejects.toThrow('Лимит хода')
  })

  it('rejects audio that is not 16 kHz mono PCM', () => {
    const stereo = wav([1]); stereo.writeUInt16LE(2, 22)
    for (const bad of [Buffer.from('x'), stereo, wav([1]).subarray(0, 40)]) expect(() => speechPcm(bad)).toThrow('invalid_wav')
  })
})
