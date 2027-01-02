import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

const scripts = new URL('../../../../scripts/operator/', import.meta.url)
const source = readFileSync(new URL('release-train-launcher.sh', scripts))
const digest = createHash('sha256').update(source).digest('hex')
const helper = readFileSync(new URL('sync-release-launcher.py', scripts), 'utf8')
const probe = `python3 -c '${helper.replaceAll("'", "'\\''")}' ${digest}`

export const launcherProbe = probe
export const launcherSync = `${probe} ${gzipSync(source).toString('base64')} && `
