import { createHash } from 'node:crypto'
// Блоки системного промпта, которые сервер дописывает к каждому ходу, и их
// предпросмотр в инспекторе контекста.
//
// Живёт отдельно по той же причине, что `prompt/projectContext.ts`: текст
// строят два места — ход модели (`turns.ts`) и снимок контекста
// (`routes/rest.ts`). Пока это были копии, они расходились: панель писала «год
// рождения 1990», а модель получала «Возраст пользователя: 36 лет». Инспектор
// обещает пользователю «вот что получит ИИ», поэтому расхождение здесь — не
// косметика, а неверные сведения.

import type { ChatInstruction, ContextPromptBlock, UserPersonalization } from '@voicechat/shared'
import { instructionText, chatInstructionHintEntries, estimateCostUsd, instructionContextId } from '@voicechat/shared'
import type { ModelPrice } from '@voicechat/shared'
import type { ProjectSummary } from '@voicechat/shared'
import { projectPromptBlock } from './projectContext.js'

/** Грубая оценка токенов: 4 символа на токен. Точный счёт знает только движок. */
export function approxTokens(chars: number): number {
  return Math.ceil(chars / 4)
}

/** Блок с посчитанным размером — форма, в которой его ждёт снимок контекста. */
export function promptBlock(itemIds: string[], title: string, text: string): ContextPromptBlock & { revision: string } {
  const revision = createHash('sha256').update(JSON.stringify([itemIds,text])).digest('hex')
  return { itemIds, title, text, revision, chars: text.length, approxTokens: approxTokens(text.length) }
}

const STYLE_LABEL: Record<string, string> = { brief: 'кратко', detailed: 'подробно', 'step-by-step': 'пошагово', normal: 'обычно' }
const TONE_LABEL: Record<string, string> = { friendly: 'дружелюбный', business: 'деловой', plain: 'простой, без сложных терминов', neutral: 'нейтральный' }

/**
 * Полных лет на дату `now` по дате рождения из персонализации. Считается по UTC —
 * так же, как раньше считал ход модели.
 */
export function ageFromBirth(p: UserPersonalization, now: Date): number | null {
  if (!p.birthYear) return null
  const month = p.birthMonth ?? 1
  const day = p.birthDay ?? 1
  const beforeBirthday = month > now.getUTCMonth() + 1 || (month === now.getUTCMonth() + 1 && day > now.getUTCDate())
  return Math.max(0, now.getUTCFullYear() - p.birthYear - (beforeBirthday ? 1 : 0))
}

/** Legacy profiles only include name and age in Workspace. Other chats require explicit advanced mode. */
type ChatPreferences = import('@voicechat/shared').ChatSettingsSnapshot['conversation']

export function answerPreferences(p: UserPersonalization, workspace: boolean, chat?: ChatPreferences): UserPersonalization {
  // Ignore legacy account values even in advanced mode.
  const active = { ...p }
  delete active.fieldOfWork
  delete active.learningGoal
  delete active.expertise
  const fields: Partial<UserPersonalization> = {}
  if (typeof chat?.fieldOfWork === 'string' && chat.fieldOfWork) fields.fieldOfWork = chat.fieldOfWork
  if (typeof chat?.learningGoal === 'string' && chat.learningGoal) fields.learningGoal = chat.learningGoal
  const level = chat?.expertise
  if (level === 'beginner' || level === 'intermediate' || level === 'expert') fields.expertise = level
  if (p.contextMode === 'advanced' || (!p.contextMode && workspace)) return { ...active, ...fields }
  const economy = p.contextMode === 'economy'
  return {
    ...fields, responseLanguage: economy ? null : p.responseLanguage, responseStyle: p.responseStyle, tone: economy ? 'neutral' : p.tone,
    preferredName: null, birthDay: null, birthMonth: null, birthYear: null, avatar: null
  }
}

