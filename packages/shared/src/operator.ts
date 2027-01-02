/**
 * Operator mode: what each operator tool may do without asking. `read` inspects state, `act` changes
 * development state reversibly, `confirm` changes production, `main` or access and runs only with a
 * one-time code issued after the user agreed in the conversation.
 */
export type OperatorToolLevel = 'read' | 'act' | 'confirm'

export const OPERATOR_TOOL_POLICY = {
  prod_status: 'read',
  release_list: 'read',
  release_preflight: 'read',
  repo_changes: 'read',
  make_stands: 'read',
  stand_sync_dev: 'act',
  operator_chat_start: 'act',
  operator_chat_send: 'act',
  operator_chat_stop: 'act',
  operator_chat_read: 'read',
  operator_chat_status: 'read',
  operator_journal: 'read',
  operator_machines: 'read',
  operator_machine_select: 'act',
  operator_machine_update: 'act',
  operator_machine_media: 'confirm',
  operator_machine_exec: 'act',
  release_train_status: 'read',
  release_train_start: 'confirm',
  release_ship: 'confirm',
  release_ship_status: 'read',
  release_ship_cancel: 'act',
  site_release: 'confirm',
  site_release_status: 'read',
  release_train_resume: 'confirm',
  pr_status: 'read',
  prod_disk: 'read',
  prod_containers: 'read',
  prod_logs: 'read',
  prod_db_query: 'read',
  prod_db_select: 'read',
  prod_storage_switch: 'confirm',
  prod_service_switch: 'confirm',
  package_release: 'confirm',
  component_tokens: 'read',
  operator_notes: 'read',
  operator_note_save: 'act',
  operator_note_delete: 'act',
  image_build_push: 'confirm',
  pr_create: 'act',
  pr_merge: 'act',
  /** pr_merge into a base other than dev. */
  pr_merge_protected: 'confirm',
  prod_smoke: 'act',
  lab_experiment_start: 'act',
  lab_experiment_status: 'read',
  runner_status: 'read',
  local_models: 'read',
  release_create: 'confirm',
  release_deploy: 'confirm',
  deploy_prod: 'confirm',
} as const satisfies Record<string, OperatorToolLevel>

export type OperatorToolName = keyof typeof OPERATOR_TOOL_POLICY

export function operatorToolLevel(name: string): OperatorToolLevel | undefined {
  return Object.hasOwn(OPERATOR_TOOL_POLICY, name) ? OPERATOR_TOOL_POLICY[name as OperatorToolName] : undefined
}

/** Changing tools a rehearsal still runs: they only choose or inspect a machine. */
const REHEARSAL_PASSTHROUGH: readonly string[] = ['operator_machine_select', 'operator_machine_exec', 'prod_smoke']

/** Whether a laboratory rehearsal answers the tool instead of running it. */
export function operatorToolRehearsed(name: string): boolean {
  const level = operatorToolLevel(name)
  return (level === 'act' || level === 'confirm') && !REHEARSAL_PASSTHROUGH.includes(name)
}

export interface OperatorJournalEntry {
  id: string
  userId: string
  projectId: string | null
  conversationId: string | null
  tool: string
  level: OperatorToolLevel
  /** Arguments without secrets, as the tool received them. */
  args: Record<string, unknown>
  outcome: 'ok' | 'error' | 'confirmation_required'
  /** Short result or error code; never a log or a secret. */
  result: string
  createdAt: number
}
