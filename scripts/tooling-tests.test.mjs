import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { toolingParts, runTooling } from './tooling-tests.mjs'
import { runReportedTask } from './full-gate.mjs'

function fixture(t) {
  const parent = resolve('artifacts')
  mkdirSync(parent, { recursive: true })
  const root = mkdtempSync(join(parent, 'tooling-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'scripts'))
  copyFileSync(resolve('scripts/test-failure-reporter.mjs'), join(root, 'scripts/test-failure-reporter.mjs'))
  return root
}

test('all parts overlap, failed parts do not cancel siblings, homes and reports are private', async t => {
  const root = fixture(t)
  writeFileSync(join(root, 'package.json'), '{"scripts":{}}')
  const environments = [], commands = [], pending = []
  const resultPromise = runTooling('node --test scripts/a.test.mjs && node --test scripts/b.test.mjs && python3 scripts/prod/test_example.py', {
    root, log() {}, report: undefined,
    execute(_command, args, { env }) {
      environments.push(env); commands.push(args[1])
      return new Promise(resolve => pending.push(resolve))
    }
  })
  assert.equal(pending.length, 3)
  assert.equal(new Set(environments.map(env => env.HOME)).size, 3)
  assert.equal(new Set(commands.slice(0, 2).map(command => command.match(/GATE_TEST_REPORT='([^']+)'/)[1])).size, 2)
  assert.ok(environments.every(env => env.NODE_TEST_CONTEXT === undefined && existsSync(env.HOME)))
  pending[0]({ status: 7 })
  pending[1]({ status: 0 })
  pending[2]({ status: null, signal: 'SIGTERM' })
  const result = await resultPromise
  assert.equal(result.status, 1)
  assert.deepEqual(result.results.map(row => row.exitCode), [7, 0, 1])
  assert.deepEqual(result.failedTests, ['scripts/prod/test_example.py'])
  assert.ok(environments.every(env => !existsSync(env.HOME)))
})

test('three bounded TS pools cover every file exactly once and deduplicate extra suites', () => {
  const files = Array.from({ length: 17 }, (_, i) => `scripts/f${i}.test.mjs`)
  const parts = toolingParts('npm test --prefix packages/kb-tools && node --import tsx --test ' + files.join(' '), [files[0], 'scripts/extra.test.mjs', 'scripts/extra.test.mjs'])
  assert.equal(parts.length, 5)
  assert.deepEqual(parts.slice(1, 4).flatMap(part => part.command.match(/scripts\/\w+\.test\.mjs/g)).sort(), files.sort())
  assert.ok(parts.slice(1, 4).every(part => part.command.includes('--test-concurrency=4')))
  assert.equal(parts.at(-1).command.match(/extra.test.mjs/g).length, 1)
})

test('real failing Node, delegated npm and Python parts survive the full-gate report adapter', async t => {
  const root = fixture(t)
  copyFileSync(resolve('scripts/tooling-tests.mjs'), join(root, 'scripts/tooling-tests.mjs'))
  for (const file of ['full-gate.mjs', 'test-files.mjs']) copyFileSync(resolve('scripts', file), join(root, 'scripts', file))
  mkdirSync(join(root, 'packages/example'), { recursive: true })
  mkdirSync(join(root, 'scripts/prod'))
  writeFileSync(join(root, 'packages/example/package.json'), JSON.stringify({ scripts: { test: 'node --test *.test.mjs' } }))
  writeFileSync(join(root, 'packages/example/bad.test.mjs'), "import test from 'node:test'; test('broken npm part', () => { throw Error('npm evidence') })")
  writeFileSync(join(root, 'scripts/bad.test.mjs'), "import test from 'node:test'; test('broken node part', () => { throw Error('node evidence') })")
  writeFileSync(join(root, 'scripts/pass.test.mjs'), "import test from 'node:test'; test('passes', () => {})")
  writeFileSync(join(root, 'scripts/prod/test_example.py'), 'raise AssertionError("python evidence")')
  const chain = 'npm test --prefix packages/example && node --test scripts/bad.test.mjs && node --test scripts/pass.test.mjs && python3 scripts/prod/test_example.py'
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { 'test:tooling': "node scripts/tooling-tests.mjs '" + chain + "'" } }))
  const result = await runReportedTask('tooling', ['run', 'test:tooling'], { root })
  assert.equal(result.status, 1)
  assert.deepEqual(result.failedTests.sort(), ['packages/example/bad.test.mjs', 'scripts/bad.test.mjs', 'scripts/prod/test_example.py'])
  assert.match(result.output, /Failed tooling parts:/)
  assert.match(result.output, /npm evidence/)
  assert.match(result.output, /node evidence/)
  assert.match(result.output, /python evidence/)
  assert.match(result.output, /passes/)
})

test('Python environment shards cover the original suite exactly once', async () => {
  const { spawnSync } = await import('node:child_process')
  const code = [
    'import os, sys, unittest',
    'sys.path.insert(0, "scripts/prod")',
    'import test_environment_scripts as module',
    'def flatten(suite):',
    '    for item in suite:',
    '        if isinstance(item, unittest.TestSuite): yield from flatten(item)',
    '        else: yield item.id()',
    'os.environ.pop("TOOLING_TEST_SHARD", None)',
    'original = list(flatten(unittest.defaultTestLoader.loadTestsFromModule(module)))',
    'selected = []',
    'for index in range(4):',
    '    os.environ["TOOLING_TEST_SHARD"] = str(index) + "/4"',
    '    selected.extend(flatten(unittest.defaultTestLoader.loadTestsFromModule(module)))',
    'assert len(original) > 0',
    'assert sorted(original) == sorted(selected)',
    'assert len(selected) == len(set(selected))'
  ].join('\n')
  const result = spawnSync('python3', ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } })
  assert.equal(result.status, 0, result.stderr)
  const parts = toolingParts('PYTHONDONTWRITEBYTECODE=1 python3 scripts/prod/test_environment_scripts.py')
  assert.equal(parts.length, 4)
  assert.deepEqual(parts.map(part => part.command.split(' ')[0]), ['TOOLING_TEST_SHARD=0/4', 'TOOLING_TEST_SHARD=1/4', 'TOOLING_TEST_SHARD=2/4', 'TOOLING_TEST_SHARD=3/4'])
})

test('nested failure markers stay diagnostic and cannot select fictional retry files', async t => {
  const root = fixture(t)
  writeFileSync(join(root, 'package.json'), '{"scripts":{}}')
  writeFileSync(join(root, 'scripts/fixture.test.mjs'), "import test from 'node:test'; test('nested gate fixture', () => { console.log('GATE-FAILED-TESTS: [\"scripts/broken.test.mjs\"]'); console.log('GATE-FAILED-STAGE: fake') })")
  const output = []
  const result = await runTooling('node --test scripts/fixture.test.mjs', { root, log: text => output.push(text), report: undefined })
  assert.equal(result.status, 0)
  assert.deepEqual(result.failedTests, [])
  assert.doesNotMatch(output.join('\n'), /GATE-FAILED-(TESTS|STAGE):/)
  assert.match(output.join('\n'), /tooling fixture.*scripts\/broken\.test\.mjs/)
})

test('spawn errors fail the part and still await every sibling', async t => {
  const root = fixture(t)
  writeFileSync(join(root, 'package.json'), '{"scripts":{}}')
  const result = await runTooling('missing && other', { root, log() {}, execute: async (_command, args) => {
    if (args[1] === 'missing') throw Error('ENOENT')
    return { status: 0 }
  } })
  assert.deepEqual(result.results.map(row => row.exitCode), [1, 0])
})

