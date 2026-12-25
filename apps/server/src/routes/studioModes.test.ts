import { expect, it, vi } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { STUDIO_MODES, type SharedMode, type StudioModeCard } from '@voicechat/shared'
import { setupRestHarness } from './restHarness.js'
import { createLab } from '../lab/runner.js'
import { createTurnManager } from '../turns.js'
import type { LlmStreamHandlers } from '../claude/types.js'

const h = setupRestHarness()
const url = (id: string, action: string) => STUDIO_MODES + '/' + encodeURIComponent(id) + '/' + action
const list = async () => (await h.inj({ method: 'GET', url: STUDIO_MODES })).json()
async function copy(id: string, version = 1) {
  const response = await h.inj({ method: 'POST', url: url(id, 'copy'), payload: { name: 'Private', version } })
  expect(response.statusCode).toBe(201)
  return response.json().mode as SharedMode
}

it('pins a private copy without changing the system original or inheriting grants', async () => {
  const before = await list()
  const main = await copy('chat')
  expect(main).toMatchObject({ createdBy: h.U, parent: { id: 'chat', version: 1 }, grants: [] })
  const edit = await h.inj({ method: 'PUT', url: '/api/shared-modes/' + main.id,
    payload: { name: 'Mine', assistantMode: 'chat', instructions: 'Be brief', version: 1,
      grants: [{ kind: 'user', userId: 'other' }] } })
  expect(edit.statusCode).toBe(200)
  expect((await list()).system).toEqual(before.system)
  const child = await copy(main.id, 2)
  expect(child).toMatchObject({ parent: { id: main.id, version: 2 }, instructions: 'Be brief', grants: [] })
  const archive = (version: number, archived: boolean) => h.inj({ method: 'PUT', url: url(main.id, 'archive'),
    payload: { version, archived } })
  expect((await archive(1, true)).statusCode).toBe(409)
  expect((await archive(2, true)).statusCode).toBe(200)
  expect((await list()).archived[0].mode.id).toBe(main.id)
  expect((await list()).mine.map((m: StudioModeCard) => m.mode.id)).toEqual([child.id])
  expect((await archive(3, false)).statusCode).toBe(200)
  expect(await h.db.settings.getSharedMode(child.id)).toEqual(child)
  expect((await h.inj({ method: 'PUT', url: url('chat', 'archive'), payload: { version: 1, archived: true } })).statusCode).toBe(404)
})

it('hides other owners and the privileged system mode before loading evidence', async () => {
  const main = await copy('chat')
  await h.db.identity.createUser('other', 'password', 'developer')
  const headers = { authorization: 'Bearer ' + signToken({ name: 'other', role: 'developer' }, h.SECRET) }
  const lookup = vi.spyOn(h.db.chat, 'getLabExperiment')
  for (const id of [main.id, 'shared:sislexa-operator']) {
    for (const [method, action] of [['POST', 'copy'], ['PUT', 'archive'], ['PUT', 'compatibility'],
      ['GET', 'compatibility'], ['POST', 'preview']] as const) {
      expect((await h.inj({ method, url: url(id, action), headers })).statusCode).toBe(404)
    }
  }
  expect(lookup).not.toHaveBeenCalled()
})

async function request(mode: SharedMode) {
  let stream: LlmStreamHandlers | undefined
  let sent: unknown
  const turns = createTurnManager({ db: h.db, chatTextOnly: true, claude: {
    send(req, handlers) {
      sent = { system: req.systemPrompt, prompt: req.prompt, model: req.model }
      stream = handlers
      return { cancel() {} }
    }
  } })
  const conversation = await h.db.chat.createConversation(h.U, 'Test')
  await h.db.chat.setConversationAssistantMode(h.U, conversation.id, 'chat', mode.id)
  const message = await h.db.chat.addMessage(h.U, conversation.id, 'u0', 'Hello', '10:00')
  await turns.start({ userId: h.U, conversationId: conversation.id, messageId: message.id,
    segments: [{ speakerId: 1, text: message.text }] })
  await stream!.onDone('Answer')
  await turns.idle()
  return sent
}