/** Строки блока персонализации — ровно те, что уходят модели. */
export function personalizationLines(p: UserPersonalization, now: Date, builtin?: (id: string) => string): string[] {
  const age = ageFromBirth(p, now)
  const advanced = p.contextMode === 'advanced'
  const field = p.fieldOfWork?.trim().replace(/\s+/g, ' ')
  const goal = p.learningGoal?.trim().replace(/\s+/g, ' ')
  const levels = { beginner: 'начальный', intermediate: 'средний', expert: 'экспертный' }
  return [
    field ? `Сфера деятельности: ${field}.` : '',
    goal ? `Цель пользователя: ${goal}.` : '',
    p.expertise ? `Уровень знаний в своей сфере: ${levels[p.expertise]}.` : '',
    advanced && p.examples ? (p.examples === 'include' ? (builtin?.('builtin.examples') ?? 'Приводи практические примеры.') : (builtin?.('builtin.no-examples') ?? 'Обходись без примеров.')) : '',
    advanced && p.addressForm ? (p.addressForm === 'informal' ? (builtin?.('builtin.informal') ?? 'Обращайся на «ты».') : (builtin?.('builtin.formal') ?? 'Обращайся на «вы».')) : '',
    p.preferredName ? `Обращение к пользователю: ${p.preferredName}. На вопрос об имени назови это имя или обращение из настроек, даже если его нет в переписке.` : '',
    p.responseLanguage ? `Обычный язык ответа: ${p.responseLanguage}; явная просьба в текущем сообщении имеет приоритет.` : '',
    p.responseStyle !== 'normal' ? `Стиль ответа: ${STYLE_LABEL[p.responseStyle] ?? p.responseStyle}.` : '',
    p.tone !== 'neutral' ? `Тон общения: ${TONE_LABEL[p.tone] ?? p.tone}.` : '',
    age === null ? '' : `Возраст пользователя: ${age} лет; адаптируй сложность только когда это уместно.`
  ].filter(Boolean)
}

/** Блок персонализации целиком; null — персонализация пуста, блока не будет. */
export function personalizationPromptBlock(p: UserPersonalization, now: Date, builtin?: (id: string) => string): string | null {
  const lines = personalizationLines(p, now, builtin)
  if (!lines.length) return null
  return `## Персонализация пользователя\n${lines.join('\n')}\nЭти предпочтения уступают явной инструкции текущего сообщения и настройкам разговора/проекта.`
}

/** Человеческие подписи стиля/тона для карточки инспектора. */
export function personalizationLabels(p: UserPersonalization): { style: string; tone: string } {
  return { style: STYLE_LABEL[p.responseStyle] ?? p.responseStyle, tone: TONE_LABEL[p.tone] ?? p.tone }
}

/**
 * Блок проекта. Недоступный проект (удалён или потерян доступ) даёт тот же
 * текст, что и ход модели: id и прямое указание, что проекта больше нет.
 */
export function projectContextBlock(project: ProjectSummary | null, projectId: string | null): string | null {
  if (project) return projectPromptBlock(project)
  if (!projectId) return null
  return `## Контекст проекта «неизвестный проект»\nID проекта: ${projectId}\nПроект больше недоступен этому пользователю.`
}

export interface ContextBlocksInput {
  builtin?: (id: string) => string
  personalization: UserPersonalization | null
  /** Инструкции чата, уже отфильтрованные `effectiveChatInstructions`. */
  instructions: readonly ChatInstruction[]
  project: ProjectSummary | null
  projectId: string | null
  /** Готовый текст блока задачи (`taskContextBlock`); null — чат не про задачу. */
  taskContext?: string | null
  /** Контекст Make-проекта: токены темы и открытые комментарии; null — не Make. */
  makeContext?: string | null
  now: Date
}

/**
 * Блок «Контекст задачи» — иерархия, этап воркфлоу, машина и папка, описание и
 * критерии приёмки, макеты. Уходит в каждый ход чата задачи, поэтому строится
 * здесь, а не в `turns.ts`: инспектор обязан показывать тот же текст, а не
 * «проект такой-то». Аргументы — уже прочитанные из БД куски, чтобы функция
 * оставалась чистой и её мог позвать и ход, и снимок.
 */
