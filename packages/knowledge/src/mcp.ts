import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { KB_GAPS_HINT, KB_GAP_RULE, type KbDocument } from '@voicechat/shared'
import type { KnowledgeBaseService, KbView } from './types.js'
import type { KbUsageTracker } from './usage.js'
import { KB_CONTEXT_HEADING } from './autoContext.js'
import { markdownHeadings } from './engine.js'
import { whereToEdit } from './where.js'
export { kbToolHint } from '@voicechat/shared'
/** Кап на длину одного раздела: без него один вызов вливает в контекст всю БЗ. */
export const KB_DOCUMENT_CHAR_CAP = 8000

/**
 * Ход, от имени которого модель читает БЗ (регистрирует turns.ts, а для работы
 * модели в CI-ране — ci/modelHooks.ts).
 */
export interface KbToolEntry {
  /** IDs delivered by capability_load across MCP requests in this turn. */
  loadedCapabilityIds?: Set<string>
  onSkillLoaded?: (id: string, text: string) => void
  /** Present while the turn may hand a page check to a separate clean stage. */
  pageCheck?: () => ((input: { task?: string; id?: string }) => Promise<{ status: string; id?: string; text?: string }>) | undefined
  /** Present while the turn may hand search and reading to a separate read-only stage. */
  research?: () => ((input: { task?: string; id?: string }) => Promise<{ status: string; id?: string; text?: string }>) | undefined
  userId: string
  /**
   * Чат хода. `null` — ход CI-рана без связанного чата: инструменты работают
   * (база read-only), телеметрию писать некуда — она молча пропускается.
   */
  conversationId: string | null
  projectId: string | null
  /** Снимок доступного модели контекста. В нём нет токенов, путей профилей и иных секретов. */
  runtimeContext?: {
    projectName?: string
    projectGitUrl?: string | null
    llm?: { provider: string; model: string; engineId: string | null; source: 'conversation' | 'project' | 'user' }
    /** Личные настройки текущего пользователя; передаются только для его собственного хода. */
    userSettings?: Record<string, unknown>
  }
  turnId: string
  /** Ход внутри CI-рана: ран и шаг его ленты — для отчётов по ране и задаче. */
  ciRunId?: string | null
  ciStepId?: string | null
  /** Individual KB tools disabled by the effective conversation configuration. */
  disabledTools?: Array<'search' | 'document' | 'topics'>
  /** Preparation-run: expose only search/document/topics, never operational tools. */
  coreReadOnly?: boolean
}

/** In-memory брокер: токен хода → контекст. Токен живёт ровно один ход. */
class KbToolBroker {
  private readonly map = new Map<string, KbToolEntry>()
  register(token: string, entry: KbToolEntry): void {
    this.map.set(token, entry)
  }
  unregister(token: string): void {
    this.map.delete(token)
  }
  get(token: string): KbToolEntry | undefined {
    return this.map.get(token)
  }
  /** Только для тестов: сколько токенов держим (проверка на утечку). */
  size(): number {
    return this.map.size
  }
}

export const kbToolBroker = new KbToolBroker()

/**
 * Требование «сначала база знаний, потом код» для работы модели в CI-ране. В
 * отличие от `kbToolHint` (системный хинт CLI, справка об инструментах) это
 * часть ЗАДАНИЯ: ран начинается с исследования проекта по базе знаний, и только
 * потом модель идёт в файлы.
 *
 * Обратная половина требования — `KB_GAP_RULE` плюс формат блока `kb-gaps`:
 * в ране модель сама в базу не пишет (это делает шаг «Актуализировать базу
 * знаний» перед коммитом), поэтому закрытый пробел она обязана НАЗВАТЬ — иначе
 * найденный в коде ответ умирает вместе с контекстом рана.
 */
export function kbRunDirective(mode: 'auto' | 'manual'): string {
  const common =
    'Начни работу с базы знаний проекта, а не с кода: найди тему задачи через mcp__kb__search, ' +
    'прочитай найденные разделы через mcp__kb__document (mcp__kb__topics — оглавление) ' +
    'и только потом открывай файлы. При расхождении базы знаний и кода источник истины — код.'
  const mine = mode === 'manual'
    ? `${common} Авто-контекст базы знаний для этого рана выключен: инструменты mcp__kb__* — единственный путь к ней.`
    : `${common} Блок «${KB_CONTEXT_HEADING.replace(/^#+\s*/, '')}» ниже добавлен автоматически по теме задачи и не полон — за подробностями иди инструментами.`
  return `${mine}\n\n${KB_GAP_RULE}\n\n${KB_GAPS_HINT}`
}

export interface KbSectionSlice {
  heading: string
  anchor: string
  text: string
  offset: number
  nextOffset?: number
  /** После этого фрагмента в разделе остался текст. */
  truncated: boolean
}

/**
 * Вырезка раздела документа по anchor: от его заголовка до следующего заголовка
 * того же или более высокого уровня. Заголовки и anchors берутся из общего
 * Markdown-парсера индекса, поэтому fenced code и дубли трактуются одинаково.
 */
