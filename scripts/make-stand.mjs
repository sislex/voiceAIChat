// Make on Windows can put the agent's private Node ahead of the system runtime.
import { existsSync, readdirSync } from 'node:fs'
import { delimiter, join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const root = fileURLToPath(new URL('../', import.meta.url))
const env = process.env
const candidates = [
  env.NODE22_HOME,
  env.ProgramFiles && join(env.ProgramFiles, 'nodejs'),
  env.NVM_SYMLINK,
  ...env.PATH.split(delimiter),
  dirname(process.execPath)
]
if (env.NVM_HOME && existsSync(env.NVM_HOME)) {
  for (const version of readdirSync(env.NVM_HOME).filter(v => /^v22\./.test(v))) {
    candidates.push(join(env.NVM_HOME, version))
  }
}
const bin = [...new Set(candidates)].find(dir => {
  if (!dir || !existsSync(join(dir, 'node_modules/npm/bin/npm-cli.js'))) return false
  const result = spawnSync(join(dir, 'node.exe'), ['--version'], { encoding: 'utf8' })
  return result.status === 0 && /^v22\./.test(result.stdout)
})
if (!bin) throw Error('Node.js 22 with npm is required. Set NODE22_HOME to its installation directory.')
env.PATH = bin + delimiter + env.PATH
const node = join(bin, 'node.exe')
const npm = join(bin, 'node_modules/npm/bin/npm-cli.js')
function run(args) {
  const result = spawnSync(node, args, { cwd: root, stdio: 'inherit', env, windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
run(['--version'])
if (!existsSync(join(root, 'node_modules/tsx/package.json')) ||
    !existsSync(join(root, 'node_modules/better-sqlite3/package.json'))) {
  run([npm, 'install', '--no-audit', '--no-fund', '--no-save'])
}
const probe = "const db = new (require('better-sqlite3'))(':memory:'); db.prepare('SELECT 1').get(); db.close()"
if (spawnSync(node, ['-e', probe], { cwd: root, env }).status !== 0) {
  run([npm, 'rebuild', 'better-sqlite3'])
}
run(['-e', probe])
console.log('[make-stand] SQLite OK')
const args = process.argv.slice(2)
if (args[0] === '--check-storage') {
  run([npm, 'test', '--workspace', 'apps/server', '--', 'src/fileStorage/remote.test.ts'])
} else {
  const workspace = args.indexOf('--workspace')
  if (process.platform === 'win32' && workspace >= 0 && args[workspace + 1] && !args.includes('--state')) {
    const { checkMakePorts } = await import('./make-ports.mjs')
    await checkMakePorts(root, args[workspace + 1])
  }
  env.SISLEXA_TEST_TARIFFS = '1'
  env.SISLEXA_MAKE_WATCH_CORE = '1'
  run([npm, 'run', 'public:dev', '--', ...args])
}
