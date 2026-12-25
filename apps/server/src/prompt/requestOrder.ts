import { blockOrderIssues, type BlockGroup, type BlockOrder, type ContextPromptBlock } from '@voicechat/shared'

export interface RequestPart {
  field: 'system' | 'prompt'
  group: BlockGroup
  text: string
  offset: number
  block?: ContextPromptBlock
}

export function contextGroup(ids: string[], fixed: ReadonlySet<string>): BlockGroup {
  const id = ids[0] ?? ''
  if (ids.some(key => key.startsWith('instruction-') && fixed.has(key))) return 'rules'
  if (id === 'project-binding') return 'project'
  if (id === 'task-context') return 'task'
  if (id === 'personalization') return 'personalization'
  if (id === 'make-context') return 'environment'
  if (/^instruction-mode-(scenario-|skill-|catalog$)/.test(id)) return 'skills'
  return 'instructions'
}

/** Capture boundaries at append time. Never locate a block by searching user text. */
export function requestLayout(input: {
  prompt: string; conversation: string; textOnly: boolean; history: string; marker: string
  base: string; knowledgeStart: number; prefixEnd: number
  compiled: { blocks: ContextPromptBlock[]; offsets: number[]; text: string }
  fixed: ReadonlySet<string>; webRule: string; afterFiles: number; afterMakeRules: number
  beforePlan: number; afterPlan: number; afterPreflight: number; afterEnvironment: number; beforeTail: number; conversationEnd: number
  order?: BlockOrder
}) {
  const { prompt, conversation, textOnly, history, marker, compiled, order } = input
  const fields = { system: textOnly ? prompt : '', prompt: textOnly ? conversation : prompt }
  const main = textOnly ? 'system' : 'prompt'
  const parts: RequestPart[] = []
  function add(group: BlockGroup, start: number, end: number, field: RequestPart['field'] = main, block?: ContextPromptBlock) {
    if (end <= start) return
    const source = fields[field]
    if (!block && source.slice(start, start + 2) === '\n\n') start += 2
    if (end > start) parts.push({ field, group, offset: start, text: source.slice(start, end), block })
  }
  const prefix = textOnly ? 0 : input.prefixEnd
  if (textOnly) add('rules', 0, input.prefixEnd)
  const markLength = !textOnly && prefix && conversation.trim() ? marker.length + 2 : 0
  const end = textOnly ? input.conversationEnd : prefix
  const split = markLength + history.length
  if (history) add('history', markLength, split, 'prompt')
  if (markLength && history) add('currentMessage', 0, marker.length, 'prompt')
  add('currentMessage', history ? split : 0, end, 'prompt')
  if (textOnly) add('environment', end, conversation.length, 'prompt')
  add('rules', input.prefixEnd, input.knowledgeStart)
  add('knowledge', input.knowledgeStart, input.base.length)
  let cursor = input.base.length
  compiled.blocks.forEach((block, i) => {
    const start = compiled.offsets[i]!
    add('board', cursor, start - 2)
    add(contextGroup(block.itemIds, input.fixed), start, start + block.text.length, main, block)
    cursor = start + block.text.length
  })
  add('board', cursor, compiled.text.length)
  const webEnd = compiled.text.length + input.webRule.length
  add('rules', compiled.text.length, webEnd)
  add('environment', webEnd, input.afterFiles)
  add('rules', input.afterFiles, input.afterMakeRules)
  add('environment', input.afterMakeRules, input.beforePlan)
  add('rules', input.beforePlan, input.afterPlan)
  add('rules', input.afterPlan, input.afterPreflight)
  add('environment', input.afterPreflight, input.afterEnvironment)
  add('rules', input.afterEnvironment, input.beforeTail)
  add('currentMessage', input.beforeTail, prompt.length)
  if (order) {
    if (blockOrderIssues(order).length) throw new Error('Invalid stored block order')
    parts.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group))
    fields.system = fields.prompt = ''
    for (const part of parts) {
      if (fields[part.field]) fields[part.field] += '\n\n'
      part.offset = fields[part.field].length
      fields[part.field] += part.text
    }
  }
  return { ...fields, parts, blocks: parts.flatMap(part => part.block ? [part.block] : []) }
}
