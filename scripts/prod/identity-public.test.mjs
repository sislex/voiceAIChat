import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

test('public Identity reads production accounts through a read-only, column-limited role', () => {
  const script = read('scripts/prod/identity-public-provision.sh')
  assert.match(script, /identity_home_reader SET default_transaction_read_only = on/)
  assert.deepEqual([...script.matchAll(/GRANT .*?;/g)].map(match => match[0]), [
    'GRANT USAGE ON SCHEMA public TO identity_home_reader;',
    'GRANT SELECT (name, email, password_hash, role, blocked, locked_until, totp_secret, must_change_password) ON users TO identity_home_reader;'
  ])
  assert.match(script, /"dependencies": \[\]/)
})
test('public Identity is reachable from the listed site addresses only', () => {
  const caddy = read('deploy/identity-public/Caddyfile')
  assert.match(caddy, /@site remote_ip \{\$IDENTITY_PUBLIC_CLIENTS\}/)
  assert.match(caddy, /\n\trespond 403\n/)
  const compose = read('deploy/identity-public/docker-compose.yml')
  assert.deepEqual([...compose.matchAll(/ports: (.*)/g)].map(match => match[1]), ['["8444:8444"]'])
})
