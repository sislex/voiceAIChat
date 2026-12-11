import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { collectTestReports, instrumentToolingCommand, spawnBuffered } from './full-gate.mjs'

const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"

/** The manifest keeps the suite inventory; only independent top-level parts are split. */
export function toolingParts(chain, extra = []) {
  const commands = chain.split(' && ')
  const listed = new Set(chain.match(/scripts\/[\w./-]+\.test\.mjs/g) ?? [])
  const additional = [...new Set(extra)].filter(file => !listed.has(file))
  if (additional.length) commands.push('node --import tsx --test ' + additional.map(quote).join(' '))
  return commands.flatMap((command, index) => {
    if (command.endsWith('python3 scripts/prod/test_environment_scripts.py'))
      return Array.from({ length: 4 }, (_, shard) => ({
        name: `python-environment-${shard + 1}`,
        command: `TOOLING_TEST_SHARD=${shard}/4 ${command}`
      }))
    const node = command.match(/^(node --import tsx --test) (.+)$/)
    if (!node || index !== 1) return [{ name: command, command }]
    const files = node[2].split(' ')
    // Three bounded pools keep the long integration suites from queuing behind small files.
    return Array.from({ length: Math.min(3, files.length) }, (_, group) => ({
      name: `node-tsx-${group + 1}`,
      command: node[1] + ' --test-concurrency=4 ' + files.filter((_, i) => i % 3 === group).join(' ')
    }))
  })
}

export async function runTooling(chain, { root = resolve(import.meta.dirname, '..'), extra = [], execute = spawnBuffered, log = console.log, report = process.env.GATE_TEST_REPORT } = {}) {
  const directory = resolve(root, 'artifacts/gate-timings')
  mkdirSync(directory, { recursive: true })
  const temporary = mkdtempSync(join(directory, 'tooling-'))
  // Protected delivery fixtures require a private home outside the candidate checkout.
  const homes = mkdtempSync(join(tmpdir(), 'tooling-homes-'))
  const started = performance.now()
  try {
    const results = await Promise.all(toolingParts(chain, extra).map(async (part, index) => {
      const home = join(homes, String(index))
      mkdirSync(home, { mode: 0o700 })
      const env = { ...process.env, HOME: home, SISLEXA_HOME: join(home, '.sislexa'),
        GATE_REPOSITORY_ROOT: root, PYTHONDONTWRITEBYTECODE: '1', TOOLING_FILE_TIMINGS: '1' }
      delete env.NODE_TEST_CONTEXT
      delete env.DELIVERY_ATTEMPT_ROOT
      // Each Node invocation gets its own report, including delegated kb-tools and A07.
      const began = performance.now()
      let result
      try {
        const command = instrumentToolingCommand(root, join(temporary, String(index)), part.command)
        result = await execute('sh', ['-c', command], { cwd: root, env })
      }
      catch (error) { result = { status: 1, output: String(error) } }
      const exitCode = result.error ? 1 : result.status ?? 1
      const seconds = Number(((performance.now() - began) / 1000).toFixed(2))
      const python = part.command.match(/python3 (scripts\/[\w/.-]+\.py)/)?.[1]
      if (exitCode && python) writeFileSync(join(temporary, `python-${index}.json`), JSON.stringify([python]))
      log(`[tooling:part] ${part.name}`)
      // Nested gate fixtures are diagnostic text, never release retry instructions.
      // Only structured reports below determine this runner's failed-file summary.
      if (result.output) log(result.output.trimEnd().replace(/GATE-FAILED-(TESTS|STAGE):/g, '[tooling fixture] FAILED-$1:'))
      log(`[tooling:timing] ${part.name}: ${seconds}s (exit ${exitCode})`)
      return { name: part.name, seconds, exitCode }
    }))
    const failedTests = collectTestReports(temporary, root)
    if (report) writeFileSync(report, JSON.stringify(failedTests))
    const failed = results.filter(row => row.exitCode !== 0)
    const seconds = Number(((performance.now() - started) / 1000).toFixed(2))
    log(`[gate:timing] tests/tooling: ${seconds}s (exit ${failed.length ? 1 : 0})`)
    if (failed.length) {
      log('Failed tooling parts: ' + failed.map(row => row.name).join(', '))
      if (!report) {
        log('GATE-FAILED-STAGE: tests/tooling')
        log('GATE-FAILED-TESTS: ' + JSON.stringify(failedTests))
      }
    }
    return { status: failed.length ? 1 : 0, failedTests, results, seconds }
  } finally {
    rmSync(temporary, { recursive: true, force: true })
    rmSync(homes, { recursive: true, force: true })
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [chain, marker, ...extra] = process.argv.slice(2)
  if (!chain || (marker && marker !== '--extra')) throw Error('Expected tooling chain followed by optional --extra <files>')
  process.exitCode = (await runTooling(chain, { extra })).status
}

