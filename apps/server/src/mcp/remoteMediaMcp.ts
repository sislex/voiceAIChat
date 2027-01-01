import { senseReasons } from './machineLook.js'
import { descriptionFor } from '../prompt/builtinItems.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { DEFAULT_SETTINGS } from '@voicechat/shared'
import { z } from 'zod'
import { executeMedia, mediaInputs, mediaPolicy } from '../agents/remoteMedia.js'
import type { ScreenActor } from '../agents/remoteScreen.js'
import type { VoiceChatDb } from '../db/database.js'
import type { MachinesService } from '../machines/service.js'
import type { TtsClient } from '../tts/client/types.js'

export async function registerMediaTools(server: McpServer, registry: MachinesService, db: VoiceChatDb,
  actor: ScreenActor, id: string, readOnly: boolean, tts?: TtsClient) {
  const policy = await mediaPolicy(db, actor, id)
  if (policy?.camera) server.registerTool('machine_camera_snapshot', {
    description: descriptionFor(server, 'builtin.tool.remote.machine_camera_snapshot', 'Take a JPEG photo on the selected machine.'),
    inputSchema: mediaInputs['media.snapshot']
  }, async args => {
    const result = await executeMedia(db, registry, actor, id, 'media.snapshot', args)
    if (!('width' in result)) throw new Error('media_failed')
    return { content: [
      { type: 'image' as const, data: result.data, mimeType: result.mimeType },
      ...(result.warning ? [{ type: 'text' as const, text: senseReasons[result.warning] }] : [])
    ] }
  })
  if (policy?.microphone) server.registerTool('machine_microphone_record', {
    description: descriptionFor(server, 'builtin.tool.remote.machine_microphone_record', 'Record 1 to 30 seconds from the selected machine microphone.'),
    inputSchema: mediaInputs['media.record']
  }, async args => {
    const result = await executeMedia(db, registry, actor, id, 'media.record', args)
    if (!('durationMs' in result)) throw new Error('media_failed')
    return { content: [{ type: 'audio', data: result.data, mimeType: result.mimeType }] }
  })
  if (!policy?.speaker || readOnly) return
  const play = mediaInputs['media.play']
  server.registerTool('machine_speaker_say', {
    description: descriptionFor(server, 'builtin.tool.remote.machine_speaker_say', 'Play base64 audio (data and mimeType, up to 5 MiB) or synthesize text with an optional voice.'),
    inputSchema: {
      speakerId: play.speakerId, data: play.data.optional(), mimeType: play.mimeType.optional(),
      text: z.string().trim().min(1).max(4096).optional(), voice: z.string().min(1).max(256).optional()
    }
  }, async ({ text, voice, speakerId, data, mimeType }) => {
    const result = await executeMedia(db, registry, actor, id, 'media.play', async () => {
      if (!text && !voice) return { speakerId, data, mimeType }
      if (!text || data || mimeType) throw new Error('invalid_command')
      const chat = actor.conversationId && await db.chat.getConversation(actor.userId, actor.conversationId)
      const access = chat && await db.identity.getAccountAccess(actor.userId, chat.tenantId)
      if (!tts || !access || !access.capabilities.includes('voice.tts')) throw new Error('media_forbidden')
      const run = await tts.create({ version: 1, text, voice: voice ?? DEFAULT_SETTINGS.voice, format: 'wav', engine: 'auto', ownerId: actor.userId })
      return { speakerId, mimeType: 'audio/wav', data: Buffer.from(await tts.audio(run.runId)).toString('base64') }
    })
    return { content: [{ type: 'text', text: JSON.stringify(result) }] }
  })
}
