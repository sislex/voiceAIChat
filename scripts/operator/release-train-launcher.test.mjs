import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const launcher = fileURLToPath(new URL('./release-train-launcher.sh', import.meta.url))
const id = '20261216-191338-5837'

function failedJob(t) {
  const home = mkdtempSync(join(tmpdir(), 'operator-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const logs = join(home, '.sislexa/logs/release-train')
  mkdirSync(logs, { recursive: true })
  const first = join(home, 'publish-v1.5.91-try1.log')
  const last = join(home, 'publish-v1.5.91-try2.log')
  writeFileSync(first, 'obsolete error')
  const error = [
    'Core UI 1.5.90 -> 1.5.91',
    'publish failed: ' + first,
    'publish failed: ' + last,
    'tail: publish-v1.5.91.log: No such file or directory',
  ].join('\n')
  writeFileSync(join(logs, id + '.log'), error)
  writeFileSync(join(logs, id + '.exit'), '1\n')
  const status = () => JSON.parse(execFileSync('zsh', ['-f', launcher, 'status', id], {
    env: { HOME: home, PATH: process.env.PATH }, encoding: 'utf8',
  }))
  return { last, error, status }
}

test('failed Core UI status includes only the last publish cause and masks credentials', t => {
  const { last, status } = failedJob(t)
  writeFileSync(last, 'HTTP 403 denied npm_secret01234567890123 Bearer secret01234567890123 GH_TOKEN=ghp_secret01234567890123\n')
  const result = status()
  assert.equal(result.exit, '1')
  assert.equal(result.running, 'false')
  assert.match(result.tail, /HTTP 403 denied/)
  assert.match(result.tail, /<hidden>/)
  assert.doesNotMatch(result.tail, /obsolete error|secret/)
})

test('missing last publish log preserves the original job error', t => {
  const { error, status } = failedJob(t)
  assert.equal(status().tail, error)
})
