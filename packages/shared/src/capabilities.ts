import { blockOrderIssues } from './blockOrder'
import type { ChatInstruction } from './types'

/**
 * Capabilities of a shared mode, from small to large:
 * - an instruction is a rule sent with every turn;
 * - a skill is knowledge for one kind of work: the turn carries one catalog line, the full
 *   text is loaded on demand (`capability_load`) or placed by the dispatcher;
 * - a scenario is a whole task: inputs, steps, the «done» criterion, the skills it relies on and
 *   the models that fit it.
 * The dispatcher is one tool-free model call before the turn that picks the scenario, the skills,
 * and the optional instructions to leave out.
 */
export const CONDITION_MODES = ['make', 'workspace', 'operator', 'chat', 'console'] as const
export type ItemCondition = {
  variable: 'mode' | 'hasProject' | 'hasMachine'
  operator: 'eq' | 'neq'
  value: typeof CONDITION_MODES[number] | boolean
  action: 'include' | 'exclude'
}

export function validItemCondition(raw: unknown): raw is ItemCondition {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== 4) return false
  const c = raw as ItemCondition
  return (c.operator === 'eq' || c.operator === 'neq') && (c.action === 'include' || c.action === 'exclude') &&
    (c.variable === 'mode' ? CONDITION_MODES.some(mode => mode === c.value)
      : (c.variable === 'hasProject' || c.variable === 'hasMachine') && typeof c.value === 'boolean')
}

export interface ModeInstruction {
  condition?: ItemCondition
  id: string
  title: string
  text: string
  /** A required instruction is never turned off by the dispatcher. */
  required: boolean
}

export interface ModeSkill {
  /** Reusable stage referenced through ModeScenario.skills. */
  stageTemplate?: boolean
  id: string
  title: string
  /** When to use: the only part of a skill that every turn carries. */
  when: string
  text: string
  /** Tools the skill relies on; a hint for the model, shown with the loaded text. */
  tools: string[]
}

export interface ModeScenarioInput {
  name: string
  description: string
  required: boolean
}

export interface ModeScenario {
  id: string
  title: string
  when: string
  inputs: ModeScenarioInput[]
  steps: string[]
  /** How the model knows the task is finished. */
  done: string
  /** Skill ids loaded together with the scenario. */
  skills: string[]
  tools: string[]
  /** Ordered `provider:model` preferences for role-based use. Ordinary turns keep the user’s model. */
  models: string[]
}

export interface ModeDispatcher {
  /** Opt in to local routing instead of the model dispatcher when enabled. */
  fastRouting?: boolean
  /** Also lay out a long request: goal, limits, result and open questions (hybrid mode 2). */
  outline?: boolean
  enabled: boolean
  /** `provider:model` of the dispatcher call; empty uses the deployment default. */
  model: string
}

export interface ModeCapabilities {
  /** Laboratory override. Stored modes keep the order separately. */
  blockOrder?: import('./blockOrder').BlockOrder
  instructions: ModeInstruction[]
  skills: ModeSkill[]
  scenarios: ModeScenario[]
  dispatcher: ModeDispatcher
}

/** How the dispatcher understood a long request. It goes next to the request, which stays the only source of truth. */
export interface RequestOutline {
  goal: string
  /** Quotes of the request, word for word: what must be observed or left alone. */
  limits: string[]
  done?: string
  unclear: string[]
}

/** What the dispatcher (or nothing) chose for one turn. */
export interface CapabilitySelection {
  scenarioId?: string
  skillIds: string[]
  /** Optional instructions left out of this turn. */
  instructionsOff: string[]
  /** `provider:model` chosen for the turn, already checked against the scenario list. */
  model?: string
  /** Why this was chosen, one line for the turn journal. */
  reason?: string
  outline?: RequestOutline
}

