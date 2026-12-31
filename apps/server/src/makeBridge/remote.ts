// `MakeService` для ядра в режиме `remote`: Make живёт отдельным процессом. Контекст промпта,
// список файлов и статистика — RPC к Make (`/internal/service`); scope-токены рана считаются здесь
// (нужны только секрет и адрес MCP); снимки хода и кадры `make.changed` приходят от Make событиями
// в локальную шину — сокеты пользователей живут у ядра, и `subscribe`/`turnSnapshot` остаются
// синхронными, как во встроенном режиме.

import {
  INTERNAL_MAKE_SERVICE_PATH, MakeHub, buildTaskMakeSources, createRpcClient,
  type MakeBrowserTarget, type MakeService, type MakeWorkspaceFocus
} from '@voicechat/make-contracts'
import type { AdminMakeStats } from '@voicechat/shared'
import type { MakeFileInfo } from '@voicechat/make-contracts/make'

export interface RemoteMakeOptions {
  makeUrl: string
  token: string
  mcpSecret: string
  mcpBaseUrl?: string
  fetchImpl?: typeof fetch
}

/** Files of an answer for its background repeat; the owner of the contract is `MakeService.trialFiles`. */
export type MakeTrialOperation =
  | { op: 'copy'; from: string; to: string; snapshotId?: string }
  | { op: 'changes'; conversationId: string; snapshotId: string }
  | { op: 'drop'; conversationId: string }
export interface MakeTrialResult { snapshotId?: string; changes?: Array<{ path: string; status: string; added: number; removed: number }>; diff?: string; cut?: boolean }
export type MakeTrialFiles = (operation: MakeTrialOperation) => Promise<MakeTrialResult>

export interface RemoteMake { service: MakeService & { trialFiles?: MakeTrialFiles }; hub: MakeHub }

export function createRemoteMake(opts: RemoteMakeOptions): RemoteMake {
  const rpc = createRpcClient({ baseUrl: opts.makeUrl, token: opts.token, path: INTERNAL_MAKE_SERVICE_PATH, fetchImpl: opts.fetchImpl })
  const hub = new MakeHub()
  const service: RemoteMake['service'] = {
    workspaceFocus: conversationId => rpc<MakeWorkspaceFocus>('workspaceFocus', conversationId),
    promptContext: (conversationId) => rpc<string>('promptContext', conversationId),
    browserTarget: (conversationId) => rpc<MakeBrowserTarget | null>('browserTarget', conversationId),
    turnSnapshot: (turn) => hub.turnSnapshot(turn),
    // The method list of the installed contracts may still be older than the running Make.
    trialFiles: operation => (rpc as (method: string, ...args: unknown[]) => Promise<MakeTrialResult>)('trialFiles', operation),
    listFiles: (conversationId) => rpc<MakeFileInfo[]>('listFiles', conversationId),
    taskSources: (args) => buildTaskMakeSources({ ...args, baseUrl: opts.mcpBaseUrl, secret: opts.mcpSecret }),
    adminStats: () => rpc<AdminMakeStats>('adminStats'),
    metrics: () => rpc<string>('metrics'),
    sweep: () => rpc<{ projects: number; snapshots: number; shots: number }>('sweep'),
    subscribe: (userId, sink) => hub.subscribe(userId, sink)
  }
  return { service, hub }
}
