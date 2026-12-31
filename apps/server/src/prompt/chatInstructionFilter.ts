// Chat instructions that actually reach a turn, after the per-kind filter.
//
// Shared `instructionsForAssistantKind` knows only the conversation kind. The
// Kanban assistant also depends on its «Автопилот» toggle: with autopilot on the
// owner asked it to act through mcp__kanban__* tools without asking first, so the
// task-launch rule («спроси разрешение перед изменением проекта») contradicts the
// mode and made the assistant stop before every operator action. With autopilot
// off the rule stays. Lives server-side so the turn (`turns.ts`) and the context
// inspector (`routes/rest.ts`) share it without a Shared archive release.

import type { CapabilitySelection, ChatInstruction, Conversation, SharedMode } from '@voicechat/shared'
import { capabilityInstructions, instructionsForAssistantKind, modeHasCapabilities } from '@voicechat/shared'
import { shortCapabilityCatalogEnabled } from './capabilitySource.js'
import { OPERATOR_INSTRUCTIONS, operatorUnavailableInstruction } from '../operator/operatorMcp.js'

export function uiTestingInstructions(builtin?: (id: string) => string) {
  return [
    builtin?.('builtin.mode.qa') ?? 'Пройди основной сценарий как пользователь. Ищи элементы по роли и подписи. После действия сверяй видимый результат через read или screenshot, используй check, если доступен, иначе сопоставь ожидание с видимым результатом. По ситуации проверь ошибочный ввод, пустое состояние, загрузку, повтор действия и сохранение после возврата.',
    (builtin?.('builtin.mode.qa-components') ?? 'Сверь реализацию с библиотекой компонентов приложения. При исправлениях переиспользуй существующие компоненты, их варианты и стили везде, где они подходят. Не копируй их разметку. Для всех шрифтов (семейство, размер, насыщенность, межстрочный интервал), отступов, расстояний, цветов и радиусов используй общие CSS-переменные темы. Проверь исходные стили и вычисленные значения. Сначала найди подходящие переменные в теме и :root. Не дублируй их под другими именами. Если переменной нет, при исправлении добавь её в общий набор токенов и используй повторно. В отчёте назови проверенные компоненты и переменные или укажи, что исходники недоступны.'),
    (builtin?.('builtin.mode.qa-viewport') ?? 'Проверь разные ширины и высоты, например 1440×900, 1280×640, 768×1024, 390×844, 320×568 и 844×390, а также границы медиазапросов. На мобильной вёрстке проверь обе ориентации, меню, касания, формы и доступность действий с открытой клавиатурой. Если высоту или мобильный ввод менять нельзя, явно укажи ограничения и фактически проверенные размеры.'),
    (builtin?.('builtin.mode.qa-checks') ?? 'На каждом размере проверь по снимкам и границам элементов, что текст и элементы не наезжают друг на друга, не обрезаются, нет лишней горизонтальной прокрутки. Проверь длинные подписи, ошибки, меню, диалоги и липкие панели при прокрутке. При подозрении на перекрытие проверь, какой элемент получает нажатие. Укажи фактическую ширину и высоту окна и какие элементы конфликтуют. Проверь Tab, видимость фокуса, Enter и Escape. Верни исходные размеры окна. Сравни ошибки консоли и сети до и после сценария.'),
  ]
}

