import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { COMPONENTS, dependencyFingerprint, startDev, ensureCredentials, install, installedFromLock, main, withModelApi, modelApiDefaults, syncToDev, workspaceOf } from './minimal.mjs'

import { devWorkspace, sislexaRoot } from './sislexa-paths.mjs'

import { devServices } from './public-build.mjs'

for (const name of ['billing', 'identity']) {
  test(`public:dev validates private paths for pinned ${name} outside the Core workspace`, t => {
    const root = mkdtempSync(join(tmpdir(), 'minimal-peer-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const owner = fileURLToPath(new URL('../node_modules/@sislexa/' + name, import.meta.url))
    const { packages } = JSON.parse(readFileSync(join(owner, 'dependency-snapshots.json'), 'utf8'))
    const contract = join(owner, name === 'identity' ? 'apps/server' : '', 'component-contract.json')
    const source = process.env[`MINIMAL_TEST_${name.toUpperCase()}_DIR`]
    if (source) {
      // Check the actual npm ci installation against the pinned release snapshots.
      const installed = JSON.parse(readFileSync(join(source, 'node_modules/.package-lock.json'), 'utf8'))
      for (const id of ['@voicechat/shared', '@sislexa/component-runtime']) {
        assert.equal(installed.packages['node_modules/' + id].integrity, packages[id].integrity)
      }
    } else {
      // Without owner checkouts, isolate the peer so Core workspace links cannot mask a missing redirect.
      mkdirSync(join(root, 'node_modules'))
      symlinkSync(fileURLToPath(new URL('../node_modules/tsx', import.meta.url)), join(root, 'node_modules/tsx'), 'junction')
    }
    writeFileSync(join(root, 'model-api-ca.crt'), '')
    const { services } = devServices({}, { state: root, ports: {} }, { storage: root, [name]: source ?? root }, {})
    const { cmd, cwd } = services.find(service => service.name === name)
    const probe = String.raw`
      import assert from 'node:assert/strict'
      import { readFileSync, writeFileSync } from 'node:fs'
      import { parseComponentConfig, parseComponentContract } from '@voicechat/shared'
      import { loadComponentConfiguration, protectWindowsDirectory } from '@sislexa/component-runtime'
      assert.equal(typeof protectWindowsDirectory, 'function')
      const [file, configFile] = process.argv.slice(1)
      const contract = parseComponentContract(JSON.parse(readFileSync(file, 'utf8')))
      for (const tokenFile of ['C:\\Private Files\\service.token', '/private/service.token', 'relative/token', 'C:token']) {
        const config = {
          schemaVersion: 1, environmentId: 'public', grants: [], legacyScopes: [], registryDirectory: '/private/provider',
          dependencies: contract.dependencies.map(({ applicationId }) => ({ applicationId, url: 'http://localhost', tokenFile }))
        }
        writeFileSync(configFile, JSON.stringify(config))
        for (const parse of [() => parseComponentConfig(config, contract), () => loadComponentConfiguration(file, configFile).config]) {
          if (tokenFile.startsWith('C:\\') || tokenFile.startsWith('/')) assert.equal(parse().dependencies[0].tokenFile, tokenFile)
          else assert.throws(parse, /absolute private file path/)
        }
      }
    `
    execFileSync(cmd[0], [...cmd.slice(1, -1), '--input-type=module', '-e', probe, contract, join(root, 'config.json')], { cwd })
  })
}

// Run the actual CLI with no installed packages and no npm/git/docker on PATH.
function recoveryFixture(t, modules = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'minimal-recovery-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'scripts'))
  for (const file of ['minimal.mjs', 'public-build.mjs', 'sislexa-paths.mjs']) {
    copyFileSync(new URL(file, import.meta.url), join(root, 'scripts', file))
  }
  writeFileSync(join(root, 'package-lock.json'), '{"changed":true}')
  if (modules) {
    mkdirSync(join(root, 'node_modules'))
    writeFileSync(join(root, 'node_modules', '.minimal-lock'), 'old-lock')
    writeFileSync(join(root, 'node_modules', 'sentinel'), 'keep')
  }
  const state = join(root, 'state')
  mkdirSync(state)
  const run = (mode, scripts = 'scripts') => spawnSync(process.execPath, [join(root, scripts, 'minimal.mjs'), mode, '--state', state], {
    cwd: root, env: { ...process.env, PATH: '' }, encoding: 'utf8', timeout: 10000
  })
  return { root, state, run }
}

test('status and stop select only the requested supervisor', { timeout: 15000 }, async t => {
  const { root } = recoveryFixture(t)
  const run = (mode, ...args) => execFileSync(process.execPath, ['scripts/minimal.mjs', mode, ...args], {
    cwd: root, env: { ...process.env, MINIMAL_INSTANCE: '', PATH: '' }, encoding: 'utf8'
  })
  function supervisor(name) {
    const dir = join(root, '.public', name)
    mkdirSync(dir, { recursive: true })
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill() })
    writeFileSync(join(dir, 'dev.pid'), String(child.pid))
    return { pid: child.pid, exited: once(child, 'exit') }
  }
  const main = supervisor('dev')
  const accept = supervisor('dev-accept')
  const named = ['--instance', 'accept']
  const status = execFileSync(process.execPath, ['scripts/minimal.mjs', 'status'], {
    cwd: root, env: { ...process.env, MINIMAL_INSTANCE: 'accept', PATH: '' }, encoding: 'utf8'
  })
  assert.ok(status.includes(`PID ${accept.pid}`))
  assert.ok(run('status', ...named).includes(`PID ${accept.pid}`))
  run('stop', ...named)
  await accept.exited
  assert.ok(run('status').includes(`PID ${main.pid}`))
  assert.match(run('status', ...named), /not running/)
  const restarted = supervisor('dev-accept')
  run('stop')
  await main.exited
  assert.ok(run('status', ...named).includes(`PID ${restarted.pid}`))
})

