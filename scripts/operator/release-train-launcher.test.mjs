import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
  return { last, error, status, home, logs }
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

test('launcher maps a failed job to its journal, serializes launches and hides resume logs', async t => {
  const { home, logs } = failedJob(t)
  const journal = '01234567-89ab-cdef-0123-456789abcdef'
  const run = (...args) => {
    const result = spawnSync('zsh', ['-f', launcher, ...args], { encoding: 'utf8',
      env: { HOME: home, PATH: home + ':' + process.env.PATH, GH_TOKEN: 'private-value' } })
    return JSON.parse(result.stdout)
  }
  const resume = () => run('resume', id, 'project')
  assert.equal(resume().error, 'journal_not_found')
  writeFileSync(join(logs, id + '.log'), `Release train ${journal} stopped at branch; run --resume ${journal}\nprivate-value`)
  const config = join(home, '.sislexa/config')
  mkdirSync(join(config, 'core'), { recursive: true })
  writeFileSync(join(config, 'core/api.token'), 'private-value')
  writeFileSync(join(config, 'release-train.env'), 'CORE_CHECKOUT="$HOME"\nRELEASE_CENTER_PROJECT_ID=project\n')
  writeFileSync(join(home, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  mkdirSync(join(home, 'scripts'))
  writeFileSync(join(home, 'scripts/release-train-run.mjs'), `
    export async function runOperatorResume(args, project) {
      console.log(JSON.stringify({ args, project }))
      console.log('private-value')
      console.error('dev_moved')
      process.exitCode = 1
    }`)
  writeFileSync(join(logs, id + '.pid'), String(process.pid))
  assert.equal(resume().error, 'job_running')
  rmSync(join(logs, id + '.pid'))
  const job = resume()
  assert.equal(job.kind, 'resume')
  assert.notEqual(job.id, id)
  let state
  for (let n = 0; n < 70; n++) {
    state = run('status', job.id)
    if (state.exit) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.equal(state.reason, 'dev_moved')
  assert.doesNotMatch(JSON.stringify(state), /private-value/)
  const log = readFileSync(join(logs, job.id + '.log'), 'utf8')
  assert.deepEqual(JSON.parse(log.split('\n')[0]), { args: ['run', '--resume', journal], project: 'project' })
  assert.equal(resume().error, 'already_resumed')
})
