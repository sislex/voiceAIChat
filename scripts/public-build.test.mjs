import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { applyModelApi, dailyLimitPolicyScript, DEFAULT_MODEL_API_URL, testUsersScript } from './public-build.mjs'

test('the daily limit script writes and then replaces Billing\'s saved policy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'public-limit-'))
  try {
    const file = join(dir, 'billing.sqlite')
    execFileSync(process.execPath, ['-e', dailyLimitPolicyScript(100000, 'Europe/Minsk'), file], { stdio: 'ignore' })
    execFileSync(process.execPath, ['-e', dailyLimitPolicyScript(250000, 'UTC'), file], { stdio: 'ignore' })
    const db = new DatabaseSync(file)
    assert.deepEqual(JSON.parse(String(db.prepare('SELECT value FROM daily_admission_policy WHERE id = 1').get().value)), { limitMicroUsd: 250000, timeZone: 'UTC' })
    db.close()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a --from-dev build bundles the dev Identity UI package and restores the pinned copy', async () => {
  const { withDevIdentityPackage } = await import('./public-build.mjs')
  const { mkdirSync, writeFileSync, readFileSync, existsSync } = await import('node:fs')
  const root = mkdtempSync(join(tmpdir(), 'public-identity-test-'))
  try {
    const ui = join(root, 'ui'), identity = join(root, 'identity')
    for (const dir of [join(ui, 'node_modules', '@sislexa', 'identity'), join(ui, 'packages', 'app', 'node_modules', '@sislexa', 'identity'), identity]) mkdirSync(dir, { recursive: true })
    for (const dir of [join(ui, 'node_modules', '@sislexa', 'identity'), join(ui, 'packages', 'app', 'node_modules', '@sislexa', 'identity')]) {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@sislexa/identity', version: '1.0.0' }))
      writeFileSync(join(dir, 'marker.txt'), 'pinned')
    }
    writeFileSync(join(identity, 'package.json'), JSON.stringify({ name: '@sislexa/identity', version: '9.9.9', files: ['marker.txt'] }))
    writeFileSync(join(identity, 'marker.txt'), 'dev')
    const seen = []
    withDevIdentityPackage(ui, identity, () => {
      seen.push(readFileSync(join(ui, 'node_modules', '@sislexa', 'identity', 'marker.txt'), 'utf8'))
      seen.push(readFileSync(join(ui, 'packages', 'app', 'node_modules', '@sislexa', 'identity', 'marker.txt'), 'utf8'))
    })
    assert.deepEqual(seen, ['dev', 'dev'])
    assert.equal(readFileSync(join(ui, 'node_modules', '@sislexa', 'identity', 'marker.txt'), 'utf8'), 'pinned')
    assert.throws(() => withDevIdentityPackage(ui, identity, () => { throw Error('build failed') }), /build failed/)
    assert.equal(readFileSync(join(ui, 'packages', 'app', 'node_modules', '@sislexa', 'identity', 'marker.txt'), 'utf8'), 'pinned')
    assert.equal(existsSync(join(ui, 'node_modules', '@sislexa', 'identity', 'package.json')), true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the live overlay mounts only existing source directories and runs every service under the restart supervisor', async () => {
  const { liveOverlay } = await import('./public-build.mjs')
  const { mkdirSync } = await import('node:fs')
  const root = mkdtempSync(join(tmpdir(), 'public-live-'))
  try {
    const dirs = { core: join(root, 'core'), identity: join(root, 'identity'), billing: join(root, 'billing'), storage: join(root, 'storage'), script: join(root, 'live-run.sh') }
    for (const dir of [join(dirs.core, 'apps/server/src'), join(dirs.core, 'packages/shared/src'), join(dirs.core, 'packages/kb-tools'), join(dirs.identity, 'apps/server/src'), join(dirs.billing, 'src'), join(dirs.storage, 'apps/service/src')]) mkdirSync(dir, { recursive: true })
    const text = liveOverlay(dirs)
    assert.equal((text.match(/usr\/local\/bin\/live-run\",\"/g) ?? []).length, 5)
    assert.match(text, new RegExp(`${join(dirs.core, 'packages/shared/src')}:/app/packages/shared/src:ro`))
    assert.doesNotMatch(text, /kb-tools/)
    assert.match(text, new RegExp(`${join(dirs.billing, 'src')}:/app/src:ro`))
    assert.match(text, /storage-node:\n {4}command: .*packages\/file-storage\/src\/node\/main\.ts/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the live supervisor script is valid shell and restarts only after the old process exited', async () => {
  const { LIVE_RUN_SCRIPT } = await import('./public-build.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'public-live-run-'))
  try {
    const file = join(dir, 'live-run.sh')
    const { writeFileSync } = await import('node:fs')
    writeFileSync(file, LIVE_RUN_SCRIPT)
    execFileSync('sh', ['-n', file])
    assert.match(LIVE_RUN_SCRIPT, /kill "\$pid"; break[\s\S]*wait "\$pid"/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the model API takes the token and Core URL from a thin client .env instead of a runner', () => {
  const state = mkdtempSync(join(tmpdir(), 'public-model-api-'))
  try {
    writeFileSync(join(state, '.env'), 'PUBLIC_RUNNER_URL=http://runner:9000\nPUBLIC_RUNNER_TOKEN=old\nPUBLIC_KEEP=1\n')
    const thin = join(state, 'thin.env')
    writeFileSync(thin, '# thin client\nSISLEXA_CORE_URL=https://core.example/\nSISLEXA_TOKEN="full-token"\n')
    assert.equal(applyModelApi(state, { 'model-api-token-file': thin }, {}), true)
    const env = readFileSync(join(state, '.env'), 'utf8')
    assert.match(env, /PUBLIC_RUNNER_URL=https:\/\/core\.example\/api\/model-runner/)
    assert.match(env, /PUBLIC_RUNNER_TOKEN=full-token/)
    assert.match(env, /PUBLIC_CHAT_MODEL_API=true/)
    assert.match(env, /PUBLIC_KEEP=1/)
    assert.equal(readFileSync(join(state, 'model-api-ca.crt'), 'utf8'), '')

    const bare = join(state, 'token')
    writeFileSync(bare, 'bare-token\n')
    applyModelApi(state, { 'model-api-token-file': bare }, {})
    assert.match(readFileSync(join(state, '.env'), 'utf8'), new RegExp(`PUBLIC_RUNNER_URL=${DEFAULT_MODEL_API_URL.replace(/[.]/g, '\\.')}`))
    assert.equal(applyModelApi(mkdtempSync(join(state, 'none-')), {}, {}), false)
  } finally { rmSync(state, { recursive: true, force: true }) }
})

test('the test users script ensures admin and user through the Identity store and resets their access', () => {
  const script = testUsersScript('file:///identity/apps/server/src/store/open.ts')
  assert.match(script, /import\("file:\/\/\/identity\/apps\/server\/src\/store\/open\.ts"\)/)
  assert.match(script, /ensureAdmin\(password\)/)
  assert.match(script, /createUser\('user', password, 'developer'\)/)
  for (const call of ['setUserPassword', 'setUserBlocked', 'resetLoginFailures']) assert.match(script, new RegExp(call))
  assert.doesNotThrow(() => new Function(`return async () => {${script.replace(/await import\([^)]*\)/, '({})')}}`))
})