export const CAPABILITY_LIMITS = { instructions: 60, skills: 60, scenarios: 60, text: 8000, line: 400, list: 30 } as const
export const CAPABILITY_LOAD_TOOL = 'capability_load'
export const EMPTY_CAPABILITIES: ModeCapabilities = { instructions: [], skills: [], scenarios: [], dispatcher: { enabled: false, model: '' } }

const MODEL = /^(claude|codex):\S+$/
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/

function line(value: unknown, max: number = CAPABILITY_LIMITS.line): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function lines(value: unknown, max: number = CAPABILITY_LIMITS.line): string[] {
  return Array.isArray(value) ? value.map(item => line(item, max)).filter(Boolean).slice(0, CAPABILITY_LIMITS.list) : []
}

export function modeHasCapabilities(capabilities: ModeCapabilities | null | undefined): capabilities is ModeCapabilities {
  return !!capabilities && capabilities.instructions.length + capabilities.skills.length + capabilities.scenarios.length > 0
}

/** Validates editor input. Returns a message for the editor, or the clean value. */
export function parseModeCapabilities(raw: unknown): { ok: true; value: ModeCapabilities } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: EMPTY_CAPABILITIES }
  if (typeof raw !== 'object') return { ok: false, error: 'Возможности мода должны быть объектом' }
  const value = raw as Record<string, unknown>
  const seen = new Set<string>()
  const rows = (key: string, limit: number): Record<string, unknown>[] | string => {
    const list = value[key]
    if (list === undefined) return []
    if (!Array.isArray(list) || list.length > limit) return `Список «${key}» неверен или длиннее ${limit}`
    for (const item of list) {
      if (!item || typeof item !== 'object') return `Неверная запись в «${key}»`
      const id = (item as Record<string, unknown>).id
      if (typeof id !== 'string' || !ID.test(id)) return `Идентификатор в «${key}»: латинские строчные буквы, цифры и дефис, до 48 знаков`
      if (seen.has(id)) return `Идентификатор «${id}» повторяется`
      seen.add(id)
      if (!line((item as Record<string, unknown>).title, 120)) return `У «${id}» нет названия`
    }
    return list as Record<string, unknown>[]
  }
  const instructions = rows('instructions', CAPABILITY_LIMITS.instructions)
  if (typeof instructions === 'string') return { ok: false, error: instructions }
  const skills = rows('skills', CAPABILITY_LIMITS.skills)
  if (typeof skills === 'string') return { ok: false, error: skills }
  const scenarios = rows('scenarios', CAPABILITY_LIMITS.scenarios)
  if (typeof scenarios === 'string') return { ok: false, error: scenarios }
  const skillIds = new Set(skills.map(item => item.id as string))
  const out: ModeCapabilities = { instructions: [], skills: [], scenarios: [], dispatcher: { enabled: false, model: '' } }
  for (const item of instructions) {
    const text = line(item.text, CAPABILITY_LIMITS.text)
    if (!text) return { ok: false, error: `У инструкции «${item.id}» нет текста` }
    if (item.condition !== undefined && !validItemCondition(item.condition)) return { ok: false, error: 'Invalid instruction condition' }
    out.instructions.push({ ...(item.condition !== undefined ? { condition: item.condition } : {}), id: item.id as string, title: line(item.title, 120), text, required: item.required === true })
  }
  for (const item of skills) {
    const when = line(item.when), text = line(item.text, CAPABILITY_LIMITS.text)
    if (!when || !text) return { ok: false, error: `Навыку «${item.id}» нужны «когда применять» и текст` }
    out.skills.push({ ...(item.stageTemplate === true ? { stageTemplate: true } : {}), id: item.id as string, title: line(item.title, 120), when, text, tools: lines(item.tools, 120) })
  }
  for (const item of scenarios) {
    const when = line(item.when), steps = lines(item.steps, 1000), done = line(item.done, 1000)
    if (!when || !steps.length || !done) return { ok: false, error: `Сценарию «${item.id}» нужны «когда применять», шаги и критерий готовности` }
    const uses = lines(item.skills, 48)
    const missing = uses.find(id => !skillIds.has(id))
    if (missing) return { ok: false, error: `Сценарий «${item.id}» ссылается на неизвестный навык «${missing}»` }
    const models = lines(item.models, 120)
    if (models.some(model => !MODEL.test(model))) return { ok: false, error: `Модели сценария «${item.id}» указываются как provider:model` }
    const inputs = (Array.isArray(item.inputs) ? item.inputs : []).slice(0, CAPABILITY_LIMITS.list).flatMap((input): ModeScenarioInput[] => {
      const row = input && typeof input === 'object' ? input as Record<string, unknown> : {}
      const name = line(row.name, 60)
      return name ? [{ name, description: line(row.description), required: row.required === true }] : []
    })
    out.scenarios.push({ id: item.id as string, title: line(item.title, 120), when, inputs, steps, done, skills: uses, tools: lines(item.tools, 120), models })
  }
  const dispatcher = value.dispatcher && typeof value.dispatcher === 'object' ? value.dispatcher as Record<string, unknown> : {}
  const model = line(dispatcher.model, 120)
  if (model && !MODEL.test(model)) return { ok: false, error: 'Модель диспетчера указывается как provider:model' }
  if (dispatcher.outline !== undefined && typeof dispatcher.outline !== 'boolean') return { ok: false, error: 'Invalid outline flag' }
  if (dispatcher.fastRouting !== undefined && typeof dispatcher.fastRouting !== 'boolean') {
    return { ok: false, error: 'Invalid fastRouting flag' }
  }
  out.dispatcher = { enabled: dispatcher.enabled === true, model,
    ...(dispatcher.fastRouting === undefined ? {} : { fastRouting: dispatcher.fastRouting }),
    ...(dispatcher.outline === undefined ? {} : { outline: dispatcher.outline as boolean }) }
  if (value.blockOrder !== undefined) {
    const issues = blockOrderIssues(value.blockOrder)
    if (issues.length) return { ok: false, error: issues.join(', ') }
    out.blockOrder = value.blockOrder as import('./blockOrder').BlockOrder
  }
  return { ok: true, value: out }
}

