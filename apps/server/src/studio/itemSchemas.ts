import { z } from 'zod'
import { STAND_ACTIONS } from '@voicechat/shared'
import { mediaInputs } from '../agents/remoteMedia.js'
import { screenInputs } from '../agents/remoteScreen.js'
import { machineActInput } from '../mcp/machineAct.js'
import { machineListInput } from '../mcp/chatComputers.js'
import { machineLookInput } from '../mcp/machineLook.js'
import { machineVideoInput } from '../mcp/machineVideo.js'
import { machineListenInput, machineSayInput } from '../mcp/machineSound.js'

// Registration defaults for offline inspection. A turn's tools/list takes
// precedence for conditional parameters and account-specific limits.
const PROD_QUERIES = ['db-size', 'table-sizes', 'connections', 'long-queries', 'locks'] as const
const SERVICE = /^[a-z][a-z0-9-]{1,40}$/
const IMAGE = /^ghcr\.io\/sislex\/[a-z0-9._-]+:[A-Za-z0-9._-]{1,128}$/
const TRAIN_APP = /^[a-z][a-z0-9-]{1,30}$/
const TRAIN_ID = /^\d{8}-\d{6}-\d{1,5}$/
const PR_REPOSITORY = /^sislex\/[A-Za-z0-9._-]{1,100}$/
const BRANCH = /^[A-Za-z0-9._\/-]{1,200}$/
const version = z.string().max(64).regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
const id = z.string().min(1).max(128).regex(/^[\w-]+$/)
const confirmCode = z.string().max(32).optional()
const machine = z.string().trim().min(1).max(200)
const machineParam = { machine: z.string().optional() }
const play = mediaInputs['media.play']
const shapes: Record<string, z.ZodRawShape> = {
  console_read: {},
  console_context: {},
  console_run: { command: z.string(), confirm: z.boolean().optional() },
  console_input: { data: z.string() },
  console_keys: { keys: z.array(z.string()) },
  studio_read: {},
  studio_submit: {report:z.string().trim().min(1).max(12000)},
  chat_files_write: { name: z.string().min(1).max(200), mimeType: z.string().max(128), text: z.string().optional(), base64: z.string().optional() },
  chat_image_generate: { prompt: z.string().trim().min(1).max(8000), size: z.string().max(12).optional(), source: z.string().max(1200).optional() },
  machine_list: machineListInput,
  machine_look: machineLookInput,
  machine_act: machineActInput,
  machine_camera_record: machineVideoInput,
  machine_listen: machineListenInput,
  machine_say: machineSayInput,
  chat_files_list: { offset: z.number().int().min(0).default(0) },
  chat_files_read: { path: z.string().max(1200), offset: z.number().int().min(0).default(0) },
  history_search: { query: z.string().min(1), limit: z.number().int().min(1).max(20).default(10) },
  history_get: { messageId: z.string().min(1), around: z.number().int().min(0).max(5).default(2) },
  write: { path: z.string(), content: z.string(), ...machineParam },
  historical_evidence_verify: { commandId: z.string().uuid() },
  bash: { command: z.string(), timeout_ms: z.number().optional(), confirm: z.boolean().optional(), ...machineParam },
  read: { path: z.string(), offset: z.number().int().min(1).optional(), limit: z.number().int().min(1).optional(), ...machineParam },
  image: { path: z.string().min(1), ...machineParam },
  grep: { pattern: z.string().min(1), path: z.string().optional(), glob: z.string().optional(), maxMatches: z.number().int().min(1).optional(), ...machineParam },
  edit: { path: z.string(), oldString: z.string().min(1), newString: z.string(), replaceAll: z.boolean().optional(), ...machineParam },
  machines: {},
  attachment_to_make: { uploadId: z.string(), path: z.string() },
  machine_to_make: { machinePath: z.string(), path: z.string() },
  make_to_machine: { path: z.string(), machinePath: z.string() },
  machine_speaker_say: { speakerId: play.speakerId, data: play.data.optional(), mimeType: play.mimeType.optional(), text: z.string().trim().min(1).max(4096).optional(), voice: z.string().min(1).max(256).optional() },
  prod_status: {},
  release_list: { limit: z.number().int().min(1).max(50).optional() },
  release_preflight: { agentId: z.string().min(1).max(128).regex(/^[\w-]+$/).optional() },
  repo_changes: { applications: z.array(z.string().max(40)).max(12).optional() },
  make_stands: { conversationId: z.string().max(500).optional(), git: z.boolean().optional() },
  stand_sync_dev: { conversationId: z.string().trim().min(1).max(500), standIds: z.array(z.string().min(1)).optional(), restart: z.boolean().optional() },
  prod_smoke: {},
  release_train_start: { applications: z.array(z.string().regex(TRAIN_APP)).min(1).max(12), agentId: z.string().max(128).optional(), confirmationCode: z.string().max(32).optional() },
  release_train_resume: { trainId: z.string().regex(TRAIN_ID), agentId: z.string().regex(/^[\w-]{1,128}$/).optional(), confirmationCode: z.string().max(32).optional() },
  package_release: { package: z.enum(['core-ui']), summary: z.string().min(3).max(500), agentId: z.string().max(128).optional(), confirmationCode: z.string().max(32).optional() },
  image_build_push: { image: z.enum(['storage']), commit: z.string().regex(/^[0-9a-f]{40}$/), agentId: z.string().max(128).optional(), confirmationCode: z.string().max(32).optional() },
  release_train_status: { trainId: z.string().regex(TRAIN_ID).optional(), agentId: z.string().max(128).optional() },
  release_ship_cancel: {},
  release_ship: { deploy: z.boolean().optional(), applications: z.array(z.string().regex(TRAIN_APP)).min(1).max(12).optional(), coreUi: z.boolean().optional(), summary: z.string().min(3).max(500).optional(), agentId: z.string().max(128).optional(), confirmationCode: z.string().max(32).optional() },
  release_ship_status: { waitSeconds: z.number().int().min(0).max(240).optional() },
  site_release: { agentId: z.string().max(128).optional(), confirmationCode: z.string().max(32).optional() },
  site_release_status: { waitSeconds: z.number().int().min(0).max(240).optional(), agentId: z.string().max(128).optional() },
  pr_create: { repository: z.string().regex(PR_REPOSITORY), head: z.string().regex(BRANCH), base: z.string().regex(BRANCH).optional(), title: z.string().min(3).max(200), body: z.string().max(20_000).optional() },
  pr_status: { repository: z.string().regex(PR_REPOSITORY), number: z.number().int().positive() },
  pr_merge: { repository: z.string().regex(PR_REPOSITORY), number: z.number().int().positive(), sha: z.string().regex(/^[0-9a-f]{40}$/).optional(), confirmationCode: z.string().max(32).optional() },
  prod_disk: {},
  prod_containers: {},
  prod_logs: { service: z.string().regex(SERVICE), lines: z.number().int().min(1).max(300).optional() },
  prod_db_query: { query: z.enum(PROD_QUERIES) },
  prod_db_select: { sql: z.string().trim().min(8).max(4000) },
  prod_storage_switch: { target: z.enum(['m6', 'local']), confirmationCode: z.string().max(32).optional() },
  prod_service_switch: { service: z.string().regex(SERVICE), image: z.string().regex(IMAGE), confirmationCode: z.string().max(32).optional() },
  component_tokens: { days: z.number().int().min(1).max(60).optional() },
  operator_notes: { query: z.string().max(200).optional() },
  operator_note_save: { text: z.string().min(3).max(1000), kind: z.enum(['decision', 'permission', 'fact']).optional(), id: z.string().max(64).optional() },
  operator_note_delete: { id: z.string().max(64) },
  operator_machines: {},
  operator_machine_media: { agentId: z.string().regex(/^[\w-]{1,128}$/), camera: z.boolean(), microphone: z.boolean(), speaker: z.boolean(), confirmationCode: confirmCode },
  operator_machine_update: { agentId: z.string().min(1).max(128).regex(/^[\w-]+$/) },
  operator_machine_select: { agentId: z.string().min(1).max(128).regex(/^[\p{L}\p{N}_ .-]+$/u) },
  operator_machine_exec: { command: z.string().min(1).max(20_000), agentId: z.string().min(1).max(128).regex(/^[\p{L}\p{N}_ .-]+$/u).optional(), timeoutSeconds: z.number().int().min(1).max(600).optional() },
  runner_status: {},
  local_models: {},
  lab_experiment_start: { spec: z.record(z.string(), z.unknown()), confirmedBudgetUsd: z.number().finite().nonnegative().optional() },
  lab_experiment_status: { experimentId: z.string().max(64).optional() },
  operator_journal: { limit: z.number().int().min(1).max(100).optional() },
  runtime_context: {},
  user_settings: {},
  usage: { unit: z.enum(['hour', 'day', 'week']).default('day'), from: z.number().optional(), to: z.number().optional(), conversationId: z.string().optional() },
  page_check: { task: z.string().max(4_000).optional(), id: z.string().max(32).optional() },
  research: { task: z.string().max(4_000).optional(), id: z.string().max(32).optional() },
  capability_load: { id: z.string().trim().min(1).max(48) },
  deploy_prod: { confirmationCode: z.string().max(32).optional() },
  projects: { projectId: z.string().trim().min(1).max(200).optional() },
  machine_stands: { machine },
  stand_attach: { machine, stand: z.union([machine, z.number().int()]) },
  stand_detach: {},
  stand_conversations: { query: z.string().max(256).optional() },
  stand_conversation_read: { id: machine },
  stand_control: { action: z.enum(STAND_ACTIONS), service: z.string().regex(/^[a-zA-Z0-9][\w.-]{0,80}$/).optional() },
  release_create: { version, agentId: id.optional(), confirmationCode: confirmCode },
  release_status: { releaseId: id },
  release_deploy: { releaseId: id, confirmationCode: confirmCode, forceReason: z.string().trim().min(1).max(500).optional() },
  search: { module: z.string().optional(), query: z.string(), limit: z.number().optional() },
  document: { module: z.string().optional(), documentId: z.string(), anchor: z.string().optional(), offset: z.number().int().nonnegative().optional() },
  topics: { module: z.string().optional() },
  stand_sync_dev_attached: { repository: z.string().min(1).max(1024).optional() },
  make_stands_attached: { conversationId: z.string().optional(), git: z.boolean().optional() },
  machine_camera_snapshot: mediaInputs['media.snapshot'],
  machine_microphone_record: mediaInputs['media.record'],
  web_search: { query: z.string().max(1000) },
  machine_browser_open: screenInputs['browser.open'],
  machine_browser_screenshot: screenInputs['browser.screenshot'],
  machine_browser_click: screenInputs['browser.click'],
  machine_browser_type: screenInputs['browser.type'],
  machine_browser_key: screenInputs['browser.key'],
  machine_browser_axtree: screenInputs['browser.axtree'],
  machine_screen_capture: screenInputs['screen.capture'],
  machine_screen_input: screenInputs['screen.input'],
}

export function registeredSchema(name: string, attached: boolean) {
  const shape = shapes[attached ? name + '_attached' : name]
  return shape ? z.toJSONSchema(z.object(shape), { io: 'input', unrepresentable: 'any' }) : null
}