export function sectionOf(
  doc: KbDocument,
  anchor?: string,
  cap = KB_DOCUMENT_CHAR_CAP,
  offset = 0
): KbSectionSlice | null {
  const clamp = (heading: string, resolved: string, body: string): KbSectionSlice | null => {
    const trimmed = body.trim()
    if (!Number.isInteger(offset) || offset < 0 || offset > trimmed.length) return null
    const end = Math.min(trimmed.length, offset + cap)
    const nextOffset = end < trimmed.length ? end : undefined
    return {
      heading,
      anchor: resolved,
      offset,
      ...(nextOffset !== undefined ? { nextOffset } : {}),
      text: nextOffset !== undefined
        ? `${trimmed.slice(offset, end)}\n\n[…раздел обрезан: продолжение — вызови document с offset ${nextOffset}]`
        : trimmed.slice(offset),
      truncated: nextOffset !== undefined
    }
  }
  if (!anchor) return clamp(doc.title, '', doc.body)
  const lines = doc.body.split(/\r?\n/)
  const headings = markdownHeadings(doc.body)
  const selected = headings.find((heading) => heading.anchor === anchor)
  if (!selected) return null
  const next = headings.find((heading) => heading.line > selected.line && heading.level <= selected.level)
  return clamp(selected.title, selected.anchor, lines.slice(selected.line + 1, next?.line).join('\n'))
}


