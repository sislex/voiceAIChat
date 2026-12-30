// "Look" for an ordinary chat: one photo or one screenshot from the user's own computer.
// The agent takes the picture and its policy decides; there are no commands, input or files here.
import sharp from 'sharp'
import { z } from 'zod'
import { allowsRemoteScreen } from '@voicechat/shared'
import { executeMedia } from '../agents/remoteMedia.js'
import { executeScreen } from '../agents/remoteScreen.js'
import type { VoiceChatDb } from '../db/database.js'
import type { MachinesService } from '../machines/service.js'

export const LOOKS_PER_TURN = 6
/** Tool results of one turn travel through the model API: keep a picture under one mebibyte. */
const MAX_BYTES = 900 * 1024
const SIDES = { camera: [1280, 1024, 768], screen: [1920, 1600, 1280, 1024] } as const

export const machineLookInput = {
  source: z.enum(['camera', 'screen']),
  machine: z.string().trim().min(1).max(200).optional()
}
export type MachineLook = { source: 'camera' | 'screen'; machine?: string }
export interface LookScope { userId: string; conversationId: string; looks?: number }

const label = { camera: 'камере', screen: 'просмотру экрана' } as const

/** Reasons a person can act on; the model repeats them in its answer. */
const reasons: Record<string, string> = {
  agent_offline: 'Компьютер сейчас не на связи. Проверьте, что он включён и агент Sislexa запущен.',
  permission_pending: 'Операционная система ждёт разрешения. Подтвердите доступ на компьютере и повторите просьбу.',
  permission_denied: 'Операционная система запретила доступ. Разрешите его агенту Sislexa в настройках конфиденциальности.',
  device_missing: 'На компьютере нет камеры.',
  browser_missing: 'Для камеры на компьютере нужен браузер Chrome или Edge.',
  camera_no_frames: 'Камера не даёт изображения. Проверьте, что она не закрыта и не занята другой программой.',
  media_timeout: 'Компьютер не ответил вовремя.',
  screen_timeout: 'Компьютер не ответил вовремя.',
  screen_failed: 'Не удалось снять экран. На Mac разрешите агенту запись экрана в настройках конфиденциальности.'
}

async function reduce(data: string, source: MachineLook['source']): Promise<Buffer> {
  for (const side of SIDES[source]) {
    const bytes = await sharp(Buffer.from(data, 'base64'), { limitInputPixels: 64 * 1024 * 1024, animated: false })
      .rotate().resize(side, side, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer()
    if (bytes.length <= MAX_BYTES) return bytes
  }
  throw new Error('Снимок слишком большой.')
}

/** Only machines the user owns take part, an administrator included. */
export async function machineLook(ports: { db: VoiceChatDb; registry: MachinesService }, scope: LookScope,
  input: MachineLook): Promise<{ machine: string; image: Buffer }> {
  const { db, registry } = ports
  if ((scope.looks ?? 0) >= LOOKS_PER_TURN) throw new Error(`Лимит хода — ${LOOKS_PER_TURN} снимков.`)
  const user = await db.identity.getUser(scope.userId)
  if (!user || user.blocked) throw new Error('forbidden')
  const own = await db.machines.listAgents(scope.userId)
  const wanted = input.machine?.toLocaleLowerCase()
  const named = wanted ? own.filter(agent => agent.name.toLocaleLowerCase() === wanted) : own
  if (!own.length) throw new Error('Компьютер не подключён. Пользователю нужно установить агент Sislexa и подключить свой компьютер.')
  if (!named.length) throw new Error('Нет такого компьютера. Подключены: ' + own.map(agent => agent.name).join(', ') + '.')
  const online = named.filter(agent => registry.isOnline(agent.id))
  if (!online.length) throw new Error(reasons.agent_offline)
  const allowed = online.filter(agent => input.source === 'camera'
    ? agent.policy.remoteMedia?.camera === true : allowsRemoteScreen(agent.policy.remoteScreen ?? 'off', 'screen.capture'))
  if (!allowed.length) {
    throw new Error(`Доступ к ${label[input.source]} выключен (${online.map(agent => agent.name).join(', ')}). ` +
      'Владелец включает его в настройках подключённого компьютера.')
  }
  if (allowed.length > 1) throw new Error('Подключено несколько компьютеров: ' + allowed.map(agent => agent.name).join(', ') + '. Уточни, на каком смотреть, и передай имя в machine.')
  const [agent] = allowed
  scope.looks = (scope.looks ?? 0) + 1
  // The administrator flag stays off: ownership is what grants the look.
  const actor = { userId: scope.userId, conversationId: scope.conversationId, admin: false }
  try {
    const result = input.source === 'camera'
      ? await executeMedia(db, registry, actor, agent.id, 'media.snapshot', { format: 'jpeg', maxWidth: 1280 })
      : await executeScreen(db, registry, actor, agent.id, 'screen.capture', { format: 'jpeg', quality: 85, maxWidth: 1920 })
    if (!('data' in result) || !('width' in result)) throw new Error('screen_failed')
    return { machine: agent.name, image: await reduce(result.data, input.source) }
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    throw new Error(reasons[code] ?? 'Не удалось получить снимок.')
  }
}
