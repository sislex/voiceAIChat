import { vpnMachineView, type MachineVpnView } from './vpn/telemetry.js'
// Внутренний протокол «ядро ↔ процесс машин» для режима `VC_MACHINES_MODE=remote`
// (docs/plans/machines-service.md, круг 2). Направление обратное канбану: процесс машин — провайдер, ядро
// (а через его порты — канбан и Make) — потребитель. Вызовы идут RPC и потоковым exec к процессу машин;
// обратно к ядру — одна шина событий на постоянном WebSocket: снимки машин и PTY-сессий для синхронных
// чтений из зеркала, события PTY, кадры владельцам (журнал команд, watchdog), запросы авторизации тоннелей.
import type { CameraDiagnostics, ServerMessage } from '@voicechat/shared'
import type { AgentImageHost, AgentPolicy, AgentTelemetry, PtyContext } from '@sislexa/agent-contracts'
import type { MachineCommandReport, MachinesService, PtyEvent } from './service.js'

/** У процесса, где живёт реестр: отдельного процесса машин или ядра во встроенном режиме (`machines/internalApi.ts`). */
export const MACHINES_INTERNAL_RPC_PATH = '/internal/machines/rpc'
export const MACHINES_INTERNAL_EXEC_STREAM_PATH = '/internal/machines/exec-stream'
export const MACHINES_INTERNAL_EVENTS_PATH = '/internal/machines/events'
export const MACHINES_HEALTH_PATH = '/v1/health'

/** Онлайн-машина глазами зеркала: всё, что потребители читают синхронно. */
export interface MachineState {
  id: string
  name: string
  version: string
  capabilities?: import('@voicechat/shared').AgentCapabilities
  platform?: string
  policy: AgentPolicy
  health?: import('@voicechat/shared').AgentHealth
  telemetry?: AgentTelemetry
  vpn?: MachineVpnView
  imageHost?: AgentImageHost
}
/** Живая PTY-сессия глазами зеркала. */
export interface PtyState { ptyId: string; agentId: string; context: PtyContext | null }
export interface MachinesSnapshot { machines: MachineState[]; ptys: PtyState[] }

/** Процесс машин → ядро. */
export type MachinesEvent =
  | { kind: 'machines'; machines: MachineState[] }
  | { kind: 'ptys'; ptys: PtyState[] }
  | { kind: 'pty'; event: PtyEvent }
  | { kind: 'frame'; message: ServerMessage; userId: string }
  | { kind: 'browserWindow'; agentId: string; status: import('../agents/browserWindowProtocol.js').AgentWindowStatus }
  | { kind: 'agentReady'; agentId: string }
  | { kind: 'command'; report: MachineCommandReport }
  | { kind: 'tunnelAuthorize'; requestId: string; id: string }
  | { kind: 'tunnelClosed'; id: string }
/** Ядро → процесс машин (по той же шине). */
export type MachinesClientMessage = { kind: 'tunnelAuthorizeResult'; requestId: string; ok: boolean }

/** Методы порта по RPC; `exec`/`execStream` — потоковым эндпоинтом, синхронные чтения — из зеркала. */
export const MACHINES_RPC_METHODS = [
  'ensureEnvironmentGrant', 'removeEnvironmentGrant', 'environmentGrantState', 'vpnAddressOf',
  'queue', 'ensureBrowserWindow', 'waitForOnline', 'updatePolicy', 'disconnect', 'uninstallAgent', 'cancelAll', 'gitAccess', 'devProcess', 'gitRun', 'remoteScreen', 'remoteMedia',
  'fsList', 'fsRead', 'fsWrite', 'fsMkdir', 'fsDelete', 'fsDeleteFileSafe', 'fsTrash', 'fsRename', 'http',
  'ptyStart', 'ptyInput', 'ptyResize', 'ptyDetach', 'ptyKill', 'ptyBufferText',
  'ensureLink', 'deleteLink', 'listLinks', 'createTunnel', 'closeTunnel', 'closeTunnelsForTarget', 'snapshot'
] as const
export type MachinesRpcMethod = (typeof MACHINES_RPC_METHODS)[number]

/** Ошибка RPC несёт код файловой операции, чтобы потребитель восстановил `AgentFsError` (`ENOENT` и т. п.). */
export interface MachinesRpcErrorBody extends CameraDiagnostics { error: string; code?: string }

/** Снимок машин из порта (у процесса машин — из реестра). */
export function machineStates(machines: Pick<MachinesService, 'onlineIds' | 'nameOf' | 'versionOf' | 'capabilitiesOf' | 'platformOf' | 'policyOf' | 'healthOf' | 'telemetryOf' | 'imageHostOf'>): MachineState[] {
  return [...machines.onlineIds()].map((id) => {
    const state: MachineState = { id, name: machines.nameOf(id) ?? id, version: machines.versionOf(id) ?? '0.1.0', policy: machines.policyOf(id) ?? ({} as AgentPolicy) }
    const capabilities = machines.capabilitiesOf(id)
    if (capabilities) state.capabilities = capabilities
    const platform = machines.platformOf(id); if (platform !== undefined) state.platform = platform
    const telemetry = machines.telemetryOf(id); if (telemetry !== undefined) state.telemetry = telemetry
    if (machines.healthOf) state.health = machines.healthOf(id)
    state.vpn = vpnMachineView(telemetry)
    const imageHost = machines.imageHostOf(id); if (imageHost !== undefined) state.imageHost = imageHost
    return state
  })
}
