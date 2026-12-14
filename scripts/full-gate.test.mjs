import { test } from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { FRONTEND_E2E_FILES, FULL_GATE_STAGES, changedSinceBase, collectTestReports, fullGateStages, main, parallelChain, relatedToolingTests, reportFullGateFailure, runReportedTask, remainingBrowserFiles, runStages, runTestTasks, testConcurrency, testTasks, toolingCommand } from './full-gate.mjs'
import { browserArgs } from './browser-gate.mjs'

function fixture(t) {
  const parent = fileURLToPath(new URL('../artifacts/', import.meta.url))
  mkdirSync(parent, { recursive: true })
  const root = mkdtempSync(resolve(parent, 'full-gate-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(resolve(root, 'packages/example'), { recursive: true })
  writeFileSync(resolve(root, 'package.json'), JSON.stringify({ workspaces: ['packages/example'], scripts: {
    'test:tooling': 'npm test --prefix packages/example && node --import tsx --test scripts/a.test.mjs && node --test scripts/b.test.mjs && npm run gate:a07 && npm run other-check',
    'test:tooling:dev': 'npm test --prefix packages/example && node --test scripts/b.test.mjs',
    'gate:a07': 'node --import tsx --test scripts/a07-acceptance.test.mjs',
    'other-check': 'python3 check.py'
  } }))
  writeFileSync(resolve(root, 'packages/example/package.json'), JSON.stringify({ name: 'example', scripts: { test: 'node --test *.test.mjs' } }))
  return root
}

test('reports merge node and Vitest failures, deduplicate paths and tolerate incomplete reports', t => {
  const root = fixture(t), reports = resolve(root, 'reports')
  mkdirSync(reports)
  writeFileSync(resolve(reports, 'node.json'), JSON.stringify(['scripts/a.test.mjs', '../outside.test.mjs', 'README.md']))
  writeFileSync(resolve(reports, 'vitest.json'), JSON.stringify({ testResults: [
    { status: 'failed', name: resolve(root, 'scripts/a.test.mjs') },
    { status: 'passed', name: resolve(root, 'scripts/pass.test.mjs') },
    { status: 'failed', name: resolve(root, 'packages/example/fail.test.ts') }
  ] }))
  writeFileSync(resolve(reports, 'broken.json'), '{')
  assert.deepEqual(collectTestReports(reports, root), ['scripts/a.test.mjs', 'packages/example/fail.test.ts'])
})

test('tooling instruments every node runner including prefixed tests without dropping other commands', t => {
  const root = fixture(t), report = resolve(root, 'report.json')
  const command = toolingCommand(root, report)
  assert.equal(command.match(/--test-reporter /g).length, 4)
  for (let index = 0; index < 4; index++) assert.ok(command.includes(`${report}.${index}.json`))
  assert.ok(command.includes("(cd 'packages/example' && GATE_TEST_REPORT="))
  assert.ok(command.includes('node --import tsx --test --test-reporter'))
  assert.ok(command.includes('scripts/a07-acceptance.test.mjs)'))
  // Every part of the chain is started in the background; none is dropped.
  assert.equal(command.match(/ 2>&1 & gate_pid_\d+=\$!/g).length, 5)
  assert.ok(command.includes('( npm run other-check ) >"$gate_parts/4"'))
  assert.ok(command.endsWith('exit $gate_status'))
})

test('the parts of the tooling chain run at the same time and any failure fails the stage', () => {
  const run = parts => spawnSync('sh', ['-c', parallelChain(parts)], { encoding: 'utf8' })
  const started = Date.now()
  const passed = run(['sleep 1; echo first', 'sleep 1; echo second', 'echo third'])
  assert.equal(passed.status, 0)
  // Output stays grouped per part in the manifest order, whatever finished first.
  assert.equal(passed.stdout, 'first\nsecond\nthird\n')
  assert.ok(Date.now() - started < 1900, 'parts must overlap')
  const failed = run(['echo ok', 'echo broken >&2; exit 3', 'sleep 0.2; echo still-runs; exit 5'])
  assert.equal(failed.status, 3)
  assert.match(failed.stdout, /ok\nbroken\nstill-runs\n/)
  assert.equal(parallelChain(['only']), 'only')
})

test('development tooling runs its own chain plus suites of changed scripts; release runs everything', t => {
  const root = fixture(t), report = resolve(root, 'report.json')
  const command = toolingCommand(root, report, 'test:tooling:dev', ['scripts/c.test.mjs'])
  assert.ok(!command.includes('a07-acceptance'))
  assert.equal(command.match(/--test-reporter /g).length, 3)
  assert.match(command, /node --import tsx --test --test-reporter '[^']+' 'scripts\/c\.test\.mjs' \) >"\$gate_parts\/2"/)
  mkdirSync(resolve(root, 'scripts'))
  for (const name of ['b', 'c', 'd']) writeFileSync(resolve(root, `scripts/${name}.mjs`), '')
  writeFileSync(resolve(root, 'scripts/b.test.mjs'), "import './b.mjs'")
  writeFileSync(resolve(root, 'scripts/c.test.mjs'), "import './c.mjs'")
  writeFileSync(resolve(root, 'scripts/d.test.mjs'), '')
  const dev = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).scripts['test:tooling:dev']
  assert.deepEqual(relatedToolingTests(root, ['scripts/b.mjs', 'scripts/c.mjs', 'scripts/d.mjs', 'apps/x.ts'], dev), ['scripts/c.test.mjs', 'scripts/d.test.mjs'])
  assert.deepEqual(testTasks(root)[0].args, ['run', 'test:tooling:dev'])
  assert.deepEqual(testTasks(root, { release: true })[0].args, ['run', 'test:tooling'])
  assert.deepEqual(fullGateStages(true).at(-1), ['browser-integration', ['run', 'test:browser:release']])
})

test('an unproven development diff falls back to the complete tooling chain', async t => {
  const root = fixture(t), scripts = []
  t.mock.method(console, 'log', () => {})
  for (const [options, expected] of [[{ changed: [] }, 'test:tooling:dev'], [{ changed: null }, 'test:tooling'], [{ release: true }, 'test:tooling']]) {
    await main({ root, routes: false, ...options, execute: (command, args) => {
      if (command === 'sh') scripts.push(args[1].includes('a07-acceptance') ? 'test:tooling' : 'test:tooling:dev')
      return { status: 0 }
    } })
    assert.equal(scripts.at(-1), expected)
  }
  assert.equal(changedSinceBase(root, () => { throw Error('no git') }), null)
})

test('workspace runner passes reporter options and cleans its report on signals and thrown spawn errors', async t => {
  const root = fixture(t)
  for (const throws of [false, true]) {
    let directory
    const result = await runReportedTask('workspace', ['run', 'test', '-w', 'example'], { root, execute: (_command, args, options) => {
      assert.equal(options.env.GATE_REPOSITORY_ROOT, root)
      assert.equal(options.env.NODE_TEST_CONTEXT, undefined)
      assert.deepEqual(args.slice(-4), ['--', '--reporter=default', '--reporter=json', `--outputFile.json=${options.env.GATE_TEST_REPORT}`])
      directory = dirname(options.env.GATE_TEST_REPORT)
      writeFileSync(options.env.GATE_TEST_REPORT, JSON.stringify({ testResults: [{ status: 'failed', name: resolve(root, 'packages/example/a.test.ts') }] }))
      if (throws) throw Error('spawn failed')
      return { status: null, signal: 'SIGTERM' }
    } })
    assert.deepEqual(result.failedTests, ['packages/example/a.test.ts'])
    assert.notEqual(result.status, 0)
    assert.equal(existsSync(directory), false)
  }
})

test('full gate aggregates parallel failures and ends with exactly the two failure markers', async t => {
  const root = fixture(t), logs = [], reports = new Set()
  t.mock.method(console, 'log', line => logs.push(line))
  await assert.rejects(main({ root, routes: false, changed: [], execute: async (command, args, { env }) => {
    reports.add(env.GATE_TEST_REPORT)
    if (args.includes('typecheck')) return { status: 0 }
    if (command === 'sh') {
      writeFileSync(`${env.GATE_TEST_REPORT}.0.json`, JSON.stringify(['scripts/a.test.mjs']))
      await new Promise(resolve => setTimeout(resolve, 10))
      return { status: 7, output: 'tooling failure' }
    }
    assert.ok(args.includes('-w'))
    writeFileSync(env.GATE_TEST_REPORT, JSON.stringify({ testResults: [{ status: 'failed', name: resolve(root, 'packages/example/a.test.ts') }] }))
    return { status: 9, output: 'workspace failure' }
  } }), error => {
    assert.equal(error.exitCode, 7)
    reportFullGateFailure(error)
    return true
  })
  assert.equal(reports.size, 3)
  assert.deepEqual(logs.slice(-2), ['GATE-FAILED-STAGE: tests', 'GATE-FAILED-TESTS: ["scripts/a.test.mjs","packages/example/a.test.ts"]'])
  assert.equal(logs.filter(line => line.startsWith('GATE-FAILED-')).length, 2)
  assert.deepEqual(readdirSync(resolve(root, 'artifacts/gate-timings')), ['full.json'])
})

test('non-test failures have an empty array; successful gates emit no failure markers', async t => {
  const root = fixture(t), logs = []
  t.mock.method(console, 'log', line => logs.push(line))
  for (const stage of ['typecheck', 'build:frontends', 'verify:core-ui']) {
    await assert.rejects(main({ root, routes: false, changed: [], execute: (_command, args) => ({ status: args.includes(stage) ? 3 : 0 }) }), error => {
      assert.deepEqual(error.failedTests, [])
      reportFullGateFailure(error)
      assert.deepEqual(logs.slice(-2), [`GATE-FAILED-STAGE: ${stage === 'build:frontends' ? 'frontends' : stage === 'verify:core-ui' ? 'core-ui-artifact' : stage}`, 'GATE-FAILED-TESTS: []'])
      return true
    })
  }
  logs.length = 0
  await main({ root, routes: false, changed: [], execute: () => ({ status: 0 }) })
  assert.equal(logs.some(line => line.startsWith('GATE-FAILED-')), false)
})

test('browser and route stage reports reach the final failure markers', async t => {
  const root = fixture(t)
  t.mock.method(console, 'log', () => {})
  for (const routes of [false, true]) {
    await assert.rejects(main({ root, routes, changed: [], execute: (_command, args, { env }) => {
      if (!routes && !args.includes('test:browser')) return { status: 0 }
      if (routes) assert.ok(args.includes(`--outputFile.json=${env.GATE_TEST_REPORT}`))
      writeFileSync(env.GATE_TEST_REPORT, JSON.stringify({ testResults: [{ status: 'failed', name: resolve(root, 'e2e/example.e2e.test.ts') }] }))
      return { status: 1 }
    } }), error => error.stage === (routes ? 'frontend-browser' : 'browser-integration') && error.failedTests[0] === 'e2e/example.e2e.test.ts')
  }
})

test('browser batches forward the optional full gate report to Vitest', t => {
  const previous = process.env.GATE_TEST_REPORT
  t.after(() => { if (previous === undefined) delete process.env.GATE_TEST_REPORT; else process.env.GATE_TEST_REPORT = previous })
  process.env.GATE_TEST_REPORT = '/report/results.json'
  assert.deepEqual(browserArgs({ workers: 1, files: ['e2e/example.e2e.test.ts'] }).slice(-3), ['--reporter=default', '--reporter=json', '--outputFile.json=/report/results.json'])
})

test('frontend work is removed only after a full successful gate', () => {
  const files = [...FRONTEND_E2E_FILES, 'e2e/settings.e2e.test.ts']
  assert.deepEqual(remainingBrowserFiles(files, false), files)
  assert.deepEqual(remainingBrowserFiles(files, true), FRONTEND_E2E_FILES)
  assert.deepEqual(remainingBrowserFiles([...files, files[0]], false), files)
})
test('full gate fails immediately, preserves exit status and records the failed stage', () => {
  const calls = [], records = []
  assert.throws(() => runStages(FULL_GATE_STAGES, (command, args) => {
    calls.push(args); return { status: calls.length === 2 ? 17 : 0 }
  }, rows => records.push(structuredClone(rows))), error => error.exitCode === 17)
  assert.equal(calls.length, 2)
  assert.equal(records.at(-1).at(-1).exitCode, 17)
})
test('signals and missing executables cannot report success', () => {
  for (const result of [{ status: null, signal: 'SIGTERM' }, { status: null, error: Error('ENOENT') }])
    assert.throws(() => runStages([['test', ['test']]], () => result), error => error.exitCode === 1)
})
test('Core gate verifies artifacts and consumer integration; performance is a release stage', () => {
  const calls = []
  const result = runStages(FULL_GATE_STAGES, (command, args) => { calls.push(args.join(' ')); return { status: 0 } })
  assert.deepEqual(calls, ['run typecheck', 'run test', 'run build:frontends', 'run verify:core-ui', 'run test:browser'])
  assert.equal(result.length, 5)
  assert.ok(result.every(row => row.exitCode === 0 && row.seconds >= 0))
})

test('parallel test output is printed in task order and all failures are reported', async () => {
  const logs = []
  const tasks = [
    { name: 'slow-first', args: ['first'] },
    { name: 'failed-second', args: ['second'] },
    { name: 'failed-third', args: ['third'] }
  ]
  await assert.rejects(runTestTasks(tasks, async (_command, [name]) => {
    if (name === 'first') await new Promise(resolve => setTimeout(resolve, 15))
    return { status: name === 'first' ? 0 : name === 'second' ? 7 : 9, output: `${name} output` }
  }, { concurrency: 3, log: line => logs.push(line) }), error => {
    assert.match(error.message, /failed-second, failed-third/)
    assert.equal(error.results.length, 3)
    return true
  })
  assert.deepEqual(logs.filter(line => line.startsWith('[gate:tests]')), [
    '[gate:tests] slow-first', '[gate:tests] failed-second', '[gate:tests] failed-third'
  ])
  assert.deepEqual(logs.filter(line => line.endsWith('output')), [
    'first output', 'second output', 'third output'
  ])
})

test('parallel test runner respects its concurrency bound', async () => {
  let active = 0, maximum = 0
  const tasks = Array.from({ length: 7 }, (_, index) => ({ name: `workspace-${index}`, args: [] }))
  await runTestTasks(tasks, async () => {
    active++
    maximum = Math.max(maximum, active)
    await new Promise(resolve => setTimeout(resolve, 5))
    active--
    return { status: 0 }
  }, { concurrency: 2, log: () => {} })
  assert.equal(maximum, 2)
})

test('test concurrency defaults to three and rejects invalid overrides', t => {
  const previous = process.env.VC_GATE_TEST_CONCURRENCY
  t.after(() => {
    if (previous === undefined) delete process.env.VC_GATE_TEST_CONCURRENCY
    else process.env.VC_GATE_TEST_CONCURRENCY = previous
  })
  delete process.env.VC_GATE_TEST_CONCURRENCY
  assert.equal(testConcurrency(), 3)
  assert.equal(testConcurrency(undefined), 3)
  assert.equal(testConcurrency(''), 3)
  assert.equal(testConcurrency('4'), 4)
  for (const value of ['0', '-1', '1.5', 'many']) assert.throws(() => testConcurrency(value), /positive integer/)

  // Environment defaults and explicit arguments are separate inputs.
  process.env.VC_GATE_TEST_CONCURRENCY = '1'
  assert.equal(testConcurrency(), 1)
  assert.equal(testConcurrency(undefined), 1)
  assert.equal(testConcurrency('4'), 4)
  process.env.VC_GATE_TEST_CONCURRENCY = 'many'
  assert.throws(() => testConcurrency(), /positive integer/)
  assert.equal(testConcurrency('4'), 4)
})

test('full gate creates one process per test-bearing workspace without changing local npm test', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  assert.deepEqual(testTasks(root).map(task => task.name), [
    'tooling',
    '@voicechat/shared',
    '@voicechat/knowledge',
    '@sislexa/component-runtime',
    '@sislexa/file-storage',
    '@voicechat/automation-runner',
    '@voicechat/server'
  ])
  const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).scripts
  assert.equal(scripts.test, 'npm run test:tooling && npm run test --workspaces --if-present')
})

