import { MEDIA_OFF } from './remoteMedia'
export * from './remoteMedia'
// Compatibility for released UI Foundation consumers; implementation belongs to Agent.
import { DEFAULT_AGENT_POLICY as ownerDefaults } from '@sislexa/agent-contracts/agentProtocol'
export * from '@sislexa/agent-contracts/agentProtocol'
export const DEFAULT_AGENT_POLICY = { ...ownerDefaults, remoteScreen: 'off', remoteMedia: MEDIA_OFF } as const satisfies AgentPolicy
export * from './devProcess'
export type { GitRunRequest, GitRunResult, GitRunRequestMessage, GitRunResponseMessage } from './github'

type OwnerAgentToServer = import('@sislexa/agent-contracts/agentProtocol').AgentToServer
type OwnerAgentRegister = Extract<OwnerAgentToServer, { t: 'agent.register' }>

export interface AgentInstance {
  instanceId: string
  pid: number
  /** Unix milliseconds. */
  startedAt: number
  hostname: string
  role: 'service' | 'handoff' | 'manual'
}

export interface AgentHealth {
  reconnects10m: number
  duplicate: boolean
  warning?: string
}

export type AgentDuplicate = {
  t: 'agent.duplicate'
  action: 'stay' | 'exit'
  other: AgentInstance & { version: string }
}

export interface AgentCapabilities {
  fsRoot?: boolean
  mediaRecordVideo?: boolean
}

type OwnerFsOp = import('@sislexa/agent-contracts/agentProtocol').FsOp
type RootedOp = Extract<OwnerFsOp, { t: 'fs.read' | 'fs.read-prefix' | 'fs.write' }>
export type FsOp = Exclude<OwnerFsOp, RootedOp> | (RootedOp & { root?: string })

/** Android is supported by the Agent owner; the pinned archive predates that extension. */
export type AgentRegister = Omit<OwnerAgentRegister, 'supervisor'> & Partial<AgentInstance> & {
  capabilities?: AgentCapabilities
  supervisor?: OwnerAgentRegister['supervisor'] | 'android'
}

export const AGENT_UPDATE_PHASES = ['download', 'verified', 'new_started', 'new_online', 'old_stopped', 'rolled_back', 'error'] as const
export type AgentUpdatePhase = typeof AGENT_UPDATE_PHASES[number]
export type AgentUpdateProgress = { t: 'agent.updateProgress'; phase: AgentUpdatePhase; message?: string }
// SA-57 (sislex/agent cc48bc8), pending adoption by the pinned archive.
export const UPDATE_FAILURE_CODES = [
  'unsupported_bundle_path', 'unsupported_runtime', 'invalid_update', 'update_pending',
  'sha256_mismatch', 'handoff_timeout', 'candidate_exited', 'candidate_start_failed',
  'candidate_disconnected', 'version_mismatch', 'download_failed', 'download_timeout',
  'download_too_large', 'rollback_failed', 'update_failed'
] as const
export const UPDATE_FAILURE_STAGES = ['download', 'checksum', 'staging', 'syntax', 'handoff', 'rollback'] as const
export interface AgentUpdateFailure {
  code: typeof UPDATE_FAILURE_CODES[number]
  stage: typeof UPDATE_FAILURE_STAGES[number]
  /** Failure time in Unix milliseconds. */
  at: number
}

export type AgentUpdateResult = Extract<OwnerAgentToServer, { t: 'agent.updateResult' }> & {
  lastFailure?: AgentUpdateFailure
  /** Earliest retry time in Unix milliseconds. */
  nextRetryAt?: number
}
export type AgentUpdateOutcome = AgentUpdateResult['status']

/** Last attempt on this machine. Only observed phases are included, in receipt order. */
export interface AgentUpdateStatus extends Pick<AgentUpdateResult, 'code' | 'count' | 'lastFailure' | 'nextRetryAt'> {
  status: AgentUpdateOutcome | 'updating'
  message: string
  at: number
  phases?: AgentUpdatePhase[]
  targetVersion?: string
}

export type AgentUpdateSnapshot = { updateStatus: AgentUpdateStatus | null }
export * from './remoteScreen'
export type AgentPolicy = import('@sislexa/agent-contracts').AgentPolicy & {
  remoteMedia?: import('./remoteMedia').RemoteMediaPolicy
  remoteScreen?: import('./remoteScreen').RemoteScreenMode
}
export type AgentWithUpdate = import('@sislexa/agent-contracts').AgentInfo & { policy: AgentPolicy; health?: AgentHealth; updateStatus?: AgentUpdateStatus }

export interface AgentUpdateResponse {
  ok: true
  os: string
  output: string
  alreadyCurrent?: boolean
  updateStatus?: AgentUpdateStatus
}

/** Agents from this version remove themselves on request; older ones must be updated first. */
export const AGENT_UNINSTALL_MIN_VERSION = '0.35.0'
/** What the agent did with its own installation; user files are never deleted, only listed in `kept`. */
export interface AgentUninstallReport {
  ok: boolean
  code?: 'unsupported_runtime' | 'unmanaged_autostart' | 'busy' | 'stands_running' | 'autostart_failed' | 'files_failed'
  message?: string
  kept: string[]
  adminRequired: string[]
  deferred: string[]
}
export type AgentUninstallResult = { t: 'agent.uninstallResult'; requestId: string } & AgentUninstallReport
export interface AgentUninstallResponse { ok: true; message?: string; kept: string[]; adminRequired: string[] }

/** Additive wire extensions until adopted by the pinned Agent owner archive. */
export type AgentToServer = Exclude<OwnerAgentToServer, { t: 'agent.register' | 'agent.updateResult' }>
  | AgentUpdateResult
  | import('./remoteMedia').RemoteMediaResponse
  | import('./remoteScreen').RemoteScreenResponse
  | import('./github').GitRunResponseMessage
  | AgentRegister
  | AgentUpdateProgress
  | AgentUninstallResult
  | import('./devProcess').DevProcessResponseMessage
type OwnerServerToAgent = import('@sislexa/agent-contracts/agentProtocol').ServerToAgent
type PolicyFrame = Extract<OwnerServerToAgent, { t: 'agent.registered' | 'agent.policy' }>
export type ServerToAgent = Exclude<OwnerServerToAgent, PolicyFrame | OwnerFsOp>
  | FsOp
  | AgentDuplicate
  | { t: 'agent.uninstall'; requestId: string }
  | (PolicyFrame & { policy: AgentPolicy; remoteMediaNotice?: string; remoteScreenNotice?: typeof import('./remoteScreen').REMOTE_SCREEN_NOTICE })
  | import('./remoteMedia').RemoteMediaRequest
  | import('./remoteScreen').RemoteScreenRequest
  | import('./devProcess').DevProcessRequestMessage
  | import('./github').GitRunRequestMessage
