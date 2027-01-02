import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

const scripts = new URL('../../../../scripts/operator/', import.meta.url)
let cached: { probe: string; sync: string } | undefined

export function releaseLauncher() {
  if (cached) return cached
  let source: Buffer
  let helper: string
  try {
    source = readFileSync(new URL('release-train-launcher.sh', scripts))
    helper = readFileSync(new URL('sync-release-launcher.py', scripts), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  const digest = createHash('sha256').update(source).digest('hex')
  const probe = `python3 -c '${helper.replaceAll("'", "'\\''")}' ${digest}`
  cached = { probe, sync: `${probe} ${gzipSync(source).toString('base64')} && ` }
  return cached
}