export function taskContextBlock(input: {
  context: {
    task: { key: string; title: string }
    epic?: { key: string; title: string } | null
    story?: { key: string; title: string } | null
    columnName?: string | null
    columnSemantic?: string | null
    agentName?: string | null
    workdir?: string | null
    run?: { status: string; mode: string } | null
  }
  description?: string | null
  acceptanceCriteria?: string | null
  designLines?: string[]
}): string | null {
  const tc = input.context
  const lines = [
    `Задача: ${tc.task.key} · ${tc.task.title}`,
    tc.epic ? `Эпик: ${tc.epic.key} · ${tc.epic.title}` : '',
    tc.story ? `История: ${tc.story.key} · ${tc.story.title}` : '',
    tc.columnName ? `Этап разработки: ${tc.columnName}${tc.columnSemantic ? ` (${tc.columnSemantic})` : ''}` : '',
    tc.agentName ? `Машина разработки: ${tc.agentName}` : '',
    tc.workdir ? `Рабочая директория: ${tc.workdir}` : '',
    tc.run ? `Последний CI-ран: ${tc.run.status}, режим ${tc.run.mode === 'plan' ? 'план' : 'разработка'}` : ''
  ].filter(Boolean)
  if (input.description) lines.push(`Описание задачи: ${input.description}`)
  if (input.acceptanceCriteria) lines.push(`Критерии приёмки: ${input.acceptanceCriteria}`)
  if (input.designLines?.length) lines.push(...input.designLines)
  return lines.length ? `## Контекст задачи\n${lines.join('\n')}` : null
}

/**
 * Все блоки, которые сервер добавит к следующему ходу, в порядке сборки промпта
 * (`turns.ts`): проект, персонализация, инструкции чата. История разговора и
 * автоконтекст БЗ сюда не входят — первая не блок, второй зависит от текста
 * ещё не отправленного сообщения.
 */
export function buildContextBlocks(input: ContextBlocksInput): ContextPromptBlock[] {
  const blocks: ContextPromptBlock[] = []
  const project = projectContextBlock(input.project, input.projectId)
  if (project) blocks.push(promptBlock(['project-binding'], 'Контекст проекта', project))
  // Порядок тот же, что в `turns.ts`: проект, затем задача — иначе предпросмотр
  // показывал бы верный текст в неверном месте промпта.
  if (input.taskContext) blocks.push(promptBlock(['task-context'], 'Контекст задачи', input.taskContext))
  const personalization = input.personalization && personalizationPromptBlock(input.personalization, input.now, input.builtin)
  if (personalization) blocks.push(promptBlock(['personalization'], 'Персонализация пользователя', personalization))
  // Источники подсказки приходят от `chatInstructionHintEntries`: у склейки
  // консоль+проводник один текст на две инструкции, и оба пункта инспектора
  // должны находить свой блок.
  const byId = new Map(input.instructions.map((item) => [item.id, item]))
  // Make-контекст идёт последним — как в `turns.ts`, где он приклеивается к
  // промпту после подсказок инструкций.
  for (const entry of chatInstructionHintEntries(input.instructions)) {
    const titles = entry.instructionIds.map((id) => byId.get(id)?.title).filter((title): title is string => Boolean(title))
    const block = promptBlock(entry.instructionIds.map(instructionContextId), titles.join(' + ') || 'Инструкции чата', entry.text)
    if (entry.instructionIds.length > 1) {
      block.itemBytes = entry.instructionIds.map(id => Buffer.byteLength(instructionText(byId.get(id)!)))
    }
    blocks.push(block)
  }
  if (input.makeContext) blocks.push(promptBlock(['make-context'], 'Контекст проекта Make', input.makeContext))
  return blocks
}

/**
 * Каталоги, в которых CLI ищет AGENTS.md, — от корня к рабочей директории
 * («от общей к конкретной»). Только предки: файл ниже рабочей директории в
 * цепочку хода не входит.
 */
