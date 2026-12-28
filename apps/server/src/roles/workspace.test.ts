import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { planShellCommand } from '../mcp/remoteBashMcp.js'
import { PlanWorkspace } from './workspace.js'

const stage = { stageId: 'one', title: "Test ' $(exit 1)" }
const weird = "новый файл\n'\t[1].txt"

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'plan test ')))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  const src = join(home, 'проект\n A')
  const env = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: src, env, encoding: 'utf8' })
  mkdirSync(src)
  git('init', '-q')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.org')
  writeFileSync(join(src, 'a'), 'original\n')
  writeFileSync(join(src, 'b'), 'remove\n')
  writeFileSync(join(src, '.gitignore'), 'dist/\n')
  writeFileSync(join(src, 'package-lock.json'), '{}')
  git('add', '.')
  git('commit', '-qm', 'init')
  const runtime = {
    isOnline: () => true,
    platformOf: () => process.platform,
    async exec(_agent: string, command: string) {
      const result = spawnSync('bash', ['-c', command], { env, encoding: 'utf8' })
      return { output: result.stdout + result.stderr, exitCode: result.status, timedOut: false }
    }
  }
  const location = { cwd: src, agentId: 'local', planId: randomUUID() }
  const open = () => new PlanWorkspace(runtime).open(location)
  return { src, git, runtime, location, open, home }
}

it.each(['success', 'failure', 'cancel', 'timeout'] as const)('stops only the plan preview on %s', async outcome => {
  const { open, src } = fixture()
  writeFileSync(join(src, 'package.json'), JSON.stringify({ scripts: { dev: 'node server.cjs' } }))
  writeFileSync(join(src, 'server.cjs'), `
    require('node:http').createServer((req, res) => res.end(String(process.pid)))
      .listen(Number(process.env.PORT), process.env.HOST)
  `)
  const neighbor = createServer((_, res) => res.end('alive'))
  neighbor.listen(0, '127.0.0.1')
  await once(neighbor, 'listening')
  onTestFinished(() => { neighbor.close() })
  const address = neighbor.address()
  if (!address || typeof address === 'string') throw Error('missing neighbor')
  const copy = await open()
  let pid = 0
  let url = ''
  const result = copy.withPreview(async preview => {
    url = preview.url
    pid = Number(await (await fetch(url)).text())
    if (outcome === 'failure') throw Error('failed')
    if (outcome === 'cancel') AbortSignal.abort().throwIfAborted()
    if (outcome === 'timeout') {
      const timeout = AbortSignal.timeout(10)
      await once(timeout, 'abort')
      timeout.throwIfAborted()
    }
    return 'ok'
  })
  if (outcome === 'success') await expect(result).resolves.toBe('ok')
  else await expect(result).rejects.toThrow()
  expect(pid).toBeGreaterThan(1)
  expect(() => process.kill(pid, 0)).toThrow()
  await expect(fetch(url)).rejects.toThrow()
  expect(await (await fetch('http://127.0.0.1:' + address.port)).text()).toBe('alive')
  await copy.close()
}, 30000)

it.each(['ci', 'install'])('detaches borrowed modules before npm %s', async verb => {
  const { src, location, open } = fixture()
  location.cwd = join(src, 'pkg')
  mkdirSync(location.cwd)
  for (const dir of [src, location.cwd]) {
    mkdirSync(join(dir, 'node_modules'))
    writeFileSync(join(dir, 'node_modules', 'sentinel'), 'safe')
    writeFileSync(join(dir, 'package.json'), '{"name":"example","version":"1.0.0"}')
    writeFileSync(join(dir, 'package-lock.json'), '{"lockfileVersion":3,"packages":{"":{}}}')
  }
  const copy = await open()
  for (const dir of [copy.root, copy.cwd]) expect(realpathSync(join(dir, 'node_modules'))).toContain(src)
  execFileSync('bash', ['-c', planShellCommand('npm ' + verb + ' --offline --ignore-scripts --no-audit', copy.cwd)])
  for (const dir of [src, location.cwd])
    expect(readFileSync(join(dir, 'node_modules', 'sentinel'), 'utf8')).toBe('safe')
  for (const dir of [copy.root, copy.cwd]) expect(existsSync(join(dir, 'node_modules', 'sentinel'))).toBe(false)
})

