import { posix, win32 } from 'node:path'
import type { MachinesService } from '../machines/service.js'

export function isCliWorkdir(path: string): boolean {
  return /^(?:\/|[A-Za-z]:[\\/])/.test(path) && !path.includes('\0') && !path.split(/[\\/]/).includes('..')
}

export interface MachineFile {
  path: string
  root?: string
}

export function readMachineFile(registry: MachinesService, agent: string, file: MachineFile) {
  return file.root ? registry.fsRead(agent, file.path, undefined, file.root) : registry.fsRead(agent, file.path)
}

export function writeMachineFile(registry: MachinesService, agent: string, file: MachineFile, data: string) {
  return file.root ? registry.fsWrite(agent, file.path, data, file.root) : registry.fsWrite(agent, file.path, data)
}

export async function checkSearchPath(registry: MachinesService, agent: string, file: MachineFile) {
  if (!file.root) return
  try {
    await registry.fsRead(agent, file.path, 'prefix', file.root)
  } catch (error) {
    // Agent 0.36.0 checks root before opening the file. Directories fail open
    // on Windows or fail the regular-file check after open on Unix.
    if ((error as NodeJS.ErrnoException)?.code === 'EISDIR' ||
        (error instanceof Error && error.message === 'это не обычный файл' && !('code' in error && error.code))) return
    throw error
  }
}

// Run on the selected machine. A missing leaf can be created, but a dangling
// symlink must never be treated as a missing leaf (including in a parent).
const validate = String.raw`
const fs = require('node:fs'), p = require('node:path')
const [root, input] = JSON.parse(Buffer.from(process.argv[1], 'base64').toString())
if (!p.isAbsolute(root) || !p.isAbsolute(input)) throw Error('Absolute paths required')
const base = fs.realpathSync.native(root)
if (!fs.statSync(base).isDirectory()) throw Error('Invalid workdir')
let current = input
const missing = []
while (!fs.lstatSync(current, { throwIfNoEntry: false })) {
  missing.unshift(p.basename(current))
  if (current === p.dirname(current)) throw Error('Missing root')
  current = p.dirname(current)
}
const target = p.join(fs.realpathSync.native(current), ...missing)
const relative = p.relative(base, target)
if (p.isAbsolute(relative) || relative.split(p.sep).includes('..')) throw Error('Outside CLI folder')
process.stdout.write(JSON.stringify({base, target}))
`

export async function cliFilePath(registry: Pick<MachinesService, 'exec' | 'capabilitiesOf'>, agent: string, root: string, input: string): Promise<MachineFile> {
  if (registry.capabilitiesOf?.(agent)?.fsRoot === true) return { path: input, root }
  const args = Buffer.from(JSON.stringify([root, input])).toString('base64')
  const result = await registry.exec(agent, `node -e "${validate}" ${args}`, 120000)
  if (result.exitCode !== 0 || result.timedOut) throw Error('CLI folder path validation failed')
  const { base, target } = JSON.parse(result.output)
  const paths = root.startsWith('/') ? posix : win32
  if (typeof base !== 'string' || typeof target !== 'string' ||
      !paths.isAbsolute(base) || !paths.isAbsolute(target) ||
      paths.normalize(base) !== base || paths.normalize(target) !== target) throw Error('Invalid agent paths')
  const relative = paths.relative(base, target)
  if (paths.isAbsolute(relative) || relative.split(paths.sep).includes('..')) throw Error('Outside CLI folder')
  return { path: target }
}
