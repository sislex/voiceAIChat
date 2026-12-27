import { REASONING_EFFORTS, type ConversationAssistantMode, type ReasoningEffort } from './types'
import { parseModeCapabilities, type ModeCapabilities } from './capabilities'

/**
 * Shared modes: any user creates a mode and shares it with other users or with projects (every
 * member of the project). The creator owns the mode; only the creator or a system administrator
 * edits it. An operator mode (`assistantMode: 'operator'`) gives operator tools only when its owner
 * is a system administrator, so operator power always comes from an administrator's share.
 */
export type SharedModeGrant =
  | { kind: 'user'; userId: string }
  | { kind: 'project'; projectId: string }

export interface SharedModeOptions {
  /** Copied to the conversation when the mode is selected. */
  reasoningEffort?: ReasoningEffort
  /** Ask for a one-time confirmation before `confirm` level operator tools. Off by default. */
  confirmations: boolean
  /** The mode works only while the conversation runs on a machine. */
  requireMachine: boolean
}

export interface SharedMode {
  parent?: import('./studioModes').StudioModePin
  archived?: boolean
  blockOrder?: import('./blockOrder').BlockOrder
  orderRevision?: string
  orderHistory?: import('./blockOrder').BlockOrderRevision[]
  id: string
  name: string
  description: string
  assistantMode: ConversationAssistantMode
  /** Context items the mode turns off. */
  disabled: string[]
  /** `provider:model`, empty for the conversation's current model. */
  model: string
  /** Text appended to the mode instructions of every turn. */
  instructions: string
  /** Instructions, skills, scenarios and the dispatcher of the mode; absent in modes saved before 2026-12-25. */
  capabilities?: ModeCapabilities
  options: SharedModeOptions
  grants: SharedModeGrant[]
  version: number
  builtin?: boolean
  createdBy: string
  createdAt: number
  updatedAt: number
}

/** What a user sees in the mode selector of a project. */
export type SharedModeSummary = Pick<SharedMode, 'id' | 'name' | 'description' | 'assistantMode' | 'model' | 'version' | 'options' | 'createdBy'> & { editable: boolean }

export interface SharedModeInput {
  name: string
  description?: string
  assistantMode: ConversationAssistantMode
  disabled?: string[]
  model?: string
  instructions?: string
  capabilities?: ModeCapabilities
  options?: Partial<SharedModeOptions>
  grants?: SharedModeGrant[]
  /** Required when updating: the version the editor started from. */
  version?: number
}

export const SHARED_MODE_ID_PREFIX = 'shared:'
export const SISLEXA_OPERATOR_MODE_ID = 'shared:sislexa-operator'
export const SISLEXA_OPERATOR_MODE_NAME = 'Sislexa: оператор'
/** Modes one user may own. */
export const SHARED_MODE_LIMIT = 50
export const SHARED_MODE_GRANT_LIMIT = 500

const ASSISTANT_MODES: readonly ConversationAssistantMode[] = ['chat', 'workspace', 'make', 'console', 'operator']

export const DEFAULT_SHARED_MODE_OPTIONS: SharedModeOptions = { confirmations: false, requireMachine: false }

/** The built-in operator mode: full access, works on the production machine by default, available to administrators. */
export function builtinOperatorMode(now: number): SharedMode {
  return {
    id: SISLEXA_OPERATOR_MODE_ID, name: SISLEXA_OPERATOR_MODE_NAME,
    description: 'Оператор Sislexa: машины, стенды, канбан, логи, мерж, выпуск и деплой.',
    assistantMode: 'operator', disabled: [], model: '', instructions: '',
    options: { confirmations: false, requireMachine: true }, grants: [], version: 1, builtin: true,
    createdBy: 'system', createdAt: now, updatedAt: now
  }
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function parseGrant(raw: unknown): SharedModeGrant | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (value.kind === 'user') {
    const userId = text(value.userId, 200)
    return userId ? { kind: 'user', userId } : null
  }
  if (value.kind === 'project') {
    const projectId = text(value.projectId, 200)
    return projectId ? { kind: 'project', projectId } : null
  }
  return null
}

export function grantKey(grant: SharedModeGrant): string {
  return grant.kind === 'user' ? `user\u0000${grant.userId}` : `project\u0000${grant.projectId}`
}

