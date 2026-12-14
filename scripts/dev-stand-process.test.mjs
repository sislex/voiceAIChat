import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { launchArgs } from './dev-stand-process.mjs'

test('POSIX commands and native Windows tools keep their arguments', () => {
  const args = ['path with spaces', '&', '%PATH%']
  assert.deepEqual(launchArgs('npm', args, { platform: 'linux' }), ['npm', args])
  assert.deepEqual(launchArgs('psql', args, { platform: 'win32' }), ['psql', args])
  assert.deepEqual(launchArgs('node', args, { platform: 'win32' }), [process.execPath, args])
})

test('npm and npx launch without a shell and preserve literal arguments', t => {
  const dir = mkdtempSync(join(tmpdir(), 'stand npm space '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const cmd of ['npm', 'npx']) writeFileSync(join(dir, cmd + '-cli.js'),
    'process.stdout.write(JSON.stringify(process.argv.slice(2)))')
  const options = { platform: 'win32', npmExecPath: join(dir, 'npm-cli.js') }
  for (const cmd of ['npm', 'npx']) {
    const args = ['run', 'a b', '&echo unexpected', '%PATH%', 'Пример', '"literal"']
    const [exe, argv] = launchArgs(cmd, args, options)
    const result = spawnSync(exe, argv, { encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), args)
  }
})

test('direct node launches discover adjacent npm and report missing installations', t => {
  const dir = mkdtempSync(join(tmpdir(), 'stand node '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const options = { platform: 'win32', execPath: join(dir, 'node.exe'), npmExecPath: '' }
  assert.throws(() => launchArgs('npm', [], options), /npm CLI not found/)
  const cli = join(dir, 'node_modules/npm/bin/npm-cli.js')
  mkdirSync(join(dir, 'node_modules/npm/bin'), { recursive: true })
  writeFileSync(cli, '')
  assert.deepEqual(launchArgs('npm', ['--version'], options), [options.execPath, [cli, '--version']])
})
