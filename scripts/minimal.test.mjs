import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { COMPONENTS, dependencyFingerprint, installedFromLock, main, modelApiDefaults, startDev, syncToDev, workspaceOf } from './minimal.mjs'

test('workspace defaults to ~/sislexa-dev and follows --workspace in both forms', () => {
  assert.equal(workspaceOf([], '/home/u'), join('/home/u', 'sislexa-dev'))
  assert.equal(workspaceOf(['--workspace', '/tmp/ws'], '/home/u'), resolve('/tmp/ws'))
  assert.equal(workspaceOf(['--detach', '--workspace=/tmp/ws2'], '/home/u'), resolve('/tmp/ws2'))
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
    writeFileSync(join(dir, 'node_modules', '.minimal-lock'), dependencyFingerprint(dir))
    assert.equal(installedFromLock(dir), true)
    for (const [platform, arch, abi] of [['win32', 'x64', '1'], ['linux', 'arm64', '2'], ['darwin', 'arm64', '3']]) {
      const other = dependencyFingerprint(dir, platform, arch, abi)
      assert.notEqual(other, dependencyFingerprint(dir))
      writeFileSync(join(dir, 'node_modules', '.minimal-lock'), other)
      assert.equal(installedFromLock(dir), false)
    }
    writeFileSync(join(dir, 'node_modules', '.minimal-lock'), dependencyFingerprint(dir))
    writeFileSync(join(dir, 'package-lock.json'), '{"v":3}')
    assert.equal(installedFromLock(dir), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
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

test('dev rebuilds both Identity pages before starting services on every invocation', () => {
  const root = mkdtempSync(join(tmpdir(), 'minimal-identity-'))
  const calls = []
  const args = ['--workspace', root, '--detach']
  try {
    const run = (cmd, argv, cwd) => {
      calls.push('build')
      assert.equal(cmd, 'npm')
      assert.deepEqual(argv, ['run', 'build:ui'])
      assert.equal(cwd, join(root, 'identity'))
      for (const app of ['login', 'account']) {
        const dist = join(cwd, 'apps', app, 'dist')
        mkdirSync(dist, { recursive: true })
        writeFileSync(join(dist, 'index.html'), 'rebuilt')
      }
      return true
    }
    const start = (mode, forwarded) => {
      calls.push('start')
      assert.equal(mode, 'dev')
      assert.deepEqual(forwarded, args)
      return 7
    }
    assert.equal(startDev(root, args, run, start), 7)
    assert.equal(startDev(root, args, run, start), 7)
    assert.deepEqual(calls, ['build', 'start', 'build', 'start'])
    assert.equal(startDev(root, args, () => false, () => assert.fail('must not start with a failed rebuild')), 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('dev refuses to start when the Identity build omits either page', () => {
  for (const present of ['login', 'account']) {
    const root = mkdtempSync(join(tmpdir(), 'minimal-identity-missing-'))
    try {
      const dist = join(root, 'identity', 'apps', present, 'dist')
      mkdirSync(dist, { recursive: true })
      writeFileSync(join(dist, 'index.html'), 'built')
      assert.equal(startDev(root, [], () => true, () => assert.fail('must not start without both pages')), 1)
    } finally { rmSync(root, { recursive: true, force: true }) }
  }
})