test('status prints once through both a direct path and a directory junction or symlink', t => {
  const { root, run } = recoveryFixture(t)
  symlinkSync(join(root, 'scripts'), join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  for (const scripts of ['scripts', 'linked']) {
    const result = run('status', scripts)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), 'Dev build is not running', scripts)
  }
})

test('importing minimal without an entry script does not run the CLI', t => {
  const { root } = recoveryFixture(t)
  for (const args of [[], ['missing.mjs']]) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', "import './scripts/minimal.mjs'", ...args], {
      cwd: root, encoding: 'utf8', timeout: 10000
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout + result.stderr, '')
  }
})

test('stop with a changed lock stops a live supervisor without touching dependencies', async t => {
  const { root, state, run } = recoveryFixture(t, true)
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill() })
  const exited = once(child, 'exit')
  writeFileSync(join(state, 'dev.pid'), String(child.pid))
  const result = run('stop')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Dev build stopped/)
  await exited
  assert.equal(readFileSync(join(root, 'node_modules', 'sentinel'), 'utf8'), 'keep')
  assert.equal(readFileSync(join(root, 'node_modules', '.minimal-lock'), 'utf8'), 'old-lock')
  assert.equal(existsSync(join(state, 'dev.pid')), false)
})

test('stop and status work without node_modules, npm or Git', t => {
  const { root, state, run } = recoveryFixture(t)
  writeFileSync(join(state, 'dev.pid'), String(process.pid))
  const running = run('status')
  assert.equal(running.status, 0, running.stderr)
  assert.match(running.stdout, /Dev build is running/)
  assert.equal(readFileSync(join(state, 'dev.pid'), 'utf8'), String(process.pid))
  rmSync(join(state, 'dev.pid'))
  for (const mode of ['stop', 'status']) {
    const result = run(mode)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /Dev build is not running/)
  }
  assert.equal(existsSync(join(root, 'node_modules')), false)
})

test('dev rejects a live stand before Git or npm ci despite a changed lock', t => {
  const { root, state, run } = recoveryFixture(t, true)
  writeFileSync(join(state, 'dev.pid'), String(process.pid))
  const result = run('dev')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /already running.*minimal:stop/)
  assert.equal(readFileSync(join(root, 'node_modules', 'sentinel'), 'utf8'), 'keep')
  assert.equal(readFileSync(join(root, 'node_modules', '.minimal-lock'), 'utf8'), 'old-lock')
})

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
  await assert.rejects(main(['prod', '--studio-demo=base']), /native dev/)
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

