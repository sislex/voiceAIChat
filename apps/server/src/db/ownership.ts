// Карта владения таблицами SQLite: у каждой таблицы ровно один доменный репозиторий
// (apps/server/src/db/repos/<домен>.ts), и только он имеет право писать в неё. Чужие таблицы
// репозиторий читает напрямую (JOIN) — это допускается, но считается и не должно расти;
// писать в чужую таблицу нельзя вовсе — только через метод владельца. Проверяет ownership.test.ts; зачем всё
// это — docs/plans/db-repositories.md.
//
// Меняешь схему — сначала впиши таблицу сюда, иначе гейт не пропустит.

export type RepoDomain = 'studioVariables' | 'freshness' | 'github' | 'storage' | 'environments' | 'identity' | 'settings' | 'llm' | 'chat' | 'machines' | 'projects' | 'tasks' | 'ci' | 'qa' | 'releases' | 'kb' | 'memory'

export const TABLE_OWNER: Record<RepoDomain, readonly string[]> = {
  studioVariables: ['studio_variables', 'studio_variable_audit'],
  freshness: ['studio_fingerprints', 'studio_dependencies', 'studio_schema_hashes', 'studio_rechecks'],
  memory: ['user_memory_facts', 'memory_turn_refs', 'user_memory_consents'],
  github: ['github_users', 'github_projects', 'github_audit', 'github_make_projects', 'github_make_audit'],
  storage: ['storage_uploads', 'storage_lock', 'storage_spaces', 'storage_space_refs', 'storage_entries', 'storage_shares', 'storage_acceptances'],
  environments: ['environments', 'environment_configurations', 'environment_operations', 'environment_settings', 'environment_links'],
  identity: ['google_accounts', 'identity_sign_in_tickets', 'users', 'identity_subjects', 'sessions', 'session_revocations', 'security_events', 'invites', 'email_verifications', 'password_reset_tokens', 'login_device_emails', 'user_llm_access', 'tenants', 'tenant_memberships', 'tariff_plans', 'tenant_tariffs', 'team_tenants', 'team_tenant_memberships', 'team_tenant_tariffs', 'team_tenant_invitations', 'applications', 'application_grants', 'application_audit', 'public_client_access', 'public_client_codes', 'public_client_families', 'public_client_redirects', 'public_client_refresh'],
  settings: ['user_memory_settings', 'settings', 'app_config', 'schema_migrations', 'operator_journal', 'shared_modes'],
  llm: ['llm_engines', 'model_prices', 'model_token_grants', 'web_daily_usage'],
  chat: ['site_tariff_events', 'site_tariff_turns', 'mode_pairs', 'mode_trials', 'studio_corrections', 'builtin_revisions', 'conversations', 'turn_stages', 'plan_stage_results', 'plan_runs', 'plan_workspaces', 'plan_changes', 'turn_stage_snapshots', 'turn_snapshots', 'snapshot_refs', 'snapshot_blobs', 'stage_snapshot_refs', 'studio_usage_turns', 'studio_usage_daily', 'operator_chats', 'operator_chat_turns', 'review_runs', 'messages', 'message_start_rejections', 'message_service_data', 'messages_fts', 'fts_state', 'speakers', 'conversation_context_events', 'conversation_draft_requests', 'studio_series_budget', 'conversation_turn_requests', 'conversation_turn_queue', 'conversation_turn_control', 'conversation_queue_preferences', 'chat_uploads', 'conversation_workspaces', 'conversation_groups', 'conversation_group_memberships', 'lab_tasks', 'mode_capability_drafts', 'lab_experiments', 'lab_runs', 'turn_diagnosis_confirmations'],
  machines: ['machine_vpn_networks', 'agents', 'machine_commands', 'machine_events', 'machine_storages', 'pending_storage_moves', 'chat_storage_bindings', 'generated_cleanup_retry', 'login_enrollments', 'machine_project_shares', 'machine_project_share_audit', 'project_machines', 'user_project_machine_defaults', 'user_project_release_machines', 'git_workspace_locks'],
  projects: ['integration_tokens', 'projects', 'project_members', 'project_member_role_audit', 'project_invitations', 'project_types', 'project_type_review_audit', 'kanban_columns', 'board_views', 'project_stand_previews'],
  tasks: ['tasks', 'task_comments', 'task_worklog', 'task_history', 'task_designs', 'task_creation_requests', 'task_creation_audit', 'task_improvements', 'task_rework_cycles', 'task_rework_attachments', 'task_attachments', 'task_repositories', 'task_launch_results', 'task_preparation_runs', 'task_preparation_events', 'task_preparation_steps', 'task_preparation_questions', 'task_preparation_notification_dismissals', 'assistant_orchestrations', 'assistant_orchestration_items'],
  ci: ['ci_commands', 'ci_slot_commands', 'ci_command_suggestions', 'ci_events', 'ci_fix_attempts', 'ci_gate_results', 'ci_interactions', 'ci_llm_configs', 'ci_stage_llm_configs', 'ci_run_kb_gaps', 'ci_run_kb_metrics', 'ci_run_logs', 'ci_run_steps', 'ci_run_tool_calls', 'ci_run_tool_responses', 'ci_run_usage', 'ci_runs', 'ci_settings', 'ci_stage_runs', 'ci_task_browser_checks', 'ci_task_process_stages', 'ci_test_events', 'ci_test_fix_cycles', 'ci_test_fix_decisions', 'ci_test_fix_targeted_runs', 'ci_test_fix_task_state', 'ci_test_group_configs', 'ci_test_group_runs', 'ci_test_runs', 'ci_test_targeted_runs', 'ci_workspaces', 'merge_runs', 'integration_test_runs', 'component_qa_runs'],
  qa: ['qa_sessions', 'qa_stage_runs', 'qa_preparation_runs', 'qa_criterion_results', 'qa_issues', 'qa_attachments', 'qa_audit', 'acceptance_criteria', 'acceptance_criterion_versions'],
  releases: ['project_releases', 'project_release_steps', 'project_release_events', 'release_notifications', 'application_releases', 'application_environments', 'application_deployments', 'browser_ui_release_operations'],
  kb: ['studio_skills', 'studio_knowledge', 'kb_documents', 'kb_usage_queries', 'kb_usage_sections', 'kb_usage_views']
}