it('protects borrowed dependencies from manager options, aliases and implicit installs', async () => {
  const { src, open } = fixture()
  const original = join(src, 'node_modules')
  mkdirSync(original)
  writeFileSync(join(original, 'sentinel'), 'safe')
  writeFileSync(join(src, 'package.json'), JSON.stringify({
    name: 'sample', scripts: { test: 'test -f node_modules/sentinel', build: 'test -f node_modules/sentinel', 'lint:css': 'test -f node_modules/sentinel', 'test:ci': 'test -f node_modules/sentinel' }
  }))
  const copy = await open()
  const run = (command: string, prefix = '') => execFileSync('bash', ['-c', prefix + planShellCommand(command, copy.cwd)])
  for (const command of ['npm test', 'npm run build', 'npm run -s lint:css', 'npm run test:ci', 'npm --prefix . run lint:css', 'npm -v', 'npm test && npm run build']) {
    run(command)
    expect(realpathSync(join(copy.cwd, 'node_modules')), command).toBe(realpathSync(original))
  }

  // Simulate each manager writing through a surviving link, without network or global installs.
  const managers = ['npm', 'pnpm', 'yarn', 'bun']
  const stubs = managers.map(name => name + '() { mkdir -p node_modules && echo changed > node_modules/sentinel; }\n').join('')
  const verbs = 'i install ci add uninstall remove rm un update up upgrade prune dedupe link rebuild install-test ci-test'.split(' ')
  const link = join(copy.cwd, 'node_modules')
  for (const command of ['npm -w pkg install', 'npm --prefix . ci', 'yarn', 'npm test && yarn', 'npm run build; npm ci', 'npm -s install', 'npm run setup', 'npm run deps:install', 'npm run ci',
    ...managers.flatMap(name => verbs.map(verb => name + ' ' + verb))]) {
    run(command, stubs)
    expect(readFileSync(join(original, 'sentinel'), 'utf8'), command).toBe('safe')
    expect(realpathSync(link), command).toBe(link)
    rmSync(link, { recursive: true })
    symlinkSync(original, link)
  }
}, 30_000)

it('snapshots disk contents without touching the original index, status, refs or files', async () => {
  const { src, git, open, location } = fixture()
  location.cwd = join(src, 'под каталог\n')
  mkdirSync(location.cwd)
  writeFileSync(join(src, 'a'), 'staged')
  git('add', 'a')
  writeFileSync(join(src, 'a'), 'working')
  rmSync(join(src, 'b'))
  writeFileSync(join(location.cwd, weird), 'new')
  mkdirSync(join(src, 'dist'))
  writeFileSync(join(src, 'dist/out'), 'ignored')
  const state = () => [
    git('--no-optional-locks', 'status', '--porcelain', '-z'), git('rev-parse', 'HEAD'),
    git('symbolic-ref', 'HEAD'), git('stash', 'list'), readFileSync(join(src, '.git/index')),
    readFileSync(join(src, 'a')), existsSync(join(src, 'b')), readFileSync(join(location.cwd, weird))
  ]
  const before = state()
  const plan = await open()
  expect(state()).toEqual(before)
  expect(readFileSync(join(plan.cwd, weird), 'utf8')).toBe('new')
  expect(readFileSync(join(plan.root, 'a'), 'utf8')).toBe('working')
  expect(existsSync(join(plan.root, 'b'))).toBe(false)
  expect(existsSync(join(plan.root, 'dist'))).toBe(false)
  expect((await open()).base).toBe(plan.base)
  expect(git('rev-parse', plan.base + '^')).toBe(git('rev-parse', 'HEAD'))
})

it('commits only changes, suppresses hooks and reports literal paths and binary changes', async () => {
  const { src, open, git, home, location } = fixture()
  for (const hook of ['post-checkout', 'pre-commit', 'post-commit', 'post-index-change', 'reference-transaction']) {
    writeFileSync(join(src, '.git/hooks', hook), '#!/bin/sh\ntouch "$HOME/fired"\nexit 1\n', { mode: 0o755 })
  }
  mkdirSync(join(src, 'node_modules'))
  const plan = await open()
  expect(realpathSync(join(plan.root, 'node_modules'))).toBe(join(src, 'node_modules'))
  expect(await plan.commitStage(stage)).toBeUndefined()
  renameSync(join(plan.root, 'a'), join(plan.root, weird))
  writeFileSync(join(plan.root, 'binary'), Buffer.from([0, 1]))
  const result = await plan.commitStage(stage)
  expect(result).toEqual({ commit: plan.head, files: 3, additions: 1, deletions: 1 })
  expect(git('show', '-s', '--format=%an', plan.head).trim()).toBe('Sislexa')
  await expect(plan.reset(git('rev-parse', 'HEAD').trim())).rejects.toThrow('Foreign plan commit')
  expect(await plan.commitStage(stage)).toBeUndefined()
  expect((await open()).head).toBe(result?.commit)
  const summary = await plan.summary()
  expect(summary.truncated).toBe(false)
  expect(summary.files).toEqual(expect.arrayContaining([
    { path: weird, status: 'A', additions: 1, deletions: 0, binary: false },
    { path: 'a', status: 'D', additions: 0, deletions: 1, binary: false },
    { path: 'binary', status: 'A', additions: 0, deletions: 0, binary: true }
  ]))
  expect(await plan.diff(weird)).toContain('+original')
  await expect(plan.diff('../a')).rejects.toThrow('Unsafe')
  await plan.close()
  expect(existsSync(plan.root)).toBe(false)
  expect(git('for-each-ref', 'refs/sislexa/plans/' + location.planId)).toBe('')
  expect(existsSync(join(home, 'fired'))).toBe(false)
}, 15000)

