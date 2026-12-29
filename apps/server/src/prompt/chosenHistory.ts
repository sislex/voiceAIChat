import type { PromptMessage, TurnDispatch } from '@voicechat/shared'

export type HistoryMessage = PromptMessage
const RECENT = 6, FOUND = 4, MESSAGE_CHARS = 3_000, LIMITS = 12, LIMIT_CHARS = 300

/** A direct prohibition or permission change of the user. It reaches every worker whatever the dispatcher chose. */
const LIMIT = /(?<!\p{L})(?:не\s+(?:надо|нужно|трога\p{L}*|меня\p{L}*|измен\p{L}*|удаля\p{L}*|перезапуска\p{L}*|дела\p{L}*|добавля\p{L}*|использ\p{L}*|запуска\p{L}*|выпуска\p{L}*|комм?ит\p{L}*|останавлива\p{L}*|спрашива\p{L}*|пиш\p{L}*)|нельзя|запре[тщ]\p{L}*|никогда|только\s+(?:по|в|на|через|после|если|когда)|теперь\s+можно|больше\s+не|do\s+not|don['’]t|never|must\s+not)(?!\p{L})/iu

export function userLimits(messages: readonly HistoryMessage[]): string[] {
  const found: string[] = []
  // Later words of the user correct the earlier ones, so the latest are kept.
  for (const message of [...messages].reverse()) {
    if (message.role === 'ai') continue
    const parts = message.text.split(/(?<=[.!?;])\s+|\n+/).map(part => part.trim()).filter(part => part.length >= 8 && LIMIT.test(part))
    for (const part of parts.reverse()) {
      const line = part.slice(0, LIMIT_CHARS)
      if (!found.includes(line)) found.push(line)
      if (found.length === LIMITS) return found.reverse()
    }
  }
  return found.reverse()
}

/** Words are compared by their beginning: Russian endings change with the sentence. */
const stems = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\d]{4,}/gu) ?? []).map(word => word.slice(0, 5)))

const cut = (text: string) => text.length <= MESSAGE_CHARS ? text : text.slice(0, MESSAGE_CHARS * .4) + '\n[…]\n' + text.slice(-MESSAGE_CHARS * .6)

/** The earlier messages the dispatcher asked for, in their order and with their own words. */
export function chooseHistory(before: readonly HistoryMessage[], choice: Pick<TurnDispatch, 'history'> & { find: string }): HistoryMessage[] {
  if (choice.history === 'none') return []
  const from = Math.max(0, before.length - (choice.history === 'search' ? 4 : RECENT))
  const taken = new Set(before.slice(from).map((_, index) => from + index))
  if (choice.history === 'search') {
    const wanted = stems(choice.find)
    const scored = before.slice(0, from).map((message, index) => {
      const own = stems(message.text)
      return { index, score: [...wanted].filter(word => own.has(word)).length + (message.role === 'ai' ? 0 : .5) }
    }).filter(item => item.score >= 1).sort((a, b) => b.score - a.score || b.index - a.index).slice(0, FOUND)
    for (const item of scored) {
      taken.add(item.index)
      // A decision is often the short answer to a proposal just before it.
      if (item.index > 0 && before[item.index]!.role !== 'ai' && before[item.index]!.text.length < 200) taken.add(item.index - 1)
    }
  }
  return [...taken].sort((a, b) => a - b).map(index => ({ ...before[index]!, text: cut(before[index]!.text) }))
}
