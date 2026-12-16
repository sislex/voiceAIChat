// The production deploy retries network git operations so a short GitHub outage
// does not fail a release before any service is switched.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, writeFileSync, chmodSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const script = readFileSync(new URL('./prod/deploy.sh', import.meta.url), 'utf8')
const helper = script.match(/^git_network\(\) \{[\s\S]*?^\}$/m)?.[0]

function run(failures, message) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-git-retry-'))
  const count = join(dir, 'count')
  writeFileSync(count, '0')
  const git = join(dir, 'git')
  writeFileSync(git, `#!/bin/bash\nn=$(( $(cat ${count}) + 1 )); echo $n > ${count}\nif (( n <= ${failures} )); then echo "${message}" >&2; exit 128; fi\necho "Already up to date."\n`)
  chmodSync(git, 0o755)
  const body = `log() { echo "LOG $*"; }\nsleep() { :; }\n${helper}\ngit_network pull --no-tags --ff-only`
  const result = spawnSync('bash', ['-c', body], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } })
  return { ...result, calls: Number(readFileSync(count, 'utf8')) }
}

test('detached git pull exhaustion reaches Release Center before compose', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'deploy-operation-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [name, body] of Object.entries({
    setsid: 'exec "$@"',
    flock: 'exit 0',
    sleep: 'echo "$1" >> "$VC_REPO_DIR/pauses"',
    git: 'if [ "$1" = pull ]; then echo "Failed to connect" >&2; exit 128; fi',
    docker: 'exit 99'
  })) writeFileSync(join(dir, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 })
  const launcher = fileURLToPath(new URL('./prod/deploy.sh', import.meta.url))
  const result = spawnSync('bash', [launcher, '--operation-id', 'pull-test',
    '--expected-commit', 'a'.repeat(40), '--release-version', '1.2.3', '--release-version-source', 'release-manager'],
    { encoding: 'utf8', timeout: 60_000, env: {
      PATH: dir + ':' + process.env.PATH, VC_REPO_DIR: dir, VC_WAIT_DEPLOY_PREPARATION: '1',
      VC_DEPLOY_LOCK: join(dir, 'lock'), VC_DEPLOY_LOG: join(dir, 'log'), VC_DEPLOY_OPERATIONS: dir
    } })
  assert.equal(result.status, 78, result.stderr + readFileSync(join(dir, 'log'), 'utf8'))
  assert.match(result.stdout.trimEnd(), /\nVC_DEPLOY_FAILED_BEFORE_SWITCH$/)
  assert.equal(readFileSync(join(dir, 'pauses'), 'utf8'), '20\n20\n20\n')
  const record = JSON.parse(readFileSync(join(dir, 'pull-test.json'), 'utf8'))
  assert.equal(record.state, 'failed')
  assert.equal(record.phase, 'preparing')
  assert.equal(record.exitCode, 128)
})

test('deploy.sh defines git_network and uses it for pull', () => {
  assert.ok(helper)
  assert.match(script, /^ {2}git_network pull --no-tags --ff-only$/m)
})

test('retries a connection timeout and then succeeds', () => {
  const result = run(2, "fatal: unable to access 'https://github.com/x/': Failed to connect to github.com port 443 after 130765 ms: Connection timed out")
  assert.equal(result.status, 0)
  assert.equal(result.calls, 3)
  assert.match(result.stdout, /Already up to date/)
  assert.match(result.stdout, /повтор 2\/4/)
})

test('does not retry a non-network failure', () => {
  const result = run(5, 'fatal: Not possible to fast-forward, aborting.')
  assert.equal(result.status, 128)
  assert.equal(result.calls, 1)
})

test('gives up after four network failures', () => {
  const result = run(9, 'error: RPC failed; Recv failure: Operation timed out')
  assert.equal(result.status, 128)
  assert.equal(result.calls, 4)
})
