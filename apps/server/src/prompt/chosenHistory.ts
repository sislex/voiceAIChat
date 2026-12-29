import type { PromptMessage, TurnDispatch } from '@voicechat/shared'

export type HistoryMessage = PromptMessage
const RECENT = 6, FOUND = 14, CANDIDATES = 40, PASSAGE_CHARS = 600, MESSAGE_CHARS = 3_000, LIMITS = 12, LIMIT_CHARS = 300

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

const cut = (text: string) => text.length <= MESSAGE_CHARS ? text : text.slice(0, MESSAGE_CHARS * .4) + '\n[…]\n' + text.slice(-MESSAGE_CHARS * .6)

/** Words are compared by their beginning: Russian endings change with the sentence. */
const stems = (text: string) => (text.toLowerCase().replaceAll('ё', 'е').match(/[\p{L}\d]{3,}/gu) ?? []).map(word => word.slice(0, 5))

export interface Passage { index: number; order: number; text: string; own: boolean; words: Map<string, number>; length: number }

/** Paragraphs joined up to a readable size: a decision is one sentence inside a message of many pages. */
function passagesOf(messages: readonly HistoryMessage[]): Passage[] {
  const found: Passage[] = []
  messages.forEach((message, index) => {
    let text = ''
    const push = () => {
      if (text.trim()) {
        const list = stems(text), words = new Map<string, number>()
        for (const word of list) words.set(word, (words.get(word) ?? 0) + 1)
        found.push({ index, order: found.length, text: text.trim(), own: message.role !== 'ai', words, length: list.length })
      }
      text = ''
    }
    for (const line of message.text.split(/\n+/)) {
      if (text && text.length + line.length > PASSAGE_CHARS) push()
      text += (text ? '\n' : '') + line.slice(0, PASSAGE_CHARS * 2)
    }
    push()
  })
  return found
}

/** BM25: a rare word says more than a frequent one, and a long passage gains nothing from its length. */
function findPassages(messages: readonly HistoryMessage[], query: string, limit = FOUND): Passage[] {
  const all = passagesOf(messages), wanted = new Set(stems(query))
  const average = all.reduce((sum, item) => sum + item.length, 0) / (all.length || 1)
  const weights = new Map([...wanted].map(word => {
    const holders = all.filter(item => item.words.has(word)).length
    return [word, Math.log(1 + (all.length - holders + .5) / (holders + .5))] as const
  }))
  const score = (item: Passage) => {
    let sum = 0
    for (const [word, weight] of weights) {
      const count = item.words.get(word)
      if (count) sum += weight * count * 2.2 / (count + 1.2 * (.25 + .75 * item.length / average))
    }
    // Agreements are made in the words of the user; the assistant mostly repeats and proposes.
    return item.own ? sum * 1.5 : sum
  }
  return all.map(item => ({ item, score: score(item) })).filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || b.item.order - a.item.order).slice(0, limit).map(({ item }) => item)
}

const searched = (before: readonly HistoryMessage[]) => before.slice(0, Math.max(0, before.length - 4))
/** More passages than a worker should read: a cheap model picks from them. */
export const historyCandidates = (before: readonly HistoryMessage[], find: string) => findPassages(searched(before), find, CANDIDATES)

/** The earlier messages the dispatcher asked for, in their order and with their own words; of the found ones only the passages that matched. */
export function chooseHistory(before: readonly HistoryMessage[], choice: Pick<TurnDispatch, 'history'> & { find: string }, picked?: Passage[]): HistoryMessage[] {
  if (choice.history === 'none') return []
  const from = Math.max(0, before.length - (choice.history === 'search' ? 4 : RECENT))
  const latest = before.slice(from).map(message => ({ ...message, text: cut(message.text) }))
  if (choice.history !== 'search') return latest
  const taken = new Map<number, string>()
  for (const passage of [...picked ?? findPassages(searched(before), choice.find)].sort((a, b) => a.order - b.order)) {
    const { index, text, own } = passage
    taken.set(index, taken.has(index) ? taken.get(index) + '\n[…]\n' + text : text)
    // A decision is often the short answer to a proposal just before it.
    if (own && index > 0 && before[index]!.text.length < 200 && !taken.has(index - 1)) taken.set(index - 1, cut(before[index - 1]!.text))
  }
  return [...[...taken].sort(([a], [b]) => a - b).map(([index, text]) => ({ ...before[index]!, text })), ...latest]
}
