import type { VpnService } from './vpn/service.js'
import type { EnvironmentLink, EnvironmentLinkInput } from '../db/repos/environments.js'
// Порт `MachinesService` — поверхность реестра машин, которой пользуются потребители в ядре, канбане,
// Make и админке (docs/plans/machines-service.md, круг 1). Это ровно публичные методы `AgentRegistry`
// без `register`/`unregister`/`setImageHost` (их зовёт только WS агента внутри модуля машин).
// `AgentRegistry` удовлетворяет порту структурно (проверка типом в `machines/boundary.test.ts`);
// в режиме отдельного процесса машин тот же контракт реализует HTTP-клиент с зеркалом состояния.
//
// Синхронные чтения (`isOnline`, `nameOf`, `versionOf`, `telemetryOf`, `imageHostOf`, `onlineIds`,
// `ptyLive`, `ptyBufferText`, `ptyContextOf`) нарочно остаются синхронными: их десятки в горячих путях, и
// удалённая реализация отвечает из зеркала, которое процесс машин обновляет пушем.
import type { AgentCapabilities, AgentPolicy } from '@voicechat/shared'
import type { AgentHttpRequest, AgentHttpResponse, AgentImageHost, AgentTelemetry, FsResult, GitAccessRequest, GitAccessResult, MachineCommandRecord, PtyContext } from '@sislexa/agent-contracts'
import type { AgentUpdateStatus, ExecMeta, ExecResult, PtyEvent } from '../agents/registry.js'

export type { ExecMeta, ExecResult, PtyEvent }

/** Запись журнала команд, как её отдаёт реестр подписчикам `onCommand`. */
export type MachineCommandReport = Omit<MachineCommandRecord, 'id'> & { output: string }

export interface MachinesService extends Pick<VpnService, 'ensureEnvironmentGrant' | 'removeEnvironmentGrant' | 'environmentGrantState'> {
  vpnAddressOf(machineId: string): string | undefined
  ensureLink(input: EnvironmentLinkInput): Promise<EnvironmentLink>
  deleteLink(projectId: string, environmentId: string, id: string): Promise<void>
  listLinks(projectId: string, environmentId: string): Promise<EnvironmentLink[]>
  // --- состояние ---
  isOnline(agentId: string): boolean
  onlineIds(): Set<string>
  nameOf(agentId: string): string | undefined
  capabilitiesOf(agentId: string): AgentCapabilities | undefined
  versionOf(agentId: string): string | undefined
  /** Available when the backing registry exposes self-update outcomes. */
  requestUpdate?(agentId: string, version: string, sha256: string): AgentUpdateStatus
  healthOf?(agentId: string): import('@voicechat/shared').AgentHealth
  updateStatusOf?(agentId: string): AgentUpdateStatus | undefined
  platformOf(agentId: string): string | undefined
  policyOf(agentId: string): AgentPolicy | undefined
  telemetryOf(agentId: string): AgentTelemetry | undefined
  imageHostOf(agentId: string): AgentImageHost | undefined
  waitForOnline(agentId: string, timeoutMs?: number): Promise<boolean>
  updatePolicy(agentId: string, policy: AgentPolicy): void
  disconnect(agentId: string): void
  /** Removes the agent program from the machine; the record is deleted by the caller. */
  uninstallAgent(agentId: string): Promise<import('@voicechat/shared').AgentUninstallReport>
  ensureBrowserWindow?(agentId: string, release: import('../agents/browserWindowProtocol.js').WindowRunnerRelease): Promise<import('../agents/browserWindowProtocol.js').AgentWindowStatus>
  onBrowserWindowStatus?(cb: (agentId: string, status: import('../agents/browserWindowProtocol.js').AgentWindowStatus) => void): () => void
  // --- события ---
  onChange(cb: () => void): () => void
  onAgentReady(cb: (agentId: string) => Promise<void>): () => void
  onCommand(cb: (rec: MachineCommandReport) => Promise<void>): () => void
  // --- команды и файлы ---
  queue(agentId: string, context: import('@sislexa/agent-contracts').QueueContext, action: import('@sislexa/agent-contracts').QueueAction): Promise<unknown>
  exec(agentId: string, command: string, timeoutMs: number, signal?: AbortSignal, meta?: ExecMeta): Promise<ExecResult>
  execStream(agentId: string, command: string, timeoutMs: number, onChunk: (data: string) => void, signal?: AbortSignal): Promise<ExecResult>
  cancelAll(agentId: string): void
  gitAccess(agentId: string, request: GitAccessRequest): Promise<GitAccessResult>
  remoteMedia(agentId: string, command: import('@voicechat/shared').RemoteMediaCommand): Promise<import('@voicechat/shared').RemoteMediaResult>
  remoteScreen(agentId: string, command: import('@voicechat/shared').RemoteScreenCommand): Promise<import('@voicechat/shared').RemoteScreenResult>
  gitRun(agentId: string, request: import('@voicechat/shared').GitRunRequest): Promise<import('@voicechat/shared').GitRunResult>
  devProcess<M extends import('@voicechat/shared').DevProcessMethod>(agentId: string, method: M, request: import('@voicechat/shared').DevProcessRpc[M]['request']): Promise<import('@voicechat/shared').DevProcessRpc[M]['result']>
  fsList(agentId: string, path: string): Promise<FsResult>
  fsRead(agentId: string, path: string, mode?: 'prefix', root?: string): Promise<FsResult>
  fsWrite(agentId: string, path: string, dataBase64: string, root?: string): Promise<FsResult>
  fsMkdir(agentId: string, path: string): Promise<FsResult>
  fsDelete(agentId: string, path: string): Promise<FsResult>
  fsDeleteFileSafe(agentId: string, path: string): Promise<FsResult>
  fsTrash(agentId: string, path: string): Promise<FsResult>
  fsRename(agentId: string, from: string, to: string): Promise<FsResult>
  http(agentId: string, request: AgentHttpRequest): Promise<AgentHttpResponse>
  // --- PTY ---
  ptyStart(agentId: string, ptyId: string, cols: number, rows: number, cwd: string | undefined, emit: (e: PtyEvent) => void): void
  ptyInput(ptyId: string, data: string): void
  ptyResize(ptyId: string, cols: number, rows: number): void
  ptyDetach(ptyId: string): void
  ptyKill(ptyId: string): void
  ptyLive(ptyId: string): boolean
  /** В отдельном процессе машин буфер приходит по сети — вызывающий всегда ждёт `await`. */
  ptyBufferText(ptyId: string): string | null | Promise<string | null>
  ptyContextOf(ptyId: string): PtyContext | null
  connectCoreTunnel(agentId: string, port: number): import('node:stream').Duplex
  // --- тоннели ---
  createTunnel(id: string, sourceAgentId: string, targetAgentId: string, targetPort: number, authorize?: () => Promise<boolean>, onClose?: () => Promise<void>): Promise<number>
  tunnelPort(id: string): number | null
  closeTunnel(id: string): boolean | Promise<boolean>
  closeTunnelsForTarget(agentId: string): void
}
