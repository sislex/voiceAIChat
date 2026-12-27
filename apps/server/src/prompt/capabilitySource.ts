// Where the capabilities of a turn come from, one place for the turn, the context inspector and
// the `capability_load` tool:
// 1. a laboratory draft given for the run's conversation (tune a skill before saving the mode);
// 2. in operator conversations: the set stored in the system operator mode (edited in the Studio, no
//    release), or the built-in set merged with the entries of another shared mode;
// 3. the shared mode applied to the conversation.

import { SISLEXA_OPERATOR_MODE_ID, modeHasCapabilities, type Conversation, type ModeCapabilities, type SharedMode } from '@voicechat/shared'
import { applicableRules } from '../studio/itemConditions.js'
import { OPERATOR_CAPABILITIES } from '../operator/operatorCapabilities.js'

export function shortCapabilityCatalogEnabled(): boolean {
  return process.env.VC_SHORT_CAPABILITY_CATALOG !== 'false'
}

export interface TurnMode {
  sharedModeVersion?: number
  blockOrder?: SharedMode['blockOrder']
  orderRevision?: string
  name: string
  instructions: string
  capabilities?: ModeCapabilities
  /** The capabilities already hold the operator rules: the legacy operator text is not added. */
  replacesOperatorText?: boolean
}

const drafts = new Map<string, ModeCapabilities>()

/** A laboratory run sets the draft before its turn and clears it (null) when the run is over. */
export function setCapabilityDraft(conversationId: string, capabilities: ModeCapabilities | null): void {
  if (capabilities) drafts.set(conversationId, capabilities)
  else drafts.delete(conversationId)
}

/** Entries of `extra` replace entries of `base` with the same id; the dispatcher of `extra` wins when it is on. */
export function mergeCapabilities(base: ModeCapabilities, extra: ModeCapabilities | undefined): ModeCapabilities {
  if (!extra) return base
  const merge = <T extends { id: string }>(left: T[], right: T[]) => [...left.filter(item => !right.some(other => other.id === item.id)), ...right]
  return {
    instructions: merge(base.instructions, extra.instructions), skills: merge(base.skills, extra.skills),
    scenarios: merge(base.scenarios, extra.scenarios), dispatcher: extra.dispatcher.enabled ? extra.dispatcher : base.dispatcher
  }
}

export function turnMode(conversation: Pick<Conversation, 'id' | 'assistantMode'> | null | undefined, mode: SharedMode | null,
  builtins?: import('./builtinItems.js').Builtins): TurnMode | null {
  const draft = conversation ? drafts.get(conversation.id) : undefined
  const raw = resolveMode(conversation, mode, builtins)
  const resolved = raw && {
    ...raw,
    ...(!draft && mode ? { sharedModeVersion: mode.version } : {}),
    ...(raw.capabilities && conversation?.id ? { capabilities: applicableRules(raw.capabilities, {
      mode: conversation.assistantMode,
      ...('projectId' in conversation ? { hasProject: !!conversation.projectId } : {}),
      ...('execTarget' in conversation ? { hasMachine: !!conversation.execTarget && conversation.execTarget !== 'none' } : {})
    }) } : {})
  }
  if (draft?.blockOrder) return { ...(resolved ?? { name: 'Lab', instructions: '' }),
    blockOrder: draft.blockOrder, orderRevision: 'draft:' + draft.blockOrder.join('.') }
  if (resolved && mode && (mode.blockOrder || mode.orderRevision)) return { ...resolved, blockOrder: mode.blockOrder, orderRevision: mode.orderRevision }
  return resolved
}

function resolveMode(conversation: Pick<Conversation, 'id' | 'assistantMode'> | null | undefined, mode: SharedMode | null,
  builtins?: import('./builtinItems.js').Builtins): TurnMode | null {
  const draft = conversation ? drafts.get(conversation.id) : undefined
  if (draft && (!draft.blockOrder || draft.dispatcher.enabled || modeHasCapabilities(draft))) return { name: mode?.name ?? 'Черновик лаборатории', instructions: mode?.instructions ?? '', capabilities: draft, replacesOperatorText: true }
  if (conversation?.assistantMode === 'operator' && OPERATOR_CAPABILITIES) {
    // The system operator mode is edited in the Studio: once it holds a set, that set is the whole
    // truth (an entry removed there is gone), and the built-in one is only the seed for an empty mode.
    const stored = mode?.id === SISLEXA_OPERATOR_MODE_ID && modeHasCapabilities(mode.capabilities) ? mode.capabilities : undefined
    return { name: mode?.name ?? 'Sislexa: оператор', instructions: mode?.instructions ?? '',
      capabilities: stored ?? mergeCapabilities(builtins?.operator(OPERATOR_CAPABILITIES) ?? OPERATOR_CAPABILITIES, mode?.capabilities), replacesOperatorText: true }
  }
  return mode ? { name: mode.name, instructions: mode.instructions, ...(modeHasCapabilities(mode.capabilities) ? { capabilities: mode.capabilities } : {}) } : null
}
