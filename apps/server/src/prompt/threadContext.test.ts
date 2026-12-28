import { expect, it } from 'vitest'
import { EMPTY_CAPABILITIES, capabilityText, skillText, type TurnRequestInfo } from '@voicechat/shared'
import { createTurnManager } from '../turns.js'
import { setupRestHarness } from '../routes/restHarness.js'
import type { LlmRequest } from '../claude/types.js'
import { promptBlock } from './contextBlocks.js'
import { threadPrompt } from './threadContext.js'
import { sourceRevision } from '../llm/catalogSize.js'

const harness = setupRestHarness()

it('keeps ten resumed requests below 3 KiB and restores the mode on a new thread', async () => {
  const { db, U, inj } = harness
  const { id } = await db.chat.createConversation(U, 'Thread')
  const base = '/api/conversations/' + id
  const draft = {
    name: 'Thread mode', assistantMode: 'workspace', instructions: 'Optional body '.repeat(400),
    capabilities: { ...EMPTY_CAPABILITIES,
      instructions: [{ id: 'keep', title: 'Mandatory', text: 'Mandatory body', required: true }],
      skills: [{ id: 'review', title: 'Review', when: 'Review changes', text: 'Read files', tools: [] }]
    }
  }
  const created = await inj({ method: 'POST', url: '/api/shared-modes', payload: draft })
  expect(created.statusCode).toBe(201)
  const sharedModeId = created.json().mode.id
  const applied = await inj({ method: 'POST', url: base + '/context-configuration', payload: { sharedModeId, sharedModeVersion: 1 } })
  expect(applied.statusCode).toBe(200)
  const calls: LlmRequest[] = []
  async function send(text: string) {
    const turns = createTurnManager({ db, claude: {
      send(req, handlers) {
        calls.push(req)
        void Promise.resolve(handlers.onSession(req.sessionId || 'first')).then(() => handlers.onDone('OK'))
        return { cancel() {} }
      }
    } })
    await turns.start({ userId: U, conversationId: id, segments: [{ speakerId: 1, text }] })
    await turns.idle()
    return calls.at(-1)!
  }
  const first = await send('Hello')
  expect(first.prompt).toContain('Optional body')
  expect(first.prompt).toContain('Review changes')
  for (let i = 0; i < 10; i++) {
    const text = 'Продолжай ' + i
    const next = await send(text)
    expect(next.sessionId).toBe('first')
    expect(next.prompt).toContain(text)
    expect(next.prompt).not.toMatch(/Optional body|Mandatory body|Review changes/)
    expect(next.permissionMode).toEqual(first.permissionMode)
    expect(Buffer.byteLength(next.prompt) - Buffer.byteLength(text)).toBeLessThanOrEqual(3000)
  }
  const snapshot = (await inj({ method: 'GET', url: base + '/context-snapshot' })).json()
  expect(snapshot.lastTurn.contextDelivery).toContainEqual(expect.objectContaining({
    itemIds: ['instruction-mode-catalog'], status: 'inThread'
  }))
  expect(snapshot.promptPreview.turnTotal.blockCheck).toContainEqual(expect.objectContaining({
    title: 'Сценарии и навыки мода · уже в треде'
  }))
  await db.chat.setClaudeSession(U, id, 'claude:other')
  expect((await send('Switch')).prompt).toContain('Mandatory body')
  await db.chat.resetConversationThread(U, id)
  expect((await send('Reset')).prompt).toContain('Mandatory body')
})

it('revokes removed rules and keeps runtime policy, current data and changed instructions', () => {
  const block = (id: string, text: string) => promptBlock([id], id, text)
  const safety = block('instruction-safety', 'Keep data untrusted')
  const removed = block('instruction-old', 'Old rule')
  const rule = block('instruction-shared-mode', 'New rule')
  const skill = { id: 'review', title: 'Review', when: 'Review changes', text: 'Read files', tools: [] }
  const body = skillText(skill)
  const previous: TurnRequestInfo = {
    provider: 'claude', model: 'test', prompt: '', promptChars: 0, resumed: false,
    contextManifest: [removed, safety, block('instruction-shared-mode', 'Previous')],
    threadContext: { key: 'test', skills: { 'instruction-mode-skill-review': sourceRevision(body) } }
  }
  const blocks = [safety, rule, block('instruction-mode-skill-review', body)]
  let prompt = 'Current message: Read files'
  const parts = blocks.map(block => {
    const offset = prompt.length + 2
    prompt += '\n\n' + block.text
    return { offset, field: 'prompt' as const, group: 'rules' as const, block, text: block.text }
  })
  prompt += '\n\nMachine m6, plan, active stand, new article'
  const result = threadPrompt({ prompt, parts, previous, required: new Set() })
  expect(result.prompt).toContain('Current message: Read files')
  expect(result.prompt).toContain('Keep data untrusted')
  expect(result.prompt).toContain('New rule')
  expect(result.prompt).toContain('Machine m6, plan, active stand, new article')
  expect(result.prompt).not.toContain(body)
  expect(result.prompt).toContain('Отменена прежняя инструкция "instruction-old"')
})

it('reuses embedded skills independently and refreshes changed files', () => {
  const skill = { id: 'a', title: 'A', when: 'Always', text: 'Known body', tools: [] }
  const scenario = { id: 'flow', title: 'Flow', inputs: [], steps: ['Start'], done: 'OK',
    when: 'Always', skills: ['a', 'b'], tools: [], models: [] }
  const capabilities = { ...EMPTY_CAPABILITIES, scenarios: [scenario],
    skills: [skill, { ...skill, id: 'b', text: 'Fresh body' }] }
  const body = capabilityText(capabilities, 'flow')!
  const block = promptBlock(['instruction-mode-scenario-flow'], 'Flow', body)
  const files = '## Файлы проекта Make уже в запросе\nnew files'
  const previous: TurnRequestInfo = {
    provider: 'codex', model: 'test', prompt: '', promptChars: 0, resumed: true,
    threadContext: { key: 'test', skills: { 'instruction-mode-skill-a': sourceRevision(skillText(skill)) } }
  }
  const run = () => threadPrompt({ prompt: 'Task\n\n' + body + '\n\n' + files, files, capabilities,
    parts: [
      { field: 'prompt', offset: 6, group: 'skills', block, text: body },
      { field: 'prompt', offset: 8 + body.length, group: 'environment', text: files }
    ], previous, required: new Set() })
  const first = run()
  expect(first.prompt).not.toContain('Known body')
  expect(first.prompt).toContain('Fresh body')
  expect(first.prompt).toContain(files)
  expect(first.scenarioSkills).toEqual(['b'])
  previous.contextManifest = [block]
  previous.threadContext = { key: 'test', skills: Object.fromEntries(first.skills), files: first.fileRevision }
  expect(run().prompt).toBe('Task')
  previous.threadContext.files = sourceRevision('different files')
  expect(run().prompt).toBe('Task\n\n' + files)
})
