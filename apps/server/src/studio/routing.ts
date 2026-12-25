import type { DispatchRecheckRequest, ModeCapabilities, StudioRouting } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { routeRequest, routingCandidates } from '../prompt/studioRouting.js'

export async function studioDispatch(db: VoiceChatDb, userId: string, mode: StudioRouting['mode'],
  capabilities: ModeCapabilities, text: string, diagnostics?: DispatchRecheckRequest) {
  const candidates = routingCandidates(capabilities, text)
  const history = candidates.tied.length > 1
    ? await db.chat.routingUsage(userId, candidates.tied.map(item => item.id)).catch(() => [])
    : []
  return routeRequest(mode, capabilities, text, candidates, history, diagnostics)
}
