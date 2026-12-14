import { userHasCapability } from '../accountAccess.js'
import { DEFAULT_CI_BROWSER_CHECK, isChromiumReaderConversation } from '@voicechat/shared'
import type { PlaywrightReaderCore } from '@voicechat/playwright-reader-contracts'
import type { VoiceChatDb } from '../db/database.js'
import { browserCheckTarget } from '../browser/checkTarget.js'

export function createLocalPlaywrightReaderCore(deps: {
  db: VoiceChatDb
  standWindow?: (userId: string, sessionId: string) => Promise<{ url: string } | null>
  issuePreviewRunKey: PlaywrightReaderCore['issuePreviewRunKey']
  logBrowserShot: PlaywrightReaderCore['logBrowserShot']
}): PlaywrightReaderCore {
  return {
    async conversation(userId, conversationId) {
      const conversation = await deps.db.chat.getConversation(userId, conversationId)
      return conversation ? { assistantKind: conversation.assistantKind, previewEngine: conversation.previewEngine } : null
    },
    async modelTarget(userId, conversationId) {
      if (!await userHasCapability(deps.db, userId, 'playwright-reader.use')) return null
      const conversation = await deps.db.chat.getConversation(userId, conversationId)
      if (!conversation) return null
      const target = browserCheckTarget({
        conversationId, taskId: conversation.taskId,
        playwrightReader: isChromiumReaderConversation(conversation),
        check: conversation.taskId ? await deps.db.ci.getTaskBrowserCheck(conversation.taskId) : DEFAULT_CI_BROWSER_CHECK
      })
      const window = target && await deps.standWindow?.(userId, conversationId)
      return target && window ? { ...target, window } : target
    },
    issuePreviewRunKey: (...args) => deps.issuePreviewRunKey(...args),
    logBrowserShot: (...args) => deps.logBrowserShot(...args)
  }
}
