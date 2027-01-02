// "Listen" and "say" for an ordinary chat through the user's own computer. The model receives a transcript,
// not audio: most chat models cannot hear, and the recording itself is not stored.
import { randomUUID } from 'node:crypto'
import { DEFAULT_SETTINGS, type WhisperModel } from '@voicechat/shared'
import { z } from 'zod'
import { executeMedia } from '../agents/remoteMedia.js'
import type { VoiceChatDb } from '../db/database.js'
import type { MachinesService } from '../machines/service.js'
import type { SttClient } from '../stt/client.js'
import type { TtsClient } from '../tts/client/types.js'
import { machineWith, senseReasons } from './machineLook.js'

export const SOUNDS_PER_TURN = 6
const machine = z.string().trim().min(1).max(200).optional()
export const machineListenInput = { seconds: z.number().int().min(1).max(30), language: z.string().regex(/^[a-z]{2}$/).optional().describe('Spoken language code, ru by default'), machine }
/** Playback must fit the 60-second agent deadline. */
export const machineSayInput = { text: z.string().trim().min(1).max(600), machine }

export interface SpeechPorts {
  translate?: { url?: string; token?: string }
  tts?: TtsClient
  stt?: () => SttClient | undefined
  sttModel?: () => Promise<WhisperModel>
  transcribeTimeoutMs?: number
}
export interface SoundScope { userId: string; conversationId: string; sounds?: number }
type Ports = { db: VoiceChatDb; registry: MachinesService; speech: SpeechPorts }

const known = (error: unknown, fallback: string) => {
  const message = error instanceof Error ? error.message : ''
  // Our own texts are Russian sentences; agent and runner codes are not shown to a person.
  return new Error(senseReasons[message] ?? (/^[А-ЯЁ]/.test(message) ? message : fallback))
}

export async function allow(ports: Pick<Ports, 'db'>, scope: SoundScope, capability: 'voice.stt' | 'voice.tts') {
  if ((scope.sounds ?? 0) >= SOUNDS_PER_TURN) throw new Error(`Лимит хода — ${SOUNDS_PER_TURN} обращений к звуку.`)
  const chat = await ports.db.chat.getConversation(scope.userId, scope.conversationId)
  const access = chat && await ports.db.identity.getAccountAccess(scope.userId, chat.tenantId)
  if (!access?.capabilities.includes(capability)) throw new Error('Работа с голосом не входит в тариф.')
}

/** 16 kHz mono PCM out of a WAV file; chunks other than `data` are skipped. */
export function speechPcm(wav: Buffer): Int16Array {
  if (wav.length < 44 || wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 16) !== 'WAVEfmt ' ||
    wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== 16000 || wav.readUInt16LE(34) !== 16) throw new Error('invalid_wav')
  let at = 12
  while (at + 8 <= wav.length) {
    const size = wav.readUInt32LE(at + 4)
    if (wav.toString('latin1', at, at + 4) === 'data') {
      const samples = new Int16Array(Math.floor(Math.min(size, wav.length - at - 8) / 2))
      for (let i = 0; i < samples.length; i++) samples[i] = wav.readInt16LE(at + 8 + i * 2)
      return samples
    }
    at += 8 + size + size % 2
  }
  throw new Error('invalid_wav')
}

export function transcribe(stt: SttClient, model: WhisperModel, language: string, pcm: Int16Array, timeoutMs: number,
  options?: { signal: AbortSignal; speakers: boolean; segments: (items: import('@voicechat/voice-contracts/stt').SttRunnerSegment[]) => void }): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = '', settled = false
    let timer: ReturnType<typeof setTimeout>
    const abort = () => { finish(new Error('cancelled')); run.cancel() }
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options?.signal.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(text.trim())
    }
    const run = stt.start({ runId: randomUUID(), model, language, diarization: !!options?.speakers }, event => {
      if (event.t === 'final') { text = event.text; options?.segments(event.segments) }
      else if (event.t === 'completed') finish()
      else if (event.t === 'error' || event.t === 'cancelled') finish(new Error('stt_failed'))
    })
    if (settled) return
    if (options?.signal.aborted) return abort()
    options?.signal.addEventListener('abort', abort)
    timer = setTimeout(abort, timeoutMs)
    for (let at = 0; at < pcm.length; at += 16000) run.write(pcm.slice(at, at + 16000))
    run.end()
  })
}

export async function machineListen(ports: Ports, scope: SoundScope, input: { seconds: number; language?: string; machine?: string }) {
  const { db, registry, speech } = ports
  await allow(ports, scope, 'voice.stt')
  const stt = speech.stt?.()
  if (!stt) throw new Error('Распознавание речи не подключено.')
  const agent = await machineWith(ports, scope.userId, 'microphone', input.machine)
  scope.sounds = (scope.sounds ?? 0) + 1
  try {
    const result = await executeMedia(db, registry, { userId: scope.userId, conversationId: scope.conversationId, admin: false },
      agent.id, 'media.record', { seconds: input.seconds, format: 'wav' })
    if (!('durationMs' in result)) throw new Error('media_failed')
    if (result.mimeType !== 'audio/wav') throw new Error('Агент на компьютере устарел. Обновите агент Sislexa и повторите просьбу.')
    const text = await transcribe(stt, await speech.sttModel?.() ?? 'small', input.language ?? 'ru', speechPcm(Buffer.from(result.data, 'base64')),
      speech.transcribeTimeoutMs ?? 60_000)
    return { machine: agent.name, text }
  } catch (error) { throw known(error, 'Не удалось записать или распознать звук.') }
}

export async function machineSay(ports: Ports, scope: SoundScope, input: { text: string; machine?: string }) {
  const { db, registry, speech } = ports
  await allow(ports, scope, 'voice.tts')
  const tts = speech.tts
  if (!tts) throw new Error('Озвучка не подключена.')
  const agent = await machineWith(ports, scope.userId, 'speaker', input.machine)
  scope.sounds = (scope.sounds ?? 0) + 1
  try {
    const { voice } = await db.settings.getSettings(scope.userId)
    const run = await tts.create({ version: 1, text: input.text, voice: voice || DEFAULT_SETTINGS.voice, format: 'wav', engine: 'auto', ownerId: scope.userId })
    const data = Buffer.from(await tts.audio(run.runId)).toString('base64')
    await executeMedia(db, registry, { userId: scope.userId, conversationId: scope.conversationId, admin: false },
      agent.id, 'media.play', { mimeType: 'audio/wav', data })
    return { machine: agent.name }
  } catch (error) { throw known(error, 'Не удалось проговорить текст на компьютере.') }
}
