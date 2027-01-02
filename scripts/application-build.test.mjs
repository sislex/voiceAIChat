import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  applicationBuildPaths,
  copyDependencyArchives,
  createApplicationBuildContext
} from './application-build.mjs'


test('Docker npm ci retries a reset vendor archive connection', async () => {
  const { createServer } = await import('node:http')
  const { execFile, spawnSync } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const root = mkdtempSync(join(tmpdir(), 'npm-retry-'))
  let requests = 0
  const server = createServer((req, res) => {
    requests++
    if (requests === 1) { req.socket.destroy(); return }
    res.end(readFileSync(join(root, 'vendor.tgz')))
  })
  try {
    mkdirSync(join(root, 'package'))
    writeFileSync(join(root, 'package/package.json'), JSON.stringify({ name: 'retry-fixture', version: '1.0.0' }))
    const packed = spawnSync('tar', ['-czf', join(root, 'vendor.tgz'), '-C', root, 'package'])
    assert.equal(packed.status, 0)
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${server.address().port}/vendor.tgz`
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'consumer', version: '1.0.0', dependencies: { 'retry-fixture': url } }))
    writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ name: 'consumer', version: '1.0.0', lockfileVersion: 3,
      packages: { '': { name: 'consumer', version: '1.0.0', dependencies: { 'retry-fixture': url } },
        'node_modules/retry-fixture': { version: '1.0.0', resolved: url } } }))
    const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8')
    const flags = dockerfile.match(/^RUN ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci (.+)$/m)[1].split(' ')
    await promisify(execFile)('npm', ['ci', ...flags, '--cache', join(root, 'cache'), '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: root, timeout: 90000 })
    assert.ok(requests >= 2)
    assert.equal(JSON.parse(readFileSync(join(root, 'node_modules/retry-fixture/package.json'))).version, '1.0.0')
  } finally {
    await new Promise(resolve => server.close(resolve))
    rmSync(root, { recursive: true, force: true })
  }
})

test('неизвестное приложение и небезопасная версия отклоняются до сборки', () => {
  assert.throws(() => applicationBuildPaths('unknown'))
  assert.throws(() =>
    createApplicationBuildContext('make', '/unused', {
      version: '1.0.0\nRUN bad',
      commit: 'a'.repeat(40)
    })
  )
})
test('baseline ядра имеет собственный полный SHA и не подменяет готовность отдельного deploy', async () => {
  const { coreBaselineBuildArgs } = await import('./application-build.mjs')
  const metadata = {
    applicationId: 'core',
    version: '1.4.0',
    apiVersion: '1.0.0',
    dataVersion: '1.0.0',
    commit: 'b'.repeat(40)
  }
  const args = coreBaselineBuildArgs(metadata)
  assert.ok(args.includes('VC_APPLICATION_COMMIT=' + metadata.commit))
  assert.ok(
    args.includes('VC_APPLICATION_METADATA=' + JSON.stringify(metadata))
  )
  assert.throws(() =>
    coreBaselineBuildArgs({ ...metadata, applicationId: 'make' })
  )
  const { APPLICATION_CATALOG } = await import(
    '../packages/shared/src/applicationCatalog.ts'
  )
  assert.equal(
    APPLICATION_CATALOG.find((app) => app.id === 'core').isolation.deploy,
    false
  )
})



test('archive closure copies only pinned regular vendor archives', () => {
  const repo = mkdtempSync(join(tmpdir(), 'vc-archive-test-'))
  const output = mkdtempSync(join(tmpdir(), 'vc-archive-output-'))
  try {
    mkdirSync(join(repo, 'vendor'))
    writeFileSync(join(repo, 'vendor/tool-1.0.0.tgz'), 'archive')
    const lock = path => ({ packages: { 'node_modules/tool': { resolved: 'file:' + path } } })
    copyDependencyArchives(lock('vendor/tool-1.0.0.tgz'), repo, output)
    assert.equal(readFileSync(join(output, 'vendor/tool-1.0.0.tgz'), 'utf8'), 'archive')
    assert.throws(() => copyDependencyArchives(lock('../secret.tgz'), repo, output))
    symlinkSync(join(repo, 'vendor/tool-1.0.0.tgz'), join(repo, 'vendor/link.tgz'))
    assert.throws(() => copyDependencyArchives(lock('vendor/link.tgz'), repo, output))
  } finally {
    rmSync(repo, { recursive: true, force: true })
    rmSync(output, { recursive: true, force: true })
  }
})







// Billing can be distributed without copying Identity's implementation or the UI.


test('external library build requests identify the independent owner', () => {
  for (const id of ['platform-sdk', 'ui-kit', 'ui-foundation']) {
    assert.throws(() => applicationBuildPaths(id), /is owned by https:\/\/github.com\/sislex\//)
  }
})

test('Kanban Compose service consumes an owner image instead of building Core source', () => {
  const compose = readFileSync(new URL('../docker-compose.yml', import.meta.url), 'utf8')
  const kanban = compose.match(/^  kanban:\n([\s\S]*?)(?=^  [a-z][a-z0-9-]*:\n|(?![\s\S]))/m)?.[1]
  assert.ok(kanban)
  assert.match(kanban, /^    image: \$\{SISLEXA_KANBAN_IMAGE:-ghcr\.io\/sislex\/sislexa-kanban:[a-f0-9]{40}\}$/m)
  assert.doesNotMatch(kanban, /^    build:/m)
  assert.match(kanban, /^      DELIVERY_CONTROL_ASSISTANT_TOKEN_FILE: \$\{DELIVERY_CONTROL_ASSISTANT_TOKEN_FILE:-\/run\/kanban-secrets\/delivery-control-assistant\.token\}$/m)
  assert.match(kanban, /^      - \$\{VC_KANBAN_SECRETS_DIR:-\/etc\/voicechat\/kanban\}:\/run\/kanban-secrets:ro$/m)
  const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8')
  assert.doesNotMatch(dockerfile, /\bAS kanban-runtime\b/)
})


test('Core packages ffmpeg, its runtime check and both launcher sources', () => {
  const output = mkdtempSync(join(tmpdir(), 'core-launcher-'))
  try {
    createApplicationBuildContext('core', output, { commit: 'a'.repeat(40) })
    const dockerfile = readFileSync(join(output, 'Dockerfile'), 'utf8')
    assert.match(dockerfile, /apt-get install -y --no-install-recommends .*ffmpeg && rm -rf \/var\/lib\/apt\/lists\/\*/)
    assert.match(dockerfile, /RUN sh apps\/server\/check-ffmpeg\.sh/)
    assert.ok(existsSync(join(output, 'apps/server/check-ffmpeg.sh')))
    for (const name of ['release-train-launcher.sh', 'sync-release-launcher.py']) {
      const path = join('scripts/operator', name)
      assert.deepEqual(readFileSync(join(output, path)), readFileSync(new URL('../' + path, import.meta.url)))
    }
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
})

test('Core build closure contains no extracted application workspace', () => {
  const paths = applicationBuildPaths('core')
  assert.ok(paths.includes('apps/server'))
  for (const path of ['apps/llm-runner','apps/make','apps/identity','apps/image-studio','apps/web-reader','apps/web-recorder','apps/playwright-reader','apps/stt-runner','apps/tts-runner','apps/billing','packages/make-contracts','packages/browser-contracts','packages/ui-kit','packages/ui-foundation','packages/platform-sdk']) {
    assert.equal(paths.includes(path), false, path)
    assert.equal(existsSync(path), false, path)
  }
})
test('external applications cannot be rebuilt from a Core checkout', () => {
  for (const id of ['llm-runner','make','image-studio','web-reader','playwright-reader','identity','billing','analytics','stt-runner','tts-runner','make-ui','image-studio-ui','web-reader-ui','playwright-reader-ui']) {
    assert.throws(() => applicationBuildPaths(id), /is owned by https:\/\/github.com\/sislex\//)
  }
})
