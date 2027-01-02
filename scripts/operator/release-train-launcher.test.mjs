import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const launcher = fileURLToPath(new URL('./release-train-launcher.sh', import.meta.url))
const id = '20261216-191338-5837'

function coreUiJob(t, scenario) {
  const { home } = failedJob(t)
  const bin = join(home, '.local/bin')
  mkdirSync(bin, { recursive: true })
  const executable = (name, body) => writeFileSync(join(bin, name), '#!/bin/sh\n' + body, { mode: 0o755 })
  executable('gh', 'echo eyJ2ZXJzaW9uIjoiMS41LjEyOCJ9')
  executable('sislexa-core-ui-release-dev', `
    set -e
    echo "publish $*" >> "$HOME/events"
    git -C "$HOME" fetch origin
    echo pin >> "$HOME/events"
  `)
  executable('npm', 'echo "$*" >> "$HOME/events"')
  executable('git', `
    if [ "$1" != -C ]; then
      echo "$*" >> "$HOME/events"
      if [ "$1" = status ] && [ "$CASE" = dirty ]; then echo " M local"; fi
      exit 0
    fi
    shift 2
    echo "$*" >> "$HOME/events"
    sha=0940f7f5aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
    old=92206766bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
    case "$*" in
      'fetch origin')
        if [ "$CASE" = network ]; then echo 'fatal: offline' >&2; exit 1; fi
        echo "error: cannot lock ref 'refs/remotes/origin/dev': is at $sha but expected $old" >&2
        target=0940f7f
        if [ "$CASE" = moved ]; then target=bbbbbbb; fi
        if [ "$CASE" = mixed ]; then echo ' ! [rejected] main -> origin/main' >&2; fi
        echo " ! 9220676..$target  dev -> origin/dev  (unable to update local ref)" >&2
        exit 1 ;;
      'rev-parse --verify refs/remotes/origin/dev')
        if [ "$CASE" = local ]; then echo "$old"; else echo "$sha"; fi ;;
      'fetch --no-tags --refmap= origin refs/heads/dev') [ "$CASE" != retry-failure ] ;;
      'rev-parse --verify FETCH_HEAD')
        if [ "$CASE" = fetched ]; then echo "$old"; else echo "$sha"; fi ;;
      'ls-remote --exit-code origin refs/heads/dev')
        if [ "$CASE" = remote ]; then sha=$old; fi
        printf '%s\\trefs/heads/dev\\n' "$sha" ;;
      *) exit 99 ;;
    esac
  `)
  // Invoke the same synchronous job body without the detached watcher.
  const source = readFileSync(launcher, 'utf8').split('case "${1:-}" in')[0]
  const ship = scenario.startsWith('ship')
  if (ship) {
    mkdirSync(join(home, '.sislexa/config/core'), { recursive: true })
    writeFileSync(join(home, '.sislexa/config/release-train.env'), 'RELEASE_CENTER_PROJECT_ID=test')
    writeFileSync(join(home, '.sislexa/config/core/api.token'), 'test')
    mkdirSync(join(home, 'scripts'))
    writeFileSync(join(home, 'scripts/release-train-run.mjs'), `
      export async function runOperatorUi(apps, publish) {
        if (apps !== 'kanban' || process.env.RELEASE_CENTER_TOKEN !== 'test') throw Error('invalid inputs')
        console.log('RELEASE docker starting')
        if (process.env.CASE === 'ship-blocked') throw Error('Docker unavailable')
        await publish('1.5.128')
      }
    `)
  }
  const command = ship ? 'ship_ui kanban summary' : 'core_ui summary'
  const result = spawnSync('zsh', ['-fc', source + '\n' + command], {
    env: { HOME: home, PATH: bin + ':' + process.env.PATH, GH_TOKEN: 'test', CORE_CHECKOUT: home, CASE: scenario },
    encoding: 'utf8',
  })
  const events = readFileSync(join(home, 'events'), 'utf8').trim().split('\n')
  if (scenario === 'ship-blocked') {
    assert.ok(!events.some(e => /publish|pin|vendor:/.test(e)))
    return { ...result, events }
  }
  assert.deepEqual(events.filter(e => e.startsWith('publish ')), ['publish 1.5.128 1.5.129 summary'])
  assert.equal(events.filter(e => e === 'fetch origin').length, 1)
  assert.ok(!events.some(e => /reset|--force|update-ref/.test(e)))
  return { ...result, events }
}

test('ship-ui invokes the publisher only after the selected train passes readiness', t => {
  const blocked = coreUiJob(t, 'ship-blocked')
  assert.notEqual(blocked.status, 0)
  assert.match(blocked.stderr, /Docker unavailable/)
  const ready = coreUiJob(t, 'ship-ready')
  assert.equal(ready.status, 0, ready.stderr)
  assert.equal(ready.events.at(-1), 'run -s vendor:publish')
})

test('Core UI continues the original pin after one verified dev fetch retry', t => {
  const result = coreUiJob(t, 'match')
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.events.filter(e => e.startsWith('fetch --')).length, 1)
  assert.deepEqual(result.events.slice(-6), ['pin', 'status --porcelain', 'fetch -q origin',
    'checkout -q --detach --no-overwrite-ignore origin/dev', 'run -s vendor:fetch', 'run -s vendor:publish'])
})

for (const scenario of ['remote', 'local', 'fetched', 'retry-failure', 'network', 'dirty', 'mixed', 'moved']) {
  test('Core UI stops safely on ' + scenario, t => {
    const result = coreUiJob(t, scenario)
    assert.equal(result.status, 8, result.stderr)
    assert.equal(result.events.includes('pin'), scenario === 'dirty')
    assert.equal(result.events.filter(e => e.startsWith('fetch --')).length, ['network', 'local', 'mixed', 'moved'].includes(scenario) ? 0 : 1)
    assert.ok(!result.events.some(e => /vendor:|checkout/.test(e)))
  })
}


test('package-status selects the reserved job only and never returns logs', t => {
  const { home, logs } = failedJob(t)
  const key = 'a'.repeat(32)
  const lookup = request => spawnSync('zsh', ['-f', launcher, 'package-status', request], {
    env: { HOME: home, PATH: process.env.PATH }, encoding: 'utf8',
  })
  writeFileSync(join(logs, key + '.package'), id + '\n')
  writeFileSync(join(logs, id + '.pid'), '12345')
  writeFileSync(join(logs, '20261216-191339-1.log'), 'other job')
  assert.deepEqual(JSON.parse(lookup(key).stdout), { id, recoveryId: key, kind: 'core-ui', running: 'false', exit: '1' })
  assert.deepEqual(JSON.parse(lookup('b'.repeat(32)).stdout), { error: 'not_found' })
  assert.deepEqual(JSON.parse(lookup('../' + key).stdout), { error: 'invalid_id' })
})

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
  // A finished job whose process id now belongs to another program does not block a launch.
  writeFileSync(join(logs, id + '.pid'), String(process.pid))
  assert.equal(run('status', id).running, 'false')
  const other = join(logs, '20261216-191400-1')
  writeFileSync(other + '.pid', String(process.pid))
  assert.equal(resume().error, 'job_running')
  rmSync(other + '.pid')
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
