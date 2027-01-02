import { z } from 'zod'
import { MediaFailure } from './mediaError.js'
import {
  allowsRemoteMedia, isMediaErrorCode, MEDIA_ERROR_CODES, MEDIA_PLAY_BYTES, type RemoteMediaCommand, type RemoteMediaMethod,
  type RemoteMediaRpc, type RemoteMediaResult
} from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { MachinesService } from '../machines/service.js'
import { auditMachineAction, type ScreenActor } from './remoteScreen.js'

const deviceId = z.string().min(1).max(512).optional()
const positive = z.number().int().positive()
const audio = z.string().min(4).max(4 * Math.ceil(MEDIA_PLAY_BYTES / 3)).base64()
  .refine(data => Buffer.byteLength(data, 'base64') <= MEDIA_PLAY_BYTES)
export const mediaInputs = {
  'media.devices': {},
  'media.snapshot': { cameraId: deviceId, format: z.literal('jpeg').default('jpeg'), maxWidth: positive.optional() },
  'media.recordVideo': {
    cameraId: deviceId, microphoneId: deviceId, seconds: positive.max(30), audio: z.boolean().default(true),
    maxWidth: positive.max(1280).optional(), maxHeight: positive.max(720).optional()
  },
  'media.record': { microphoneId: deviceId, seconds: positive.max(30), format: z.literal('wav').optional() },
  // Browsers report MediaRecorder types with codec parameters (audio/webm;codecs=opus); agents accept the bare type.
  'media.play': { speakerId: deviceId, mimeType: z.string().max(128).transform(type => type.split(';')[0].trim().toLowerCase())
    .pipe(z.string().regex(/^audio\/[a-z0-9.+_-]+$/)), data: audio },
  'media.stop': {}
} satisfies Record<RemoteMediaMethod, z.ZodRawShape>

const devices = z.array(z.object({ id: z.string(), label: z.string() }))
const permission = z.enum(['granted', 'missing', 'unsupported'])
const data = z.string().min(4).max(32 * 1024 * 1024).base64()
const ack = z.object({ ok: z.literal(true) })
const outputs = {
  'media.devices': z.object({
    cameras: devices, microphones: devices, speakers: devices,
    permissions: z.object({ camera: permission, microphone: permission }),
    hints: z.array(z.object({ permission: z.string(), text: z.string(), code: z.enum(MEDIA_ERROR_CODES).optional(), settingsUrl: z.string().optional() }))
  }),
  'media.snapshot': z.object({
    mimeType: z.literal('image/jpeg'), data, width: positive, height: positive,
    warning: z.literal('camera_unchanged_frames').optional().catch(undefined)
  }),
  'media.recordVideo': z.object({
    mimeType: z.enum(['video/mp4', 'video/webm']),
    data: data.refine(value => Buffer.byteLength(value, 'base64') <= 20 * 1024 * 1024),
    width: positive.max(1280), height: positive.max(720), durationMs: z.number().positive().finite(),
    warning: z.literal('camera_unchanged_frames').optional().catch(undefined)
  }),
  'media.record': z.object({ mimeType: z.enum(['audio/webm', 'audio/ogg', 'audio/wav']), data, durationMs: z.number().nonnegative() }),
  'media.play': ack, 'media.stop': ack
} satisfies { [K in RemoteMediaMethod]: z.ZodType<RemoteMediaRpc[K][1]> }

export async function mediaPolicy(db: VoiceChatDb, actor: ScreenActor, id: string) {
  const record = await db.machines.machinePolicy(id)
  return record && (actor.admin || record.owner === actor.userId) ? record.policy.remoteMedia : undefined
}

export async function executeMedia(db: VoiceChatDb, registry: MachinesService, actor: ScreenActor,
  id: string, method: RemoteMediaMethod, body: unknown): Promise<RemoteMediaResult> {
  const started = Date.now()
  let error: string | null = null
  let validationError: string | undefined
  let warning: string | undefined
  try {
    const policy = await mediaPolicy(db, actor, id)
    if (!allowsRemoteMedia(policy, method, false)) throw new Error('media_forbidden')
    const parsed = z.object(mediaInputs[method]).strict().safeParse(typeof body === 'function' ? await body() : body)
    if (!parsed.success) throw new Error('invalid_command')
    const command = { ...parsed.data, t: method } as RemoteMediaCommand
    if (command.t === 'media.recordVideo') {
      if (!allowsRemoteMedia(policy, method, command.audio)) throw new Error('media_forbidden')
      if (!registry.isOnline(id)) throw new Error('agent_offline')
      if (registry.capabilitiesOf(id)?.mediaRecordVideo !== true) throw new Error('video_unsupported')
    }
    const result = outputs[method].safeParse(await registry.remoteMedia(id, command))
    if (!result.success) {
      // Output paths contain fixed schema keys and array indices. Messages may include private values.
      const issue = result.error.issues[0]
      validationError = `media_failed field=${issue.path.join('.') || 'result'} issue=${issue.code}`
      throw new Error('media_failed')
    }
    if ('warning' in result.data) warning = result.data.warning
    return result.data
  } catch (e) {
    error = e instanceof Error && (isMediaErrorCode(e.message) || ['invalid_command', 'video_unsupported', 'media_timeout', 'media_forbidden', 'agent_offline'].includes(e.message))
      ? e.message : 'media_failed'
    if (e instanceof MediaFailure && isMediaErrorCode(error)) {
      error = e.auditMessage()
      throw e
    }
    throw new Error(error)
  } finally {
    await auditMachineAction(db, actor, id, method, started, validationError ?? error, warning)
  }
}
