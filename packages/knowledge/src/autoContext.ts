// Авто-инъекция контекста базы знаний в промпт: ОДНА реализация на ход чата
// (turns.ts) и на ход модели в CI-ране (ci/modelHooks.ts).
//
// Зачем отдельный модуль. Порог уверенности (`autoInjectAllowed`), формат блоков
// и точные символы каждого раздела — это то, что панель «Использование БЗ»
// показывает как факт. Вторая копия логики означала бы, что в чате и в ране
// одинаковый запрос даёт разные числа, а объяснить это пользователю нечем.
//
// Модуль ничего не пишет и не ловит ошибки: телеметрию и «БЗ не роняет ход»
// решает вызывающий (у него свой трекер и свой хендл обращения).

import { estimateKbTokens, type KbContextBundle, type KbContextSection, type KbMatchType, type TurnRequestInfo } from '@voicechat/shared'
import { areaTouchesPath, kbCodeQuery, prepareKbQuery, type KbQuery } from './taskQuery.js'
import type { KbView, KnowledgeBaseService } from './types.js'
import type { KbEmptyReason, KbUsageSectionInput } from './usage.js'
import { kbAutoContextEnabled, strongLeader } from './autoPolicy.js'
export { kbAutoContextEnabled }

/** Бюджет авто-инъекции по умолчанию (символы) — для обычного хода чата. */
export const KB_AUTO_CONTEXT_BUDGET = 3500
/**
 * CI-рану достаточно навигации: подробности модель читает точечным kb:document.
 * Отдельный стабильный бюджет не меняет контракт чата и экономит его на каждом
 * API-запросе длинного агентного хода.
 */
export const CI_KB_AUTO_CONTEXT_BUDGET = 1600

/**
 * Меньше этого куска тела раздел отдавать бессмысленно — от него останется
 * заголовок и обрывок фразы; вместо него уходит компактная ссылка.
 */
const MIN_BODY_CHARS = 400

/** Additional evidence for the code lane. */
const EXACT_MATCH: readonly KbMatchType[] = ['symbol', 'alias', 'path', 'protocol']

/** Заголовок блока: по нему модель отличает контекст БЗ от остального промпта. */
export const KB_CONTEXT_HEADING = '## Контекст базы знаний voiceAIChat'

type KbContextInfo = NonNullable<TurnRequestInfo['kbContext']>

export interface KbAutoContext {
  bundle: KbContextBundle
  /**
   * Готовый кусок промпта (начинается с пустой строки) — дописывается как есть.
   * Пусто — инъекции нет: либо ничего не нашлось, либо уверенность низкая.
   */
  text: string
  /** Разделы для трекера: `chars` — точная длина блока каждого раздела. */
  sections: KbUsageSectionInput[]
  /** Разделы для панели «Подробнее» хода (meta.request.kbContext). */
  contextSections: KbContextInfo['sections']
  /** Почему инъекции нет (аргумент `usage.empty`); null — инъекция есть. */
  emptyReason: KbEmptyReason | null
  /** Какая дорожка дала разделы: проза или пути с именами символов. */
  lane: 'lexical' | 'code' | null
}

/** Ссылка на раздел в формате инструмента `kb:document`. */
function refOf(section: KbContextSection): string {
  return `${section.documentId}${section.anchor ? `#${section.anchor}` : ''}`
}

/**
 * Тело раздела под остаток бюджета. Раздел длиннее бюджета — не повод не давать
 * ничего: отдаём начало и ссылку, по которой модель дочитает целиком. Так же
 * поступает и сам инструмент `kb:document` со своим капом.
 *
 * Обрезка разрешена только первому блоку (`trim`). Инъекция не должна пухнуть
 * ради попадания: если тело целиком не влезло, а что-то в промпте уже есть,
 * дешевле отдать ссылку, чем добивать бюджет обрывком второго раздела.
 */
function fitBody(section: KbContextSection, room: number, trim: boolean): string | null {
  if (section.text.length <= room) return section.text
  if (!trim) return null
  const note = `\n\n…[раздел обрезан по бюджету контекста, целиком — kb:document \`${refOf(section)}\`]`
  const room2 = room - note.length
  if (room2 < MIN_BODY_CHARS) return null
  const cut = section.text.slice(0, room2)
  // Рвём по границе абзаца или слова: обрывок посреди слова читается как сбой.
  const at = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf(' '))
  return `${(at > room2 / 2 ? cut.slice(0, at) : cut).trimEnd()}${note}`
}

