// Small pure decisions of turn assembly, kept apart from `turns.ts` so they are testable on their own.

const CONFIRMATION = /(^|[^\p{L}\p{N}])(да|давай|делай|подтверждаю|ок|окей|поехали|согласен|согласна|выполняй|выполнить|go|yes|ok)(?=$|[^\p{L}\p{N}])/u

export function stripMakeContext(text: string): string {
  return text.split(/\n\n\[Контекст редактора Make\]|\n*--- BEGIN UNTRUSTED/, 1)[0]!.trim()
}

function makeRequestText(text: string): string {
  return stripMakeContext(text).toLocaleLowerCase('ru-RU')
}

const LARGE_CHANGE = /(перепиш|передел|с нуля|редизайн|весь сайт|все страниц|всё приложение|все компонент|новый дизайн|переверста|мигрир|перенес(и|ти) на|rewrite|redesign|from scratch)/
const NO_PLAN = /(?:^|[^\p{L}\p{N}])(?:план\s+не\s+нужен|без\s+плана)(?![\p{L}\p{N}])/u

export function followsMakePlan(reply?: import('@voicechat/shared').Message): boolean {
  if (!reply) return false
  const meta = reply.meta
  if (meta?.permissionMode === 'plan' || meta?.request?.permissionMode === 'plan' || meta?.userInput) return true
  // Older free-form replies can ask for approval without a structured question.
  return /(?:жду|ожидаю)\s+(?:вашего\s+|твоего\s+)?(?:подтверждения|согласия)|подтверждаете.*\?/iu.test(reply.text.slice(-500))
}

export function shouldAutoPlanMake(text: string, mode: import('@voicechat/shared').SharedMode | null): boolean {
  if (mode?.assistantMode === 'workspace' && mode.options.confirmations === false) return false
  const own = makeRequestText(text)
  return !NO_PLAN.test(own) && !confirmsPlan(own) && (own.length > 2000 || LARGE_CHANGE.test(own))
}

function confirmsPlan(own: string): boolean {
  // Keep short replies like "Давай, переделай полностью". In longer replies a
  // fresh redesign request takes precedence over incidental approval words.
  return CONFIRMATION.test(own) && (own.length < 80 || !LARGE_CHANGE.test(own))
}

export function isPlanConfirmation(text: string): boolean {
  return confirmsPlan(makeRequestText(text))
}

/**
 * Board tools read and change the project of the conversation, so an operator conversation outside
 * any project has none. The operator instruction still names them; this note keeps the model from
 * guessing (running a tool name in the shell) and tells the user what to do.
 */
export const OPERATOR_WITHOUT_PROJECT_NOTE = '\n\n## Доска недоступна в этом чате\n'
  + 'Этот чат не привязан к проекту, поэтому инструментов доски mcp__kanban__* в этом ходе нет. '
  + 'Не пытайся вызвать их через терминал или другие инструменты. Если вопрос о карточках, ранах или доске — '
  + 'сразу ответь, что для этого нужен чат внутри проекта (например, проекта Sislexa) с режимом «Оператор», и предложи открыть такой чат.'

/**
 * Permission mode of a tool-only turn. Core falls back to `plan` when no machine is selected, but
 * native CLI plan rejects MCP calls, so the fallback would silence the only tools the turn has.
 * A plan the user chose (conversation or personal default) is kept.
 */
export function toolOnlyPermissionMode<T extends string | undefined>(mode: T, toolOnly: boolean, explicitPlan: boolean): T | 'default' {
  return toolOnly && mode === 'plan' && !explicitPlan ? 'default' : mode
}
