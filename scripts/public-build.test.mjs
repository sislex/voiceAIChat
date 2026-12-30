import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { devConfig, devServices, install, options, recordDevStand, syncDevPorts, studioDevEnvironment, applySpeechApi, parseEnv, assertDevAvailable, applyModelApi, configureSql, dailyLimitPolicyScript, DEFAULT_MODEL_API_URL, externalStorage, speechEnvironment, testUsersScript } from './public-build.mjs'

test('on Linux the services own their private files and root keeps the passwords', async () => {
  const { giveFilesToServices } = await import('./public-build.mjs')
  const { mkdirSync } = await import('node:fs')
  const state = mkdtempSync(join(tmpdir(), 'public-owner-'))
  try {
    mkdirSync(join(state, 'components/core/provider'), { recursive: true })
    for (const name of ['.env', 'components/core/config.json', 'identity-session.secret']) writeFileSync(join(state, name), '')
    const given = [], chown = (path, uid) => given.push(path.slice(state.length + 1).replaceAll('\\', '/') + ':' + uid)
    giveFilesToServices(state, { platform: 'linux', uid: 0, chown })
    assert.deepEqual(given.sort(), ['components', 'components/core', 'components/core/config.json', 'components/core/provider', 'identity-session.secret'].map(path => path + ':1000').sort())
    given.length = 0
    giveFilesToServices(state, { platform: 'darwin', uid: 501, chown })
    giveFilesToServices(state, { platform: 'linux', uid: 1000, chown })
    assert.deepEqual(given, [])
    assert.throws(() => giveFilesToServices(state, { platform: 'linux', uid: 1001, chown }), /root or as uid 1000/)
  } finally { rmSync(state, { recursive: true, force: true }) }
})

test('speech is discovered from Core and explicit settings survive', async () => {
  const state = mkdtempSync(join(tmpdir(), 'speech-api-'))
  const file = join(state, '.env')
  const initial = 'PUBLIC_CHAT_MODEL_API=true\nPUBLIC_RUNNER_URL=https://core.example/api/model-runner\nPUBLIC_RUNNER_TOKEN=secret\n'
  try {
    writeFileSync(file, initial)
    await applySpeechApi(state, async () => ({ capabilities: { speechProxy: ['stt', 'tts', 'translate'] } }))
    const env = parseEnv(readFileSync(file, 'utf8'))
    assert.equal(env.PUBLIC_STT_RUNNER_URL, 'https://core.example/api/speech-runner/v1/stt')
    assert.equal(env.PUBLIC_TTS_RUNNER_TOKEN, 'secret')
    assert.equal(env.PUBLIC_TRANSLATE_RUNNER_URL, undefined)
    assert.match(configureSql(env).join('\n'), /voice.stt/)
    await applySpeechApi(state, async () => ({}))
    assert.equal(parseEnv(readFileSync(file, 'utf8')).PUBLIC_STT_RUNNER_URL, undefined)
    for (const health of [async () => ({}), async () => { throw Error('offline') }]) {
      writeFileSync(file, initial)
      await applySpeechApi(state, health)
      assert.equal(parseEnv(readFileSync(file, 'utf8')).PUBLIC_STT_RUNNER_URL, undefined)
    }
    writeFileSync(file, initial + 'PUBLIC_STT_RUNNER_URL=\nPUBLIC_TTS_RUNNER_URL=https://custom\nPUBLIC_TTS_RUNNER_TOKEN=custom\n')
    await applySpeechApi(state, async () => ({ capabilities: { speechProxy: ['stt', 'tts'] } }))
    assert.equal(parseEnv(readFileSync(file, 'utf8')).PUBLIC_STT_RUNNER_URL, '')
    assert.equal(parseEnv(readFileSync(file, 'utf8')).PUBLIC_TTS_RUNNER_TOKEN, 'custom')
  } finally { rmSync(state, { recursive: true, force: true }) }
})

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
    assert.match(env, /PUBLIC_MODEL_API_WEB=false/)
    applyModelApi(state, { web: 'true' }, {})
    assert.match(readFileSync(join(state, '.env'), 'utf8'), /PUBLIC_MODEL_API_WEB=true/)
    assert.equal(readFileSync(join(state, 'model-api-ca.crt'), 'utf8'), '')

    const bare = join(state, 'token')
    writeFileSync(bare, 'bare-token\n')
    applyModelApi(state, { 'model-api-token-file': bare }, {})
    assert.match(readFileSync(join(state, '.env'), 'utf8'), new RegExp(`PUBLIC_RUNNER_URL=${DEFAULT_MODEL_API_URL.replace(/[.]/g, '\\.')}`))
    assert.equal(applyModelApi(mkdtempSync(join(state, 'none-')), {}, {}), false)
  } finally { rmSync(state, { recursive: true, force: true }) }
})

