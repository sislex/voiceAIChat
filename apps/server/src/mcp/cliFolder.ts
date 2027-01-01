import { posix, win32 } from 'node:path'
import type { MachinesService } from '../machines/service.js'

export function isCliWorkdir(path: string): boolean {
  return /^(?:\/|[A-Za-z]:[\\/])/.test(path) && !path.includes('\0') && !path.split(/[\\/]/).includes('..')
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

export async function cliFilePath(registry: Pick<MachinesService, 'exec'>, agent: string, root: string, input: string): Promise<string> {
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
  return target
}
