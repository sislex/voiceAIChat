import { spawnSync } from 'node:child_process'
import { availableParallelism, tmpdir } from 'node:os'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { prepareKanbanStand } from './kanban-stand-prepare.mjs'

/** Suites that need the Core + Kanban stand (e2e/kanbanStand.ts). */
export const KANBAN_STAND_FILES = Object.freeze(['e2e/projects.e2e.test.ts', 'e2e/gitPane.e2e.test.ts'])
// Kanban-owned pages need Postgres-in-Docker + Core + Kanban + Chromium. They run in the release
// regression (`gate:release`, `gate:all -- --release`); development gates run them only when the
// suite file itself changed.
export const RELEASE_ONLY_BROWSER_FILES = KANBAN_STAND_FILES

/** Development selection: release-only suites stay only when the diff edits them. */
export function developmentBrowserFiles(files, changed = []) {
  return [...new Set(files)].filter(file => !RELEASE_ONLY_BROWSER_FILES.includes(file) || changed.includes(file))
}
// These suites use separate ephemeral ports, databases and browser contexts.
// New suites stay serial until their isolation has been reviewed.
const parallelFiles = new Set([
  'sessions', 'projects', 'gitPane', 'universalSearch',
  'webReaderOwnProject', 'webReaderProject', 'toolIntegration'
].map(name => `e2e/${name}.e2e.test.ts`))

export function integrationBrowserFiles(root = resolve(import.meta.dirname, '..'), { release = false } = {}) {
  return readdirSync(resolve(root, 'e2e')).filter(file => file.endsWith('.e2e.test.ts') && file !== 'routeBudgets.e2e.test.ts').sort().map(file => 'e2e/' + file)
    .filter(file => release || !RELEASE_ONLY_BROWSER_FILES.includes(file))
}

export function browserWorkers(value, cpus = availableParallelism()) {
  if (value !== undefined && !['1', '2'].includes(String(value))) throw Error('VC_E2E_WORKERS must be 1 or 2')
  return value === undefined ? (cpus >= 4 ? 2 : 1) : Number(value)
}

export function browserBatches(files, workers = browserWorkers(process.env.VC_E2E_WORKERS)) {
  const unique = [...new Set(files)]
  if (!unique.length || unique.some(file => !/^e2e\/[\w.-]+\.e2e\.test\.ts$/.test(file))) throw Error('Expected explicit browser suite paths')
  if (![1, 2].includes(workers)) throw Error('Invalid browser worker count')
  // Timing measurements and native Electron input never overlap another suite.
  const serial = unique.filter(file => !parallelFiles.has(file))
  const parallel = unique.filter(file => parallelFiles.has(file))
  return [
    ...serial.map(file => ({ files: [file], workers: 1 })),
    ...(parallel.length ? [{ files: parallel, workers: Math.min(workers, parallel.length) }] : [])
  ]
}

export function browserArgs(batch) {
  return ['exec', '--', 'vitest', 'run', '--config', 'e2e/vitest.config.ts',
    batch.workers === 1 ? '--no-file-parallelism' : '--fileParallelism',
    `--minWorkers=${batch.workers}`, `--maxWorkers=${batch.workers}`, ...batch.files,
    ...(process.env.GATE_TEST_REPORT ? ['--reporter=default', '--reporter=json', `--outputFile.json=${process.env.GATE_TEST_REPORT}`] : [])]
}

export function runBrowserBatches(batches, execute, record = (_results) => {}) {
  const results = []
  for (const batch of batches) {
    const started = performance.now()
    const result = execute('npm', browserArgs(batch))
    const row = { ...batch, seconds: Number(((performance.now() - started) / 1000).toFixed(2)), exitCode: result.status ?? 1 }
    results.push(row); record(results)
    console.log(`[gate:browser] ${batch.files.join(', ')}: ${row.seconds}s, ${batch.workers} worker(s), exit ${row.exitCode}`)
    if (result.error || row.exitCode) throw Object.assign(result.error ?? Error('Browser gate failed'), { exitCode: row.exitCode || 1 })
  }
  return results
}

// tsx children open an IPC socket at $TMPDIR/tsx-<uid>/<pid>.pipe. macOS limits socket paths to
// 104 bytes, and merge runs set TMPDIR deep inside the merge clone: truncated paths collide and the
// second Core/Kanban stand process dies with EADDRINUSE. Long temp roots are swapped for /tmp.
export const MAX_TMPDIR_LENGTH = 40
export function shortTmpdir(current = process.env.TMPDIR || tmpdir(), make = () => mkdtempSync('/tmp/vc-e2e-')) {
  return current.replace(/\/+$/, '').length > MAX_TMPDIR_LENGTH ? make() : null
}

/** Browser suites are switched off for now (see e2e/vitest.config.ts); VC_BROWSER_TESTS=1 runs them. */
export const browserTestsEnabled = (env = process.env) => env.VC_BROWSER_TESTS === '1'

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href && !browserTestsEnabled()) {
  // Nothing is prepared either: no Kanban stand checkout, no Chromium download.
  console.log('[browser-gate] browser suites are switched off; VC_BROWSER_TESTS=1 runs them')
} else if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const root = resolve(import.meta.dirname, '..')
    const args = process.argv.slice(2)
    const integration = args[0] === '--integration' && (args.length === 1 || (args.length === 2 && args[1] === '--release'))
    const files = integration ? integrationBrowserFiles(root, { release: args[1] === '--release' }) : args
    const batches = browserBatches(files)
    for (const file of files) if (!existsSync(resolve(root, file))) throw Error(`Missing browser suite: ${file}`)
    // Сьюты страниц проекта идут на стенде «ядро + канбан»: чекаут закреплённого канбана готовится
    // заранее. Отказ не валит гейт — сьюты пропускаются и называют причину.
    if (files.some((file) => KANBAN_STAND_FILES.includes(file)) && !process.env.SISLEXA_KANBAN_SOURCE) {
      try { console.log(`[browser-gate] kanban stand: ${prepareKanbanStand()}`) } catch (error) { console.warn(`[browser-gate] kanban stand not prepared: ${error.message}`) }
    }
    const directory = resolve(root, 'artifacts/gate-timings'); mkdirSync(directory, { recursive: true })
    const startedAt = new Date().toISOString()
    const shortTemp = shortTmpdir()
    const env = shortTemp ? { ...process.env, TMPDIR: shortTemp } : process.env
    try {
      runBrowserBatches(batches, (command, args) => spawnSync(command, args, { cwd: root, stdio: 'inherit', env }), results => {
        writeFileSync(resolve(directory, 'browser.json'), JSON.stringify({ startedAt, results }, null, 2))
      })
    } finally { if (shortTemp) rmSync(shortTemp, { recursive: true, force: true }) }
  } catch (error) { console.error(error.message); process.exitCode = error.exitCode || 1 }
}