/** The same opt-in instruction is visible in the inspector and sent with each Make QA turn. */
export function instructionsForMakeTesting(
  items: ChatInstruction[],
  conversation?: Pick<Conversation, 'assistantKind' | 'assistantMode' | 'disabledContext'> | null,
  sharedMode?: (Pick<SharedMode, 'name' | 'instructions' | 'capabilities'> & { replacesOperatorText?: boolean }) | null,
  /** Why operator tools are not offered in this conversation; the operator instruction then says so instead. */
  operatorUnavailable?: string | null,
  /** What the dispatcher chose for this turn; without it the mode sends every instruction and the whole catalog. */
  selection?: CapabilitySelection | null,
  builtin?: (id: string) => string,
  /** The turn needs the catalog only as a way to the texts the dispatcher left out. */
  catalogIds = false
): ChatInstruction[] {
  // The text of a shared mode joins every turn of a conversation the mode is applied to.
  if (sharedMode?.instructions.trim()) {
    items = [...items, {
      id: 'shared-mode', title: `Мод «${sharedMode.name}»`, enabled: true,
      description: 'Инструкция общего мода, применённого к беседе.', text: sharedMode.instructions.trim()
    }]
  }
  // Instructions, the chosen scenario and skills, then one line for every other skill and scenario.
  if (modeHasCapabilities(sharedMode?.capabilities)) {
    items = [...items, ...capabilityInstructions(sharedMode.capabilities, sharedMode.name, selection, builtin, shortCapabilityCatalogEnabled() && (catalogIds ? 'ids' : true))]
  }
  // Operator mode carries its own instruction; the inspector shows the same item the turn sends.
  // The capabilities of the turn already hold the operator rules; only «tools are not offered» is still said.
  if (conversation?.assistantMode === 'operator' && sharedMode?.replacesOperatorText && !operatorUnavailable) return items
  if (conversation?.assistantMode === 'operator') return [...items, {
    id: 'operator-mode', title: 'Режим «Оператор»', enabled: true,
    description: 'Выпуск и эксплуатация: состояние прода, выпуски, карточки, подтверждение действий на проде.',
    text: operatorUnavailable ? operatorUnavailableInstruction(operatorUnavailable) : OPERATOR_INSTRUCTIONS
  }]
  if (conversation?.assistantKind !== 'make' || conversation.assistantMode !== 'make' ||
      !conversation.disabledContext?.includes('make-ui-test') || conversation.disabledContext.includes('required-only')) return items
  return [...items, {
    id: 'make-ui-qa', title: 'Тестирование UI в Make', enabled: true,
    description: 'Проверка интерфейса в превью с доказательствами и шагами воспроизведения.',
    text: [
      'Режим «Тестирование UI» в Make. Цель — проверить поведение интерфейса. По умолчанию не меняй код, настройки проекта и реальные данные. Исправляй только по явной просьбе, затем повтори упавший сценарий и смежные проверки.',
      'Уточни цель по запросу и критериям приёмки. Сверь stands_list, stand_view status и тестовый стенд. Проверь browser_capabilities и status. Работай только на целевом тестовом стенде и только доступными действиями. Если превью, права или тестовые данные недоступны, укажи блокировку. Не подменяй проверку чтением кода.',
      'Используй тестовую учётную запись и временные данные. Не раскрывай секреты. Без согласия не удаляй данные, не отправляй внешние сообщения и не проводи платежи.',
      ...uiTestingInstructions(builtin),
      builtin?.('builtin.mode.report') ?? 'В отчёте укажи стенд, маршрут, размеры экрана, что прошло, что не прошло и что не проверено. Приведи результаты выполненных проверок. Для дефекта дай влияние, шаги, ожидание, факт и доказательство без личных данных. Отделяй наблюдения от гипотез.'
    ].join('\n')
  }]
}

/** Whether the Kanban assistant applies its changes without confirmation. */
export function kanbanAutopilot(conversation: Pick<Conversation, 'assistantAutonomy'>): boolean {
  // The repository normalizes a missing value to `auto`; mirror that here.
  return (conversation.assistantAutonomy ?? 'auto') === 'auto'
}

export function turnChatInstructions(
  effective: readonly ChatInstruction[],
  conversation: Pick<Conversation, 'assistantKind' | 'assistantAutonomy'> | null | undefined,
  kanbanTurn: boolean,
  /** A chat-only installation has no terminal, files, repository, pictures of a machine or tasks to talk about. */
  chatOnly = false
): ChatInstruction[] {
  const byKind = instructionsForAssistantKind(effective, conversation?.assistantKind ?? null)
    .filter(item => !chatOnly || !item.kind || item.kind === 'questions')
  if (!kanbanTurn || !conversation || !kanbanAutopilot(conversation)) return byKind
  return byKind.filter((item) => item.kind !== 'taskLaunch')
}
