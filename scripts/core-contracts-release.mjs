// Publish committed Core contracts without UI source or owner-internal tests.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { resolve, join, dirname } from 'node:path'
const root = resolve(import.meta.dirname, '..')
const value = flag => process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : undefined
const version = value('--version')
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw Error('Expected --version x.y.z')
const ref = value('--commit') ?? 'HEAD'
if (ref !== 'HEAD' && !/^[a-f0-9]{40}$/.test(ref)) throw Error('Expected a full commit SHA')
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
const commit = git('rev-parse', ref).trim()
const source = JSON.parse(git('show', `${commit}:packages/shared/package.json`))
const lock = JSON.parse(git('show', `${commit}:package-lock.json`))
const output = join(root, 'artifacts/core-contracts', version)
rmSync(output, { recursive: true, force: true }); mkdirSync(output, { recursive: true })
for (const path of git('ls-tree', '-r', '--name-only', commit, 'packages/shared/src').trim().split('\n')) {
  if (/\.(test|stories)\./.test(path) || !path.endsWith('.ts')) continue
  const target = join(output, path.replace('packages/shared/', ''))
  mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, git('show', `${commit}:${path}`))
}
const peerDependencies = {}
// S4 adds compatible Identity and SDK APIs without changing the Shared contract.
// Keep the accepted baseline in the lock and bound the newer consumer versions.
const compatiblePeers = {
  // 1.6.1 reviewed 2026-11-18: Shared imports from Identity are unchanged since the 0.1.49 archive.
  // 1.6.2 reviewed 2026-11-24: a login-redirect patch; Shared imports from Identity are unchanged.
  // 1.6.3 reviewed 2026-12-08: accountAccess contracts are present; Core Shared aligns with published 0.1.45.
  // 1.6.4 retains both accountAccess types used by Shared and the Shared 0.1.45 minimum.
  '@sislexa/identity': { locked: ['1.5.1', '1.5.2', '1.6.1', '1.6.2', '1.6.3', '1.6.4'], range: '>=1.4.2 <1.7.0' },
  '@sislexa/sdk': { locked: ['1.2.0'], range: '>=1.2.0 <1.4.0' }
}
for (const name of Object.keys(source.dependencies)) {
  const version = lock.packages['node_modules/' + name]?.version
  if (!version) throw Error('Missing immutable peer version: ' + name)
  const compatible = compatiblePeers[name]
  if (compatible && !compatible.locked.includes(version)) throw Error('Review changed peer baseline: ' + name)
  peerDependencies[name] = compatible?.range ?? version
}
// Core-side peers are only needed by the subpaths that re-export them. Services consume Shared
// without these private packages, or own other versions of the same contracts, so the published
// peers are optional and non-binding ("*"); npm must never fetch them. The exact Core versions stay
// in release-source.json for traceability.
const corePeers = { ...peerDependencies }
for (const name of Object.keys(peerDependencies)) peerDependencies[name] = '*'
const peerDependenciesMeta = Object.fromEntries(Object.keys(peerDependencies).map(name => [name, { optional: true }]))
writeFileSync(join(output, 'package.json'), JSON.stringify({
  name: '@voicechat/shared', version, type: 'module', main: './src/index.ts', types: './src/index.ts',
  exports: { '.': './src/index.ts', './*.js': './src/*.ts', './*': './src/*.ts', './release-source.json': './release-source.json' },
  files: ['src', 'release-source.json'], peerDependencies, peerDependenciesMeta
}, null, 2) + '\n')
writeFileSync(join(output, 'release-source.json'), JSON.stringify({ repository: 'https://github.com/sislex/voiceAIChat', commit, version, corePeers }, null, 2) + '\n')
execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', output], { cwd: output, stdio: 'inherit' })
