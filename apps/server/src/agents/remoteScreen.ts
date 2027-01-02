import { z } from 'zod'
import {
  allowsRemoteScreen, type RemoteScreenMethod, type RemoteScreenCommand,
  type RemoteScreenMode, type RemoteScreenResult
} from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { MachinesService } from '../machines/service.js'

const url = z.string().max(8192).url().regex(/^https?:\/\//i)
const session = { sessionId: z.string().min(1).max(256) }
const capture = { format: z.enum(['jpeg', 'png']), quality: z.number().int().min(0).max(100).optional() }
const coordinate = z.number().finite().int()
const point = { x: coordinate.optional(), y: coordinate.optional() }
const key = z.string().min(1).max(128)
const text = z.string().min(1).max(65536)
export const screenInputs = {
  'browser.open': { url: url.optional(), headless: z.literal(false).optional() },
  'browser.navigate': { ...session, url },
  'browser.screenshot': { ...session, ...capture },
  'browser.click': { ...session, ...point, selector: z.string().min(1).max(4096).optional() },
  'browser.type': { ...session, text },
  'browser.key': { ...session, key },
  'browser.axtree': session,
  'browser.close': session,
  'screen.capabilities': {},
  'screen.capture': { ...capture, screenId: z.string().regex(/\S/).optional(), maxWidth: z.number().int().positive().optional() },
  'screen.input': {
    type: z.enum(['move', 'click', 'down', 'up', 'scroll', 'key', 'text']),
    ...point, button: z.enum(['left', 'middle', 'right']).optional(),
    dx: coordinate.optional(), dy: coordinate.optional(), key: key.optional(), text: text.optional()
  }
} satisfies Record<RemoteScreenMethod, z.ZodRawShape>

const permission = z.enum(['granted', 'missing', 'unsupported'])
const image = z.object({
  mimeType: z.enum(['image/png', 'image/jpeg']),
  data: z.string().min(4).max(32 * 1024 * 1024).base64(),
  width: z.number().int().positive(), height: z.number().int().positive()
})
const done = z.object({ ok: z.literal(true) })
// Agent 0.31 uses different acknowledgements for browser actions and screen input.
const browserDone = done.or(z.strictObject({}).transform(() => ({ ok: true as const })))
const inputDone = done.or(z.strictObject({ done: z.literal(true) }).transform(() => ({ ok: true as const })))
const axNode = z.object({
  nodeId: z.string(), role: z.string().optional(), childIds: z.array(z.string()).optional(),
  name: z.string().optional(), value: z.string().optional(), depth: z.number().optional()
})
const legacyNode = axNode.extend({ nodeId: z.string().optional(), role: z.string() })
const outputs = {
  'browser.open': z.object(session),
  'browser.navigate': browserDone, 'browser.click': browserDone, 'browser.type': browserDone,
  'browser.key': browserDone, 'browser.close': browserDone,
  'browser.screenshot': image,
  'browser.axtree': z.object({ nodes: z.array(axNode.or(legacyNode)), truncated: z.boolean().optional() }),
  'screen.capabilities': z.object({
    screens: z.array(z.object({
      id: z.string().regex(/\S/), name: z.string(), primary: z.boolean(),
      width: z.number().int().positive(), height: z.number().int().positive()
    })).optional(),
    os: z.string(), capture: permission, input: permission,
    hints: z.array(z.object({ permission: z.string(), text: z.string(), settingsUrl: z.string().optional() }))
  }),
  'screen.capture': image, 'screen.input': inputDone
} satisfies { [K in RemoteScreenMethod]: z.ZodType<import('@voicechat/shared').RemoteScreenRpc[K][1]> }

function parseCommand(t: RemoteScreenMethod, body: unknown): RemoteScreenCommand {
  const parsed = z.object(screenInputs[t]).strict().safeParse(body)
  if (!parsed.success) throw new Error('invalid_command')
  const cmd = { ...parsed.data, t } as RemoteScreenCommand
  if (cmd.t === 'browser.click' || cmd.t === 'screen.input') {
    const point = cmd.x !== undefined && cmd.y !== undefined
    if ((cmd.x === undefined) !== (cmd.y === undefined)) throw new Error('invalid_command')
    if (cmd.t === 'browser.click' ? point === Boolean(cmd.selector)
      : (cmd.type === 'move' && !point) || (cmd.type === 'key' && !cmd.key) ||
        (cmd.type === 'text' && !cmd.text) || (cmd.type === 'scroll' && cmd.dx === undefined && cmd.dy === undefined)) {
      throw new Error('invalid_command')
    }
  }
  return cmd
}

export interface ScreenActor { userId: string; admin: boolean; conversationId?: string }

export async function screenMode(db: VoiceChatDb, actor: ScreenActor, id: string): Promise<RemoteScreenMode> {
  const record = await db.machines.machinePolicy(id)
  return record && (actor.admin || record.owner === actor.userId) ? record.policy.remoteScreen ?? 'off' : 'off'
}

export async function auditMachineAction(db: VoiceChatDb, actor: ScreenActor, machineId: string, command: string,
  startedAt: number, error: string | null, outputExcerpt = '') {
  await db.machines.addMachineCommand({
    machineId, userId: actor.userId, command, source: actor.conversationId ? 'chat' : 'console',
    conversationId: actor.conversationId ?? null, startedAt, durationMs: Date.now() - startedAt,
    exitCode: error ? 1 : 0, error, timedOut: error === 'screen_timeout' || error === 'media_timeout', outputExcerpt
  })
}

export async function executeScreen(db: VoiceChatDb, registry: MachinesService, actor: ScreenActor,
  id: string, method: RemoteScreenMethod, body: unknown): Promise<RemoteScreenResult> {
  const started = Date.now()
  const mode = await screenMode(db, actor, id)
  let error: string | null = null
  try {
    if (!allowsRemoteScreen(mode, method)) throw new Error('screen_forbidden')
    const command = parseCommand(method, body)
    const result = outputs[method].safeParse(await registry.remoteScreen(id, command))
    if (!result.success) throw new Error('screen_failed')
    return result.data
  } catch (e) {
    error = e instanceof Error && ['invalid_command', 'screen_timeout', 'screen_forbidden', 'agent_offline'].includes(e.message)
      ? e.message : 'screen_failed'
    throw new Error(error)
  } finally {
    await auditMachineAction(db, actor, id, method, started, error)
  }
}
