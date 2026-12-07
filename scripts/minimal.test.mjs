import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { COMPONENTS, installedFromLock, main, withModelApi, modelApiDefaults, syncToDev, workspaceOf } from './minimal.mjs'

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

test('unknown modes print usage instead of running anything', async () => {
  assert.equal(await main(['deploy']), 2)
  assert.equal(await main([]), 2)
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

test('minimal preserves saved API credentials and otherwise uses the project .env', t => {
  const project = mkdtempSync(join(tmpdir(), 'minimal-api-'))
  t.after(() => rmSync(project, { recursive: true, force: true }))
  const state = join(project, '.public', 'dev')
  mkdirSync(state, { recursive: true })
  writeFileSync(join(project, '.env'), 'SISLEXA_MODEL_API_TOKEN=project-token\nSISLEXA_CORE_URL=https://core.example\n')
  const args = ['--workspace', project]
  assert.deepEqual(withModelApi(args, 'dev', {}, project).slice(-3), ['--model-api-token-file', join(project, '.env'), '--require-model-api'])
  writeFileSync(join(state, '.env'), 'PUBLIC_CHAT_MODEL_API=true\nPUBLIC_RUNNER_TOKEN=saved-token\n')
  assert.equal(withModelApi(args, 'dev', {}, project).includes('--model-api-token-file'), false)
  assert.equal(withModelApi(args, 'dev', { SISLEXA_MODEL_API_TOKEN: 'override' }, project).includes('--model-api-token-file'), false)
})

test('models default to the thin client token of the workspace unless model API options are given', () => {
  const root = '/ws'
  const token = join(root, 'sislexa-core-ui', 'apps', 'thin-client', 'server', '.env')
  const ca = join(root, 'env', 'prod-caddy-root.crt')
  const all = () => true
  assert.deepEqual(modelApiDefaults([], root, {}, all), ['--model-api-token-file', token, '--model-api-ca', ca])
  assert.deepEqual(modelApiDefaults([], root, {}, file => file === token), ['--model-api-token-file', token])
  assert.deepEqual(modelApiDefaults([], root, {}, () => false), [])
  assert.deepEqual(modelApiDefaults(['--model-api-token-file', 'x'], root, {}, all), [])
  assert.deepEqual(modelApiDefaults([], root, { SISLEXA_MODEL_API_TOKEN: 't' }, all), [])
})
