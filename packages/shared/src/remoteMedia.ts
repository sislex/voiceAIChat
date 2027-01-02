export interface RemoteMediaPolicy { camera: boolean; microphone: boolean; speaker: boolean }
export const MEDIA_ERROR_CODES = ['permission_pending', 'permission_denied', 'device_missing', 'browser_missing', 'camera_no_frames', 'camera_unchanged_frames', 'camera_busy', 'media_failed'] as const
export type RemoteMediaErrorCode = typeof MEDIA_ERROR_CODES[number]
export function isMediaErrorCode(value: unknown): value is RemoteMediaErrorCode {
  return typeof value === 'string' && (MEDIA_ERROR_CODES as readonly string[]).includes(value)
}
export const MEDIA_OFF = { camera: false, microphone: false, speaker: false } as const
export const MEDIA_PLAY_BYTES = 5 * 1024 * 1024
export const MEDIA_BODY_LIMIT = 4 * Math.ceil(MEDIA_PLAY_BYTES / 3) + 4096

export function isMediaPolicy(value: unknown): value is RemoteMediaPolicy {
  return !!value && typeof value === 'object' && Object.keys(value).length === 3 &&
    Object.keys(MEDIA_OFF).every(key => typeof Reflect.get(value, key) === 'boolean')
}

const notices = {
  camera: 'Sislexa использует камеру',
  microphone: 'Sislexa использует микрофон',
  speaker: 'Sislexa использует динамики'
}

export function mediaNotice({ remoteMedia }: { remoteMedia?: RemoteMediaPolicy } = {}) {
  const enabled = (Object.keys(notices) as (keyof RemoteMediaPolicy)[]).filter(key => remoteMedia?.[key])
  return enabled.length ? { remoteMediaNotice: enabled.map(key => notices[key]).join('\n') } : {}
}

interface Device { id: string; label: string }
type Permission = 'granted' | 'missing' | 'unsupported'
type Ack = { ok: true }

export interface RemoteMediaRpc {
  'media.devices': [Record<never, never>, {
    cameras: Device[]; microphones: Device[]; speakers: Device[]
    permissions: { camera: Permission; microphone: Permission }
    hints: { permission: string; text: string; code?: RemoteMediaErrorCode; settingsUrl?: string }[]
  }]
  'media.snapshot': [{ cameraId?: string; format: 'jpeg'; maxWidth?: number },
    { mimeType: 'image/jpeg'; data: string; width: number; height: number; warning?: 'camera_unchanged_frames' }]
  'media.recordVideo': [{ cameraId?: string; microphoneId?: string; seconds: number; audio?: boolean; maxWidth?: number; maxHeight?: number },
    { mimeType: 'video/mp4' | 'video/webm'; data: string; durationMs: number; width: number; height: number; warning?: 'camera_unchanged_frames' }]
  /** `wav` asks for 16 kHz mono PCM. Agents before 0.34 ignore it and answer with Opus. */
  'media.record': [{ microphoneId?: string; seconds: number; format?: 'wav' },
    { mimeType: 'audio/webm' | 'audio/ogg' | 'audio/wav'; data: string; durationMs: number }]
  'media.play': [{ speakerId?: string; mimeType: string; data: string }, Ack]
  'media.stop': [Record<never, never>, Ack]
}
export type RemoteMediaMethod = keyof RemoteMediaRpc
export type RemoteMediaCommand = {
  [K in RemoteMediaMethod]: { t: K } & RemoteMediaRpc[K][0]
}[RemoteMediaMethod]
export type RemoteMediaRequest = RemoteMediaCommand & { requestId: string }
export type RemoteMediaResult = RemoteMediaRpc[RemoteMediaMethod][1]
export const CAMERA_STAGES = ['camera_open', 'frame_read'] as const
export const CAMERA_BROWSER_ERRORS = [
  'NotReadableError', 'AbortError', 'NotAllowedError', 'PermissionDeniedError',
  'SecurityError', 'NotFoundError', 'DevicesNotFoundError', 'OverconstrainedError', 'TrackStartError',
  'InvalidStateError', 'NotSupportedError', 'OperationError', 'UnknownError', 'TimeoutError',
  'NotAvailableError', 'TypeError', 'RangeError', 'Error'
] as const
export interface CameraDiagnostics {
  stage?: typeof CAMERA_STAGES[number]
  browserError?: typeof CAMERA_BROWSER_ERRORS[number]
}
export type RemoteMediaResponse = { t: 'media.result'; requestId: string } & (
  | { ok: true; result: RemoteMediaResult }
  | ({ ok: false; error: string; code?: RemoteMediaErrorCode } & CameraDiagnostics)
)

export function allowsRemoteMedia(policy: RemoteMediaPolicy | undefined, method: RemoteMediaMethod, audio = true): boolean {
  if (!isMediaPolicy(policy)) return false
  switch (method) {
    case 'media.stop':
    case 'media.devices': return policy.camera || policy.microphone || policy.speaker
    case 'media.snapshot': return policy.camera
    case 'media.recordVideo': return policy.camera && (audio === false || policy.microphone)
    case 'media.record': return policy.microphone
    case 'media.play': return policy.speaker
    default: return false
  }
}