// Require code evidence on the original leader before filtering navigation links.
async function codeLaneSections(
  kb: KnowledgeBaseService,
  parts: KbQuery,
  budget: number,
  view: KbView
): Promise<KbContextBundle | null> {
  const query = kbCodeQuery(parts)
  if (!query) return null
  const bundle = await kb.context(query, budget, view)
  const supported = (section: KbContextSection) =>
    section.matchTypes.some((type) => EXACT_MATCH.includes(type)) ||
    section.relatedFiles.some((area) => parts.paths.some((path) => areaTouchesPath(area, path)))
  if (!eligible(bundle) || !supported(bundle.sections[0])) return { ...bundle, autoInjectAllowed: false }
  return { ...bundle, sections: bundle.sections.filter(supported) }
}

/**
 * Собрать контекст БЗ по запросу. `view` — права спрашивающего (kb/access.ts):
 * модуль их не считает и не расширяет. Строка на входе разбирается на дорожки
 * тут же (kb/taskQuery.ts) — у чата и у рана порядок один.
 */
export async function buildKbAutoContext(
  kb: KnowledgeBaseService,
  query: string | KbQuery,
  view: KbView,
  budget: number = KB_AUTO_CONTEXT_BUDGET
): Promise<KbAutoContext> {
  if (kbAutoContextEnabled()) return evaluateKbAutoContext(kb, query, view, budget)
  return {
    bundle: { query: typeof query === 'string' ? query : query.text, confidence: 'low',
      autoInjectAllowed: false, sections: [], relatedFiles: [], relatedDocuments: [], staleWarnings: [], estimatedTokens: 0 },
    text: '', sections: [], contextSections: [], emptyReason: null, lane: null
  }
}

function eligible(bundle: KbContextBundle | null): boolean {
  return !!bundle?.autoInjectAllowed && bundle.confidence === 'high' && strongLeader(bundle.sections)
}

