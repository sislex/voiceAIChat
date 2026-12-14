import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const root = resolve(import.meta.dirname, '..')

test('unreviewed Identity baseline is rejected even within the compatible range', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'shared-peer-baseline-'))
  const git = (...args) => execFileSync('git', args, { cwd: fixture, stdio: 'pipe' })
  try {
    mkdirSync(join(fixture, 'scripts'))
    mkdirSync(join(fixture, 'packages/shared/src'), { recursive: true })
    copyFileSync(join(root, 'scripts/core-contracts-release.mjs'), join(fixture, 'scripts/core-contracts-release.mjs'))
    writeFileSync(join(fixture, 'packages/shared/package.json'), JSON.stringify({ dependencies: { '@sislexa/identity': '*' } }))
    writeFileSync(join(fixture, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/@sislexa/identity': { version: '1.6.99' } } }))
    writeFileSync(join(fixture, 'packages/shared/src/index.ts'), 'export {}\n')
    git('init')
    git('add', '.')
    git('-c', 'user.name=Release Test', '-c', 'user.email=release-test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture')
    assert.throws(() => execFileSync(process.execPath, ['scripts/core-contracts-release.mjs', '--version', '0.1.11'], { cwd: fixture, stdio: 'pipe' }), error => {
      assert.match(error.stderr.toString(), /Review changed peer baseline: @sislexa\/identity/)
      return true
    })
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})

test('Core workspace resolves the published Shared subpaths used by embedded Identity', async () => {
  for (const path of ['types', 'projectTypes', 'admin', 'llmAccess', 'rateLimit', 'protocol']) {
    const plain = await import('@voicechat/shared/' + path)
    const extension = await import('@voicechat/shared/' + path + '.js')
    assert.equal(plain, extension)
  }
})

test('published Shared contracts resolve the S4 Identity and SDK releases', () => {
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  execFileSync('node', ['scripts/core-contracts-release.mjs', '--version', '0.1.11', '--commit', commit], { cwd: root, stdio: 'pipe' })
  const archive = join(root, 'artifacts/core-contracts/0.1.11/voicechat-shared-0.1.11.tgz')
  const manifest = JSON.parse(execFileSync('tar', ['-xOzf', archive, 'package/package.json'], { encoding: 'utf8' }))
  const source = JSON.parse(execFileSync('tar', ['-xOzf', archive, 'package/release-source.json'], { encoding: 'utf8' }))
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))

  assert.equal(manifest.name, '@voicechat/shared')
  assert.equal(manifest.version, '0.1.11')
  assert.equal(source.commit, commit)
  // Published peers are optional and non-binding; the exact Core versions are kept in provenance.
  for (const range of Object.values(manifest.peerDependencies)) assert.equal(range, '*')
  assert.equal(source.corePeers['@sislexa/identity'], '>=1.4.2 <1.7.0')
  assert.equal(source.corePeers['@sislexa/sdk'], '>=1.2.0 <1.4.0')
  assert.equal(source.corePeers['@sislexa/voice'], lock.packages['node_modules/@sislexa/voice'].version)
  assert.deepEqual(Object.keys(manifest.peerDependenciesMeta).sort(), Object.keys(manifest.peerDependencies).sort())
  for (const meta of Object.values(manifest.peerDependenciesMeta)) assert.deepEqual(meta, { optional: true })
})
