// Where the capabilities of a turn come from, one place for the turn, the context inspector and
// the `capability_load` tool:
// 1. a laboratory draft given for the run's conversation (tune a skill before saving the mode);
// 2. the built-in operator set merged with the shared mode's own entries, in operator conversations;
// 3. the shared mode applied to the conversation.

import { modeHasCapabilities, type Conversation, type ModeCapabilities, type SharedMode } from '@voicechat/shared'
import { OPERATOR_CAPABILITIES } from '../operator/operatorCapabilities.js'

export interface TurnMode {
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

export function turnMode(conversation: Pick<Conversation, 'id' | 'assistantMode'> | null | undefined, mode: SharedMode | null): TurnMode | null {
  const draft = conversation ? drafts.get(conversation.id) : undefined
  if (draft) return { name: mode?.name ?? 'Черновик лаборатории', instructions: mode?.instructions ?? '', capabilities: draft, replacesOperatorText: true }
  if (conversation?.assistantMode === 'operator' && OPERATOR_CAPABILITIES) {
    return { name: mode?.name ?? 'Sislexa: оператор', instructions: mode?.instructions ?? '',
      capabilities: mergeCapabilities(OPERATOR_CAPABILITIES, mode?.capabilities), replacesOperatorText: true }
  }
  return mode ? { name: mode.name, instructions: mode.instructions, ...(modeHasCapabilities(mode.capabilities) ? { capabilities: mode.capabilities } : {}) } : null
}
