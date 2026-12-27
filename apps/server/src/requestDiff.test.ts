import { describe, expect, it } from 'vitest'
import { instructionContextId, type ModeCapabilities, type RequestDiff } from '@voicechat/shared'
import type { LlmStreamHandlers } from './claude/types.js'
import { registerSnapshotCatalog } from './turnSnapshots.js'
import { createTurnManager } from './turns.js'
import { setupRestHarness } from './routes/restHarness.js'
import { setCapabilityDraft } from './prompt/capabilitySource.js'

const rule = instructionContextId('mode-instruction-check')
function mode(text: string): ModeCapabilities {
  return { dispatcher: { enabled: false, model: '' }, skills: [], scenarios: [],
    instructions: [{ id: 'check', title: 'Check', text, required: false }] }
}

describe('request-diff', () => {
  const h = setupRestHarness()
  const get = (id: string, turn: string, attempt = 1) => h.inj({ method: 'GET',
    url: '/api/conversations/' + id + '/turns/' + turn + '/request-diff?attempt=' + attempt })

  it('compares a recorded turn with the current mode without disclosing text', async () => {
    const { db, U } = h
    await db.settings.saveSettings(U, { ...await db.settings.getSettings(U), model: 'sonnet' })
    const { id } = await db.chat.createConversation(U, 'History')
    setCapabilityDraft(id, mode('PRIVATE_RULE 🧪'))
    try {
      const msg = await db.chat.addMessage(U, id, 'u1', 'PRIVATE_INPUT', '10:00')
      let stream!: LlmStreamHandlers
      const manager = createTurnManager({ db, claude: { send(_, handlers) {
        stream = handlers
        return { cancel() {} }
      } } })
      await manager.start({ userId: U, conversationId: id, messageId: msg.id, segments: [{ speakerId: 1, text: msg.text }] })
      await stream.onDone('PRIVATE_OUTPUT')
      await manager.idle()
      const turn = (await db.chat.turnStages(U, id))!.turnId!
      const read = async (attempt = 1) => {
        const response = await get(id, turn, attempt)
        expect(response.statusCode).toBe(200)
        expect(response.body).not.toContain('PRIVATE_')
        return response.json<RequestDiff>()
      }
      const same = await read()
      expect(same).toMatchObject({ identical: true, gaps: [] })
      const block = (result: RequestDiff) => result.blocks.find(row => row.source.includes(rule))
      expect(block(same)).toMatchObject({ changed: false, presentBefore: true, presentNow: true })
      const saved = (await db.chat.turnSnapshot(U, id, turn, 1))!
      const legacy = structuredClone(saved.before)
      Reflect.deleteProperty(legacy.blocks.find(row => row.itemIds.includes(rule))!, 'revision')
      Reflect.deleteProperty(legacy, 'model')
      await db.chat.beginTurnSnapshot(id, turn, 2, { before: legacy })
      const incomplete = await read(2)
      expect(block(incomplete)).toMatchObject({ changed: null, reason: 'not_recorded' })
      expect(incomplete).toMatchObject({ identical: false, modelChanged: null })
      expect(incomplete.gaps).toContainEqual({ field: 'model', reason: 'not_recorded' })

      const partial = structuredClone(saved.before)
      Reflect.deleteProperty(partial, 'blocks')
      Reflect.deleteProperty(partial.parameters, 'catalogComplete')
      await db.chat.beginTurnSnapshot(id, turn, 4, { before: partial })
      const absent = await read(4)
      expect(block(absent)).toMatchObject({ presentBefore: null, reason: 'not_recorded', changed: null })
      expect(absent.toolsChanged).toBeNull()
      expect(absent.gaps).toContainEqual({ field: 'tools', reason: 'not_recorded' })

      const different = structuredClone(saved.before)
      different.model = 'other'
      different.orderRevision = 'other'
      await db.chat.beginTurnSnapshot(id, turn, 3, { before: different })
      const release = registerSnapshotCatalog(U, id, async () => [
        { name: 'read', inputSchema: { description: 'PRIVATE_SCHEMA' } }
      ])
      try {
        expect(await read(3)).toMatchObject({ identical: false, toolsBasis: 'live',
          toolsChanged: true, modelChanged: true, blockOrderChanged: true })
      } finally { release() }

      setCapabilityDraft(id, mode('PRIVATE_EDIT 🧪'))
      const edited = await read()
      expect(edited.identical).toBe(false)
      expect(block(edited)).toMatchObject({ changed: true, reason: 'revision_changed',
        bytesBefore: block(same)!.bytesNow, bytesNow: block(same)!.bytesNow })
      expect(edited.items.find(item => item.id === rule)?.reason).toBe('revision_changed')
      await db.chat.replaceConversationDisabledContext(U, id, [rule])
      const disabled = await read()
      expect(block(disabled)).toMatchObject({ presentNow: false, reason: 'disabled_in_mode' })
      expect(disabled.items.find(item => item.id === rule)?.reason).toBe('disabled_in_mode')
    } finally { setCapabilityDraft(id, null) }
  })

  it('checks ownership before revealing whether the attempt exists', async () => {
    const { id } = await h.db.chat.createConversation(h.U, 'Old')
    expect((await get(id, 'old', 0)).statusCode).toBe(400)
    const missing = await get(id, 'old')
    expect(missing.statusCode).toBe(404)
    expect(missing.json()).toEqual({ error: 'snapshot_not_recorded' })
    await h.db.identity.createUser('other', '', 'admin')
    const foreign = await h.db.chat.createConversation('other', 'Private')
    const denied = await get(foreign.id, 'old')
    expect(denied.statusCode).toBe(404)
    expect(denied.json()).toEqual({ error: 'Not found' })
  })
})