export const noKbContext = { content: [{ type: 'text' as const, text: 'Контекст хода недоступен: обращение к базе знаний не записано.' }], isError: true }
const disabledKbTool = (name: 'search' | 'document' | 'topics') => ({
  content: [{ type: 'text' as const, text: `Инструмент kb:${name} отключён конфигурацией текущего разговора.` }],
  isError: true
})
export function registerKbTools(server: McpServer, kb: KnowledgeBaseService, view: KbView, entry?: KbToolEntry, usage?: KbUsageTracker,
  describe: (id: string, value: string) => string = (_, value) => value): void {
  // Bind the conversation filter for every tool, including hosts supplying only membership.
  if (!view.projectId && entry?.projectId) view = { ...view, projectId: entry.projectId }
  const noContext = noKbContext
      const open = (source: 'tool_search' | 'tool_document' | 'tool_topics', query: string) =>
        entry && usage
          ? usage.begin(
              {
                userId: entry.userId,
                conversationId: entry.conversationId,
                projectId: entry.projectId,
                turnId: entry.turnId,
                ciRunId: entry.ciRunId ?? null,
                ciStepId: entry.ciStepId ?? null,
                source
              },
              query
            )
          : undefined

      server.registerTool(
        'search',
        {
          description:
            describe('builtin.tool.kb.search', 'Поиск по базе знаний проекта voiceAIChat (фичи, подсистемы, протоколы, подходы). ' +
            'Возвращает разделы с id вида documentId#anchor. Для ответа «где править» передай answer="where".'),
          inputSchema: {
            module: z.string().optional(),
            query: z.string().describe('Тема, символ, путь или протокол'),
            answer: z.enum(['sections', 'where']).optional().describe('where — файл, функция и основание из знаний'),
            limit: z.number().optional().describe('Сколько результатов вернуть (8 разделов или 10 файлов)')
          }
        },
        async ({ query, limit, module, answer }) => {
          if (!entry) return noContext
          if (entry.disabledTools?.includes('search')) return disabledKbTool('search')
          if (answer === 'where' && entry.disabledTools?.includes('document')) return disabledKbTool('document')
          const handle = await open('tool_search', query)
          try {
            const count = limit && limit > 0 ? Math.min(limit, 20) : answer === 'where' ? 10 : 8
            const locations = answer === 'where' ? await whereToEdit(kb, view, query, module, count) : undefined
            const found = locations?.map(({ source, file }) => ({ ...source, relatedFiles: [file] }))
              ?? await kb.search({ query, module, limit: count }, view)
            if (!found.length) {
              handle?.empty('no-match')
              const text = locations ? 'В найденных знаниях нет подтверждённого файла для правки.'
                : 'В базе знаний ничего не нашлось. Дальше — по коду.'
              return { content: [{ type: 'text', text }] }
            }
            const blocks = locations?.map(({ file, functionName, reason, source }) =>
              `- Файл: ${file} · Функция: ${functionName ?? 'не указана'}\n` +
              `  Причина: ${reason}\n  Источник: ${source.documentId}${source.anchor ? '#' + source.anchor : ''}`
            ) ?? found.map(
              (item) =>
                `- ${item.documentId}${item.anchor ? `#${item.anchor}` : ''} · ${item.title} / ${item.heading}\n` +
                `  ${item.sourcePath} · ${item.explanation}\n  ${item.excerpt}`
            )
            const text = blocks.join('\n')
            handle?.complete({
              deliveredChars: text.length,
              injected: true,
              sections: found.map((item, index) => ({
                documentId: item.documentId,
                title: item.title,
                heading: item.heading,
                anchor: item.anchor,
                sourcePath: item.sourcePath,
                relatedFiles: item.relatedFiles,
                chars: blocks[index].length,
                score: item.score,
                matchTypes: item.matchTypes,
                freshness: item.freshness
              }))
            })
            return { content: [{ type: 'text', text }] }
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            handle?.fail(message)
            return { content: [{ type: 'text', text: `Поиск по базе знаний не удался: ${message}` }], isError: true }
          }
        }
      )

      server.registerTool(
        'document',
        {
          description:
            describe('builtin.tool.kb.document', 'Раздел базы знаний целиком. documentId — из search или topics; anchor — раздел внутри документа ' +
            `(без anchor вернётся весь документ). Для продолжения длинного раздела передай offset из ответа.`),
          inputSchema: {
            module: z.string().optional(),
            documentId: z.string().describe('id документа базы знаний'),
            anchor: z.string().optional().describe('anchor раздела (часть после #)'),
            offset: z.number().int().nonnegative().optional().describe('смещение продолжения из предыдущего ответа')
          }
        },
        async ({ documentId, anchor, module, offset }) => {
          if (!entry) return noContext
          if (entry.disabledTools?.includes('document')) return disabledKbTool('document')
          const label = `${documentId}${anchor ? `#${anchor}` : ''}${offset ? `@offset:${offset}` : ''}`
          const handle = await open('tool_document', label)
          try {
            const doc = await kb.document(module && !documentId.includes(':') ? `${module}:${documentId}` : documentId, view)
            const slice = doc && (!module || doc.module === module) ? sectionOf(doc, anchor, KB_DOCUMENT_CHAR_CAP, offset ?? 0) : null
            if (!doc || !slice) {
              handle?.empty('no-match')
              return { content: [{ type: 'text', text: `Раздел ${label} в базе знаний не найден.` }], isError: true }
            }
            const text = `# ${doc.title} / ${slice.heading}\nИсточник: ${doc.sourcePath}${slice.anchor ? `#${slice.anchor}` : ''}\n\n${slice.text}`
            handle?.complete({
              deliveredChars: text.length,
              injected: true,
              sections: [{
                documentId: doc.id,
                title: doc.title,
                heading: slice.heading,
                anchor: slice.anchor,
                sourcePath: doc.sourcePath,
                chars: text.length,
                freshness: doc.freshness
              }]
            })
            return { content: [{ type: 'text', text }] }
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            handle?.fail(message)
            return { content: [{ type: 'text', text: `Чтение базы знаний не удалось: ${message}` }], isError: true }
          }
        }
      )

      server.registerTool(
        'topics',
        {
          description: describe('builtin.tool.kb.topics', 'Без module — список модулей базы знаний и число документов в каждом. С module — до 100 документов модуля. Для продолжения передай module и offset из ответа.'),
          inputSchema: {
            module: z.string().optional().describe('Имя модуля из списка topics'),
            offset: z.number().int().nonnegative().optional().describe('Сколько документов модуля пропустить')
          }
        },
        async ({ module, offset = 0 }) => {
          if (!entry) return noContext
          if (entry.disabledTools?.includes('topics')) return disabledKbTool('topics')
          const handle = await open('tool_topics', 'оглавление')
          try {
            const topics = await kb.topics(view)
            if (!topics.length) {
              handle?.empty('no-match')
              if (module) return { content: [{ type: 'text', text: `Модуль «${module}» не найден. Доступных модулей нет.` }], isError: true }
              return { content: [{ type: 'text', text: 'База знаний пуста.' }] }
            }
            const modules = new Map<string, typeof topics>()
            for (const item of topics) {
              const name = item.module || 'без модуля'
              const documents = modules.get(name)
              if (documents) documents.push(item)
              else modules.set(name, [item])
            }
            const documents = module ? modules.get(module) : undefined
            let text: string
            if (!documents) {
              const list = Array.from(modules, ([name, items]) => `- ${name}: ${items.length}`).join('\n')
              const hint = `Для оглавления модуля вызови topics с ${JSON.stringify({ module: modules.keys().next().value })}.`
              text = `Модули базы знаний (число документов):\n${list}\n${hint}`
              if (module) {
                handle?.empty('no-match')
                return { content: [{ type: 'text', text: `Модуль «${module}» не найден.\n${text}` }], isError: true }
              }
            } else {
              const page = documents.slice(offset, offset + 100)
              const next = offset + page.length
              text = page.map((item) => `- ${item.id} · ${item.title} (${item.kind}) — ${item.sourcePath}`.replace(/[\r\n]+/g, ' ')).join('\n')
              if (!page.length) text = `В модуле «${module}» больше нет документов. Всего документов: ${documents.length}.`
              if (next < documents.length) {
                text += ` · Осталось документов: ${documents.length - next}. Для продолжения вызови topics с ${JSON.stringify({ module, offset: next })}.`
              }
            }
            handle?.complete({ deliveredChars: text.length, injected: true })
            return { content: [{ type: 'text', text }] }
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            handle?.fail(message)
            return { content: [{ type: 'text', text: `Оглавление базы знаний недоступно: ${message}` }], isError: true }
          }
        }
      )


}
