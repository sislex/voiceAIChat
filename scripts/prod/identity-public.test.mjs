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
test('public Identity can use an independent SMTP relay and keeps production defaults', () => {
  const compose = read('deploy/identity-public/docker-compose.yml')
  for (const key of ['SMTP_URL', 'MAIL_FROM']) {
    assert.ok(compose.includes('VC_' + key + ': ${IDENTITY_PUBLIC_' + key + ':-${VC_' + key + ':-}}'))
  }
})

test('public Identity is reachable from the listed site addresses only', () => {
  const caddy = read('deploy/identity-public/Caddyfile')
  assert.match(caddy, /@site remote_ip \{\$IDENTITY_PUBLIC_CLIENTS\}/)
  assert.match(caddy, /\n\trespond 403\n/)
  const compose = read('deploy/identity-public/docker-compose.yml')
  assert.deepEqual([...compose.matchAll(/ports: (.*)/g)].map(match => match[1]), ['["8444:8444"]'])
})
test('public Identity never takes the name of a production service in the shared network', () => {
  const names = file => [...read(file).split(/^services:\n/m)[1].split(/^[a-z]/m)[0].matchAll(/^  ([a-z][\w-]*):/gm)].map(match => match[1])
  const compose = read('deploy/identity-public/docker-compose.yml')
  const joined = compose.split(/^  (?=[a-z][\w-]*:$)/m).filter(block => /^ {6}production:/m.test(block)).map(block => block.split(':')[0])
  assert.deepEqual(joined, ['identity-public'])
  const production = ['docker-compose.yml', ...['tools', 'voice-image', 'identity', 'components', 'billing', 'analytics', 'storage'].map(name => `deploy/compose.${name}.yml`)].flatMap(names)
  assert.ok(production.includes('identity'))
  assert.deepEqual(joined.filter(name => production.includes(name)), [])
})