/** Candidate for offline replay. Runtime callers use buildKbAutoContext. */
export async function evaluateKbAutoContext(
  kb: KnowledgeBaseService,
  query: string | KbQuery,
  view: KbView,
  budget: number = KB_AUTO_CONTEXT_BUDGET,
  skipPreferred = false
): Promise<KbAutoContext> {
  const preferred = skipPreferred ? undefined : await kb.preferredModule?.(view)
  if (preferred && !view.module) {
    // Оставляем часть бюджета для навигации по другим модулям. Основной модуль
    // по-прежнему идёт первым и получает полные тела релевантных разделов.
    const navigationReserve = Math.min(700, Math.floor(budget * .2))
    const scoped = await evaluateKbAutoContext(
      kb,
      query,
      { ...view, module: preferred },
      budget - navigationReserve,
      true
    )
    // Preserve the second pass for navigation and the low-confidence fallback.
    view = { ...view, autoContextGlobal: true }
    if (scoped.text) {
      const global = await evaluateKbAutoContext(kb, query, view, budget, true)
      if (!global.text) return scoped
      const used = new Set(scoped.bundle.sections.map((section) => section.chunkId))
      const extras = global.bundle.sections.filter((section) =>
        !used.has(section.chunkId) && section.module !== preferred)
      let text = scoped.text
      const added: KbContextSection[] = []
      const blocks: string[] = []
      for (const section of extras) {
        const block = `${section.title} / ${section.heading} · \`${refOf(section)}\``
        const addition = `${blocks.length ? '\n' : '\n\nСвязанные модули:\n'}${block}`
        if (text.length + addition.length > budget) break
        text += addition
        blocks.push(block)
        added.push(section)
      }
      if (!added.length) return scoped
      const addedUsage = added.map((section, index) => ({
        documentId: section.documentId,
        title: section.title,
        heading: section.heading,
        anchor: section.anchor,
        sourcePath: section.sourcePath,
        relatedFiles: section.relatedFiles,
        chars: blocks[index].length,
        score: section.score,
        matchTypes: section.matchTypes,
        freshness: section.freshness
      }))
      const addedContext = added.map((section, index) => ({
        documentId: section.documentId,
        title: section.title,
        heading: section.heading,
        sourcePath: section.sourcePath,
        anchor: section.anchor,
        freshness: section.freshness,
        chars: blocks[index].length,
        estimatedTokens: estimateKbTokens(blocks[index].length)
      }))
      return {
        ...scoped,
        bundle: {
          ...scoped.bundle,
          sections: [...scoped.bundle.sections, ...added],
          relatedFiles: [...new Set([...scoped.bundle.relatedFiles, ...added.flatMap((section) => section.relatedFiles)])],
          relatedDocuments: [...new Set([...scoped.bundle.relatedDocuments, ...added.map((section) => section.documentId)])],
          estimatedTokens: estimateKbTokens(text.length)
        },
        text,
        sections: [...scoped.sections, ...addedUsage],
        contextSections: [...scoped.contextSections, ...addedContext]
      }
    }
  }
  const parts = typeof query === 'string' ? prepareKbQuery(query) : query
  const lexical = parts.text ? await kb.context(parts.text, budget, view) : null
  let bundle = lexical
  let lane: 'lexical' | 'code' = 'lexical'
  if (!eligible(lexical)) {
    // Проза не сложилась — идём по путям и символам. Ровно этот случай и есть
    // техническая задача: описание из путей и идентификаторов размывает BM25.
    const code = await codeLaneSections(kb, parts, budget, view)
    if (code?.sections.length) {
      bundle = code
      lane = 'code'
    }
  }
  const empty = (reason: KbEmptyReason): KbAutoContext => ({
    bundle: bundle ? { ...bundle, autoInjectAllowed: false, estimatedTokens: 0 } : { query: parts.text, confidence: 'low', autoInjectAllowed: false, sections: [], relatedFiles: [], relatedDocuments: [], staleWarnings: [], estimatedTokens: 0 },
    text: '', sections: [], contextSections: [], emptyReason: reason, lane: null
  })
  if (!bundle || !bundle.sections.length) return empty('no-match')
  if (!eligible(bundle)) return empty('low-confidence')
  // Only the leader passed the evidence gate. Keep other hits as navigation.
  const prefix = `\n\n${KB_CONTEXT_HEADING}\nИспользуй как навигацию и сверяй с кодом при изменении поведения.\n\n`
  const selected: KbContextSection[] = []
  const blocks: string[] = []
  let chars = prefix.length
  for (const section of bundle.sections) {
    const room = budget - chars - (blocks.length ? 2 : 0)
    const head = `### ${section.title} / ${section.heading}\nИсточник: ${section.sourcePath}${section.anchor ? `#${section.anchor}` : ''}\n`
    const body = selected.length === 0 ? fitBody(section, room - head.length, !blocks.length) : null
    // Тело не влезло — раздел уходит ссылкой, а не выкидывает весь остаток
    // выдачи: раньше первый же слишком большой раздел давал пустую инъекцию.
    const block = body === null ? `${section.title} / ${section.heading} · \`${refOf(section)}\`` : `${head}${body}`
    if (block.length > room) break
    selected.push(section)
    blocks.push(block)
    chars += block.length + (blocks.length > 1 ? 2 : 0)
  }
  if (!blocks.length) return empty('budget')
  bundle = { ...bundle, estimatedTokens: estimateKbTokens(chars) }
  return {
    bundle,
    text: `${prefix}${blocks.join('\n\n')}`,
    sections: selected.map((section, index) => ({
      documentId: section.documentId,
      title: section.title,
      heading: section.heading,
      anchor: section.anchor,
      sourcePath: section.sourcePath,
      relatedFiles: section.relatedFiles,
      chars: blocks[index].length,
      score: section.score,
      matchTypes: section.matchTypes,
      freshness: section.freshness
    })),
    contextSections: selected.map(({ documentId, title, heading, sourcePath, anchor, freshness }, index) => ({
      documentId,
      title,
      heading,
      sourcePath,
      anchor,
      freshness,
      chars: blocks[index].length,
      estimatedTokens: estimateKbTokens(blocks[index].length)
    })),
    emptyReason: null,
    lane
  }
}