/** Data which must never be copied from production into an environment snapshot. */
export const SNAPSHOT_SENSITIVE_TABLES = {
  sessions: ['sessions', 'session_revocations', 'identity_sign_in_tickets'],
  agentAndMachineTokens: ['agents', 'login_enrollments', 'machine_commands', 'machine_events'],
  githubSecrets: ['github_users', 'github_projects', 'github_make_projects'],
  studioVariables: ['studio_variables', 'studio_variable_audit'],
  vpnSecrets: ['machine_vpn_networks'],
  environmentSettings: ['environment_settings'],
  integrationTokens: ['integration_tokens', 'public_client_access', 'public_client_refresh', 'public_client_codes'],
  mailCodesAndQueues: ['email_verifications', 'password_reset_tokens', 'login_device_emails'],
  userMemory: ['user_memory_consents', 'user_memory_facts', 'user_memory_settings', 'memory_turn_refs'],
  studioLearning: ['studio_skills', 'studio_knowledge', 'studio_corrections'],
  turnSnapshots: ['snapshot_blobs', 'snapshot_refs', 'stage_snapshot_refs', 'turn_snapshots', 'turn_stage_snapshots'],
  conversationQueues: ['operator_chats', 'operator_chat_turns', 'review_runs', 'studio_series_budget', 'conversation_turn_requests', 'conversation_turn_queue', 'conversation_turn_control', 'conversation_queue_preferences'],
} as const

export const SNAPSHOT_EXCLUDED_TABLES = Object.freeze(
  [...new Set(Object.values(SNAPSHOT_SENSITIVE_TABLES).flat())].sort(),
)

/**
 * Записей в чужие таблицы нет — гейт ownership.test.ts требует ровно ноль. Появилась нужда
 * изменить чужую таблицу — добавь метод у владельца и позови его через this.repos.<домен>.
 */

/** Сколько чужих таблиц репозиторий читает напрямую. Верхняя планка; снижать можно, повышать — с обоснованием в PR. */
export const CROSS_READ_BUDGET: Record<RepoDomain, number> = {
  studioVariables: 0,
  freshness: 0,
  github: 0,
  storage: 0,
  environments: 0,
  identity: 0,
  settings: 0,
  llm: 0,
  chat: 5,
  machines: 3,
  projects: 5,
  tasks: 18,
  ci: 7,
  qa: 4,
  releases: 1,
  memory: 3, // Live access predicates on project_members, tasks and conversations.
  kb: 3
}
