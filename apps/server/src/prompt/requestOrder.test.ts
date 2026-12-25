import { expect, it } from 'vitest'
import { DEFAULT_BLOCK_ORDER, EMPTY_CAPABILITIES, buildConversationPromptWithin, type BlockOrder } from '@voicechat/shared'
import { requestLayout } from './requestOrder.js'
import { promptBlock } from './contextBlocks.js'
import { buildStageSnapshot, requestBlocks } from '../turnStageSnapshots.js'
import { TurnStages } from '../turnStages.js'
import { replayInput } from '../lab/stageReplay.js'

const swapped: BlockOrder = DEFAULT_BLOCK_ORDER.map(group =>
  group === 'task' ? 'project' : group === 'project' ? 'task' : group)

function render(order?: BlockOrder, textOnly = false) {
  const history = 'Earlier 🙂'
  const conversation = history + '\n\nNow'
  const base = textOnly ? 'System' : 'Task\n\n' + conversation
  const blocks = [promptBlock(['project-binding'], 'Project', 'Проект'),
    promptBlock(['task-context'], 'Task', 'Ticket'), promptBlock(['instruction-safe'], 'Safety', 'R'.repeat(11264))]
  const compiled = { blocks, offsets: [] as number[], text: base }
  for (const block of blocks) {
    compiled.offsets.push(compiled.text.length + 2)
    compiled.text += '\n\n' + block.text
  }
  const end = compiled.text.length
  const layout = requestLayout({ prompt: compiled.text, conversation, history, marker: 'Task', textOnly,
    compiled, base, prefixEnd: base.length, knowledgeStart: base.length, fixed: new Set(['instruction-safe']),
    webRule: '', afterFiles: end, afterMakeRules: end, beforePlan: end, afterPlan: end, afterPreflight: end,
    afterEnvironment: end, beforeTail: end, conversationEnd: conversation.length, order })
  const manifest = requestBlocks(layout.system, layout.prompt, compiled, undefined, layout.parts)
  return { ...layout, manifest }
}

it('preserves both legacy wire strings and isolates system content for text-only turns', () => {
  const suffix = '\n\nПроект\n\nTicket\n\n' + 'R'.repeat(11264)
  expect(render().prompt).toBe('Task\n\nEarlier 🙂\n\nNow' + suffix)
  expect(render(undefined, true)).toMatchObject({ system: 'System' + suffix, prompt: 'Earlier 🙂\n\nNow' })
  const split = render(swapped, true)
  expect(split.prompt).toBe('Earlier 🙂\n\nNow')
  expect(split.system).toBe('System\n\n' + 'R'.repeat(11264) + '\n\nTicket\n\nПроект')
})

it('moves groups without changing revisions and replays UTF-8 byte ranges', () => {
  const a = render(DEFAULT_BLOCK_ORDER)
  const b = render(swapped)
  expect(b.prompt).toBe('R'.repeat(11264) + '\n\nTicket\n\nПроект\n\nEarlier 🙂\n\nTask\n\nNow')
  const revisions = (value: typeof a) => value.manifest.filter(item => item.revision).map(item => item.revision)
  expect(revisions(b)).toEqual([revisions(a)[0], revisions(a)[2], revisions(a)[1]])
  for (const item of b.manifest) {
    const data = Buffer.from(b.prompt).subarray(item.offset, item.offset + item.bytes)
    if (item.group === 'project') expect(data.toString()).toBe('Проект')
  }
  const stages = new TurnStages('c', 't', async () => {}, () => {})
  const snapshot = buildStageSnapshot({ ...stages.begin('model').row, status: 'completed' }, { input: a.prompt, output: 'ok',
    blocks: a.manifest, orderRevision: 'v1', blockOrder: DEFAULT_BLOCK_ORDER })
  expect(snapshot).toMatchObject({ orderRevision: 'v1', kind: 'model' })
  expect(replayInput(snapshot ?? null, { ...EMPTY_CAPABILITIES, blockOrder: swapped })).toMatchObject({ prompt: b.prompt })
})

it('identifies the retained history without matching repeated message text', () => {
  let history = ''
  const text = buildConversationPromptWithin([{ role: 'u1', text: 'repeat' }, { role: 'u1', text: 'repeat' }],
    1000, { onHistory: value => { history = value } })
  expect(history).toBe('Пользователь: repeat')
  expect(text).toBe(history + '\n\nПользователь: repeat')
})