export function agentsChainDirs(workdir: string): string[] {
  const parts = workdir.replace(/\/+$/, '').split('/').filter(Boolean)
  const absolute = workdir.startsWith('/')
  const dirs: string[] = absolute ? ['/'] : []
  let current = absolute ? '' : '.'
  for (const part of parts) {
    current = `${current}/${part}`
    dirs.push(current)
  }
  return dirs
}

/**
 * Оценка стоимости постоянной части промпта в USD за один ход — только входные
 * токены. Сначала общий прайс `estimateCostUsd` (он знает и Claude, и ходовые
 * модели Codex), затем таблица `model_prices` — там тарифы, которые админ ведёт
 * руками, включая свои и редкие модели. `null` — цены нет ни там, ни там:
 * досчитывать выдуманной ценой нельзя, «—» честнее заниженной суммы.
 */
export function promptCostUsd(
  provider: 'claude' | 'codex',
  model: string,
  inputTokens: number,
  prices: ModelPrice[]
): number | null {
  if (!model || inputTokens <= 0) return null
  const known = estimateCostUsd(model, { inputTokens })
  if (known !== undefined) return known
  const row = prices.find((price) => price.model === model && (price.provider === provider || !price.provider))
  if (!row) return null
  return (inputTokens * row.inputPerMillion) / 1_000_000
}

/** Keep the per-turn board snapshot between project/task and the user's rules.
 * Empty prompts omit instruction hints unless a separate conversation prompt exists. */
export function compileContext(input: ContextBlocksInput, runtime?: {
  base: string
  board: string
  hasConversationPrompt: boolean
}) {
  const blocks = buildContextBlocks(input)
  let prompt = runtime?.base ?? ''
  let board = runtime?.board ?? ''
  const offsets: number[] = []
  const selected: ContextPromptBlock[] = []
  for (const block of blocks) {
    const source = block.itemIds[0] ?? ''
    if (source !== 'project-binding' && source !== 'task-context') {
      prompt += board
      board = ''
    }
    if (runtime && source.startsWith('instruction-') && !runtime.hasConversationPrompt && !prompt.trim()) continue
    offsets.push(prompt.length + (runtime || prompt ? 2 : 0))
    selected.push(block)
    prompt += (runtime || prompt ? '\n\n' : '') + block.text
  }
  return { blocks:selected, offsets, text:prompt + board }
}


type Stamp = Pick<ContextPromptBlock, 'itemIds' | 'title' | 'revision'>

export function compareContextBlocks(previous: Stamp[] | undefined, current: Stamp[],
  delivery?: import('@voicechat/shared').TurnRequestInfo['contextDelivery']) {
  // Missing legacy data must remain distinct from an explicitly empty prompt.
  if (!Array.isArray(previous) || [...previous, ...current].some(block =>
    !block || typeof block.title !== 'string' || typeof block.revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(block.revision) || !Array.isArray(block.itemIds) ||
    !block.itemIds.every((id: unknown) => typeof id === 'string'))) return null

  const key = (block: Pick<Stamp, 'itemIds'>) => JSON.stringify(block.itemIds)
  const remaining = previous.map((block, index) => ({ block, from: index + 1, key: key(block) }))
  const rows: Array<{title: string; before?: string; after?: string; from?: number; to?: number}> = []
  current.forEach((block, index) => {
    const id = key(block)
    const match = remaining.findIndex(entry => entry.key === id)
    const old = match < 0 ? undefined : remaining.splice(match, 1)[0]
    rows.push({ title: block.title, before: old?.block.revision, after: block.revision, from: old?.from, to: index + 1 })
  })
  for (const {block, from} of remaining) rows.push({title: block.title, before: block.revision, from})
  if (Array.isArray(delivery)) {
    const labels = { sent: 'отправлено', inThread: 'уже в треде', revoked: 'отменено' }
    const statuses = new Map(delivery.map(item => [key(item), item.status]))
    for (const row of rows) {
      const status = row.from && statuses.get(key(previous[row.from - 1]!))
      if (status) row.title += ' · ' + labels[status]
    }
  }
  return rows
}