test('component installation explicitly allows remote archives without a component npmrc', t => {
  const dir = mkdtempSync(join(tmpdir(), 'minimal-component-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'package-lock.json'), '{}')
  let calls = 0
  const run = (command, args, cwd) => {
    calls++
    assert.equal(command, 'npm')
    assert.equal(cwd, dir)
    assert.equal(args[0], 'ci')
    assert.ok(args.includes('--allow-remote=all'))
    mkdirSync(join(dir, 'node_modules'))
    return true
  }
  install(dir, run)
  assert.equal(installedFromLock(dir), true)
  install(dir, run)
  assert.equal(calls, 1)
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

test('the project .env credentials win over the token saved by an earlier start', t => {
  const project = mkdtempSync(join(tmpdir(), 'minimal-api-'))
  t.after(() => rmSync(project, { recursive: true, force: true }))
  const state = join(project, '.public', 'dev')
  mkdirSync(state, { recursive: true })
  const args = ['--workspace', project]
  const ca = join(project, 'env', 'prod-caddy-root.crt')
  writeFileSync(join(state, '.env'), 'PUBLIC_CHAT_MODEL_API=true\nPUBLIC_RUNNER_TOKEN=saved-token\n')
  assert.equal(withModelApi(args, 'dev', {}, project).includes('--web'), false)
  assert.deepEqual(withModelApi(args, 'dev', { SISLEXA_WEB: 'true' }, project).slice(-3), ['--web', 'true', '--require-model-api'])
  assert.equal(withModelApi(args, 'dev', {}, project).some(arg => arg.startsWith('--model-api-')), false)
  writeFileSync(join(project, '.env'), 'SISLEXA_CORE_URL=https://core.example/\n')
  assert.deepEqual(withModelApi(args, 'dev', {}, project).slice(-3), ['--model-api-url', 'https://core.example/api/model-runner', '--require-model-api'])
  writeFileSync(join(project, '.env'), 'SISLEXA_MODEL_API_TOKEN=project-token\r\nSISLEXA_CORE_URL=https://core.example\r\n')
  assert.deepEqual(withModelApi(args, 'dev', {}, project).slice(-3), ['--model-api-token-file', join(project, '.env'), '--require-model-api'])
  assert.deepEqual(withModelApi(args, 'dev', {}, project, file => file === ca).slice(-5), ['--model-api-token-file', join(project, '.env'), '--model-api-ca', ca, '--require-model-api'])
  assert.equal(withModelApi(args, 'dev', { SISLEXA_MODEL_API_TOKEN: 'override' }, project).includes('--model-api-token-file'), false)
})

test('a start shows the saved address, never the token, and asks only for what is missing', async t => {
  const project = mkdtempSync(join(tmpdir(), 'minimal-ask-'))
  t.after(() => rmSync(project, { recursive: true, force: true }))
  const file = join(project, '.env')
  const session = (answers = []) => {
    const lines = [], questions = []
    return { lines, questions, options: { environment: {}, project, interactive: true, log: line => lines.push(line),
      ask: async (question, opts = {}) => { questions.push([question, Boolean(opts.secret)]); return answers.shift() ?? '' } } }
  }
  // Nothing saved: both are asked, the token without echo; an invalid address is asked again.
  let run = session(['not an address', 'https://core.example/', 'secret-token'])
  await ensureCredentials([], 'dev', run.options)
  assert.deepEqual(run.questions.map(([, secret]) => secret), [false, false, true])
  assert.match(run.questions[0][0], /\[https:\/\/89\.125\.68\.35\]/)
  assert.equal(readFileSync(file, 'utf8'), 'SISLEXA_CORE_URL=https://core.example\nSISLEXA_TOKEN=secret-token\n')
  assert.equal(run.lines.join('\n').includes('secret-token'), false)
  // Both saved: nothing is asked, the address is shown and the token only acknowledged.
  run = session()
  await ensureCredentials([], 'dev', run.options)
  assert.deepEqual(run.questions, [])
  assert.match(run.lines[0], /^Sislexa Core URL: https:\/\/core\.example /)
  assert.match(run.lines[1], /^Sislexa API token: already set in /)
  assert.equal(run.lines.join('\n').includes('secret-token'), false)
  // Only the token is missing: other lines of the file survive.
  writeFileSync(file, '# mine\nOTHER=1\nSISLEXA_CORE_URL=https://core.example\n')
  run = session(['next-token'])
  await ensureCredentials([], 'dev', run.options)
  assert.deepEqual(run.questions.map(([, secret]) => secret), [true])
  assert.equal(readFileSync(file, 'utf8'), '# mine\nOTHER=1\nSISLEXA_CORE_URL=https://core.example\nSISLEXA_TOKEN=next-token\n')
  // No answer and no earlier token: the start stops instead of running without models.
  writeFileSync(file, 'SISLEXA_CORE_URL=https://core.example\n')
  await assert.rejects(ensureCredentials([], 'dev', session().options), /API token is required/)
  // Enter keeps the token an earlier start saved in the state.
  mkdirSync(join(project, '.public', 'dev'), { recursive: true })
  writeFileSync(join(project, '.public', 'dev', '.env'), 'PUBLIC_CHAT_MODEL_API=true\nPUBLIC_RUNNER_TOKEN=saved\nPUBLIC_RUNNER_URL=https://old.example/api/model-runner\n')
  rmSync(file)
  run = session(['', ''])
  await ensureCredentials([], 'dev', run.options)
  assert.match(run.questions[0][0], /\[https:\/\/old\.example\]/)
  assert.equal(readFileSync(file, 'utf8'), 'SISLEXA_CORE_URL=https://old.example\n')
  // No console, or explicit options: nothing is asked.
  rmSync(file)
  for (const options of [{ ...session().options, interactive: false }, { ...session().options, environment: { SISLEXA_MODEL_API_TOKEN: 't' } }]) {
    await ensureCredentials([], 'dev', { ...options, ask: async () => assert.fail('must not ask') })
  }
  await ensureCredentials(['--model-api-token-file', 'x'], 'dev', { ...session().options, ask: async () => assert.fail('must not ask') })
  assert.equal(existsSync(file), false)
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