export function skillText(skill: ModeSkill): string {
  return [`Навык «${skill.title}» (${skill.id}). Когда применять: ${skill.when}`, skill.text,
    ...(skill.tools.length ? [`Инструменты: ${skill.tools.join(', ')}.`] : [])].join('\n')
}

/** A larger scenario carries only the skills its steps name: its text is sent again with every model call of the turn. */
export const SCENARIO_INLINE_LIMIT = 8_000

/** Skills of a large scenario that its steps do not name: the scenario lists them and the model loads one when it needs it. */
function deferredSkills(scenario: ModeScenario, capabilities: ModeCapabilities): ModeSkill[] {
  const skills = capabilities.skills.filter(skill => scenario.skills.includes(skill.id))
  if (skills.reduce((size, skill) => size + skill.text.length, 0) <= SCENARIO_INLINE_LIMIT) return []
  const named = new Set(scenario.steps.join('\n').split(/[^\w-]+/))
  return skills.filter(skill => !named.has(skill.id))
}

function scenarioText(scenario: ModeScenario, capabilities: ModeCapabilities, renderSkill = skillText): string {
  const inputs = scenario.inputs.map(input => `- ${input.name}${input.required ? ' (обязательно)' : ''}: ${input.description}`)
  const deferred = deferredSkills(scenario, capabilities)
  const skills = capabilities.skills.filter(skill => scenario.skills.includes(skill.id) && !deferred.includes(skill)).map(renderSkill)
  return [
    `Сценарий «${scenario.title}» (${scenario.id}). Когда применять: ${scenario.when}`,
    ...(inputs.length ? ['Входы (возьми из просьбы; обязательного не хватает — спроси один раз):', ...inputs] : []),
    'Шаги по порядку:', ...scenario.steps.map((step, index) => `${index + 1}. ${step}`),
    `Готово, когда: ${scenario.done}`,
    ...(scenario.tools.length ? [`Инструменты: ${scenario.tools.join(', ')}.`] : []),
    ...(deferred.length ? [`Ещё навыки сценария. Загружай через ${CAPABILITY_LOAD_TOOL} по id, только когда дошёл до такого случая:`,
      ...deferred.map(skill => `- ${skill.id} — ${skill.title}. ${skill.when}`)] : []),
    ...skills
  ].join('\n')
}