test('API state survives a missing source token and missing credentials fail closed', t => {
  const state = mkdtempSync(join(tmpdir(), 'public-api-state-'))
  t.after(() => rmSync(state, { recursive: true, force: true }))
  const file = join(state, '.env')
  const saved = 'PUBLIC_CHAT_MODEL_API=true\nPUBLIC_RUNNER_TOKEN=saved\nPUBLIC_RUNNER_URL=https://core.example/api/model-runner\n'
  writeFileSync(file, saved)
  writeFileSync(join(state, 'model-api-ca.crt'), 'saved CA')
  assert.equal(applyModelApi(state, { 'require-model-api': 'true' }, {}), true)
  assert.match(readFileSync(file, 'utf8'), /PUBLIC_CHAT_MODEL_API=true/)
  assert.match(readFileSync(file, 'utf8'), /PUBLIC_RUNNER_TOKEN=saved/)
  assert.match(readFileSync(file, 'utf8'), /core.example/)
  assert.equal(readFileSync(join(state, 'model-api-ca.crt'), 'utf8'), 'saved CA')
  for (const settings of ['PUBLIC_CHAT_MODEL_API=true\n', 'PUBLIC_RUNNER_TOKEN=ordinary-runner\n']) {
    writeFileSync(file, settings)
    assert.throws(() => applyModelApi(state, { 'require-model-api': 'true' }, {}), /project .env/)
    assert.equal(readFileSync(file, 'utf8'), settings)
  }
  writeFileSync(file, saved)
  assert.throws(() => applyModelApi(state, { 'model-api-token': '' }, {}), /needs a token/)
  assert.equal(readFileSync(file, 'utf8'), saved)
})

test('dev defaults and named overrides resolve all ports and state together', () => {
  const root = tmpdir()
  const main = devConfig({}, root, {})
  assert.equal(main.state, join(root, '.public', 'dev'))
  assert.deepEqual(main.ports, { core: 29787, ui: 29273, identity: 29798, billing: 29800, storage: 29899, node: 29895 })
  const named = devConfig(options(['--instance', 'accept']), root, { MINIMAL_INSTANCE: 'other' })
  assert.equal(named.state, join(root, '.public', 'dev-accept'))
  assert.deepEqual(named.ports, { core: 30787, ui: 30273, identity: 30798, billing: 30800, storage: 30899, node: 30895 })
  assert.deepEqual(devConfig({}, root, { MINIMAL_INSTANCE: 'accept' }), named)
  assert.equal(devConfig(options(['--port-offset', '2000']), root, {}).ports.ui, 31273)
  assert.throws(() => devConfig({ instance: '../escape' }), /instance/)
  assert.throws(() => options(['--instance']), /requires/)
  for (const offset of ['1.5', '40000', '-30000']) assert.throws(() => devConfig({ 'port-offset': offset }), /port-offset/)
})