it('confirms only complete paired Lab passes and invalidates changes without changing chat', async () => {
  const main = await copy('chat')
  const light = await copy(main.id)
  const edit = await h.inj({ method: 'PUT', url: '/api/shared-modes/' + light.id,
    payload: { name: 'Light', assistantMode: 'chat', instructions: 'Short answers', version: 1 } })
  expect(edit.statusCode).toBe(200)
  const inputs: string[] = []
  const lab = createLab({ db: h.db, pollMs: 5, turns: {
    async start(req) {
      const conv = (await h.db.chat.getConversation(req.userId, req.conversationId))!
      inputs.push(req.segments.map(s => s.text).join(''))
      const model = conv.llmModel!
      await h.db.chat.addMessage(req.userId, conv.id, 'ai', model === 'bad' ? 'failed' : 'OK', '10:00', 'claude', { model, durationMs: 1 })
    },
    async cancel() {}
  } })
  const experiment = await lab.start(h.U, { name: 'Compare', projectId: null,
    tasks: ['one', 'two'].map(prompt => ({ id: prompt, title: prompt, prompt, checks: [{ kind: 'contains', values: ['OK'] }] })),
    variants: ['big', 'small', 'bad'].map(model => ({ id: model, model, provider: 'claude',
      sharedModeId: model === 'big' ? main.id : light.id, assistantMode: 'chat' })) })
  await vi.waitFor(async () => expect((await h.db.chat.getLabExperiment(h.U, experiment.id))?.status).toBe('finished'),
    { timeout: 5000 })
  expect(inputs.sort()).toEqual(['one', 'one', 'one', 'two', 'two', 'two'])
  const confirm = (adaptationVariantId: string, revision = 0, enabled = false) => h.inj({ method: 'PUT',
    url: url(main.id, 'compatibility'), payload: { revision, experimentId: experiment.id,
      mainVariantId: 'big', adaptationVariantId, restrictions: ['Short tasks'], rule: { enabled, contains: 'brief' } } })
  const view = async () => (await h.inj({ method: 'GET', url: url(main.id, 'compatibility') })).json()
  const preview = async (text = 'Brief') => (await h.inj({ method: 'POST', url: url(main.id, 'preview'),
    payload: { model: 'claude:small', text, machine: false } })).json()
  expect((await confirm('bad')).statusCode).toBe(422)
  expect((await view()).adaptations).toEqual([])
  const before = await request(main)
  expect((await confirm('small')).statusCode).toBe(200)
  expect((await preview()).reason).toBe('disabled')
  expect(await request(main)).toEqual(before)
  expect((await confirm('small', 0, true)).statusCode).toBe(409)
  expect((await confirm('small', 1, true)).statusCode).toBe(200)
  expect((await view()).adaptations).toMatchObject([{ status: 'verified', model: 'claude:small', restrictions: ['Short tasks'] }])
  expect((await preview('long')).reason).toBe('conditions')
  expect(await preview()).toMatchObject({ selected: { id: light.id, version: 2 }, reason: 'matched' })
  const runs = await h.db.chat.listLabRuns(experiment.id)
  const readRuns = vi.spyOn(h.db.chat, 'listLabRuns').mockResolvedValueOnce(runs.filter(r => r.variantId !== 'small'))
  expect((await preview()).reason).toBe('stale')
  readRuns.mockRestore()
  const settings = await h.db.settings.getSettings(h.U)
  await h.db.settings.saveSettings(h.U, { ...settings, chatInstructions: [...settings.chatInstructions,
    { ...settings.chatInstructions[0]!, id: 'new', text: 'Changed', title: 'Change' }] })
  expect((await view()).adaptations[0].status).toBe('stale')
  await h.db.settings.saveSettings(h.U, settings)
  expect((await preview()).reason).toBe('matched')
  await h.inj({ method: 'PUT', url: '/api/shared-modes/' + light.id,
    payload: { assistantMode: 'chat', instructions: 'Changed', name: 'New', version: 2 } })
  expect(await preview()).toMatchObject({ selected: { id: main.id }, reason: 'stale' })
  expect((await confirm('small', 2, true)).statusCode).toBe(422)
})
