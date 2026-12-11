#!/usr/bin/env node
// The extra group: long suites listed in extra-tests.json (they start real processes or move large
// payloads). Gates and full runs leave them out; `npm run test:extra` runs all of them — only when
// the owner asks, never on a schedule — and a change
// that touches one of them or the code it covers still runs it through the quick gate.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export function extraTests(repository = root) {
  const list = JSON.parse(readFileSync(resolve(repository, 'extra-tests.json'), 'utf8'))
  return { server: [...list.server], tooling: [...list.tooling] }
}
/** Repository-relative paths of every extra suite. */
export function extraTestFiles(repository = root) {
  const { server, tooling } = extraTests(repository)
  return [...server.map(file => `apps/server/${file}`), ...tooling]
}
/** The runs of the group: one vitest process for the server suites, one node runner for the scripts. */
export function extraTestRuns(repository = root) {
  const { server, tooling } = extraTests(repository)
  return [
    ...(server.length ? [{ name: 'server', cwd: resolve(repository, 'apps/server'), command: process.execPath, args: [resolve(repository, 'node_modules/vitest/vitest.mjs'), 'run', ...server] }] : []),
    ...(tooling.length ? [{ name: 'tooling', cwd: repository, command: process.execPath, args: ['--import', 'tsx', '--test', ...tooling] }] : [])
  ]
}

function execute(run) {
  return new Promise((done) => {
    const started = Date.now()
    let output = ''
    const child = spawn(run.command, run.args, { cwd: run.cwd, env: { ...process.env, VC_EXTRA_TESTS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.on('data', chunk => { output += chunk })
    child.stderr.on('data', chunk => { output += chunk })
    child.on('error', error => done({ ...run, status: 1, output: output + error.message, seconds: 0 }))
    child.on('exit', status => done({ ...run, status: status ?? 1, output, seconds: (Date.now() - started) / 1000 }))
  })
}

export async function main(repository = root, run = execute, log = console.log) {
  for (const file of extraTestFiles(repository)) if (!existsSync(resolve(repository, file))) throw Error(`extra-tests.json names a missing file: ${file}`)
  // The two runs do not share state: together they take as long as the slower one.
  const results = await Promise.all(extraTestRuns(repository).map(run))
  for (const result of results) {
    if (result.status !== 0) log(result.output)
    log(`[test:extra] ${result.name}: ${result.seconds.toFixed(1)}s (exit ${result.status})`)
  }
  return results.some(result => result.status !== 0) ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().then(code => { process.exitCode = code }).catch(error => { console.error(`test:extra: ${error.message}`); process.exitCode = 1 })
