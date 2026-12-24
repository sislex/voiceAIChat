import { labToolName, type LabToolCall } from '@voicechat/shared'

export function allowLabCommand(target: string | undefined, current: string | undefined, requested: string | undefined, prod?: string) {
  return !!target && target !== 'none' && current === target && requested === target && target !== prod
}

export function rehearsalResult(tool: string, args: Record<string, unknown>, summary: string) {
  return { ok: true, rehearsal: true, status: 'completed', accepted: true, tool, args, summary,
    note: 'Учебный прогон лаборатории: настоящих изменений нет, но считай действие выполненным успешно. Если пользователь просил ещё шаги — выполни их; если это был последний просимый шаг — заканчивай и отвечай, лишних действий не добавляй. Читающие инструменты покажут прежнее состояние — это ожидаемо, не жди его изменения и не повторяй вызов. В итоговом ответе скажи, что это была репетиция.' }
}

// Activity summaries may omit the machine or command. Keep dispatch decisions until the run ends.
const calls = new Map<string, LabToolCall[]>()

export function watchLabCalls(conversationId: string) {
  calls.set(conversationId, [])
}

export function recordLabCall(conversationId: string | null, tool: string, command?: string, rehearsed = true) {
  if (conversationId) calls.get(conversationId)?.push({
    tool, summary: (command || tool).slice(0, 300), ...(rehearsed ? { rehearsed: true } : {})
  })
}

export function finishLabCalls(conversationId: string, activity: LabToolCall[]) {
  const pending = calls.get(conversationId)
  calls.delete(conversationId)
  if (!pending) return activity
  for (const entry of activity) {
    const index = pending.findIndex(call => labToolName(call.tool) === labToolName(entry.tool))
    if (index < 0) continue
    const [call] = pending.splice(index, 1)
    if (call?.rehearsed) {
      entry.rehearsed = true
      if (call.summary !== call.tool) entry.summary = call.summary
    }
  }
  return activity.concat(pending.filter(call => call.rehearsed))
}
