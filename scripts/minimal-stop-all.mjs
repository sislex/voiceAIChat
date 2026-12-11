#!/usr/bin/env node
// Stop the minimal dev supervisor, then recover orphaned listeners on its reserved ports.
import { spawnSync } from 'node:child_process'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEV_PORTS, assertDevAvailable } from './public-build.mjs'

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

export function parsePids(output) {
  return [...new Set(String(output).trim().split(/\s+/).filter(Boolean).map(Number))]
    .filter(pid => Number.isSafeInteger(pid) && pid > 0)
}

export function listenerPids(platform = process.platform, run = spawnSync) {
  const ports = Object.values(DEV_PORTS)
  if (platform === 'win32') {
    const command = `$ErrorActionPreference='Stop'; Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -in @(${ports.join(',')}) } | Select-Object -ExpandProperty OwningProcess -Unique`
    const result = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true })
    if (result.error || result.status !== 0) throw Error('Cannot enumerate dev listeners: ' + (result.error?.message ?? result.stderr))
    return parsePids(result.stdout)
  }
  const result = run('lsof', ['-nP', '-t', ...ports.map(port => '-iTCP:' + port), '-sTCP:LISTEN'], { encoding: 'utf8' })
  if (result.error || (result.status !== 0 && result.status !== 1) || (result.status === 1 && result.stderr?.trim())) {
    throw Error('Cannot enumerate dev listeners (lsof is required): ' + (result.error?.message ?? result.stderr))
  }
  return parsePids(result.stdout)
}

export function stopPid(pid, force = false, platform = process.platform, run = spawnSync, kill = process.kill) {
  if (pid === process.pid || pid === process.ppid) throw Error('Refusing to stop the command itself')
  if (platform === 'win32') {
    const result = run('taskkill', ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])], { encoding: 'utf8', windowsHide: true })
    // The listener may exit between enumeration and taskkill; the final port check decides success.
    if (result.error) throw result.error
  } else {
    try { kill(pid, force ? 'SIGKILL' : 'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
}

export async function main(args = process.argv.slice(2)) {
  let state = join(repository, '.public', 'dev')
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--state' && args[i + 1]) state = resolve(args[++i])
    else if (args[i].startsWith('--state=') && args[i].slice(8).trim()) state = resolve(args[i].slice(8))
    else throw Error('Usage: npm run minimal:stop:all -- [--state <directory>]')
  }
  console.log('Stopping minimal dev ports: ' + Object.values(DEV_PORTS).join(', '))
  const stopped = spawnSync(process.execPath, [join(repository, 'scripts', 'public-build.mjs'), 'dev-stop', '--state', state],
    { cwd: repository, stdio: 'inherit', windowsHide: true })
  if (stopped.error || stopped.status !== 0) throw Error('Supervisor stop failed')
  await pause(500)
  for (const pid of listenerPids()) { console.log('Stopping listener PID ' + pid); stopPid(pid) }
  for (let attempt = 0; attempt < 12; attempt++) {
    if (!listenerPids().length) break
    await pause(250)
  }
  for (const pid of listenerPids()) { console.log('Force stopping listener PID ' + pid); stopPid(pid, true) }
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      await assertDevAvailable(state)
      console.log('All minimal dev ports are free. Data preserved.')
      return
    } catch (error) {
      if (attempt === 11) throw error
      await pause(250)
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error('minimal:stop:all: ' + error.message); process.exitCode = 1 })
}
