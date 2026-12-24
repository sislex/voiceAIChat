import { describe, expect, it } from 'vitest'
import { capabilityInstructions, parseModeCapabilities } from '@voicechat/shared'
import { OPERATOR_TOOL_POLICY } from '@voicechat/shared'
import { OPERATOR_CAPABILITY_SET } from './operatorCapabilities.js'

describe('operator capability set', () => {
  it('is a valid set: the editor rules accept it unchanged', () => {
    const parsed = parseModeCapabilities(OPERATOR_CAPABILITY_SET)
    expect(parsed).toEqual({ ok: true, value: OPERATOR_CAPABILITY_SET })
  })

  it('names only tools that exist', () => {
    const known = new Set([...Object.keys(OPERATOR_TOOL_POLICY), 'machine_stands', 'release_deploy', 'release_list', 'prod_status',
      'kanban_task_create', 'kanban_operator_queue', 'kanban_run_get', 'kanban_run_log', 'kanban_run_retry', 'kanban_task_restart_development', 'kanban_interaction_answer'])
    const named = [...OPERATOR_CAPABILITY_SET.skills, ...OPERATOR_CAPABILITY_SET.scenarios].flatMap(item => item.tools)
    expect(named.filter(tool => !known.has(tool))).toEqual([])
  })

  it('keeps the every-turn part several times shorter than the full set', () => {
    const turn = capabilityInstructions(OPERATOR_CAPABILITY_SET, 'Sislexa: оператор').map(item => item.text ?? '').join('\n').length
    expect(turn).toBeLessThan(JSON.stringify(OPERATOR_CAPABILITY_SET).length / 2)
  })
})
