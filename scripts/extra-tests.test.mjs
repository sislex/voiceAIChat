import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { extraTestFiles, extraTestRuns, extraTests, main } from './extra-tests.mjs'
import { fullGateStages, relatedToolingTests } from './full-gate.mjs'

const root = resolve(import.meta.dirname, '..')

test('every extra suite exists and none is left in a gate chain', () => {
  const files = extraTestFiles()
  assert.ok(files.length > 0)
  for (const file of files) assert.ok(existsSync(resolve(root, file)), file)
  const scripts = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).scripts
  for (const file of extraTests().tooling) for (const chain of ['test:tooling', 'test:tooling:dev']) assert.ok(!scripts[chain].includes(file), `${file} in ${chain}`)
  assert.equal(scripts['test:extra'], 'node scripts/extra-tests.mjs')
  // Coverage keeps counting the extra server suites.
  assert.match(scripts['test:coverage'], /VC_EXTRA_TESTS=1 npm run -w @voicechat\/server test/)
})

test('the server configuration leaves the extra suites out unless they are requested', () => {
  const config = readFileSync(resolve(root, 'apps/server/vitest.config.ts'), 'utf8')
  assert.match(config, /VC_EXTRA_TESTS === '1' \? \[\]/)
  assert.match(config, /extra-tests\.json/)
  assert.match(config, /exclude: \[[^\]]*\.\.\.extra\]/)
  assert.match(readFileSync(resolve(root, 'scripts/test-files.mjs'), 'utf8'), /VC_EXTRA_TESTS: '1'/)
})

test('the group runs its server and script suites together and fails when either fails', async t => {
  const repository = mkdtempSync(join(tmpdir(), 'extra-tests-'))
  t.after(() => rmSync(repository, { recursive: true, force: true }))
  mkdirSync(join(repository, 'apps/server/src'), { recursive: true }); mkdirSync(join(repository, 'scripts'))
  writeFileSync(join(repository, 'extra-tests.json'), JSON.stringify({ server: ['src/a.test.ts'], tooling: ['scripts/b.test.mjs'] }))
  writeFileSync(join(repository, 'apps/server/src/a.test.ts'), ''); writeFileSync(join(repository, 'scripts/b.test.mjs'), '')
  const runs = extraTestRuns(repository)
  assert.deepEqual(runs.map(run => [run.name, run.args.at(-1)]), [['server', 'src/a.test.ts'], ['tooling', 'scripts/b.test.mjs']])
  const lines = []
  const pass = await main(repository, async run => ({ ...run, status: 0, output: 'quiet', seconds: 1 }), line => lines.push(line))
  assert.equal(pass, 0)
  assert.deepEqual(lines, ['[test:extra] server: 1.0s (exit 0)', '[test:extra] tooling: 1.0s (exit 0)'])
  const fail = await main(repository, async run => ({ ...run, status: run.name === 'tooling' ? 1 : 0, output: 'why it failed', seconds: 2 }), line => lines.push(line))
  assert.equal(fail, 1)
  assert.ok(lines.includes('why it failed'))
  rmSync(join(repository, 'scripts/b.test.mjs'))
  await assert.rejects(main(repository, async () => assert.fail('must not run')), /missing file/)
})

test('a full gate never selects an extra suite, even when the script it covers changed', () => {
  const scripts = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).scripts
  const changed = ['scripts/dev-stand-local.mjs', 'scripts/dev-stand-local.test.mjs', 'scripts/browser-ui-release.mjs', 'scripts/browser-ui-release.test.mjs']
  const selected = relatedToolingTests(root, changed, scripts['test:tooling:dev'])
  for (const file of extraTestFiles()) assert.ok(!selected.includes(file), file)
  // No stage of the full gate calls the extra command either.
  for (const release of [false, true]) assert.ok(!JSON.stringify(fullGateStages(release)).includes('test:extra'))
  for (const name of ['gate', 'gate:all', 'gate:release', 'gate:quick', 'gate:task', 'test', 'test:tooling', 'test:tooling:dev']) assert.ok(!(scripts[name] ?? '').includes('test:extra'), name)
})
