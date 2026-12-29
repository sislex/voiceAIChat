// Runs on the machine of a stand through `node -` (see standCheck.ts); plain Node without dependencies.
// Checks the types of the packages with changed files and runs the tests that import these files.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto')
const { spawn, spawnSync, execFileSync } = require('node:child_process')
const input = JSON.parse(process.env.VC_CHECK_INPUT || '{}')
const CODE = /\.[cm]?[jt]sx?$/, TYPES = /\.([cm]?tsx?|json)$/
const MAX_ERRORS = 25, MAX_FAILURES = 15, MAX_PACKAGES = 6
const LIMIT_MS = Number(input.limitMs) || 150000, started = Date.now()
const slash = value => value.split(path.sep).join('/')
const root = fs.realpathSync(process.cwd())
// A hook or a gate may have set Git variables; tests that use Git must not inherit them.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_|VC_)/.test(key)))
Object.assign(env, { CI: '1', NO_COLOR: '1', FORCE_COLOR: '0' })
const git = (cwd, ...args) => execFileSync('git', ['--no-optional-locks', '-c', 'core.quotepath=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'], env })
const json = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }

function finish(result) { process.stdout.write('\n==VC:check==\n' + Buffer.from(JSON.stringify(result)).toString('base64') + '\n==VC:done==\n') }

function repositories() {
  try { return [fs.realpathSync(git(root, 'rev-parse', '--show-toplevel').trim())] } catch { /* The stand folder holds several repositories. */ }
  const found = []
  const walk = (dir, depth) => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (item.name === '.git') found.push(dir)
      else if (item.isDirectory() && depth < 4 && item.name !== 'node_modules' && !item.name.startsWith('.')) walk(path.join(dir, item.name), depth + 1)
    }
  }
  walk(root, 1)
  // A stand of the whole product holds a dozen repositories: a limit of ten silently hid the last ones.
  return found.slice(0, 60)
}

function changedFiles(repo) {
  const rows = git(repo, 'status', '--porcelain=v1', '-z', '--untracked-files=all').split('\0'), out = []
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].length < 4) continue
    const status = rows[i].slice(0, 2)
    if (!status.includes('D')) out.push(path.join(repo, rows[i].slice(3)))
    if (/[RC]/.test(status)) i++
  }
  return out
}

function packageOf(file, repo) {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir
    if (dir === repo || dir === path.dirname(dir)) return null
  }
}
function moduleFile(dir, name) {
  for (let at = dir; ; at = path.dirname(at)) {
    const file = path.join(at, 'node_modules', name)
    if (fs.existsSync(file)) return file
    if (at === path.dirname(at)) return null
  }
}
/** Packages of the same repository that depend on `dir` directly. */
function dependents(repo, dir) {
  const name = json(path.join(dir, 'package.json'))?.name
  const patterns = json(path.join(repo, 'package.json'))?.workspaces
  if (!name || !Array.isArray(patterns)) return []
  const dirs = patterns.flatMap(pattern => {
    if (!pattern.endsWith('/*')) return [path.join(repo, pattern)]
    const base = path.join(repo, pattern.slice(0, -2))
    return fs.existsSync(base) ? fs.readdirSync(base).map(item => path.join(base, item)) : []
  })
  return dirs.filter(item => {
    const pkg = item !== dir && json(path.join(item, 'package.json'))
    return pkg && name in { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies }
  })
}

// A check has its own process group, so it outlives this program when the agent stops it or the machine sleeps:
// five forgotten test workers once took 22 GB. Every process of a check therefore watches its parent and leaves with it.
const GUARD = '--import=data:text/javascript,' + encodeURIComponent("const p=process.ppid;setInterval(()=>{if(process.ppid!==p)process.kill(process.pid,'SIGKILL')},1000).unref()").replaceAll("'", '%27')

