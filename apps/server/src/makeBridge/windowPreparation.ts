import type { BrowserWindowPreparing, BrowserWindowStatus } from '@voicechat/shared'
import type { MachinesService } from '../machines/service.js'
import { supportsWindowEnsure, type AgentWindowStatus, type WindowRunnerRelease } from '../agents/browserWindowProtocol.js'

export interface WindowMachine { id: string; online: boolean; platform?: string }
/** Explicit targets never silently move to another desktop. Ownership is checked before preference. */
export function selectWindowMachine(owned: WindowMachine[], stand?: string | null, defaultId?: string | null): string | null {
  const preferred = stand || defaultId
  if (preferred) return owned.find(m => m.id === preferred && m.online)?.id ?? null
  const desktop = owned.filter(m => m.online && ['darwin', 'win32', 'linux'].includes(m.platform ?? ''))
  return desktop.length === 1 ? desktop[0]!.id : null
}
interface Entry {
  user: string
  status: BrowserWindowStatus
  completion: Promise<boolean>
  failedAt?: number
}
const RETRY_DELAY_MS = 30_000
export class WindowPreparation {
  private entries = new Map<string, Entry>()
  private readonly unsubscribe: () => void
  constructor(private deps: {
    machines: MachinesService
    owned(user: string): Promise<string[]>
    defaultId(user: string): Promise<string | null | undefined>
    release?: WindowRunnerRelease
    publish(user: string, status: BrowserWindowStatus): void
  }) {
    this.unsubscribe = deps.machines.onBrowserWindowStatus?.((id, status) => this.update(id, status)) ?? (() => {})
  }
  close(): void { this.unsubscribe(); this.entries.clear() }
  status(user: string, id: string): BrowserWindowStatus | null {
    const entry = this.entries.get(id)
    return entry?.user === user ? entry.status : null
  }
  private update(id: string, status: AgentWindowStatus): void {
    const entry = this.entries.get(id)
    if (!entry || entry.status.status !== 'preparing') return
    const base = { machineId: id, machineName: entry.status.machineName }
    const next: BrowserWindowStatus = status.state === 'ready'
      ? { ...base, status: 'ready', phase: 'ready', percent: 100 }
      : status.state === 'error'
      ? { ...base, status: 'error', phase: 'error', percent: entry.status.percent, message: status.message }
      : { ...base, status: 'preparing', phase: status.state === 'installing' ? status.phase : 'starting',
          percent: status.state === 'installing' ? status.percent : 100 }
    if (JSON.stringify(next) === JSON.stringify(entry.status)) return
    entry.status = next
    if (next.status === 'error') entry.failedAt = Date.now()
    this.deps.publish(entry.user, next)
  }
  async prepare(user: string, standMachine?: string | null): Promise<{ status: BrowserWindowPreparing; completion: Promise<boolean> } | null> {
    const { machines, release } = this.deps
    if (!release || !machines.ensureBrowserWindow) return null
    const owned = await this.deps.owned(user)
    const id = selectWindowMachine(owned.map(id => ({ id, online: machines.isOnline(id), platform: machines.platformOf(id) })),
      standMachine, await this.deps.defaultId(user))
    if (!id || !['darwin', 'win32', 'linux'].includes(machines.platformOf(id) ?? '')
      || !supportsWindowEnsure(machines.versionOf(id), machines.policyOf(id))) return null
    const existing = this.entries.get(id)
    if (existing) {
      if (existing.user !== user) return null
      if (existing.status.status === 'preparing') return { status: existing.status, completion: existing.completion }
      if (existing.status.status !== 'error' || existing.failedAt === undefined
        || Date.now() - existing.failedAt < RETRY_DELAY_MS) return null
    }
    const status: BrowserWindowPreparing = { status: 'preparing', machineId: id, machineName: machines.nameOf(id) ?? id, phase: 'download', percent: 0 }
    // Reserve before sending: the agent may respond synchronously in embedded transports.
    let complete!: (ready: boolean) => void
    const completion = new Promise<boolean>(resolve => { complete = resolve })
    const entry: Entry = { user, status, completion }
    this.entries.set(id, entry)
    this.deps.publish(user, status)
    void machines.ensureBrowserWindow(id, release).then(result => {
      if (this.entries.get(id) === entry) this.update(id, result)
      complete(result.state === 'ready')
    }, () => {
      if (this.entries.get(id) === entry) this.update(id, { state: 'error', message: 'machine_unavailable' })
      complete(false)
    })
    return { status, completion }
  }
}
