import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { DEV_PORTS, assertDevAvailable, killTree } from './public-build.mjs'

// A Make stop on Windows can leave the npm/tsx children behind. Never use
// a port alone to decide which process to terminate.
function snapshot() {
  const query = `
    $ErrorActionPreference = 'Stop'
    $ports = @(${Object.values(DEV_PORTS).join(',')})
    $tcp = Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -in $ports }
    $processes = Get-CimInstance Win32_Process -Filter "Name='cmd.exe' OR Name='node.exe'" | ForEach-Object {
      [pscustomobject]@{ pid=$_.ProcessId; parent=$_.ParentProcessId; name=$_.Name; time=([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(); cmd=$_.CommandLine }
    }
    @{ processes=@($processes); ports=@($tcp | ForEach-Object { @{ port=$_.LocalPort; pid=$_.OwningProcess } }) } | ConvertTo-Json -Compress -Depth 4`
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query],
    { encoding: 'utf8', windowsHide: true, timeout: 12000, maxBuffer: 8 * 1024 * 1024 })
  if (result.status !== 0) throw Error('Cannot verify dev port ownership')
  return JSON.parse(result.stdout)
}

const services = [
  [DEV_PORTS.identity, 'identity', 'npx-cli.js" tsx apps/server/src/index.ts'],
  [DEV_PORTS.billing, 'billing', 'npx-cli.js" tsx src/main.ts'],
  [DEV_PORTS.storage, 'storage', 'npx-cli.js" tsx watch src/main.ts'],
  [DEV_PORTS.node, null, 'npm-cli.js" run start -w @sislexa/file-storage']
]
const normalize = path => path.replaceAll('\\', '/').toLowerCase()

// Make can remove the cmd wrappers, so their children no longer have a
// common parent. Require the complete backend group of the stale launch.
export function orphanRoots({ processes, ports }, workspace, time) {
  const byId = new Map(processes.map(p => [p.pid, p]))
  const roots = new Map()
  const matches = (p, suffix) => p?.name === 'node.exe' && p.cmd?.endsWith(suffix)
    && p.time >= time && p.time - time < 30000 && !byId.has(p.parent)
  if (ports.some(p => !services.some(([port]) => port === p.port))) return null
  for (const [port, folder, suffix] of services) {
    const ids = new Set(ports.filter(p => p.port === port).map(p => p.pid))
    if (ids.size !== 1) return null
    let child = byId.get([...ids][0])
    if (child?.name !== 'node.exe') return null
    if (folder && !normalize(child.cmd || '').includes(normalize(join(workspace, folder, 'node_modules', 'tsx')) + '/')) return null
    for (let depth = 0; depth < 8 && byId.has(child.parent); depth++) {
      const parent = byId.get(child.parent)
      if (parent.time > child.time) return null
      child = parent
    }
    if (!matches(child, suffix)) return null
    roots.set(child.pid, child.time)
  }
  if (roots.size !== services.length) return null
  for (const p of processes) {
    if (!matches(p, 'npx-cli.js" vite build --watch')) continue
    const vite = processes.find(v => byId.get(v.parent)?.parent === p.pid &&
      normalize(v.cmd || '').includes(normalize(join(workspace, 'storage', 'node_modules')) + '/') &&
      v.cmd.endsWith(' build --watch'))
    if (vite) roots.set(p.pid, p.time)
  }
  return roots
}

export async function checkMakePorts(root, workspace) {
  const state = join(root, '.public', 'dev')
  try { await assertDevAvailable(state) }
  catch (error) {
    if (!error.message.includes('EADDRINUSE')) throw error
    const file = join(state, 'dev.pid')
    if (!existsSync(file)) throw error
    const pid = Number(readFileSync(file, 'utf8'))
    if (!Number.isSafeInteger(pid) || pid <= 0) throw error
    const time = statSync(file).mtimeMs
    const roots = orphanRoots(snapshot(), workspace, time)
    if (!roots) throw error
    const verified = orphanRoots(snapshot(), workspace, time)
    if (!verified || [...roots].some(([id, started]) => verified.get(id) !== started)
      || !existsSync(file) || statSync(file).mtimeMs !== time) throw error
    try { process.kill(pid, 0); throw error }
    catch (e) { if (e.code !== 'ESRCH') throw error }
    console.log('[make-stand] Releasing orphaned dev services from previous launch', pid)
    for (const id of roots.keys()) killTree(id)
    await assertDevAvailable(state)
  }
}
