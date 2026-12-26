import { parseDispatcherAnswer, type StudioRouting } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { knowledgePrompt } from '../studio/knowledge.js'
import { compileContext, promptBlock } from './contextBlocks.js'
import { routingInstruction } from './studioRouting.js'
import {
  blockOrderIssues, CONTEXT_MCP_ITEM_IDS, instructionContextId, REQUIRED_ONLY_CONTEXT_ID,
  type BlockGroup, type BlockOrder, type ChatInstruction, type ModeCapabilities
} from '@voicechat/shared'

export function applyRequiredOnly(disabled: Set<string>, required: ReadonlySet<string>, instructions: readonly ChatInstruction[]) {
  if (!disabled.has(REQUIRED_ONLY_CONTEXT_ID)) return
  for (const id of ['personalization', 'knowledge-mode', 'studio-variables', ...CONTEXT_MCP_ITEM_IDS, ...instructions.map(i => instructionContextId(i.id))]) {
    if (id !== 'mcp-web' && !required.has(id)) disabled.add(id)
  }
}

export function fixedSources(required: Iterable<string>, instructions: readonly ChatInstruction[], capabilities?: ModeCapabilities) {
  const fixed = new Set(required)
  for (const item of instructions) {
    if (item.kind || item.id === 'operator-mode' || item.id === 'make-ui-qa') fixed.add(instructionContextId(item.id))
  }
  for (const item of capabilities?.instructions ?? []) {
    if (item.required) fixed.add(instructionContextId('mode-instruction-' + item.id))
  }
  return fixed
}

export function contextGroup(ids: string[], fixed: ReadonlySet<string>): BlockGroup {
  const id = ids[0] ?? ''
  if (ids.some(key => key.startsWith('instruction-') && fixed.has(key))) return 'rules'
  if (id === 'studio-knowledge') return 'knowledge'
  if (id === 'studio-routing') return 'rules'
  if (id === 'project-binding') return 'project'
  if (id === 'task-context') return 'task'
  if (id === 'personalization') return 'personalization'
  if (id === 'make-context') return 'environment'
  if (/^instruction-mode-(scenario-|skill-|catalog$)/.test(id)) return 'skills'
  return 'instructions'
}

/** Stable within a group. A merged hint is always one indivisible part. */
export function assembleParts<T extends { group: BlockGroup; text: string; field: 'system' | 'prompt'; offset: number }>(
  parts: T[], order?: BlockOrder
) {
  if (order) {
    if (blockOrderIssues(order).length) throw new Error('Invalid stored block order')
    parts.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group))
  }
  const fields = { system: '', prompt: '' }
  for (const part of parts) {
    if (fields[part.field]) fields[part.field] += '\n\n'
    part.offset = fields[part.field].length
    fields[part.field] += part.text
  }
  return fields
}

export function previewAssembly<T extends { itemIds: string[]; text: string }>(
  blocks: T[], fixed: ReadonlySet<string>, order?: BlockOrder
) {
  const parts = blocks.map(block => ({
    field: 'system' as const, group: contextGroup(block.itemIds, fixed), text: block.text, offset: 0, block
  }))
  const { system } = assembleParts(parts, order)
  return { text: system, blocks: parts.map(part => part.block) }
}

export function routeSelection(capabilities: ModeCapabilities, route: StudioRouting, usable: (value: string) => boolean) {
  if (route.next !== 'scenario' && !(route.skills.length && route.next === 'answer')) return null
  return parseDispatcherAnswer(capabilities,
    JSON.stringify({ scenario: route.scenario?.id, skills: route.skills.map(skill => skill.id) }), usable)
}

export function studioDefaults(db: VoiceChatDb, user: string, projectId: string | null,
  disabled: ReadonlySet<string>, task: string | undefined, kbMode: string) {
  if (task === undefined || kbMode !== 'auto' || process.env.VC_STUDIO_KNOWLEDGE !== '1') return null
  return db.kb.studioKnowledge(user, disabled.has('project-binding') ? null : projectId)
    .catch(() => null).then(rows => rows ? knowledgePrompt(rows, task) : '')
}

/** Keep message-dependent blocks in the same manifest and offset table as static ones. */
export function compileModeContext(input: Parameters<typeof compileContext>[0], defaults: string,
  routing?: StudioRouting, runtime?: Parameters<typeof compileContext>[1], variables = '') {
  const base = runtime?.base ?? ''
  const compiled = compileContext(input, runtime && defaults ? { ...runtime, base: base + defaults } : runtime)
  if (defaults) {
    const block = promptBlock(['studio-knowledge'], 'Знания Студии', defaults.slice(2))
    if (!runtime) {
      const prefix = block.text + (compiled.text ? '\n\n' : '')
      compiled.text = prefix + compiled.text
      compiled.offsets = compiled.offsets.map(offset => offset + prefix.length)
    }
    compiled.blocks.unshift(block)
    compiled.offsets.unshift(runtime ? base.length + 2 : 0)
  }
  for (const [id, title, text] of [
    ['studio-routing', 'Маршрутизация', routingInstruction(routing)],
    ['studio-variables', 'Переменные и секреты', variables]
  ] as const) {
    if (!text) continue
    const block = promptBlock([id], title, text.slice(2))
    const separator = runtime || compiled.text ? '\n\n' : ''
    compiled.blocks.push(block)
    compiled.offsets.push(compiled.text.length + separator.length)
    compiled.text += separator + block.text
  }
  return compiled
}