/** Full text of a skill or a scenario (with its skills, see `deferredSkills`); null for an unknown id. */
export function capabilityText(capabilities: ModeCapabilities, id: string, renderSkill = skillText): string | null {
  const skill = capabilities.skills.find(item => item.id === id)
  if (skill) return renderSkill(skill)
  const scenario = capabilities.scenarios.find(item => item.id === id)
  return scenario ? scenarioText(scenario, capabilities, renderSkill) : null
}

/** `ids` is for a turn whose skills the dispatcher already chose: the rest only has to stay reachable. */
export type CapabilityCatalogKind = boolean | 'ids'

function shortCapabilityCatalogText(capabilities: ModeCapabilities, loaded: ReadonlySet<string>, idsOnly = false): string {
  if (idsOnly) {
    const ids = [...capabilities.scenarios, ...capabilities.skills].filter(item => !loaded.has(item.id)).map(item => item.id)
    return ids.length ? `Нужные тексты мода уже выбраны. Остальные сценарии и навыки загружай через ${CAPABILITY_LOAD_TOOL}, только если без них не обойтись: ${ids.join(', ')}.` : ''
  }
  const rows = [...capabilities.scenarios, ...capabilities.skills]
    .filter(item => !loaded.has(item.id))
    .map(item => `${item.id} — ${item.title.replace(/[\r\n]+/g, ' ')}`)
  return rows.length ? [`Загрузи нужный сценарий или навык через ${CAPABILITY_LOAD_TOOL} по id.`, ...rows].join('\n') : ''
}

/** One line per skill and scenario: what every turn carries instead of the full texts. */
export function capabilityCatalogText(capabilities: ModeCapabilities, loaded: ReadonlySet<string> = new Set(), builtin?: (id: string) => string): string {
  const rows = [
    ...capabilities.scenarios.filter(item => !loaded.has(item.id)).map(item => `- сценарий ${item.id} — ${item.title}: ${item.when}`),
    ...capabilities.skills.filter(item => !loaded.has(item.id)).map(item => `- навык ${item.id} — ${item.title}: ${item.when}`)
  ]
  if (!rows.length) return ''
  return [
    builtin?.('builtin.mode.catalog') ?? `Сценарии и навыки этого мода. Здесь только описания. Если просьба подходит под строку ниже, сначала вызови ${CAPABILITY_LOAD_TOOL} с её id, прочитай полный текст и действуй по нему; сценарий важнее навыка. Не подходит ни одна — отвечай без загрузки.`,
    ...rows
  ].join('\n')
}

/**
 * Prompt entries of the mode for one turn: instructions, the texts the dispatcher chose and the
 * catalog of everything else. Without a selection every instruction stays and nothing is preloaded.
 */
