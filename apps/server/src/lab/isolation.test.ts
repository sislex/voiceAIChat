import { access } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LabExperimentSpec, TurnStage } from '@voicechat/shared'
import { VoiceChatDb } from '../db/database.js'
import { buildStageSnapshot } from '../turnStageSnapshots.js'
import { createTurnManager } from '../turns.js'
import { labEffects } from './effects.js'
import { createLab, type Lab } from './runner.js'
import { compareStageReplays } from './stageReplay.js'

const spec: LabExperimentSpec = {
  name: 'Isolated', projectId: null,
  tasks: [{ id: 'one', title: 'Test', prompt: 'Test', checks: [], timeoutSeconds: 2 }],
  variants: [{ id: 'one', provider: 'claude', model: 'sonnet', assistantMode: 'chat' }]
}

describe('laboratory isolation lifecycle', () => {
  let db: VoiceChatDb
  beforeEach(async () => {
    db = new VoiceChatDb(':memory:')
    await db.identity.createUser('owner', '', 'admin')
    await db.identity.createUser('other', '', 'developer')
  })
  afterEach(() => db.close())

  it('cancels the turn, revokes access and removes its files despite retention', async () => {
    let path = ''
    const cancel = vi.fn(async () => {})
    const lab = createLab({ db, pollMs: 5, sandboxRetentionMs: 60000, turns: {
      async start(req) {
        const run = labEffects(req.conversationId)!
        await run.files.call('write', { path: 'file', content: 'value' })
        path = run.files.root
      }, cancel
    } })
    const experiment = await lab.start('owner', spec)
    await vi.waitFor(() => expect(path).not.toBe(''))
    await lab.cancel('owner', experiment.id)
    await lab.idle()
    expect(cancel).toHaveBeenCalled()
    await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' })
    const [run] = await db.chat.listLabRuns(experiment.id)
    expect(run).toMatchObject({ status: 'cancelled', result: { isolation: { sandbox: true, cleaned: true } } })
    expect(labEffects(run!.conversationId!)).toBeUndefined()
  })

  it('stops recovery on a denied call before a tool activity event', async () => {
    let lab: Lab
    let conversation = ''
    let attempts = 0
    const relay = vi.fn(async () => 'sent')
    const turns = createTurnManager({ db,
      onTurnError: (_, id, message) => lab.turnFailed(id, message),
      claude: { send(_, handlers) {
        attempts++
        void labEffects(conversation)!.call('kbMcpUrl', 'release_ship', {}, relay)
          .then(() => handlers.onError('runner unavailable'))
        return { cancel() {} }
      } }
    })
    lab = createLab({ db, pollMs: 5, turns: {
      async start(req) { conversation = req.conversationId; await turns.start(req) },
      cancel: id => turns.cancel(id)
    } })
    const experiment = await lab.start('owner', spec)
    await lab.idle()
    await turns.idle()
    expect(attempts).toBe(2) // One fresh sandbox retry, no in-turn recovery.
    expect(relay).not.toHaveBeenCalled()
    const runs = await db.chat.listLabRuns(experiment.id)
    expect(runs).toHaveLength(2)
    for (const run of runs) expect(run).toMatchObject({ status: 'error', result: {
      isolation: { cleaned: true, blockedEffects: [{ tool: 'release_ship', effect: 'external', count: 1 }] }
    } })
  })

  it('keeps secrets out of the replay and its projections and checks the owner', async () => {
    const marker = 'sk-' + 'Z'.repeat(32)
    const { id } = await db.chat.createConversation('owner', 'Source')
    const source = { conversationId: id, turnId: 'original', stageId: 'model', attempt: 1 }
    const stage: TurnStage = { ...source, ordinal: 1, kind: 'model', startedAt: Date.now(), durationMs: 2,
      provider: 'claude', model: 'sonnet', status: 'completed', errorReason: null, inputTokens: 2,
      outputTokens: 2, inputBytes: 4, outputBytes: 2, toolName: null }
    await db.chat.recordTurnStage(stage, stage.startedAt)
    const snapshot = buildStageSnapshot(stage, { system: '', input: 'Test', output: 'OK', tools: [] })!
    await db.chat.recordStageSnapshot(snapshot, 1024 * 1024)
    expect(await db.chat.replaySnapshot('other', source)).toBeNull()
    const turns = createTurnManager({ db, claude: { send(_, handlers) {
      void handlers.onDone('Result ' + marker)
      return { cancel() {} }
    } } })
    const lab = createLab({ db, turns, pollMs: 5 })
    const experiment = await lab.start('owner', { ...spec, rehearsal: true }, undefined, source)
    await lab.idle()
    await turns.idle()
    const [run] = await db.chat.listLabRuns(experiment.id)
    expect(run!.result.answer).toContain('<hidden>')
    const entries = await db.chat.stageReplayRuns('owner', id, source.turnId, source.stageId)
    const comparison = compareStageReplays(stage, entries)
    const history = await db.chat.stageReplays('owner', id, source.turnId, source.stageId)
    expect(history[0]?.isolation?.cleaned).toBe(true)
    expect(comparison.replays[0]?.isolation).toEqual(run!.result.isolation)
    const messages = await db.chat.listMessages('owner', run!.conversationId!)
    expect(JSON.stringify({ run, history, comparison, messages })).not.toContain(marker)
  })
})