test('named dev installation and service environments agree across offset changes', async t => {
  const root = mkdtempSync(join(tmpdir(), 'public-instance-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const config = devConfig({ instance: 'accept' }, root)
  const { state } = config
  const opts = { mode: 'dev', state, instance: 'accept' }
  const { register } = await import('tsx/esm/api')
  const unregister = register()
  try { await install(opts) } finally { await unregister() }
  const read = file => readFileSync(join(state, file), 'utf8')
  const secret = read('identity-session.secret')
  const checkPeers = ports => {
    for (const id of ['core', 'identity', 'billing']) {
      const peers = JSON.parse(read(`components/${id}/config.json`)).dependencies
      for (const peer of peers) assert.equal(peer.url, `http://127.0.0.1:${ports[peer.applicationId]}`)
    }
  }
  checkPeers(config.ports)
  const env = parseEnv(read('.env'))
  assert.equal(env.PUBLIC_URL, 'http://localhost:30273')
  assert.equal(env.PUBLIC_STORAGE_URL, 'http://127.0.0.1:30899')
  writeFileSync(join(state, 'model-api-ca.crt'), '')
  const { services } = devServices(opts, config, { storage: root }, env)
  const service = name => services.find(item => item.name === name).env
  assert.ok(!services.some(item => item.cmd.includes('--studio-dev-shop')))
  const studio = devServices({ ...opts, 'studio-dev': 'true' }, config, { storage: root }, env)
  assert.deepEqual(studio.services.filter(item => item.cmd.includes('--studio-dev-shop')).map(item => item.name), ['core'])
  assert.deepEqual(service('core-ui'), { VC_API_PORT: '30787', VC_WEB_PORT: '30273' })
  for (const [key, port] of Object.entries(config.ports)) {
    if (key !== 'ui') assert.equal(service(key === 'node' ? 'storage-node' : key).PORT, String(port))
  }
  assert.equal(service('core').VC_DATA_DIR, join(state, 'data', 'core'))
  assert.equal(service('core').VC_USER_MEMORY, process.env.VC_USER_MEMORY ?? '1')
  const disabled = devServices(opts, config, { storage: root }, { ...env, VC_USER_MEMORY: '0' })
  assert.equal(disabled.services.find(item => item.name === 'core').env.VC_USER_MEMORY, '0')
  assert.equal(service('identity').IDENTITY_DATA_DIR, join(state, 'data', 'identity'))
  assert.equal(service('billing').BILLING_DATA_DIR, join(state, 'data', 'billing'))
  assert.equal(service('storage').STORAGE_DB_URL, 'sqlite:' + join(state, 'data', 'storage.sqlite'))
  assert.equal(service('storage').STORAGE_CORE_URL, 'http://127.0.0.1:30787')
  assert.equal(service('storage').STORAGE_IDENTITY_URL, 'http://127.0.0.1:30798')
  assert.equal(service('core').VC_FILE_STORAGE_URL, env.PUBLIC_STORAGE_URL)
  assert.equal(JSON.parse(service('storage').STORAGE_NODES)[0].url, 'http://127.0.0.1:30895')
  recordDevStand(opts, root)
  const record = JSON.parse(readFileSync(join(root, '.sislexa/run/minimal-stand-accept.json'), 'utf8'))
  assert.equal(record.corePort, 30787)
  assert.equal(record.uiPort, 30273)
  const next = devConfig({ ...opts, 'port-offset': '2000' })
  syncDevPorts(next)
  checkPeers(next.ports)
  assert.equal(parseEnv(read('.env')).PUBLIC_URL, 'http://localhost:31273')
  assert.equal(read('identity-session.secret'), secret)
})

test('occupied ports and a live supervisor refuse start before state changes', async t => {
  const state = mkdtempSync(join(tmpdir(), 'public-ports-'))
  t.after(() => rmSync(state, { recursive: true, force: true }))
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  try {
    await assert.rejects(assertDevAvailable(state, { core: port }), new RegExp(`port ${port}.*core.*EADDRINUSE`))
    const { instance } = devConfig(options(['--instance', 'accept']))
    await assert.rejects(assertDevAvailable(state, { core: port }, instance), new RegExp(`accept.*port ${port}.*core.*EADDRINUSE`))
  }
  finally { await new Promise(resolve => server.close(resolve)) }
  await assertDevAvailable(state, { core: port })
  writeFileSync(join(state, 'dev.pid'), String(process.pid))
  await assert.rejects(assertDevAvailable(state, {}), /already running/)
})

test('an IPv6-only localhost listener also refuses a new stand', async t => {
  const state = mkdtempSync(join(tmpdir(), 'public-ipv6-'))
  t.after(() => rmSync(state, { recursive: true, force: true }))
  const server = createServer().listen({ port: 0, host: '::1', ipv6Only: true })
  try { await once(server, 'listening') } catch (error) {
    if (['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(error.code)) { t.skip('IPv6 unavailable'); return }
    throw error
  }
  try { await assert.rejects(assertDevAvailable(state, { ui: server.address().port }), /ui, ::1.*EADDRINUSE/) }
  finally { await new Promise(resolve => server.close(resolve)) }
})

for (const command of ['stop', 'dev-stop']) test(`${command} stops a terminal supervisor and its child and grandchild`, { timeout: 15000 }, async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'public-stop-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const instance = `test-stop-${process.pid}`
  const state = command === 'stop' ? devConfig({ instance, workspace, 'port-offset': '300' }).state : workspace
  if (state !== workspace) t.after(() => rmSync(state, { recursive: true, force: true }))
  const moduleUrl = new URL('./public-build.mjs', import.meta.url).href
  const leaf = "setInterval(() => {}, 1000)"
  const branch = `const { spawn } = require('node:child_process'); const child = spawn(process.execPath, ['-e', ${JSON.stringify(leaf)}], { stdio: 'ignore' }); process.send({ pid: process.pid, leaf: child.pid }); setInterval(() => {}, 1000)`
  const script = `import { spawn } from 'node:child_process';
    import { claimDevPid, killTree } from ${JSON.stringify(moduleUrl)};
    const release = claimDevPid(${JSON.stringify(state)});
    const child = spawn(process.execPath, ['-e', ${JSON.stringify(branch)}], { detached: process.platform !== 'win32', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    process.once('exit', () => { killTree(child.pid); release() });
    process.once('SIGTERM', () => process.exit(0));
    child.once('message', data => process.send(data));
    setInterval(() => {}, 1000)`
  const supervisor = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const { killTree } = await import('./public-build.mjs')
  t.after(() => killTree(supervisor.pid))
  const [pids] = await once(supervisor, 'message')
  t.after(() => { killTree(pids.pid); killTree(pids.leaf) })
  assert.equal(Number(readFileSync(join(state, 'dev.pid'), 'utf8')), supervisor.pid)
  const exited = once(supervisor, 'exit')
  const args = [fileURLToPath(new URL('./public-build.mjs', import.meta.url)), command,
    ...(command === 'stop' ? ['--workspace', workspace, '--instance', instance] : ['--state', state])]
  const cli = spawn(process.execPath, args, { stdio: 'inherit' })
  assert.deepEqual(await once(cli, 'exit'), [0, null])
  await exited
  if (command === 'stop') {
    assert.throws(() => execFileSync(process.execPath, args, { stdio: 'pipe' }),
      error => error.status === 1 && error.stderr.toString().includes(`Dev instance "${instance}" is not running`))
  }
  const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
  for (let i = 0; i < 100 && (alive(pids.pid) || alive(pids.leaf)); i++) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(alive(pids.pid), false)
  assert.equal(alive(pids.leaf), false)
})

test('the test users script ensures admin and user through the Identity store and resets their access', () => {
  const script = testUsersScript('file:///identity/apps/server/src/store/open.ts')
  assert.match(script, /import\("file:\/\/\/identity\/apps\/server\/src\/store\/open\.ts"\)/)
  assert.match(script, /ensureAdmin\(password\)/)
  assert.match(script, /createUser\('user', password, 'developer'\)/)
  for (const call of ['setUserPassword', 'setUserBlocked', 'resetLoginFailures']) assert.match(script, new RegExp(call))
  assert.doesNotThrow(() => new Function(`return async () => {${script.replace(/await import\([^)]*\)/, '({})')}}`))
})

test('speech stays off until a runner and its token are named, then the tariff grants that kind', () => {
  assert.deepEqual(speechEnvironment({}), { VC_STT_RUNNER_URL: '', VC_STT_RUNNER_TOKEN: '', VC_TTS_RUNNER_URL: '', VC_TTS_RUNNER_TOKEN: '' })
  assert.match(configureSql({})[2], /capabilities = '\["chat\.use"\]'/)
  // A URL without its token is not a configuration.
  const half = { PUBLIC_STT_RUNNER_URL: 'http://127.0.0.1:28791', PUBLIC_TTS_RUNNER_URL: 'http://127.0.0.1:28792', PUBLIC_TTS_RUNNER_TOKEN: ' tts ' }
  assert.deepEqual(speechEnvironment(half), { VC_STT_RUNNER_URL: '', VC_STT_RUNNER_TOKEN: '', VC_TTS_RUNNER_URL: 'http://127.0.0.1:28792', VC_TTS_RUNNER_TOKEN: 'tts' })
  assert.match(configureSql(half)[2], /capabilities = '\["chat\.use","voice\.tts"\]'/)
  const both = { ...half, PUBLIC_STT_RUNNER_TOKEN: 'stt' }
  assert.equal(speechEnvironment(both).VC_STT_RUNNER_URL, 'http://127.0.0.1:28791')
  assert.match(configureSql(both)[2], /capabilities = '\["chat\.use","voice\.stt","voice\.tts"\]'/)
})

test('dev stand can use an external storage service', () => {
  assert.equal(externalStorage({}), null)
  const env = { PUBLIC_STORAGE_EXTERNAL_URL: 'https://files.example:8799/', PUBLIC_STORAGE_EXTERNAL_NODES: '[{"id":"node-1","url":"https://files.example:8795","tokenFile":"/t/node.token"}]',
    PUBLIC_STORAGE_EXTERNAL_SERVICE_TOKEN_FILE: '/t/core-service.token', PUBLIC_STORAGE_EXTERNAL_APP_TOKEN_FILE: '/t/app.token' }
  assert.deepEqual(externalStorage(env, () => 'app-secret\n'), { url: 'https://files.example:8799', nodes: env.PUBLIC_STORAGE_EXTERNAL_NODES, serviceTokenFile: '/t/core-service.token', appToken: 'app-secret' })
  assert.throws(() => externalStorage({ PUBLIC_STORAGE_EXTERNAL_URL: 'https://files.example' }), /needs PUBLIC_STORAGE_EXTERNAL_NODES/)
  assert.throws(() => externalStorage({ ...env, PUBLIC_STORAGE_EXTERNAL_NODES: '[{"id":"node-1"}]' }, () => 'x'), /id, url and tokenFile/)
  assert.throws(() => externalStorage(env, () => ' '), /token file is empty/)
})

test('native studio opt-in preserves normal minimal and external storage settings', () => {
  const core = { VC_APPLICATIONS: 'chat,identity,storage=http://127.0.0.1:29899' }
  const opts = { 'studio-dev': 'true' }
  assert.deepEqual(studioDevEnvironment({}, core), {})
  const demo = { ...opts, 'studio-demo': 'base', 'test-users': 'true' }
  assert.throws(() => studioDevEnvironment({ 'studio-demo': 'base' }, core), /studio-dev/)
  assert.throws(() => studioDevEnvironment({ ...demo, 'studio-demo': 'invalid' }, core), /base/)
  for (const action of ['knowledge', 'change', 'restore']) {
    assert.deepEqual(studioDevEnvironment({ ...demo, 'studio-demo': action }, core, 'http://localhost:29273'),
      studioDevEnvironment(opts, core, 'http://localhost:29273'))
  }
  assert.throws(() => studioDevEnvironment(demo, core, 'https://example.org'), /loopback/)
  assert.deepEqual(studioDevEnvironment({'studio-dev':'false'}, core), {})
  assert.throws(() => studioDevEnvironment(opts, core, 'https://example.org'), /loopback/)
  assert.deepEqual(studioDevEnvironment(opts, core, 'http://localhost:29273'), {
    VC_APPLICATIONS: core.VC_APPLICATIONS + ',make', VC_MAKE_MODE: 'embedded', VC_CHAT_TEXT_ONLY: 'false'
  })
  assert.match(configureSql({}, true)[2], /make\.use/)
  assert.doesNotMatch(configureSql({})[2], /make\.use/)
})