export function capabilityInstructions(capabilities: ModeCapabilities, modeName: string, selection?: CapabilitySelection | null, builtin?: (id: string) => string, shortCatalog: CapabilityCatalogKind = true): ChatInstruction[] {
  const off = new Set(selection?.instructionsOff ?? [])
  const out: ChatInstruction[] = capabilities.instructions
    .filter(item => item.required || !off.has(item.id))
    .map(item => ({ id: `mode-instruction-${item.id}`, title: item.title, enabled: true,
      description: `Инструкция мода «${modeName}»${item.required ? ', обязательная' : ''}.`, text: item.text }))
  const loaded = new Set<string>()
  const scenario = selection?.scenarioId ? capabilities.scenarios.find(item => item.id === selection.scenarioId) : undefined
  if (scenario) {
    loaded.add(scenario.id)
    const deferred = deferredSkills(scenario, capabilities).map(skill => skill.id)
    for (const id of scenario.skills) if (!deferred.includes(id)) loaded.add(id)
    out.push({ id: `mode-scenario-${scenario.id}`, title: `Сценарий «${scenario.title}»`, enabled: true,
      description: `Сценарий мода «${modeName}», выбран для этого хода.`, text: scenarioText(scenario, capabilities) })
  }
  for (const id of selection?.skillIds ?? []) {
    const skill = capabilities.skills.find(item => item.id === id)
    if (!skill || loaded.has(id)) continue
    loaded.add(id)
    out.push({ id: `mode-skill-${id}`, title: `Навык «${skill.title}»`, enabled: true,
      description: `Навык мода «${modeName}», выбран для этого хода.`, text: skillText(skill) })
  }
  const catalog = selection && shortCatalog
    ? shortCapabilityCatalogText(capabilities, loaded, shortCatalog === 'ids')
    : capabilityCatalogText(capabilities, loaded, builtin)
  if (catalog) out.push({ id: 'mode-catalog', title: 'Сценарии и навыки мода', enabled: true,
    description: `Каталог мода «${modeName}»: описания, полный текст подгружается по необходимости.`, text: catalog })
  return out
}

/** The text sent to the dispatcher model. It sees descriptions only, never full texts. */
/** A shorter request is clear as it is: laying it out costs more than it gives. */
export const OUTLINE_MIN_REQUEST = 400
const DISPATCH_REQUEST = 4000, OUTLINE_REQUEST = 12_000
export const outlineApplies = (capabilities: ModeCapabilities, request: string) => {
  const size = request.trim().length
  return !!capabilities.dispatcher.outline && size >= OUTLINE_MIN_REQUEST && size <= OUTLINE_REQUEST
}
/** The part of the request that the dispatcher sees. */
export const dispatchRequest = (capabilities: ModeCapabilities, request: string) =>
  request.trim().slice(0, outlineApplies(capabilities, request) ? OUTLINE_REQUEST : DISPATCH_REQUEST)

