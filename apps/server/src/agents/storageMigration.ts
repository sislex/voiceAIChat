import { normalizeMachineStoragePath } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { defaultStorageRoot } from './defaultStorage.js'
import type { AgentRegistry } from './registry.js'

interface Registry extends Pick<AgentRegistry, 'isOnline' | 'platformOf'> {
  telemetryOf(id: string): { os: { homePath?: string } } | undefined
  fsRead(id: string, path: string): Promise<{ dataBase64?: string }>
  fsList(id: string, path: string): Promise<{ entries?: { name: string; kind: string }[] }>
  fsMkdir(id: string, path: string): Promise<unknown>
  fsRename(id: string, from: string, to: string): Promise<unknown>
  exec(id: string, command: string, timeout: number): Promise<{ exitCode: number | null; timedOut: boolean }>
}
type Status = 'offline' | 'busy' | 'unchanged' | 'migrated' | 'conflict'
const running = new Map<string, Promise<Status>>()

function linkCommand(from: string, to: string, windows: boolean): string {
  if (windows) {
    const quote = (s: string) => "'" + s.replaceAll("'", "''") + "'"
    const script = `New-Item -ItemType Junction -Path ${quote(from)} -Target ${quote(to)} -ErrorAction Stop`
    return 'powershell.exe -NoProfile -NonInteractive -EncodedCommand ' + Buffer.from(script, 'utf16le').toString('base64')
  }
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'"
  return `ln -s ${quote(to)} ${quote(from)}`
}

export function migrateMachineStorage(db: VoiceChatDb, registry: Registry, id: string): Promise<Status> {
  const active = running.get(id)
  if (active) return active
  const result = migrate(db, registry, id).finally(() => running.delete(id))
  running.set(id, result)
  return result
}

async function migrate(db: VoiceChatDb, registry: Registry, id: string): Promise<Status> {
  const repo = db.machines
  const postgres = db.engine === 'postgres'
  const platform = registry.platformOf(id) ?? 'linux'
  const windows = platform === 'win32'
  const sep = windows ? '\\' : '/'
  const home = registry.telemetryOf(id)?.os.homePath
  const to = defaultStorageRoot(home, platform)
  if (!registry.isOnline(id) || !home || !to) {
    await repo.queueStorageMove(id)
    return 'offline'
  }
  if (await repo.storageMoveBusy(id, postgres)) return 'busy'
  const from = normalizeMachineStoragePath(home.replace(/[/\\]+$/, '') + sep + 'ChatAI', platform)
  const owner = await repo.agentOwnerId(id)
  if (!owner) return 'conflict'
  const roots = await repo.listMachineStorages(owner, id)
  const source = roots.find(root => root.rootPath === from)
  if (!source) {
    await repo.clearStorageMove(id)
    return 'unchanged'
  }
  if (roots.some(root => root.rootPath === to)) return 'conflict'
  // Never rename the parent of the live server checkout.
  if (process.env.VC_REPO_DIR?.startsWith(from + sep)) return 'conflict'
  const parent = to.slice(0, to.lastIndexOf(sep))
  const markerMatches = async (root: string) => {
    const file = await registry.fsRead(id, [root, '.voicechat', 'storage.json'].join(sep))
    return JSON.parse(Buffer.from(file.dataBase64 ?? '', 'base64').toString()).id === source.id
  }
  await registry.fsMkdir(id, parent)
  const entries = (await registry.fsList(id, parent)).entries
  if (!entries) return 'conflict'
  const target = entries.find(entry => entry.name === 'storage')
  const homeEntries = (await registry.fsList(id, home)).entries
  if (!homeEntries) return 'conflict'
  const legacy = homeEntries.find(entry => entry.name === 'ChatAI')
  if (target) {
    // A previous attempt may have completed the rename or both filesystem steps.
    if (target.kind !== 'dir' || !(await markerMatches(to))) return 'conflict'
    if (legacy && (legacy.kind !== 'symlink' || !(await markerMatches(from)))) return 'conflict'
  } else {
    if (legacy?.kind !== 'dir' || !(await markerMatches(from))) return 'conflict'
    if (await repo.storageMoveBusy(id, postgres)) return 'busy'
    await repo.queueStorageMove(id)
    await registry.fsRename(id, from, to)
  }
  if (!target || !legacy) {
    const result = await registry.exec(id, linkCommand(from, to, windows), 30_000)
    if (result.timedOut || result.exitCode !== 0) throw new Error('Failed to link legacy Sislexa storage')
  }
  await repo.commitStorageMove({ machineId: id, storageId: source.id, from, to, postgres })
  return 'migrated'
}