test('release command retains performance and owner system acceptance outside the Core gate', () => {
  const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).scripts
  // gate:release narrows proven owner-archive replacements; its fallback stays the full chain.
  assert.equal(scripts['gate:release'], 'node --import tsx scripts/release-gate.mjs')
  assert.equal(scripts['gate:release:full'], 'npm run gate:all -- --release && npm run gate:performance && npm run gate:system')
  assert.equal(scripts['test:browser:release'], 'node scripts/browser-gate.mjs --integration --release')
  // Development keeps knowledge tools and gate planners; release-only tooling stays in test:tooling.
  for (const kept of ['npm test --prefix packages/kb-tools', 'scripts/quick-gate.test.mjs', 'scripts/application-gate.test.mjs', 'scripts/full-gate.test.mjs', 'scripts/test-files.test.mjs'])
    assert.ok(scripts['test:tooling:dev'].includes(kept), kept)
  for (const deferred of ['dev-stand.test.mjs', 'release-train.test.mjs', 'system-gate.test.mjs', 'vendor-store.test.mjs', 'gate:a07'])
    assert.ok(!scripts['test:tooling:dev'].includes(deferred) && scripts['test:tooling'].includes(deferred), deferred)
  for (const file of scripts['test:tooling:dev'].match(/scripts\/[\w./-]+\.test\.mjs/g)) assert.ok(scripts['test:tooling'].includes(file), file)
  assert.equal(scripts['gate:performance'], 'npm run frontend:route-gates')
  assert.equal(scripts['gate:system'], 'node scripts/system-gate.mjs')
  assert.ok(!FULL_GATE_STAGES.some(([, args]) => args.includes('frontend:route-gates') || args.includes('gate:system')))
})
