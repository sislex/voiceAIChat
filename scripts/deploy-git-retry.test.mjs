// The production deploy retries network git operations so a short GitHub outage
// does not fail a release before any service is switched.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
