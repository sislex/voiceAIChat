import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import * as launcherSource from './releaseLauncher.js'

const { probe: launcherProbe, sync: launcherSync } = launcherSource.releaseLauncher()!
const name = 'sislexa-release-train-launcher'
const source = readFileSync(new URL('../../../../scripts/operator/release-train-launcher.sh', import.meta.url), 'utf8')
let home: string, bin: string, file: string, logs: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'launcher-'))
  bin = join(home, '.sislexa/bin')
  logs = join(home, '.sislexa/logs/release-train')
  mkdirSync(bin, { recursive: true })
  mkdirSync(logs, { recursive: true })
  file = join(bin, name)
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

function run(command = launcherSync + 'echo published') {
  return spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8',
    env: { HOME: home, PATH: home + ':' + process.env.PATH } })
}

it('compares bytes without writing and preserves a matching executable', () => {
  writeFileSync(file, source)
  chmodSync(file, 0o755)
  const before = statSync(file)
  expect(run(launcherProbe).stdout.trim()).toBe('match')
  expect(run().stdout.trim()).toBe('published')
  expect(statSync(file).ctimeMs).toBe(before.ctimeMs)
  expect(readdirSync(bin)).toEqual([name])
  chmodSync(file, 0o700)
  expect(run().status).toBe(0)
  expect(statSync(file).mode & 0o777).toBe(0o755)
})

it('validates, atomically replaces and retains only the last three originals', () => {
  const unrelated = name + '.bak-not-ours'
  writeFileSync(join(bin, unrelated), 'untouched')
  for (let i = 1; i <= 5; i++) {
    writeFileSync(file, String(i))
    const inode = statSync(file).ino
    expect(run(launcherProbe).stdout.trim()).toBe('mismatch')
    expect(run().stdout.trim()).toBe('published')
    expect(statSync(file).ino).not.toBe(inode)
    expect(statSync(file).mode & 0o777).toBe(0o755)
    expect(readFileSync(file, 'utf8')).toBe(source)
  }
  const backups = readdirSync(bin).filter(p => p !== name && p !== unrelated).sort()
  expect(backups.map(p => readFileSync(join(bin, p), 'utf8'))).toEqual(['3', '4', '5'])
  expect(readFileSync(join(bin, unrelated), 'utf8')).toBe('untouched')
  expect(readdirSync(logs)).toEqual([])
})

it('aborts before publication and cleans up when zsh -n rejects the temporary file', () => {
  writeFileSync(file, 'old')
  writeFileSync(join(home, 'zsh'), '#!/bin/sh\necho "$1 $2"\nexit 1', { mode: 0o755 })
  const result = run()
  expect(result.status).toBe(73)
  expect(result.stdout.trim()).toMatch(/^-n .*\.tmp-[\w-]+$/)
  expect(result.stdout).not.toContain('published')
  expect(readFileSync(file, 'utf8')).toBe('old')
  expect(readdirSync(bin)).toEqual([name])
  expect(readdirSync(logs)).toEqual([])
})

it('respects the launch lock and live jobs until their exit is recorded', () => {
  writeFileSync(file, 'old')
  mkdirSync(join(logs, '.launch'))
  expect(run().status).toBe(75)
  rmSync(join(logs, '.launch'), { recursive: true })
  writeFileSync(join(logs, 'job.pid'), String(process.pid))
  expect(run().status).toBe(76)
  expect(readFileSync(file, 'utf8')).toBe('old')
  expect(readdirSync(bin)).toEqual([name])
  writeFileSync(join(logs, 'job.exit'), '0')
  expect(run().status).toBe(0)
})

it('refuses to write through a symlink or run the publication command', () => {
  const other = join(home, 'other')
  writeFileSync(other, 'other')
  symlinkSync(other, file)
  expect(run()).toMatchObject({ status: 73, stdout: '' })
  expect(readFileSync(other, 'utf8')).toBe('other')
  expect(readdirSync(bin)).toEqual([name])
})
