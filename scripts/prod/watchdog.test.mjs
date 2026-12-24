import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = join(dirname(fileURLToPath(import.meta.url)), 'watchdog.sh')
const hasFlock = spawnSync('sh', ['-c', 'command -v flock']).status === 0

/** Runs the watchdog against a fake `docker` that answers `ps` from a file and records the rest. */
function run(states, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'watchdog-'))
  const bin = join(dir, 'bin')
  spawnSync('mkdir', ['-p', bin, join(dir, 'repo')])
  // Each `ps` call consumes one line; the last line repeats.
  writeFileSync(join(dir, 'states'), states.join('\n') + '\n')
  writeFileSync(join(bin, 'docker'), `#!/usr/bin/env bash
if [[ $1 == ps ]]; then
  printf '%s\\n' "$*" >>"${dir}/ps.log"
  n=$(cat "${dir}/n" 2>/dev/null || echo 1)
  line=$(sed -n "\${n}p" "${dir}/states"); [[ -z $line ]] && line=$(tail -1 "${dir}/states")
  echo $((n + 1)) >"${dir}/n"
  [[ $line == none ]] || echo "$line"
else
  printf '%s | COMPOSE_FILE=%s | COMPOSE_PROFILES=%s\\n' "$*" "\${COMPOSE_FILE:-}" "\${COMPOSE_PROFILES:-}" >>"${dir}/docker.log"
fi
`)
  writeFileSync(join(bin, 'curl'), '#!/usr/bin/env bash\necho ok\n')
  if (!hasFlock) writeFileSync(join(bin, 'flock'), '#!/usr/bin/env bash\nexit 0\n')
  for (const name of ['docker', 'curl', ...(hasFlock ? [] : ['flock'])]) chmodSync(join(bin, name), 0o755)
  writeFileSync(join(dir, 'production.env'), `VC_REPO_DIR=${join(dir, 'repo')}\nexport COMPOSE_FILE=/deploy/docker-compose.yml:/etc/extra.yml\nexport COMPOSE_PROFILES=kanban\n`)
  const result = spawnSync('bash', [script], { encoding: 'utf8', env: {
    PATH: `${bin}:${process.env.PATH}`, VC_PRODUCTION_ENV: join(dir, 'production.env'), VC_WATCHDOG_LOG: join(dir, 'watchdog.log'),
    VC_DEPLOY_LOCK: join(dir, 'lock'), VC_WATCHDOG_RECHECK_SECONDS: '0',
    // systemd passes only the plain assignment of the environment file.
    VC_REPO_DIR: join(dir, 'repo'), ...env
  } })
  const read = name => existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : ''
  return { status: result.status, stderr: result.stderr, docker: read('docker.log'), ps: read('ps.log'), log: read('watchdog.log') }
}

test('leaves a running service alone', () => {
  const result = run(['abc running'])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.docker, '')
})

test('asks only for the service container, so one-off containers of the Core image do not count', () => {
  const result = run(['abc running'])
  assert.match(result.ps, /label=com\.docker\.compose\.oneoff=False/)
  assert.match(result.ps, /label=com\.docker\.compose\.service=voicechat/)
})

test('ignores a state that does not last', () => {
  const result = run(['abc created', 'abc running'])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.docker, '')
  assert.equal(run(['abc created', 'none']).docker, '')
})

test('does not touch a stopped service', () => {
  assert.equal(run(['abc exited']).docker, '')
})

test('starts a service left in created with the deployment environment and without recreating anything', () => {
  const result = run(['abc created'])
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.docker.trim(), 'compose up -d --no-build --no-recreate --no-deps voicechat | COMPOSE_FILE=/deploy/docker-compose.yml:/etc/extra.yml | COMPOSE_PROFILES=kanban')
  assert.match(result.log, /контейнер в created/)
})

test('starts a missing service', () => {
  const result = run(['none'])
  assert.match(result.docker, /^compose up -d --no-build --no-recreate --no-deps voicechat /)
  assert.match(result.log, /контейнера нет/)
})
