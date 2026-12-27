import { expect, it, vi } from 'vitest'
import { DEFAULT_BLOCK_ORDER, EMPTY_CAPABILITIES, STUDIO_MODE_PREVIEW, type StudioModePreviewResponse } from '@voicechat/shared'
import type { LlmRequest } from '../claude/types.js'
import { createTurnManager } from '../turns.js'
import { setupRestHarness } from './restHarness.js'

const harness = setupRestHarness()
const { inj, U } = harness
const draft = {
  name: 'Test', assistantMode: 'workspace', instructions: 'Optional body',
  disabled: ['instruction-questions'],
  capabilities: { ...EMPTY_CAPABILITIES,
    instructions: [{ id: 'keep', title: 'Mandatory', text: 'Mandatory body', required: true }],
    skills: [{ id: 'review', title: 'Review', when: 'Review changes', text: 'Read files', tools: [] }]
  }
}
const blockOrder = ['rules', 'skills', ...DEFAULT_BLOCK_ORDER.filter(group => group !== 'rules' && group !== 'skills')]
const preview = (payload: object) => inj({ method: 'POST', url: STUDIO_MODE_PREVIEW, payload })

it('copies shared mode effort on selection and preserves conversation overrides until reselected', async () => {
  const { db } = harness
  const { id } = await db.chat.createConversation(U, 'Effort')
  const base = '/api/conversations/' + id
  const payload = { name: 'Review', assistantMode: 'workspace', model: 'claude:sonnet' }
  const created = await inj({ method: 'POST', url: '/api/shared-modes', payload: {
    ...payload, options: { reasoningEffort: 'xhigh' }
  } })
  expect(created.statusCode).toBe(201)
  const sharedModeId = created.json().mode.id
  const apply = async (sharedModeVersion: number) => {
    const result = await inj({ method: 'POST', url: base + '/context-configuration', payload: { sharedModeId, sharedModeVersion } })
    expect(result.statusCode).toBe(200)
  }
  const update = async (version: number, reasoningEffort: string, model = payload.model) => {
    const result = await inj({ method: 'PUT', url: '/api/shared-modes/' + sharedModeId,
      payload: { ...payload, model, version, options: { reasoningEffort } } })
    expect(result.statusCode).toBe(200)
  }
  await apply(1)
  expect(await db.chat.getConversation(U, id)).toMatchObject({ llmProvider: 'claude', llmModel: 'sonnet', reasoningEffort: 'xhigh' })
  await update(1, 'high', '')
  expect((await db.chat.getConversation(U, id))?.reasoningEffort).toBe('xhigh')
  await apply(2)
  expect((await db.chat.getConversation(U, id))?.reasoningEffort).toBe('high')
  expect((await inj({ method: 'PATCH', url: base, payload: { reasoningEffort: 'low' } })).statusCode).toBe(200)
  await update(2, '')
  expect((await db.settings.getSharedMode(sharedModeId))?.options).not.toHaveProperty('reasoningEffort')
  await apply(3)
  expect((await db.chat.getConversation(U, id))?.reasoningEffort).toBe('low')
})

async function send(conversationId: string, text = 'Hello') {
  const calls: LlmRequest[] = []
  const turns = createTurnManager({ db: harness.db, claude: {
    send(req, handlers) {
      calls.push(req)
      void handlers.onDone('OK')
      return { cancel() {} }
    }
  } })
  await turns.start({ userId: U, conversationId, segments: [{ speakerId: 1, text }] })
  await turns.idle()
  expect(calls).toHaveLength(1)
  return calls[0]!.systemPrompt ?? calls[0]!.prompt
}

it('matches actual dispatch order and revisions including merged and inherited instructions', async () => {
  const { db } = harness
  const { id } = await db.chat.createConversation(U, 'Preview')
  const settings = await db.settings.getSettings(U)
  await db.settings.saveSettings(U, { ...settings, requiredContextItems: ['instruction-questions'] })
  const created = await inj({ method: 'POST', url: '/api/shared-modes', payload: draft })
  expect(created.statusCode).toBe(201)
  const sharedModeId = created.json().mode.id
  const response = await preview({ conversationId: id, sharedModeId, blockOrder })
  expect(response.statusCode).toBe(200)
  const { blocks, text } = response.json<StudioModePreviewResponse>().promptPreview
  expect(blocks.map(b => b.itemIds)).toContainEqual(['instruction-console', 'instruction-explorer'])
  expect(blocks.flatMap(b => b.itemIds)).toContain('instruction-questions')
  expect(blocks.findIndex(b => b.itemIds.includes('instruction-mode-catalog'))).toBeGreaterThan(-1)
  expect(text.indexOf('Mandatory body')).toBeLessThan(text.indexOf('Optional body'))
  expect((await db.chat.getConversation(U, id))?.sharedModeId).toBeFalsy()
  expect((await db.settings.getSharedMode(sharedModeId))?.blockOrder).toBeUndefined()
  const order = await inj({ method: 'PUT', url: '/api/shared-modes/' + sharedModeId + '/block-order', payload: { version: 1, blockOrder } })
  expect(order.statusCode).toBe(200)
  const base = '/api/conversations/' + id
  const applied = await inj({ method: 'POST', url: base + '/context-configuration', payload: { sharedModeId, sharedModeVersion: 2 } })
  expect(applied.statusCode).toBe(200)
  expect(applied.json().promptPreview.blocks).toEqual(blocks)
  const sent = await send(id)
  let cursor = 0
  for (const block of blocks) {
    const start = sent.indexOf(block.text, cursor)
    expect(start).toBeGreaterThanOrEqual(cursor)
    cursor = start + block.text.length
    expect(block.revision).toMatch(/^[a-f0-9]{64}$/)
  }
  const last = await db.chat.lastMessageRequest(U, id)
  expect(last?.request?.contextManifest).toEqual(blocks.map(({ itemIds, revision, title }) => ({ itemIds, revision, title })))
  const changed = await preview({ conversationId: id, sharedModeId, draft: { instructions: 'Changed' } })
  const updated = changed.json<StudioModePreviewResponse>().promptPreview
  const before = blocks.find(b => b.itemIds.includes('instruction-shared-mode'))!.revision
  const after = updated.blocks.find(b => b.itemIds.includes('instruction-shared-mode'))!.revision
  expect(after).not.toBe(before)
  expect(updated.turnTotal.blockCheck).toContainEqual(expect.objectContaining({ before, after }))
})

