import type { VoiceChatDb } from '../db/database.js'
import { loadBuiltins } from '../prompt/builtinItems.js'
import { registry } from '../prompt/builtinRegistry.js'
import { digest } from '../turnSnapshots.js'

export async function modeEnvironment(db: VoiceChatDb, userId: string) {
  const builtins = await loadBuiltins(db)
  const settings = await db.settings.getSettings(userId)
  const account = await db.identity.getAccountAccess(userId, undefined)
  // Include registry defaults as well as persisted overrides, including tool descriptions.
  const revisions = [...registry.keys()].sort().map(key => {
    const { hash, revision } = builtins.item(key)
    return [key, revision, hash]
  })
  return {
    permissions: digest(JSON.stringify([...(account?.capabilities ?? [])].sort())),
    builtins: digest(JSON.stringify(revisions)),
    instructions: digest(JSON.stringify(settings.chatInstructions ?? []))
  }
}