it('resets to the last stage, preserves ignored directories and checks dependency locks', async () => {
  const { open, src, git } = fixture()
  const plan = await open()
  mkdirSync(join(src, 'node_modules'))
  writeFileSync(join(src, 'package-lock.json'), 'changed')
  await open()
  expect(existsSync(join(plan.root, 'node_modules'))).toBe(false)
  writeFileSync(join(plan.root, 'a'), 'saved')
  await plan.commitStage(stage)
  mkdirSync(join(plan.root, 'dist'))
  writeFileSync(join(plan.root, 'dist/out'), 'keep')
  writeFileSync(join(plan.root, 'a'), 'partial')
  git('-C', plan.root, 'add', 'a')
  writeFileSync(join(plan.root, weird), 'discard')
  await plan.reset()
  expect(readFileSync(join(plan.root, 'a'), 'utf8')).toBe('saved')
  expect(existsSync(join(plan.root, weird))).toBe(false)
  expect(existsSync(join(plan.root, 'dist/out'))).toBe(true)
})

it('refuses symlinks outside the plans directory and foreign registered copies', async () => {
  const { open, git, home } = fixture()
  const plan = await open()
  const outside = join(home, 'outside')
  git('worktree', 'move', plan.root, outside)
  symlinkSync(outside, plan.root)
  await expect(plan.close()).rejects.toThrow('Unsafe')
  expect(existsSync(join(outside, 'a'))).toBe(true)
  rmSync(plan.root)
  git('worktree', 'add', '-q', '--detach', plan.root, 'HEAD')
  await expect(plan.close()).rejects.toThrow('Foreign')
  expect(existsSync(join(plan.root, 'a'))).toBe(true)
})

it('rejects a different repository at a stale registered path', async () => {
  const { open, home, location } = fixture()
  const plan = await open()
  renameSync(plan.root, join(home, 'moved'))
  const other = fixture()
  // Use the same HOME and UUID to create another valid plan with its own marker.
  location.cwd = other.src
  const replacement = await open()
  await expect(plan.close()).rejects.toThrow('Foreign repository')
  expect(existsSync(join(replacement.root, 'a'))).toBe(true)
})

it('restores eligible dependency links on reset and rejects a redirected subdirectory', async () => {
  const { open, home, src, location } = fixture()
  mkdirSync(join(src, 'node_modules'))
  location.cwd = join(src, 'sub')
  mkdirSync(location.cwd)
  const plan = await open()
  await plan.reset()
  expect(realpathSync(join(plan.root, 'node_modules'))).toBe(join(src, 'node_modules'))
  writeFileSync(join(src, 'package-lock.json'), 'new lock')
  await open()
  expect(existsSync(join(plan.root, 'node_modules'))).toBe(false)
  rmSync(plan.cwd, { recursive: true })
  symlinkSync(home, plan.cwd)
  await expect(open()).rejects.toThrow('Unsafe plan subdirectory')
})

it('bounds summaries and text diffs', async () => {
  const plan = await fixture().open()
  for (let i = 0; i < 301; i++) writeFileSync(join(plan.root, String(i)), 'line')
  writeFileSync(join(plan.root, 'large'), 'x'.repeat(220000))
  await plan.commitStage(stage)
  const { files, truncated } = await plan.summary()
  expect(files).toHaveLength(300)
  expect(truncated).toBe(true)
  expect(Buffer.byteLength(await plan.diff('large'))).toBe(200 * 1024)
})

it('rejects invalid IDs, offline machines, Windows and non-repositories', async () => {
  const { location, open, runtime, home } = fixture()
  location.cwd = home
  await expect(open()).rejects.toThrow('Git working tree')
  runtime.platformOf = () => 'win32'
  await expect(open()).rejects.toThrow('Windows')
  runtime.isOnline = () => false
  await expect(open()).rejects.toThrow('offline')
  await expect(new PlanWorkspace(runtime).open({ ...location, planId: '../outside' })).rejects.toThrow('UUID')
})