function run(script, args, cwd, limitMs, more = {}) {
  return new Promise(resolve => {
    const at = Date.now(), win = process.platform === 'win32'
    const child = spawn(process.execPath, [script, ...args], { cwd, env: { ...env, ...more, NODE_OPTIONS: [env.NODE_OPTIONS, GUARD].filter(Boolean).join(' ') }, detached: !win, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    try { os.setPriority(child.pid, 10) } catch { /* The check then runs with the ordinary priority. */ }
    let output = '', timedOut = false
    const add = chunk => { if (output.length < 4e6) output += chunk }
    child.stdout.on('data', add); child.stderr.on('data', add)
    const timer = setTimeout(() => {
      timedOut = true
      if (win) spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']); else try { process.kill(-child.pid, 'SIGKILL') } catch { /* Already closed. */ }
    }, Math.max(1000, limitMs))
    child.on('error', error => { output += error.message })
    child.on('close', code => { clearTimeout(timer); resolve({ code, output, timedOut, seconds: Math.round((Date.now() - at) / 100) / 10 }) })
  })
}
const left = () => LIMIT_MS - (Date.now() - started)
const cache = path.join(os.tmpdir(), 'sislexa-stand-check')
const key = value => crypto.createHash('sha256').update(value).digest('hex').slice(0, 24)
const plain = text => text.replace(/\x1b\[[0-9;]*m/g, '')
const relative = file => slash(path.relative(root, file))

async function checkTypes(dir, changed) {
  const tsc = moduleFile(dir, 'typescript/lib/tsc.js')
  const script = json(path.join(dir, 'package.json'))?.scripts?.typecheck ?? ''
  const configs = [...script.matchAll(/(?:-p|--project)[ =]+([^\s&;]+)/g)].map(match => match[1])
  const files = (configs.length ? configs : ['tsconfig.json']).map(name => path.resolve(dir, name)).filter(file => fs.existsSync(file))
  if (!tsc || !files.length) return { status: 'none', errors: [] }
  let seconds = 0
  const errors = []
  for (const config of [...new Set(files)]) {
    const result = await run(tsc, ['--noEmit', '-p', config, '--incremental', '--tsBuildInfoFile', path.join(cache, key(config) + '.tsbuildinfo'), '--pretty', 'false'], dir, left())
    seconds += result.seconds
    if (result.timedOut) return { status: 'timeout', seconds, errors }
    let own = 0
    for (const line of result.output.split(/\r?\n/)) {
      const match = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(line)
      if (match) {
        const file = path.resolve(dir, match[1]); own++
        errors.push({ path: relative(file), line: Number(match[2]), column: Number(match[3]), code: match[4], message: match[5].slice(0, 400), changed: changed.has(file) })
      } else if (own && /^\s+\S/.test(line) && errors.at(-1).message.length < 400) errors.at(-1).message = (errors.at(-1).message + ' ' + line.trim()).slice(0, 400)
    }
    // A configuration error has no position.
    if (result.code && !own) errors.push({ path: relative(config), line: 1, column: 1, code: 'TSC', message: result.output.trim().slice(0, 400) || 'tsc failed', changed: false })
  }
  return { status: errors.length ? 'failed' : 'ok', seconds, errors }
}

async function checkTests(dir, files) {
  const vitest = moduleFile(dir, 'vitest/vitest.mjs')
  if (!vitest) return { status: 'none', failures: [] }
  const report = path.join(cache, key(dir + process.pid) + '.json')
  // Half of the processors: the stand itself keeps working on this machine. Variables, not `--maxWorkers`:
  // Vitest 2 refuses to start when it is below the default minimum, and older versions ignore the variables.
  const workers = String(Math.max(1, Math.floor(os.cpus().length / 2)))
  const result = await run(vitest, ['related', '--run', ...files, '--passWithNoTests', '--reporter=default', '--reporter=json', '--outputFile.json=' + report], dir, left(), { VITEST_MAX_WORKERS: workers, VITEST_MIN_WORKERS: '1' })
  const data = json(report)
  fs.rmSync(report, { force: true })
  if (result.timedOut) return { status: 'timeout', seconds: result.seconds, failures: [] }
  if (!data) return result.code ? { status: 'failed', seconds: result.seconds, total: 0, failed: 0, failures: [{ path: relative(dir), test: 'vitest', message: result.output.trim().slice(-600) }] }
    : { status: 'no_tests', seconds: result.seconds, total: 0, failed: 0, failures: [] }
  const failures = data.testResults.flatMap(suite => {
    const file = path.resolve(suite.name)
    const at = text => {
      const base = path.basename(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const found = new RegExp(base + ':(\\d+):\\d+').exec(text)
      return found ? { line: Number(found[1]) } : {}
    }
    const failed = suite.assertionResults.filter(item => item.status === 'failed')
    if (!failed.length && suite.status === 'failed') return [{ path: relative(file), test: 'the file does not load', message: plain(String(suite.message)).slice(0, 600) }]
    return failed.map(item => {
      const text = plain((item.failureMessages ?? []).join('\n'))
      return { path: relative(file), ...at(text), test: item.fullName.slice(0, 200), message: text.replace(/\n\s+at [\s\S]*$/, '').slice(0, 600) }
    })
  })
  // An error outside the tests (a crash, an unhandled rejection) is only in the text output.
  if (result.code && !failures.length) {
    const text = plain(result.output)
    failures.push({ path: relative(dir), test: 'vitest', message: text.slice(Math.max(0, text.search(/Error: /))).trim().slice(0, 600) })
  }
  return { status: failures.length || result.code ? 'failed' : data.numTotalTests ? 'ok' : 'no_tests', seconds: result.seconds, total: data.numTotalTests, failed: data.numFailedTests, failures }
}

async function main() {
  fs.mkdirSync(cache, { recursive: true, mode: 0o700 })
  const lock = path.join(cache, key(root) + '.lock')
  try {
    const pid = Number(fs.readFileSync(lock, 'utf8'))
    process.kill(pid, 0)
    return finish({ ok: false, error: 'check_running' })
  } catch { /* No lock or its owner is gone. */ }
  fs.writeFileSync(lock, String(process.pid))
  try {
    const repos = repositories()
    if (!repos.length) return finish({ ok: false, error: 'not_a_repository' })
    const wanted = (input.files ?? []).map(file => path.join(root, file))
    const groups = new Map(), changed = new Set(), skipped = []
    for (const repo of repos) {
      const files = wanted.length ? wanted.filter(file => file.startsWith(repo + path.sep) && fs.existsSync(file)) : changedFiles(repo)
      for (const file of files) {
        if (!CODE.test(file) && !TYPES.test(file)) { skipped.push(relative(file)); continue }
        changed.add(file)
        const dir = packageOf(file, repo)
        if (!dir) { skipped.push(relative(file)); continue }
        if (!groups.has(dir)) groups.set(dir, { repo, files: [] })
        groups.get(dir).files.push(file)
      }
    }
    const want = input.checks ?? ['types', 'tests'], own = [...groups.keys()].slice(0, MAX_PACKAGES)
    const near = want.includes('types') ? [...new Set(own.flatMap(dir => dependents(groups.get(dir).repo, dir)))].filter(dir => !groups.has(dir)) : []
    const dirs = [...own, ...near].slice(0, MAX_PACKAGES)
    const types = [], tests = []
    const lane = async (list, job) => { for (const dir of list) await job(dir) }
    await Promise.all([
      want.includes('types') ? lane(dirs, async dir => types.push({ dir: relative(dir) || '.', ...await checkTypes(dir, changed) })) : null,
      want.includes('tests') ? lane(own, async dir => {
        const code = groups.get(dir).files.filter(file => CODE.test(file) && !/\.d\.ts$/.test(file))
        if (code.length) tests.push({ dir: relative(dir) || '.', ...await checkTests(dir, code) })
      }) : null
    ])
    const errors = types.flatMap(item => item.errors).sort((a, b) => Number(b.changed) - Number(a.changed)), failures = tests.flatMap(item => item.failures)
    const lines = [...types.map(({ errors: list, ...item }) => ({ check: 'types', ...item, failed: list.length })), ...tests.map(({ failures: _list, ...item }) => ({ check: 'tests', ...item }))]
    finish({
      ok: lines.length > 0 && lines.every(item => !['failed', 'timeout'].includes(item.status)) && lines.some(item => item.status === 'ok'),
      files: [...changed].map(relative).slice(0, 60), skipped: skipped.slice(0, 20), runs: lines,
      errors: errors.slice(0, MAX_ERRORS), failures: failures.slice(0, MAX_FAILURES),
      more: Math.max(0, errors.length - MAX_ERRORS) + Math.max(0, failures.length - MAX_FAILURES) + Math.max(0, groups.size - own.length)
    })
  } finally { fs.rmSync(lock, { force: true }) }
}
main().catch(error => finish({ ok: false, error: String(error && error.message || error).slice(0, 400) }))