const plain = (text: string) => text.toLowerCase().replace(/ё/g, 'е').replace(/[«»"“”„'`*]/g, '').replace(/\s+/g, ' ').trim()
/** Drops everything the request does not say: a limit must be its quote, and a number or a name in code must occur in it. */
export function parseOutline(raw: unknown, request: string): RequestOutline | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const value = raw as Record<string, unknown>, source = plain(request)
  const grounded = (text: string) => (text.match(/\d+(?:[.,]\d+)*|[\w-]*[A-Za-z][\w./-]*/g) ?? []).every(token => source.includes(plain(token.replace(/[./-]+$/, ''))))
  const goal = line(value.goal), done = line(value.done)
  if (!goal || !grounded(goal)) return undefined
  const limits = lines(value.limits).filter(item => plain(item).length > 3 && source.includes(plain(item).replace(/[.;,]+$/, ''))).slice(0, 12)
  return { goal, limits: [...new Set(limits)], ...(done && grounded(done) ? { done } : {}), unclear: lines(value.unclear).slice(0, 5) }
}
/** Goes after the message of the user. */
export function outlineText(outline: RequestOutline): string {
  return ['Разбор просьбы выше, сделанный автоматически. Если он расходится с просьбой, верна просьба.', `Цель: ${outline.goal}`,
    ...(outline.limits.length ? ['Соблюсти:', ...outline.limits.map(item => `- ${item}`)] : []),
    ...(outline.done ? [`Готово, когда: ${outline.done}`] : []),
    ...(outline.unclear.length ? ['Неясно (решай сам по смыслу; спрашивай, только если от ответа зависит результат):', ...outline.unclear.map(item => `- ${item}`)] : [])].join('\n')
}

export function dispatcherPrompt(capabilities: ModeCapabilities, request: string, rules?: string): string {
  const optional = capabilities.instructions.filter(item => !item.required)
  return [
    'Ты диспетчер. Не отвечай на просьбу и не выполняй её. Выбери, что понадобится ассистенту для этой просьбы.',
    'Сценарии (id — когда применять):',
    ...(capabilities.scenarios.length ? capabilities.scenarios.map(item => `- ${item.id} — ${item.title}: ${item.when}`) : ['- нет']),
    'Навыки (id — когда применять):',
    ...(capabilities.skills.length ? capabilities.skills.map(item => `- ${item.id} — ${item.title}: ${item.when}`) : ['- нет']),
    'Необязательные инструкции (id — название):',
    ...(optional.length ? optional.map(item => `- ${item.id} — ${item.title}`) : ['- нет']),
    rules ?? 'Правила: scenario — не больше одного id и только когда просят выполнить именно эту задачу целиком; простой вопрос («какая версия», «сколько», «что с …») — это не сценарий, ставь null. Просьба исправить, добавить или изменить что-либо — не сценарий проверки, аудита или приёмки, даже если после правки просят проверить: ставь null. skills — id навыков, нужных сверх сценария. instructionsOff — id необязательных инструкций, которые к просьбе явно не относятся; инструкции об оформлении, стиле и формате ответа не отключай; при сомнении не отключай.',
    ...(outlineApplies(capabilities, request) ? ['Разбери просьбу в поле request: goal — что нужно получить, одно предложение; limits — все ограничения, запреты, исключения, числа и условия из просьбы, каждое дословной цитатой; done — по чему видно, что готово; unclear — что в просьбе допускает разные решения, обычно пусто. Ничего не добавляй от себя.'] : []),
    `Верни только JSON без пояснений: {"scenario":"id или null","skills":["id"],"instructionsOff":["id"],"reason":"одна короткая фраза"${outlineApplies(capabilities, request) ? ',"request":{"goal":"…","limits":["цитата"],"done":"…","unclear":[]}' : ''}}`,
    `Просьба пользователя:\n${dispatchRequest(capabilities, request)}`
  ].join('\n')
}

function scenarioModel(scenario: ModeScenario | undefined, allowed: (model: string) => boolean,
  allowAutomaticSelection: boolean): string | undefined {
  return allowAutomaticSelection ? scenario?.models.find(allowed) : undefined
}

/**
 * Reads the dispatcher answer. Unknown ids are dropped and required instructions stay on.
 * Null when the answer is not usable:
 * the turn then runs with the full set.
 */
export function parseDispatcherAnswer(capabilities: ModeCapabilities, answer: string,
  allowed: (model: string) => boolean = () => true, request = ''): CapabilitySelection | null {
  const start = answer.indexOf('{'), end = answer.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let value: Record<string, unknown>
  try { value = JSON.parse(answer.slice(start, end + 1)) as Record<string, unknown> } catch { return null }
  if (!value || typeof value !== 'object') return null
  const ids = (list: unknown) => Array.isArray(list) ? [...new Set(list.filter((item): item is string => typeof item === 'string'))] : []
  const scenario = typeof value.scenario === 'string' ? capabilities.scenarios.find(item => item.id === value.scenario) : undefined
  const skills = new Set(capabilities.skills.map(item => item.id))
  const optional = new Set(capabilities.instructions.filter(item => !item.required).map(item => item.id))
  const model = scenarioModel(scenario, allowed, false)
  const outline = outlineApplies(capabilities, request) ? parseOutline(value.request, request) : undefined
  return {
    ...(scenario ? { scenarioId: scenario.id } : {}),
    skillIds: ids(value.skills).filter(id => skills.has(id) && !scenario?.skills.includes(id)),
    instructionsOff: ids(value.instructionsOff).filter(id => optional.has(id)),
    ...(model ? { model } : {}),
    ...(line(value.reason, 200) ? { reason: line(value.reason, 200) } : {}),
    ...(outline ? { outline } : {})
  }
}
