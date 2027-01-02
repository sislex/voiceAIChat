import { descriptionFor } from '../prompt/builtinItems.js'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { registerMediaTools } from './remoteMediaMcp.js'
import { allowsRemoteScreen } from '@voicechat/shared'
import { executeScreen, screenInputs, screenMode } from '../agents/remoteScreen.js'
import type { VoiceChatDb } from '../db/database.js'
import type { MachinesService } from '../machines/service.js'

export interface ScreenTurn {
  userId: string
  conversationId: string
  taskId?: string
  screenAgentId?: string
}

const descriptions = {
  'browser.open': 'Open a visible browser on the selected machine and return its sessionId.',
  'browser.screenshot': 'Take a screenshot of the browser session.',
  'browser.click': 'Click a selector or x,y coordinates in the browser.',
  'browser.type': 'Type text into the focused browser element.',
  'browser.key': 'Send a key to the browser.',
  'browser.axtree': 'Read the compact browser accessibility tree.',
  'screen.capture': 'Capture the selected machine’s screen.',
  'screen.input': 'Send mouse, scrolling or keyboard input to the selected machine.'
}

export async function registerScreenTools(server: McpServer, registry: MachinesService, db: VoiceChatDb,
  scope: ScreenTurn, agentId: string, readOnly: boolean, ttsClient?: import('../tts/client/types.js').TtsClient) {
  if (!agentId || scope.screenAgentId !== agentId) return
  const user = await db.identity.getUser(scope.userId)
  if (!user || user.blocked) return
  const actor = { userId: scope.userId, conversationId: scope.conversationId, admin: user.role === 'admin' }
  await registerMediaTools(server, registry, db, actor, agentId, readOnly, ttsClient)
  const mode = await screenMode(db, actor, agentId)
  for (const method of Object.keys(descriptions) as (keyof typeof descriptions)[]) {
    if (!allowsRemoteScreen(mode, method)) continue
    if (readOnly && !['browser.axtree', 'browser.screenshot', 'screen.capture'].includes(method)) continue
    server.registerTool('machine_' + method.replace('.', '_'), {
      description: descriptionFor(server, 'builtin.tool.remote.machine_' + method.replace('.', '_'), descriptions[method]), inputSchema: screenInputs[method]
    }, async (args: unknown) => {
      const result = await executeScreen(db, registry, actor, agentId, method, args)
      if ('mimeType' in result) {
        return { content: [{ type: 'image' as const, mimeType: result.mimeType, data: result.data }] }
      }
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
    })
  }
}
