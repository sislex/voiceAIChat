import { CONDITION_MODES, validItemCondition, type ModeCapabilities } from '@voicechat/shared'
import { z } from 'zod'

export const conditionRequest = z.object({
  context: z.object({ mode: z.enum(CONDITION_MODES).optional(),
    hasProject: z.boolean().optional(), hasMachine: z.boolean().optional() }).strip()
}).strict()

export function checkCondition(condition: unknown, context: Record<string, unknown>) {
  if (condition === undefined) return { status: 'matched', applies: true, reason: 'unconditional' }
  if (!validItemCondition(condition)) return { status: 'invalid', applies: false, reason: 'invalid_condition' }
  const { variable, operator, value, action } = condition
  if (!Object.hasOwn(context, variable) || context[variable] == null) {
    return { status: 'not_applicable', applies: false, variable, reason: 'missing_variable' }
  }
  const matched = (context[variable] === value) === (operator === 'eq')
  const applies = matched === (action === 'include')
  return { status: matched ? 'matched' : 'not_matched', applies, action, variable,
    reason: !matched ? 'value_mismatch' : applies ? 'included' : 'excluded' }
}

export function applicableRules(set: ModeCapabilities, context: Record<string, unknown>) {
  if (!set.instructions.some(rule => rule.condition)) return set
  return { ...set, instructions: set.instructions.filter(rule => checkCondition(rule.condition, context).applies) }
}
