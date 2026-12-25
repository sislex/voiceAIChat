import { randomUUID } from 'node:crypto'
import { copyFile } from 'node:fs/promises'
import { VoiceChatDb } from '../db/database.js'

// Only the disposable single-fact database is restored. Keep its deletion journal in place.
export async function demoBackup(filename: string, restore: boolean) {
  if (process.env.VC_MEMORY_JOURNAL) throw Error('Demo requires a dedicated local memory journal')
  const path = filename + '.demo.sqlite'
  const backup = path + '.backup'
  const marker = '[Demo] Forgotten code 412'
  let db = new VoiceChatDb(path)
  try {
    let id = await db.settings.getAppConfig('demo.fact')
    if (!id) {
      await db.identity.ensureAdmin(randomUUID())
      const fact = await db.memory.create('admin', { text: marker, category: 'format', scope: 'user' })
      if (!fact) throw Error('Cannot create backup fact')
      id = fact.id
      await db.settings.setAppConfig('demo.fact', id)
    }
    if (await db.memory.get('admin', id)) {
      await db.close()
      await copyFile(path, backup)
      db = new VoiceChatDb(path)
      await db.memory.forget('admin', id)
    }
    if (restore) {
      await db.close()
      await copyFile(backup, path)
      // VoiceChatDb.ready runs reapplyDeletions before reads.
      db = new VoiceChatDb(path)
    }
    const matches = (await db.memory.list('admin', { q: marker })).length
    if (matches || await db.memory.get('admin', id)) throw Error('Forgotten demo fact survived')
    return { id, restored: restore, matches }
  } finally { await db.close() }
}
