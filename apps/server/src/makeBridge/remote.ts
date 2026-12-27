// `MakeService` для ядра в режиме `remote`: Make живёт отдельным процессом. Контекст промпта,
// список файлов и статистика — RPC к Make (`/internal/service`); scope-токены рана считаются здесь
// (нужны только секрет и адрес MCP); снимки хода и кадры `make.changed` приходят от Make событиями
// в локальную шину — сокеты пользователей живут у ядра, и `subscribe`/`turnSnapshot` остаются
// синхронными, как во встроенном режиме.

import {
  INTERNAL_MAKE_SERVICE_PATH, MakeHub, buildTaskMakeSources, createRpcClient,
  type MakeBrowserTarget, type MakeService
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

export interface MakeWorkspaceFocus {
  target: 'project' | 'stand' | 'unknown'
  standId?: string
  standTitle?: string
  window?: unknown
}

export interface MakeFocusService {
  workspaceFocus?(conversationId: string): Promise<MakeWorkspaceFocus>
}

export interface RemoteMake { service: MakeService & MakeFocusService; hub: MakeHub }

export function createRemoteMake(opts: RemoteMakeOptions): RemoteMake {
  const rpc = createRpcClient({ baseUrl: opts.makeUrl, token: opts.token, path: INTERNAL_MAKE_SERVICE_PATH, fetchImpl: opts.fetchImpl })
  const hub = new MakeHub()
  const service: RemoteMake['service'] = {
    workspaceFocus: conversationId => rpc<MakeWorkspaceFocus>('workspaceFocus', conversationId),
    promptContext: (conversationId) => rpc<string>('promptContext', conversationId),
    browserTarget: (conversationId) => rpc<MakeBrowserTarget | null>('browserTarget', conversationId),
    turnSnapshot: (turn) => hub.turnSnapshot(turn),
    listFiles: (conversationId) => rpc<MakeFileInfo[]>('listFiles', conversationId),
    taskSources: (args) => buildTaskMakeSources({ ...args, baseUrl: opts.mcpBaseUrl, secret: opts.mcpSecret }),
    adminStats: () => rpc<AdminMakeStats>('adminStats'),
    metrics: () => rpc<string>('metrics'),
    sweep: () => rpc<{ projects: number; snapshots: number; shots: number }>('sweep'),
    subscribe: (userId, sink) => hub.subscribe(userId, sink)
  }
  return { service, hub }
}