/** Validates editor input. Returns an error message for the administrator, or the clean value. */
export function parseSharedModeInput(raw: unknown): { ok: true; value: SharedModeInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'Пустое описание мода' }
  const value = raw as Record<string, unknown>
  const name = text(value.name, 60)
  if (!name) return { ok: false, error: 'Укажите название мода' }
  if (!ASSISTANT_MODES.includes(value.assistantMode as ConversationAssistantMode)) return { ok: false, error: 'Неизвестный базовый режим' }
  const model = text(value.model, 120)
  if (model && !/^(claude|codex):\S+$/.test(model)) return { ok: false, error: 'Модель указывается как provider:model' }
  const grants: SharedModeGrant[] = []
  const seen = new Set<string>()
  if (value.grants !== undefined && !Array.isArray(value.grants)) return { ok: false, error: 'Выдача мода должна быть списком' }
  for (const item of (value.grants as unknown[] | undefined) ?? []) {
    const grant = parseGrant(item)
    if (!grant) return { ok: false, error: 'Неверная запись выдачи мода' }
    if (!seen.has(grantKey(grant))) { seen.add(grantKey(grant)); grants.push(grant) }
  }
  if (grants.length > SHARED_MODE_GRANT_LIMIT) return { ok: false, error: 'Слишком много записей выдачи' }
  if (value.capabilities && typeof value.capabilities === 'object' && 'blockOrder' in value.capabilities)
    return { ok: false, error: 'Use the dedicated block-order endpoint' }
  const capabilities = parseModeCapabilities(value.capabilities)
  if (!capabilities.ok) return capabilities
  const options = value.options && typeof value.options === 'object' ? value.options as Record<string, unknown> : {}
  const effort = options.reasoningEffort
  const reasoningEffort = REASONING_EFFORTS.find(item => item === effort)
  if (effort != null && effort !== '' && !reasoningEffort) {
    return { ok: false, error: 'Неизвестная глубина размышления' }
  }
  return { ok: true, value: {
    name, description: text(value.description, 240), assistantMode: value.assistantMode as ConversationAssistantMode,
    disabled: Array.isArray(value.disabled) ? [...new Set(value.disabled.filter((item): item is string => typeof item === 'string'))].slice(0, 500) : [],
    model, instructions: text(value.instructions, 20_000),
    ...(value.capabilities !== undefined && value.capabilities !== null ? { capabilities: capabilities.value } : {}),
    options: {
      // Omission preserves the saved value on merge. An explicit empty value clears it.
      ...('reasoningEffort' in options ? { reasoningEffort } : {}),
      ...(typeof options.confirmations === 'boolean' ? { confirmations: options.confirmations } : {}),
      ...(typeof options.requireMachine === 'boolean' ? { requireMachine: options.requireMachine } : {})
    },
    grants, ...(typeof value.version === 'number' && Number.isInteger(value.version) ? { version: value.version } : {})
  } }
}

/** Facts about a user that decide which shares match. */
export interface SharedModeViewer {
  userId: string
  systemAdmin: boolean
  /** Projects the user is a member of. */
  projectIds: ReadonlySet<string>
}

/**
 * True when the viewer may use the mode: the owner, a user share, a share with one of the viewer's
 * projects, or the built-in operator mode for a system administrator.
 */
export function sharedModeAvailable(mode: Pick<SharedMode, 'grants' | 'createdBy' | 'builtin'>, viewer: SharedModeViewer): boolean {
  if (mode.createdBy === viewer.userId) return true
  if (mode.builtin && viewer.systemAdmin) return true
  return mode.grants.some(grant => grant.kind === 'user' ? grant.userId === viewer.userId : viewer.projectIds.has(grant.projectId))
}

export function sharedModeEditable(mode: Pick<SharedMode, 'createdBy' | 'builtin'>, viewer: Pick<SharedModeViewer, 'userId' | 'systemAdmin'>): boolean {
  return viewer.systemAdmin || (!mode.builtin && mode.createdBy === viewer.userId)
}

export function sharedModeSummary(mode: SharedMode, viewer: Pick<SharedModeViewer, 'userId' | 'systemAdmin'>): SharedModeSummary {
  return { id: mode.id, name: mode.name, description: mode.description, assistantMode: mode.assistantMode, model: mode.model,
    version: mode.version, options: mode.options, createdBy: mode.createdBy, editable: sharedModeEditable(mode, viewer) }
}
