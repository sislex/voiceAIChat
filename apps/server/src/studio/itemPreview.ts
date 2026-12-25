import { instructionContextId, effectiveChatInstructions, effectiveDisabledContext,
  isWorkspaceAssistantMode, designPromptLines, makeDesignPreviewUrl, type Conversation,
  type StudioBlockPreview, type TurnSnapshotBefore } from '@voicechat/shared'
import { digest, snapshotItems } from '../turnSnapshots.js'
import { redact } from '../operator/operatorMcp.js'
import type { VoiceChatDb } from '../db/database.js'
import { compileContext, taskContextBlock, answerPreferences } from '../prompt/contextBlocks.js'
import { applyRequiredOnly, contextGroup, fixedSources, previewAssembly } from '../prompt/modeAssembly.js'
import { instructionsForMakeTesting, turnChatInstructions } from '../prompt/chatInstructionFilter.js'
import type { Catalog } from './items.js'
import { applicableRules } from './itemConditions.js'
import { sourceOf } from './itemVersions.js'

export async function preview(db: VoiceChatDb, user: string, catalog: Catalog, id: string,
  before?: TurnSnapshotBefore, conversation?: Conversation | null, requested?: string): Promise<StudioBlockPreview> {
  const { mode, group, type, set: raw, builtin } = sourceOf(catalog, id)
  const set = raw && mode ? applicableRules(raw, { mode: conversation?.assistantMode ?? mode.assistantMode,
    ...(conversation ? { hasProject: !!conversation.projectId, hasMachine: !!conversation.execTarget && conversation.execTarget !== 'none' } : {}) }) : raw
  const item = catalog.item(id)!
  const body = catalog.body(id)!
  let key = body.usageId
  let text = body.text
  if (mode && group === 'mode' && key) {
    // Match the attempt's per-item boundaries. Nested skills have separate hashes.
    text = snapshotItems([], set).get(key)?.text ?? null
  } else if (mode && group === 'modeText') {
    key = instructionContextId('shared-mode')
    text = mode.instructions.trim()
  } else if (mode && group === 'shared') {
    const rules = instructionsForMakeTesting([], { assistantMode: mode.assistantMode },
      { name: mode.name, instructions: mode.instructions, capabilities: set, replacesOperatorText: !!set },
      null, null, catalog.builtinText)
    const required = new Set((await db.settings.getSettings(user)).requiredContextItems ?? [])
    const active = effectiveChatInstructions(rules, effectiveDisabledContext(mode.disabled, required))
    const { blocks } = compileContext({ instructions: active, personalization: null, project: null, projectId: null,
      now: new Date(), builtin: catalog.builtinText })
    text = previewAssembly(blocks, fixedSources(required, active, set), mode.blockOrder).text
    key = active.length === 1 ? instructionContextId(active[0]!.id) : undefined
  } else if (type === 'contextBlock' && group !== 'order') {
    const settings = await db.settings.getSettings(user)
    const source = catalog.modeSources.get(requested ?? conversation?.sharedModeId ?? '')
    const selected = requested && catalog.item('mode:builtin:' + requested)
      ? requested as Conversation['assistantMode'] : undefined
    const assistantMode = source?.mode.assistantMode ?? selected ?? conversation?.assistantMode ?? 'workspace'
    if (assistantMode === 'operator' && !source && !catalog.item('mode:builtin:operator')) {
      return { text: null, hash: null, bytes: null, comparison: 'not_recorded' }
    }
    const workspace = isWorkspaceAssistantMode(assistantMode)
    const required = new Set(settings.requiredContextItems ?? [])
    const disabled = effectiveDisabledContext([...(conversation?.disabledContext ?? []), ...(source?.mode.disabled ?? [])], required)
    applyRequiredOnly(disabled, required, settings.chatInstructions)
    const projectId = workspace && !disabled.has('project-binding') ? conversation?.projectId ?? null : null
    const project = projectId && group === 'project' ? await db.projects.getProject(user, projectId) : null
    let taskContext: string | null = null
    if (group === 'task' && projectId && conversation?.taskId && !disabled.has('task-context')) {
      const context = await db.tasks.getTaskChatContext(user, conversation.id)
      const task = await db.tasks.getCiTask(user, projectId, conversation.taskId)
      if (context && task) taskContext = taskContextBlock({ context, description: task.description,
        acceptanceCriteria: task.acceptanceCriteria, designLines: task.designs?.length ?
          designPromptLines(task.designs, makeDesignPreviewUrl) : [] })
    }
    const preferences = conversation ? (await db.settings.getChatSettings(user, conversation.id))?.conversation : undefined
    const shared = source ? { name: source.mode.name, instructions: source.mode.instructions,
      capabilities: source.set, replacesOperatorText: !!source.set } : null
    const rules = instructionsForMakeTesting(settings.chatInstructions,
      { assistantMode, assistantKind: conversation?.assistantKind, disabledContext: [...disabled] },
      shared, null, null, catalog.builtinText)
    const instructions = turnChatInstructions(effectiveChatInstructions(rules, disabled), conversation,
      conversation?.scope === 'kanban' || assistantMode === 'operator')
    const fixed = fixedSources(required, instructions, source?.set)
    const blocks = compileContext({ instructions, project, projectId: project ? projectId : null, taskContext,
      personalization: disabled.has('personalization') ? null : answerPreferences(settings.personalization, workspace, preferences),
      builtin: catalog.builtinText, now: new Date() }).blocks.filter(block => contextGroup(block.itemIds, fixed) === group)
    text = blocks.length ? blocks.map(block => block.text).join('\n\n') : null
    key = blocks.length === 1 && blocks[0]!.itemIds.length === 1 ? blocks[0]!.itemIds[0] : undefined
  } else if (item.tool) {
    text = item.description
    key = catalog.links(id).find(x => x.startsWith('builtinText:'))?.slice('builtinText:'.length)
  } else if (type === 'mcpServer' || group === 'machine' || group === 'order' || type === 'mode') {
    text = null
  }
  if (text === null) return { text: null, hash: null, bytes: null, comparison: 'not_recorded' }
  const visible = redact(text)
  const hash = digest(visible)
  const recorded = key && (!mode || before?.parameters.sharedModeId === undefined || before.parameters.sharedModeId === mode.id)
    ? before?.items.find(entry => entry.id === key) : undefined
  const comparable = builtin || recorded?.source === 'builtin' ? digest(text) : hash
  return { text: visible, bytes: Buffer.byteLength(visible), hash,
    comparison: !recorded ? 'not_recorded' : recorded.hash === comparable ? 'same' : 'changed' }
}
