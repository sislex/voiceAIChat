import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const buildColima = /^unix:\/\/.*\/\.colima\/default\/docker\.sock$/
const lines = output => output.split(/\r?\n/).filter(Boolean)
const warn = error => console.warn('Release Docker cleanup:', error.message)

export function oldImageTags(repository, images, running) {
  const keep = new Set(), remove = []
  // Docker CreatedAt includes the UTC offset followed by the zone name.
  const created = image => Date.parse(image.CreatedAt?.replace(/ ([+-]\d{4}) .*$/, ' $1'))
  for (const { Repository, Tag, ID } of images.toSorted((a, b) => created(b) - created(a))) {
    if (Repository !== repository || !Tag || Tag === '<none>' || !ID) continue
    if (keep.size < 2) keep.add(ID)
    if (!keep.has(ID) && !running.has(ID)) remove.push(`${repository}:${Tag}`)
  }
  return remove
}

function command(binary, args) {
  return execFileSync(binary, args, { encoding: 'utf8', timeout: 120000, stdio: 'pipe' }).trim()
}

export function cleanupDocker(repositories, run = command, platform = process.platform, log = warn) {
  const docker = (...args) => run('docker', args)
  const attempt = action => {
    try { return action() } catch (error) { log(error) }
  }
  const endpoint = attempt(() => docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'))
  if (!endpoint?.startsWith('unix://')) return
  attempt(() => {
    if (!repositories.length) return
    const containers = lines(docker('ps', '-q', '--no-trunc'))
    const running = new Set(containers.length
      ? lines(docker('container', 'inspect', '--format', '{{.Image}}', ...containers)) : [])
    for (const repository of new Set(repositories)) {
      if (!/^ghcr\.io\/sislex\/[a-z0-9._-]+$/.test(repository)) continue
      attempt(() => {
        const images = lines(docker('image', 'ls', '--no-trunc', '--format', '{{json .}}', repository))
          .map(row => JSON.parse(row))
        for (const tag of oldImageTags(repository, images, running)) attempt(() => docker('image', 'rm', tag))
      })
    }
  })
  if (!buildColima.test(endpoint)) return
  // Pin destructive commands to the inspected socket even if the active context changes.
  const prune = (resource, ...args) => attempt(() => docker('--host', endpoint, resource, 'prune', '-f', ...args))
  prune('builder', '--keep-storage', '10GB')
  prune('container')
  prune('image')
  if (platform === 'darwin')
    attempt(() => run('colima', ['ssh', '--', 'sudo', 'fstrim', '-a']))
}

export function recordPush(file, repository) {
  if (!file) return
  try { appendFileSync(file, repository + '\n') } catch (error) { warn(error) }
}

// Run under the machine-wide lock. A failed status probe alone is not proof of ownership.
export async function withTrainDaemon(build, run = command, report = console.log, host = process.env.DOCKER_HOST) {
  const docker = (...args) => run('docker', args)
  const info = () => docker('info', '--format', '{{.ID}}')
  try { info() } catch {
    const profiles = lines(run('colima', ['list', '--json'])).flatMap(line => JSON.parse(line))
    const profile = profiles.find(row => row.name === 'default')
    if (profiles.some(row => !row.name) || (profile && profile.status?.toLowerCase() !== 'stopped')) throw Error('Docker unreachable with active Colima profile')
    report('RELEASE docker starting')
    let id
    try {
      run('colima', ['start'])
      id = info()
      if (!id) throw Error('Docker unavailable after Colima start')
    } catch (error) {
      report('RELEASE docker failed')
      throw error
    }
    report('RELEASE docker started')
    try {
      return await build()
    } finally {
      try {
        // Never stop a different daemon or assume an unavailable activity probe means idle.
        const endpoint = docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}')
        if (!buildColima.test(endpoint)
          || (host && host !== endpoint)
          || info() !== id || docker('ps', '-q')
          || /\b(?:docker(?:-buildx)?\s+(?:(?:buildx|compose)\s+)?(?:build|bake)|buildctl\s+build)\b/.test(run('ps', ['-axo', 'command=']))
          || /running|pending/i.test(docker('buildx', 'history', 'ls', '--format', '{{.Status}}'))) {
          report('RELEASE docker retained')
        } else {
          run('colima', ['stop'])
          report('RELEASE docker stopped')
        }
      } catch (error) { warn(error); report('RELEASE docker retained') }
    }
  }
  return build()
}

// Journal locks are per ID. Share this lock across checkouts, legacy resumes and storage builds.
export async function withReleaseDocker(build, home = homedir(), cleanup = cleanupDocker, manageDaemon = false) {
  const parent = join(home, '.sislexa', 'state')
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  const lock = join(parent, 'release-docker.lock')
  mkdirSync(lock, { mode: 0o700 })
  const pushes = join(lock, 'pushes')
  const execute = async () => {
    try { await build(pushes) }
    finally {
      try { cleanup(existsSync(pushes) ? lines(readFileSync(pushes, 'utf8')) : []) }
      catch (error) { warn(error) }
    }
  }
  try {
    if (manageDaemon) await withTrainDaemon(execute)
    else await execute()
  } finally {
    try { rmSync(lock, { recursive: true, force: true }) } catch (error) { warn(error) }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , sha, dockerfile, source] = process.argv
  if (!/^[a-f0-9]{40}$/.test(sha) || !dockerfile || !source) throw Error('Invalid storage build arguments')
  await withReleaseDocker(pushes => {
    const repository = 'ghcr.io/sislex/storage'
    execFileSync('docker', ['buildx', 'build', '--platform', 'linux/amd64', '--build-arg',
      `APPLICATION_COMMIT=${sha}`, '-f', dockerfile, '-t', `${repository}:${sha}-amd64`, '--push', source],
    { stdio: 'inherit' })
    recordPush(pushes, repository)
  })
}
