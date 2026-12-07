import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { COMPONENTS, installedFromLock, main, modelApiDefaults, syncToDev, workspaceOf } from './minimal.mjs'

import { devWorkspace, sislexaRoot } from './sislexa-paths.mjs'

test('workspace uses SISLEXA_HOME and explicit --workspace wins in both forms', t => {
  const home = mkdtempSync(join(tmpdir(), 'minimal-home-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { SISLEXA_HOME: join(home, 'custom root') }
  assert.equal(workspaceOf([], home, {}), join(home, '.sislexa', 'dev'))
  assert.equal(workspaceOf([], home, env), join(env.SISLEXA_HOME, 'dev'))
  assert.equal(sislexaRoot({ home, env: { SISLEXA_HOME: '  ' } }), join(home, '.sislexa'))
  assert.equal(sislexaRoot({ home, env: { SISLEXA_HOME: ' ./custom ' } }), resolve('custom'))
  assert.equal(workspaceOf(['--workspace', '/tmp/ws'], home, env), resolve('/tmp/ws'))
  assert.equal(workspaceOf(['--detach', '--workspace=/tmp/ws2'], home, env), resolve('/tmp/ws2'))
  assert.deepEqual(readdirSync(home), [], 'path selection creates no directories')
})

test('existing legacy workspace is discovered with one warning; the new directory wins', t => {
  const home = mkdtempSync(join(tmpdir(), 'minimal-legacy-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const legacy = join(home, 'sislexa-dev')
  mkdirSync(legacy)
  const env = { SISLEXA_HOME: join(home, 'custom') }
  const warnings = []
  const options = { home, env, warn: message => warnings.push(message) }
  assert.equal(workspaceOf(['--workspace=./explicit'], home, env), resolve('explicit'))
  assert.equal(devWorkspace(options), legacy)
  assert.equal(devWorkspace(options), legacy)
  assert.equal(warnings.length, 1)
  assert.ok(warnings[0].includes(legacy))
  assert.ok(warnings[0].includes(join(env.SISLEXA_HOME, 'dev')))
  assert.equal(existsSync(env.SISLEXA_HOME), false)
  assert.deepEqual(readdirSync(home), ['sislexa-dev'])
  mkdirSync(join(env.SISLEXA_HOME, 'dev'), { recursive: true })
  assert.equal(devWorkspace(options), join(env.SISLEXA_HOME, 'dev'))
  assert.equal(warnings.length, 1)
})

test('dev clones every component the public dev build runs from', () => {
  assert.deepEqual(Object.keys(COMPONENTS).sort(), ['billing', 'identity', 'sislexa-core-ui', 'storage'])
  for (const url of Object.values(COMPONENTS)) assert.match(url, /^https:\/\/github\.com\/sislex\/[a-z-]+\.git$/)
})

test('unknown modes print usage instead of running anything', () => {
  assert.equal(main(['deploy']), 2)
  assert.equal(main([]), 2)
})

test('dev puts a working copy on origin/dev and refuses to drop local changes of another branch', () => {
  const root = mkdtempSync(join(tmpdir(), 'minimal-dev-'))
  const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, encoding: 'utf8' }).trim()
  try {
    const origin = join(root, 'origin'); const copy = join(root, 'copy'); const writer = join(root, 'writer')
    git(root, 'init', '--quiet', '--bare', '--initial-branch=dev', origin)
    git(root, 'clone', '--quiet', origin, writer)
    writeFileSync(join(writer, 'a.txt'), '1'); git(writer, 'add', '.'); git(writer, 'commit', '--quiet', '-m', 'one'); git(writer, 'push', '--quiet', 'origin', 'HEAD:dev')
    git(root, 'clone', '--quiet', '--branch', 'dev', origin, copy)
    git(copy, 'checkout', '--quiet', '-b', 'feature')
    writeFileSync(join(writer, 'a.txt'), '2'); git(writer, 'commit', '--quiet', '-am', 'two'); git(writer, 'push', '--quiet', 'origin', 'HEAD:dev')
    const head = git(writer, 'rev-parse', 'HEAD')

    writeFileSync(join(copy, 'a.txt'), 'local')
    assert.match(syncToDev(copy), /uncommitted changes on feature/)
    git(copy, 'checkout', '--quiet', '--', 'a.txt')
    assert.equal(syncToDev(copy), null)
    assert.equal(git(copy, 'symbolic-ref', '--short', 'HEAD'), 'dev')
    assert.equal(git(copy, 'rev-parse', 'HEAD'), head)

    git(copy, 'checkout', '--quiet', '--detach', 'HEAD~1')
    assert.equal(syncToDev(copy), null)
    assert.equal(git(copy, 'rev-parse', 'HEAD'), head)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('node_modules from another branch or an older lock file is reinstalled', () => {
  const dir = mkdtempSync(join(tmpdir(), 'minimal-lock-'))
  try {
    writeFileSync(join(dir, 'package-lock.json'), '{"v":2}')
    mkdirSync(join(dir, 'node_modules'))
    assert.equal(installedFromLock(dir), false, 'existing node_modules without a stamp is not trusted')
    writeFileSync(join(dir, 'node_modules', '.minimal-lock'), createHash('sha256').update('{"v":2}').digest('hex'))
    assert.equal(installedFromLock(dir), true)
    writeFileSync(join(dir, 'package-lock.json'), '{"v":3}')
    assert.equal(installedFromLock(dir), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

function modelFixture(t) {
  const project = mkdtempSync(join(tmpdir(), 'minimal-model-'))
  t.after(() => rmSync(project, { recursive: true, force: true }))
  const root = join(project, 'workspace')
  const legacyDir = join(root, 'sislexa-core-ui', 'apps', 'thin-client', 'server')
  const file = join(project, '.env')
  const messages = []
  return { project, root, file, messages, legacy(text) {
    mkdirSync(legacyDir, { recursive: true })
    writeFileSync(join(legacyDir, '.env'), text)
  }, defaults(args = [], env = {}) {
    return modelApiDefaults(args, root, env, project, message => messages.push(message))
  } }
}

test('project settings are independent defaults and process settings override each value', t => {
  const f = modelFixture(t)
  writeFileSync(f.file, 'SMTP_URL=smtp://private\nSISLEXA_MODEL_API_TOKEN="project # token"\nSISLEXA_MODEL_API_URL=https://project/api/model-runner\nSISLEXA_MODEL_API_CA=/project.crt\n')
  f.legacy('SISLEXA_TOKEN=obsolete')
  assert.deepEqual(f.defaults(), {
    SISLEXA_MODEL_API_TOKEN: 'project # token',
    SISLEXA_MODEL_API_URL: 'https://project/api/model-runner',
    SISLEXA_MODEL_API_CA: '/project.crt'
  })
  for (const key of ['TOKEN', 'URL', 'CA']) {
    const name = 'SISLEXA_MODEL_API_' + key
    assert.equal(f.defaults([], { [name]: 'process' })[name], 'process')
  }
  assert.equal(f.defaults(['--model-api-url=https://cli'])[ 'SISLEXA_MODEL_API_TOKEN'], 'project # token')
  assert.equal(f.messages.length, 0)
})

test('CLI token overrides inherited token-file in both option forms', t => {
  const f = modelFixture(t)
  for (const args of [['--model-api-token', 'cli'], ['--model-api-token=cli']]) {
    const env = f.defaults(args, { SISLEXA_MODEL_API_TOKEN_FILE: '/missing', SISLEXA_MODEL_API_TOKEN: 'process' })
    assert.equal(env.SISLEXA_MODEL_API_TOKEN_FILE, undefined)
  }
  assert.equal(f.defaults(['--model-api-token-file', '/cli'], { SISLEXA_MODEL_API_TOKEN_FILE: '/process' }).SISLEXA_MODEL_API_TOKEN_FILE, '/process')
  assert.equal(f.messages.length, 0)
})

test('public-build receives CLI > process > project for token, URL and CA', t => {
  const f = modelFixture(t)
  const state = join(f.project, 'state')
  mkdirSync(state)
  const cas = Object.fromEntries(['project', 'process', 'cli'].map(source => {
    const file = join(f.project, source + '.crt')
    writeFileSync(file, source)
    return [source, file]
  }))
  writeFileSync(f.file, 'SISLEXA_MODEL_API_TOKEN=project\nSISLEXA_MODEL_API_URL=https://project/api/model-runner\nSISLEXA_MODEL_API_CA=' + cas.project)
  const inherited = {
    SISLEXA_MODEL_API_TOKEN: 'process',
    SISLEXA_MODEL_API_URL: 'https://process/api/model-runner',
    SISLEXA_MODEL_API_CA: cas.process,
    SISLEXA_MODEL_API_TOKEN_FILE: join(f.project, 'missing')
  }
  for (const source of ['project', 'process', 'cli']) {
    const args = source === 'cli' ? ['--model-api-token=cli'] : []
    const processEnv = source === 'project' ? {} : { ...inherited }
    if (source === 'process') delete processEnv.SISLEXA_MODEL_API_TOKEN_FILE
    const env = f.defaults(args, processEnv)
    const opts = source === 'cli' ? { 'model-api-token': 'cli', 'model-api-url': 'https://cli/api/model-runner', 'model-api-ca': cas.cli } : {}
    writeFileSync(join(state, '.env'), '')
    execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
      'import { applyModelApi } from "./scripts/public-build.mjs"; applyModelApi(...JSON.parse(process.argv[1]))',
      JSON.stringify([state, opts, env])], { cwd: resolve(import.meta.dirname, '..') })
    const saved = readFileSync(join(state, '.env'), 'utf8')
    assert.match(saved, new RegExp('PUBLIC_RUNNER_TOKEN=' + source))
    assert.ok(saved.includes('https://' + source + '/api/model-runner'))
    assert.equal(readFileSync(join(state, 'model-api-ca.crt'), 'utf8'), source)
  }
})

test('migration appends missing settings once, preserves foreign bytes and secures existing .env', t => {
  const f = modelFixture(t)
  const original = '# Core settings\r\nSMTP_URL="smtp://example"\r\nVC_PUBLIC_URL=https://core\r\nSISLEXA_MODEL_API_URL=https://custom/api/model-runner'
  writeFileSync(f.file, original, { mode: 0o644 })
  f.legacy('export SISLEXA_TOKEN="legacy-secret" # comment\nSISLEXA_CORE_URL=https://legacy/\n')
  mkdirSync(join(f.root, 'env'))
  const ca = join(f.root, 'env', 'prod-caddy-root.crt')
  writeFileSync(ca, 'certificate')
  const env = f.defaults()
  assert.equal(env.SISLEXA_MODEL_API_TOKEN, 'legacy-secret')
  assert.equal(env.SISLEXA_MODEL_API_URL, 'https://custom/api/model-runner')
  assert.equal(env.SISLEXA_MODEL_API_CA, ca)
  const saved = readFileSync(f.file, 'utf8')
  assert.ok(saved.startsWith(original + '\n'))
  assert.equal(saved.match(/SISLEXA_MODEL_API_URL=/g).length, 1)
  if (process.platform !== 'win32') assert.equal(statSync(f.file).mode & 0o777, 0o600)
  f.legacy('SISLEXA_TOKEN=changed')
  assert.deepEqual(f.defaults(), env)
  assert.equal(readFileSync(f.file, 'utf8'), saved)
  assert.equal(f.messages.length, 1)
  assert.ok(f.messages[0].includes(f.file))
  assert.ok(!f.messages[0].includes('legacy-secret'))
})

test('migration creates a private project file with URL and optional CA defaults', t => {
  const f = modelFixture(t)
  f.legacy("SISLEXA_TOKEN=secret\nSISLEXA_CORE_URL=https://legacy///\n")
  assert.deepEqual(f.defaults(), {
    SISLEXA_MODEL_API_TOKEN: 'secret',
    SISLEXA_MODEL_API_URL: 'https://legacy/api/model-runner',
    SISLEXA_MODEL_API_CA: ''
  })
  if (process.platform !== 'win32') assert.equal(statSync(f.file).mode & 0o777, 0o600)
})

test('empty token assignment is preserved and migration is still one-time', t => {
  const f = modelFixture(t)
  writeFileSync(f.file, 'SISLEXA_MODEL_API_TOKEN=\nSISLEXA_MODEL_API_CA=\n')
  f.legacy('SISLEXA_TOKEN=secret')
  assert.equal(f.defaults().SISLEXA_MODEL_API_TOKEN, 'secret')
  assert.ok(readFileSync(f.file, 'utf8').startsWith('SISLEXA_MODEL_API_TOKEN=\nSISLEXA_MODEL_API_CA=\n'))
  f.defaults()
  assert.equal(f.messages.length, 1)
})

test('missing tokens explain the project variable and preserve runner fallback without creating files', t => {
  const f = modelFixture(t)
  assert.deepEqual(f.defaults(), {})
  f.legacy('SISLEXA_CORE_URL=https://legacy')
  assert.deepEqual(f.defaults(), {})
  assert.equal(existsSync(f.file), false)
  assert.equal(f.messages.length, 2)
  for (const message of f.messages) {
    assert.ok(message.includes('SISLEXA_MODEL_API_TOKEN'))
    assert.ok(message.includes(f.file))
    assert.ok(message.includes('configured runner'))
  }
})