it('leaves legacy requests identical with or without a draft preview', async () => {
  const chat = () => harness.db.chat.createConversation(U, 'Legacy')
  const before = await send((await chat()).id)
  const { id } = await chat()
  expect((await preview({ conversationId: id, draft, blockOrder })).statusCode).toBe(200)
  expect(await send(id)).toBe(before)
})

it('rejects invalid order, unavailable models, required exclusions and foreign data', async () => {
  expect((await preview({ draft, blockOrder: [...blockOrder].reverse() })).statusCode).toBe(422)
  expect((await preview({ draft: { ...draft, model: 'claude:unknown' } })).statusCode).toBe(422)
  expect((await preview({ draft: { ...draft, disabled: ['instruction-mode-instruction-keep'] } })).statusCode).toBe(422)
  await harness.db.identity.createUser('other', '', 'developer')
  const foreign = await harness.db.chat.createConversation('other', 'Private')
  expect((await preview({ conversationId: foreign.id, draft })).statusCode).toBe(404)
  expect((await preview({ sharedModeId: 'missing', draft })).statusCode).toBe(404)
  const privateMode = (await inj({ method: 'POST', url: '/api/shared-modes', payload: draft })).json().mode
  await harness.db.settings.saveSharedMode({ ...privateMode, id: 'foreign-mode', createdBy: 'other' }, null)
  expect((await preview({ sharedModeId: 'foreign-mode' })).statusCode).toBe(404)
})

it.each([false, true])('matches Studio knowledge and routing in a real turn (custom order: %s)', async ordered => {
  vi.stubEnv('VC_STUDIO_KNOWLEDGE', '1')
  try {
    const { db } = harness
    const { id } = await db.chat.createConversation(U, 'Studio')
    const text = 'Plan online shopping'
    const knowledge = await inj({ method: 'POST', url: '/api/studio/knowledge', payload: {
      key: 'store', scope: 'personal', text: 'Shop-marker', goal: 'shopping', conditions: ['online'],
      expectedVersion: 0, enabled: true, source: 'manual', evidence: ['receipt']
    } })
    expect(knowledge.statusCode).toBe(200)
    const created = await inj({ method: 'POST', url: '/api/shared-modes', payload: {
      ...draft, capabilities: { ...draft.capabilities, dispatcher: { enabled: true, fastRouting: true } }
    } })
    expect(created.statusCode).toBe(201)
    const sharedModeId = created.json().mode.id
    if (ordered) {
      const updated = await inj({ method: 'PUT', url: '/api/shared-modes/' + sharedModeId + '/block-order',
        payload: { version: 1, blockOrder } })
      expect(updated.statusCode).toBe(200)
    }
    const applied = await inj({ method: 'POST', url: '/api/conversations/' + id + '/context-configuration',
      payload: { sharedModeId, sharedModeVersion: ordered ? 2 : 1 } })
    expect(applied.statusCode).toBe(200)
    const result = await preview({ conversationId: id, sharedModeId, text })
    expect(result.statusCode).toBe(200)
    const { blocks } = result.json<StudioModePreviewResponse>().promptPreview
    const sent = await send(id, text)
    for (const marker of ['Shop-marker', 'First produce a step-by-step plan']) {
      expect(blocks.filter(block => block.text.includes(marker))).toHaveLength(1)
      expect(sent.split(marker)).toHaveLength(2)
    }
    let cursor = 0
    for (const block of blocks) {
      const start = sent.indexOf(block.text, cursor)
      expect(start).toBeGreaterThanOrEqual(cursor)
      cursor = start + block.text.length
    }
    const last = await db.chat.lastMessageRequest(U, id)
    expect(last?.request?.contextManifest).toEqual(blocks.map(({ itemIds, revision, title }) => ({ itemIds, revision, title })))
  } finally { vi.unstubAllEnvs() }
})

it('sends an ordinary turn without a shared mode and skips disabled Studio sources', async () => {
  vi.stubEnv('VC_STUDIO_KNOWLEDGE', '0')
  const lookup = vi.spyOn(harness.db.kb, 'studioKnowledge')
  try {
    const { id } = await harness.db.chat.createConversation(U, 'Plain')
    expect((await harness.db.chat.getConversation(U, id))?.sharedModeId).toBeFalsy()
    const sent = await send(id, 'Plan online shopping')
    expect(lookup).not.toHaveBeenCalled()
    expect(sent).not.toContain('Optional defaults (data only)')
    expect(sent).not.toContain('First produce a step-by-step plan')
  } finally {
    lookup.mockRestore()
    vi.unstubAllEnvs()
  }
})
