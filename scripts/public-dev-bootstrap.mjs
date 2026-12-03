import { spawn } from 'node:child_process'
import { createConnection, createServer } from 'node:net'
import { createWriteStream, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** One supervisor owns preparation and all service processes for a state directory. */
export function lockDevState(state) {
  const lock = join(state, '.dev-start.lock')
  try { mkdirSync(lock, { mode: 0o700 }) }
  catch (error) {
    if (error.code === 'EEXIST') throw Error('This dev state is already in use (or has a stale .dev-start.lock); stop its supervisor before retrying')
    throw error
  }
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, platform: process.platform }))
  return () => rmSync(lock, { recursive: true, force: true })
}

/** Refuse to prepare a database while another stand may still own it. */
export async function assertDevPortsFree(ports) {
  const reservations = []
  try {
    for (const port of ports) {
      // WSL 1 can allow a second bind to a listening port; also probe the listener.
      if (port !== 0) await new Promise((resolve, reject) => {
        const socket = createConnection({ host: '127.0.0.1', port })
        const fail = () => { socket.destroy(); reject(Error('Dev port ' + port + ' is already in use or unavailable; stop the existing stand before preparation')) }
        socket.once('connect', fail)
        socket.setTimeout(1500, fail)
        socket.once('error', error => {
          socket.destroy()
          if (error.code === 'ECONNREFUSED') resolve()
          else reject(Error('Cannot check dev port ' + port + ': ' + error.message))
        })
      })
      const server = createServer()
      await new Promise((resolve, reject) => {
        server.once('error', () => reject(Error('Dev port ' + port + ' is already in use; stop the existing stand before preparation')))
        server.listen({ host: '127.0.0.1', port, exclusive: true }, resolve)
      })
      reservations.push(server)
    }
  } finally {
    await Promise.all(reservations.map(server => new Promise(resolve => server.close(resolve))))
  }
}

export function requireSuccess(result, stage) {
  if (result.error || result.signal || result.status !== 0) {
    throw Error(stage + ' failed' + (result.error ? ': ' + result.error.message : ' (exit ' + result.status + ', signal ' + (result.signal ?? 'none') + ')'))
  }
}

/** Initialize/migrate and configure through Core's owning connection, then close it. */
export function corePreparationScript(moduleUrl, signupRole) {
  return `
const { VoiceChatDb } = await import(${JSON.stringify(moduleUrl)})
const db = new VoiceChatDb(process.env.PUBLIC_CORE_DB)
try {
  await db.ready
  await db.settings.setAppConfig('signup.enabled', '1')
  await db.settings.setAppConfig('signup.role', ${JSON.stringify(signupRole)})
} finally { await db.close() }
`
}

/** Register spawn failure handlers synchronously, before yielding to the event loop. */
export function spawnLoggedService(service, log, onFailure, windows = process.platform === 'win32') {
  const sink = createWriteStream(log, { flags: 'a' })
  const child = spawn(service.cmd[0], service.cmd.slice(1), {
    cwd: service.cwd, env: { ...process.env, ...service.env },
    stdio: ['ignore', 'pipe', 'pipe'], detached: !windows,
    shell: windows && ['npm', 'npx'].includes(service.cmd[0]), windowsHide: true
  })
  child.once('error', error => onFailure('[public:dev] ' + service.name + ' could not start: ' + error.message))
  child.once('exit', code => onFailure('[public:dev] ' + service.name + ' exited with ' + code + '; log ' + log))
  sink.once('error', error => onFailure('[public:dev] could not write ' + log + ': ' + error.message))
  child.stdout.pipe(sink, { end: false })
  child.stderr.pipe(sink, { end: false })
  child.once('close', () => sink.end())
  return child
}
