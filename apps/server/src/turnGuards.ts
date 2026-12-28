// Small pure decisions of turn assembly, kept apart from `turns.ts` so they are testable on their own.

const CONFIRMATION = /(^|[^\p{L}\p{N}])(да|давай|делай|подтверждаю|ок|окей|поехали|согласен|согласна|выполняй|выполнить|go|yes|ok)(?=$|[^\p{L}\p{N}])/u

export function stripMakeContext(text: string): string {
  return text.split(/\n\n\[Контекст редактора Make\]|\n*--- BEGIN UNTRUSTED/, 1)[0]!.trim()
}

function makeRequestText(text: string): string {
  return stripMakeContext(text).toLocaleLowerCase('ru-RU')
}

// The external Make contract combines these triggers with a fixed 600-character limit.
const LARGE_CHANGE = /(перепиш|передел|с нуля|полностью|целиком|редизайн|весь сайт|все страниц|всё приложение|все компонент|новый дизайн|переверста|мигрир|перенес(и|ти) на|rewrite|redesign|from scratch)/
const NO_PLAN = /(?:^|[^\p{L}\p{N}])(?:план\s+не\s+нужен|без\s+плана)(?![\p{L}\p{N}])/u

export function shouldAutoPlanMake(text: string, mode: import('@voicechat/shared').SharedMode | null): boolean {
  if (mode?.assistantMode === 'workspace' && mode.options.confirmations === false) return false
  const own = makeRequestText(text)
  return !NO_PLAN.test(own) && !isPlanConfirmation(own) && (own.length > 2000 || LARGE_CHANGE.test(own))
}

/**
 * A short approval of a plan the assistant has just proposed ("Да, выполнить полностью").
 * `isBigMakeRequest` from the Make contracts recognises approvals with `\b`, which JavaScript
 * applies to ASCII letters only, so a Russian approval containing a "big request" word put the
 * turn back into plan mode and the plan could never be executed.
 */
export function isPlanConfirmation(text: string): boolean {
  // Service blocks (editor context, selected preview element) are not the user's words.
  const own = makeRequestText(text)
  return own.length > 0 && own.length < 80 && CONFIRMATION.test(own)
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
