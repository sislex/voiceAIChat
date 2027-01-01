import { releasePackage } from './owner-release-publish.mjs'
import { applyComposition } from './release-composition.mjs'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync, utimesSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { releaseCoreUi, executeAsync, execute, parseRunArgs, createJournal, executeJournal, concreteAdapter, topicsCoveringFiles, requireDependencies, ownerVersionCommand, recordFullKnowledgeCommit, GIT_NETWORK_FAILURE } from './release-train-run.mjs'

const read = path => JSON.parse(readFileSync(path, 'utf8'))
const put = (path, value) => writeFileSync(path, JSON.stringify(value))
test('Core UI retry after publication and before pin verifies and pins without a second publish', async () => {
  const sha = 'a'.repeat(40)
  const pin = { repository: 'https://github.com/sislex/sislexa-core-ui', version: '1.5.212', commit: 'b'.repeat(40) }
  const get = async path => {
    if (path.includes('/contents/')) return { content: Buffer.from('{"version":"1.5.213"}').toString('base64') }
    if (path.includes('/releases/')) return { published_at: 'today' }
    return { sha }
  }
  const calls = []
  const retry = () => releaseCoreUi(pin, {}, async (action, owner, journal) => {
    assert.equal(journal.results['owner-0-publish'], sha)
    calls.push(action)
    if (action === 'pin' && calls.length === 2) throw Error('interrupted')
  }, get, assert.fail)
  await assert.rejects(retry(), /interrupted/)
  await retry()
  assert.deepEqual(calls, ['verify', 'pin', 'verify', 'pin', 'coreGate', 'corePush'])
  await assert.rejects(releaseCoreUi(pin, {}, assert.fail, path =>
    path.endsWith('/dev') ? { sha: pin.commit } : get(path), assert.fail), /unverified/)
})

for (const scenario of ['code', 'kb', 'tag', 'diverged', 'archive', 'missing files']) {
  test(`Core UI unpinned publication with subsequent dev changes: ${scenario}`, async () => {
    const main = 'a'.repeat(40), dev = 'd'.repeat(40), version = '1.5.213'
    const pin = { repository: 'https://github.com/sislex/sislexa-core-ui', version: '1.5.212', commit: 'b'.repeat(40) }
    const get = async path => {
      if (path.endsWith('/dev')) return { sha: dev }
      if (path.endsWith('/main')) return { sha: main }
      if (path.includes('/contents/')) return { content: Buffer.from(JSON.stringify({ version })).toString('base64') }
      if (path.includes('/releases/')) return { published_at: 'today' }
      if (path.includes('/commits/')) return { sha: scenario === 'tag' ? pin.commit : main }
      assert.ok(path.includes('/compare/'))
      return { status: scenario === 'diverged' ? 'diverged' : 'ahead',
        files: scenario === 'missing files' ? undefined : [{ filename: scenario === 'kb' ? 'docs/kb/ui.md' : 'src/ui.ts' }] }
    }
    const calls = [], journal = {}
    const adapter = async action => {
      calls.push(action)
      if (scenario === 'archive') throw Error('archive mismatch')
    }
    const run = () => releaseCoreUi(pin, journal, adapter, get, current => calls.push('publish ' + current))
    if (scenario === 'code') {
      await run()
      assert.deepEqual(calls, ['verifySkipped', 'publish 1.5.213'])
      assert.deepEqual(journal.skippedRelease, { version, commit: main })
    } else if (scenario === 'kb') {
      await run()
      assert.deepEqual(calls, ['verify', 'pin', 'coreGate', 'corePush'])
    } else {
      await assert.rejects(run(), scenario === 'archive' ? /archive mismatch/ : scenario === 'tag' ? /tag does not match main/ : /unverified/)
      assert.deepEqual(calls, scenario === 'archive' ? ['verifySkipped'] : [])
    }
  })
}

test('Core UI verifies skipped archive bytes against the release manifest', async t => {
  const f = apiFixture(t), version = '1.5.213', commit = 'a'.repeat(40)
  const owner = { repository: 'sislex/sislexa-core-ui', applications: [], skippedRelease: { version, commit } }
  const pkg = releasePackage(Buffer.from('original'), { name: '@sislexa/core-ui', version })
  const assets = ['sislexa-release.json', pkg.asset].map((name, i) => ({ name, url: 'https://api.github.com/assets/' + i }))
  const adapter = concreteAdapter({ ...f, fetcher: async url => {
    if (url.includes('/releases/tags/')) return Response.json({ published_at: 'today', assets })
    if (url.includes('/commits/')) return Response.json({ sha: commit })
    if (url.endsWith('/user')) return Response.json({ login: 'fixture' })
    if (url === assets[0].url) return Response.json({ repository: 'https://github.com/' + owner.repository, version, commit, packages: [pkg] })
    return new Response('corrupt')
  } })
  await assert.rejects(adapter('verifySkipped', owner, { id: randomUUID(), owners: [owner], results: {} }), /байты не совпадают/)
})

test('failed verification of a skipped owner blocks preparation and publication', async t => {
  const f = apiFixture(t), journal = createJournal(f.plan, { apps: [], fromDev: true }, f.repository)
  const owner = journal.owners[0]
  owner.skippedRelease = { version: '1.2.10', commit: owner.main }
  owner.version = '1.2.11'
  const calls = []
  await assert.rejects(executeJournal(journal, f.directory, async action => {
    calls.push(action)
    throw Error('manifest mismatch')
  }), /manifest mismatch/)
  assert.deepEqual(calls, ['verifySkipped'])
})

function apiFixture(t) {
  const f = fixture(t, false)
  mkdirSync(join(f.repository, 'deploy'))
  put(join(f.repository, 'deploy/tools.lock.json'), { tools: {} })
  let time = 0
  return { ...f, env: { GH_TOKEN: randomUUID() }, now: () => time,
    sleep: async ms => { time += ms }, run: () => '' }
}

test('successful resume removes its workspace and only expired unlocked failed workspaces', async t => {
  const f = fixture(t, false), journal = createJournal(f.plan, { apps: [] }, f.repository)
  const now = 1800000000000, day = 24 * 60 * 60 * 1000
  t.mock.method(Date, 'now', () => now)
  const cases = [
    ['expired', 'failed', now - 2 * day - 1, false],
    ['boundary', 'failed', now - 2 * day, true],
    ['recent', 'failed', now - day, true],
    ['running', 'running', now - 3 * day, true],
    ['locked', 'failed', now - 3 * day, true],
    ['malformed', 'failed', now - 3 * day, true],
    ['orphan', 'failed', now - 3 * day, true]
  ]
  for (const [id, status, modified] of cases) {
    mkdirSync(join(f.directory, id, 'build'), { recursive: true })
    const file = join(f.directory, id + '.json')
    if (id === 'orphan') continue
    put(file, { id, status })
    if (id === 'malformed') writeFileSync(file, '{')
    utimesSync(file, new Date(modified), new Date(modified))
    if (id === 'locked') writeFileSync(file + '.lock', '')
  }
  mkdirSync(join(f.directory, journal.id, 'clone', 'build'), { recursive: true })
  writeFileSync(join(f.directory, journal.id, 'clone', 'build', 'artifact'), 'build')
  await assert.rejects(executeJournal(journal, f.directory, () => { throw Error('failed build') }), /failed build/)
  assert.equal(existsSync(join(f.directory, journal.id)), true)
  assert.equal(existsSync(join(f.directory, 'expired')), true)
  const resumed = read(join(f.directory, journal.id + '.json'))
  await executeJournal(resumed, f.directory, () => null)
  assert.equal(read(join(f.directory, journal.id + '.json')).status, 'completed')
  assert.equal(existsSync(join(f.directory, journal.id)), false)
  assert.equal(existsSync(join(f.directory, journal.id + '.json.lock')), false)
  for (const [id, , , retained] of cases) {
    assert.equal(existsSync(join(f.directory, id)), retained, id)
    if (id !== 'orphan') assert.equal(existsSync(join(f.directory, id + '.json')), true, id)
    assert.equal(existsSync(join(f.directory, id + '.json.lock')), id === 'locked', id)
  }
  await executeJournal(resumed, f.directory, () => assert.fail('completed steps must not repeat'))
})

for (const location of ['explicit', 'home']) {
  for (const populated of [true, false, null]) {
    for (const failure of [null, 'login', 'publish']) {
      test(`temporary Docker config: ${location}, populated=${populated}, failure=${failure}`, async t => {
        const f = apiFixture(t), journal = createJournal(f.plan, { apps: [] }, f.repository)
        const home = join(f.directory, 'home'), source = join(home, location === 'home' ? '.docker' : 'custom-docker')
        const env = { ...f.env, HOME: home, ...(location === 'explicit' ? { DOCKER_CONFIG: source } : {}) }
        const original = { auths: { 'ghcr.io': { auth: 'private' } }, credsStore: 'desktop', credHelpers: { 'ghcr.io': 'secret' },
          ...(populated ? { currentContext: 'colima' } : {}) }
        mkdirSync(source, { recursive: true })
        if (populated !== null) put(join(source, 'config.json'), original)
        if (populated) {
          for (const name of ['cli-plugins', 'contexts']) mkdirSync(join(source, name))
          writeFileSync(join(source, 'cli-plugins/docker-buildx'), 'buildx fixture')
          put(join(source, 'contexts/meta.json'), { endpoint: 'colima fixture' })
        }
        let temporary, login = false, published = false
        const adapter = concreteAdapter({ ...f, env, fetcher: async () => Response.json({ login: 'fixture' }),
          run: async (binary, args, cwd, options = {}) => {
            if (!options.env?.DOCKER_CONFIG) return ''
            temporary = options.env.DOCKER_CONFIG
            assert.notEqual(temporary, source)
            if (populated) {
              assert.equal(readlinkSync(join(temporary, 'cli-plugins')), join(source, 'cli-plugins'))
              assert.equal(readFileSync(join(temporary, 'cli-plugins/docker-buildx'), 'utf8'), 'buildx fixture')
              assert.deepEqual(read(join(temporary, 'contexts/meta.json')), { endpoint: 'colima fixture' })
            } else {
              assert.equal(existsSync(join(temporary, 'cli-plugins')), false)
              assert.equal(existsSync(join(temporary, 'contexts')), false)
            }
            if (binary === 'docker') {
              login = true
              assert.equal(args[0], 'login')
              assert.equal(options.input, env.GH_TOKEN + '\n')
              assert.deepEqual(existsSync(join(temporary, 'config.json')) ? read(join(temporary, 'config.json')) : {},
                populated ? { currentContext: 'colima' } : {})
              if (failure === 'login') throw Error('fixture login failed')
              put(join(temporary, 'config.json'), { ...(populated ? { currentContext: 'colima' } : {}), auths: { 'ghcr.io': { auth: 'temporary' } } })
            } else {
              published = true
              assert.ok(args.includes('--source'))
              assert.equal(read(join(temporary, 'config.json')).auths['ghcr.io'].auth, 'temporary')
              if (failure === 'publish') throw Error('fixture publish failed')
            }
            return ''
          } })
        const publish = () => adapter('publish', journal.owners[0], journal)
        if (failure) await assert.rejects(publish(), new RegExp(`fixture ${failure} failed`))
        else await publish()
        assert.equal(login, true)
        assert.equal(published, failure !== 'login')
        assert.equal(existsSync(temporary), false)
        if (populated !== null) assert.deepEqual(read(join(source, 'config.json')), original)
        else assert.equal(existsSync(join(source, 'config.json')), false)
        if (populated) assert.equal(readFileSync(join(source, 'cli-plugins/docker-buildx'), 'utf8'), 'buildx fixture')
      })
    }
  }
}

test('Core dependencies are required before release execution', t => {
  const f = fixture(t, false)
  assert.throws(() => requireDependencies(f.repository), /Core checkout dependencies missing.*tsx/)
  mkdirSync(join(f.repository, 'node_modules/.bin'), { recursive: true })
  writeFileSync(join(f.repository, 'node_modules/.bin/tsx'), '')
  assert.doesNotThrow(() => requireDependencies(f.repository))
})

for (const status of [422, 500, 503, 'network', 403]) {
  test(`GitHub ${status}: bounded retries, backoff and redacted diagnostics`, async t => {
    const f = apiFixture(t), journal = createJournal(f.plan, { apps: [] }, f.repository)
    let calls = 0
    const waits = []
    const adapter = concreteAdapter({ ...f, sleep: async ms => waits.push(ms), fetcher: async () => {
      calls++
      if (status === 'network') throw Error('connection reset ' + f.env.GH_TOKEN)
      return Response.json({ message: 'upstream ' + f.env.GH_TOKEN, errors: [{ code: 'fixture-code' }] }, { status })
    } })
    await assert.rejects(executeJournal(journal, f.directory, (_, owner, j) => adapter('merge', owner, j)), error => {
      assert.match(error.message, new RegExp(`GitHub HTTP ${status === 'network' ? 'unavailable' : status}`))
      assert.ok(!error.message.includes(f.env.GH_TOKEN))
      if (status !== 'network') assert.match(error.message, /fixture-code/)
      return true
    })
    assert.equal(calls, status === 403 ? 1 : 6)
    assert.deepEqual(waits, status === 403 ? [] : [1000, 2000, 4000, 8000, 16000])
    const disk = read(join(f.directory, journal.id + '.json'))
    assert.match(disk.error, /GitHub HTTP/)
    assert.ok(!JSON.stringify(disk).includes(f.env.GH_TOKEN))
  })
}

test('GitHub transient failures recover through the concrete merge adapter', async t => {
  const f = apiFixture(t), journal = createJournal(f.plan, { apps: [] }, f.repository)
  let attempts = 0
  journal.results['owner-0-prepare'] = 'expected'
  const adapter = concreteAdapter({ ...f, fetcher: async url => {
    if (url.includes('/pulls?')) {
      if (++attempts < 3) return Response.json({ message: 'retry' }, { status: 422 })
      return Response.json([{ number: 1, head: { sha: 'expected' }, base: { ref: 'main' } }])
    }
    return Response.json({ merged: true, merge_commit_sha: 'merged' })
  } })
  assert.equal(await adapter('merge', journal.owners[0], journal), 'merged')
  assert.equal(attempts, 3)
  assert.equal(f.now(), 3000)
})

for (const stage of ['release', 'manifest', 'docker']) {
  for (const permanent of [false, true]) {
    test(`verify polls ${stage}, ${permanent ? 'times out' : 'recovers'}`, async t => {
      const f = apiFixture(t), journal = createJournal(f.plan, { apps: [] }, f.repository)
      const commit = 'a'.repeat(40), owner = journal.owners[0]
      journal.results['owner-0-publish'] = commit
      let failures = 0
      const fail = () => { failures++; return permanent || failures < 3 }
      const adapter = concreteAdapter({ ...f,
        run: (binary, args, cwd, options) => {
          if (binary === 'docker' && args[0] === 'manifest') {
            assert.ok(options.timeout <= 30000)
            if (stage === 'docker' && fail()) throw Error('manifest unknown')
          }
          return ''
        },
        fetcher: async url => {
          if (url.includes('/releases/tags/')) {
            if (stage === 'release' && fail()) return Response.json({ message: 'Not Found' }, { status: 404 })
            return Response.json({ published_at: 'today', assets: [{ name: 'sislexa-release.json', url: 'https://api.github.com/assets/1' }] })
          }
          if (url.includes('/commits/')) return Response.json({ sha: commit })
          if (url.endsWith('/user')) return Response.json({ login: 'fixture' })
          if (stage === 'manifest' && fail()) return Response.json({}, { status: 404 })
          return Response.json({ repository: 'https://github.com/sislex/identity', version: owner.version, commit,
            images: [{ name: 'ghcr.io/sislex/identity' }] })
        }
      })
      if (permanent) {
        await assert.rejects(adapter('verify', owner, journal), /timed out after 5 minutes/)
        assert.equal(f.now(), 300000)
      } else {
        assert.equal((await adapter('verify', owner, journal)).commit, commit)
        assert.ok(f.now() > 0 && f.now() < 300000)
      }
    })
  }
}

for (const endpoint of ['center', 'health']) for (const failure of ['network', 'body', 502, 503]) {
  for (const permanent of [false, true]) test(`health retries ${endpoint} ${failure}: ${permanent ? 'bounded failure' : 'completed'}`, async t => {
    const f = apiFixture(t)
    const journal = createJournal({ ...f.plan, applications: [] }, { apps: [], deploy: true }, f.repository)
    journal.results = { pin: 'pin', coreGate: null, coreMerge: 'pin', preflight: { version: '1.0.1' },
      branch: { sha: 'expected' }, deploy: { id: 'deployment' } }
    const logs = [], waits = []
    let failures = 0
    const adapter = concreteAdapter({ ...f,
      env: { ...f.env, RELEASE_CENTER_URL: 'https://center.test', RELEASE_HEALTH_URL: 'https://health.test' },
      log: message => logs.push(message),
      sleep: async ms => { waits.push(ms); await f.sleep(ms) },
      fetcher: async (url, options) => {
        assert.ok(options.signal instanceof AbortSignal)
        if (url.includes(endpoint + '.test') && (++failures <= 2 || permanent)) {
          if (failure === 'network') throw Error('fetch failed ' + f.env.GH_TOKEN)
          if (failure === 'body') return { ok: true, status: 200, json: async () => { throw TypeError('terminated ' + f.env.GH_TOKEN) } }
          // Gateway errors often have non-JSON bodies.
          return new Response('temporarily unavailable', { status: failure })
        }
        return Response.json(url.includes('center.test') ? { status: 'succeeded' } :
          { version: '1.0.1', application: { commit: 'expected' } })
      }
    })
    if (permanent) {
      await assert.rejects(executeJournal(journal, f.directory, adapter), /stopped at health.*\n.*timed out after 5 minutes; last observed version: unavailable/)
      assert.equal(f.now(), 300000)
      const saved = read(join(f.directory, journal.id + '.json'))
      assert.equal(saved.pending, 'health')
      assert.equal(saved.status, 'failed')
      assert.match(saved.error, /last observed version: unavailable/)
      assert.ok(!saved.error.includes(f.env.GH_TOKEN))
    } else {
      await executeJournal(journal, f.directory, adapter)
      assert.equal(journal.status, 'completed')
      assert.equal(failures, 3)
      assert.deepEqual(waits, [1000, 2000])
    }
    assert.equal(logs.length, waits.length)
    assert.match(logs[0], /Core health retry 1 in 1000ms/)
    assert.ok(logs.every(line => !line.includes(f.env.GH_TOKEN)))
  })
}

test('health stops with the last observed version after transient failures', async t => {
  const f = apiFixture(t)
  const journal = createJournal({ ...f.plan, applications: [] }, { apps: [], deploy: true }, f.repository)
  journal.results = { pin: 'pin', coreGate: null, coreMerge: 'pin', preflight: { version: '1.0.1' },
    branch: { sha: 'expected' }, deploy: { id: 'deployment' } }
  let attempts = 0
  const logs = []
  const adapter = concreteAdapter({ ...f,
    env: { ...f.env, RELEASE_CENTER_URL: 'https://center.test', RELEASE_HEALTH_URL: 'https://health.test' },
    log: message => logs.push(message),
    fetcher: async url => {
      if (url.includes('center.test')) return Response.json({ status: 'succeeded' })
      if (++attempts <= 2) throw TypeError('fetch failed')
      return Response.json({ version: '1.0.0' })
    }
  })
  await assert.rejects(executeJournal(journal, f.directory, adapter),
    /stopped at health.*\n.*expected 1.0.1; last observed version: 1.0.0/)
  assert.equal(attempts, 3)
  assert.equal(f.now(), 3000)
  assert.equal(logs.length, 2)
  const saved = read(join(f.directory, journal.id + '.json'))
  assert.equal(saved.pending, 'health')
  assert.equal(saved.status, 'failed')
  assert.match(saved.error, /last observed version: 1.0.0/)
})

for (const outcome of ['version', 'commit', 'unauthorized', 'failed', 'cancelled']) {
  test(`health fails fast on ${outcome} and retains diagnostics`, async t => {
    const f = apiFixture(t)
    const journal = createJournal({ ...f.plan, applications: [] }, { apps: [], deploy: true }, f.repository)
    journal.results = { pin: 'pin', coreGate: null, coreMerge: 'pin', preflight: { version: '1.0.1' },
      branch: { sha: 'expected' }, deploy: { id: 'deployment' } }
    const adapter = concreteAdapter({ ...f,
      env: { ...f.env, RELEASE_CENTER_URL: 'https://center.test', RELEASE_HEALTH_URL: 'https://health.test' },
      fetcher: async url => {
        if (url.includes('center.test')) return Response.json({ status: ['failed', 'cancelled'].includes(outcome) ? outcome : 'succeeded' })
        if (outcome === 'unauthorized') return new Response('', { status: 401 })
        return Response.json({ version: outcome === 'version' ? '1.0.0' : '1.0.1',
          application: { commit: outcome === 'commit' ? 'wrong' : 'expected' } })
      }
    })
    await assert.rejects(executeJournal(journal, f.directory, adapter), /stopped at health/)
    assert.equal(f.now(), 0)
    const saved = read(join(f.directory, journal.id + '.json'))
    assert.equal(saved.pending, 'health')
    if (outcome === 'version') assert.match(saved.error, /expected 1.0.1; last observed version: 1.0.0/)
    if (outcome === 'commit') assert.match(saved.error, /commit mismatch: expected expected; observed wrong/)
  })
}

test('child failure records command, exit code and redacted final 40 lines in journal', async t => {
  const token = randomUUID()
  const f = fixture(t, false), journal = createJournal(f.plan, { apps: [] }, f.repository)
  const script = 'for(let i=0;i<50;i++) console.log("line-"+i); console.error(process.env.GH_TOKEN); process.exit(7)'
  await assert.rejects(executeJournal(journal, f.directory, () => execute(process.execPath, ['-e', script], f.directory,
    { env: { GH_TOKEN: token } })), error => {
    assert.match(error.message, /exit code 7/)
    assert.ok(!error.message.includes(token))
    assert.ok(!error.message.includes('\nline-10\n'))
    assert.match(error.message, /line-49/)
    return true
  })
  const message = read(join(f.directory, journal.id + '.json')).error
  assert.ok(message.includes(script))
  assert.equal(message.split('\n').length, 41)
  assert.match(message, /\[redacted\]/)
})

for (const fromDev of [false, true]) for (const conflict of ['none', 'index', 'other', 'gate']) {
  test(`concurrent dev push rebases pin with ${conflict} conflict (fromDev=${fromDev})`, async t => {
    const f = fixture(t), journal = createJournal(f.plan, { apps: [], fromDev }, f.repository)
    const gateCommand = fromDev ? 'run gate:quick -- --base origin/main' : 'run gate'
    if (conflict === 'index') {
      writeFileSync(join(f.repository, 'docs/kb/README.md'), 'base\n')
      f.git(f.repository, 'add', '.'); f.git(f.repository, 'commit', '-m', 'index base')
      f.git(f.repository, 'branch', '-f', 'dev', 'HEAD')
      journal.core.dev = f.git(f.repository, 'rev-parse', 'HEAD')
    }
    let moved = false, regenerated = false, oldPin, concurrent, failGate = conflict === 'gate'
    const adapter = concreteAdapter({ ...f, run: (binary, args, cwd, options) => {
      if (moved && failGate && binary === 'npm' && args.join(' ') === gateCommand) throw Error('Rebased gate failed')
      if (binary === 'npm' && args.join(' ') === 'run kb:index' && conflict === 'index') {
        writeFileSync(join(cwd, 'docs/kb/README.md'), moved ? 'regenerated\n' : 'pin index\n')
        if (moved) regenerated = true
      }
      if (!moved && binary === 'git' && args[0] === 'push' && cwd.endsWith('/core') && args.at(-1).endsWith(':refs/heads/dev')) {
        moved = true; oldPin = journal.results.pin
        f.git(f.repository, 'checkout', 'dev')
        const file = conflict === 'index' ? 'docs/kb/README.md' : conflict === 'other' ? 'docs/kb/deploy.md' : 'concurrent'
        writeFileSync(join(f.repository, file), 'concurrent dev change\n')
        f.git(f.repository, 'add', '.'); f.git(f.repository, 'commit', '-m', 'concurrent dev')
        concurrent = f.git(f.repository, 'rev-parse', 'HEAD')
        f.git(f.repository, 'checkout', '--detach')
      }
      return f.run(binary, args, cwd, options)
    } })
    if (conflict === 'other') {
      await assert.rejects(executeJournal(journal, f.directory, adapter), fromDev ? /corePush/ : /coreMerge/)
      assert.equal(f.git(f.repository, 'rev-parse', 'dev'), concurrent)
      assert.equal(journal.results.pin, oldPin)
      assert.equal(f.calls.filter(c => c.binary === 'npm' && c.cwd.endsWith('/core') && c.args.join(' ') === gateCommand).length, 1)
    } else {
      if (conflict === 'gate') {
        await assert.rejects(executeJournal(journal, f.directory, adapter), /Rebased gate failed/)
        assert.notEqual(journal.results.pin, oldPin)
        assert.equal(Object.hasOwn(journal.results, 'coreGate'), false)
        assert.equal(f.git(f.repository, 'rev-parse', 'dev'), concurrent)
        const saved = read(join(f.directory, journal.id + '.json'))
        assert.equal(saved.results.pin, journal.results.pin)
        assert.equal(Object.hasOwn(saved.results, 'coreGate'), false)
        failGate = false
      }
      await executeJournal(journal, f.directory, adapter)
      assert.notEqual(journal.results.pin, oldPin)
      assert.equal(f.git(f.repository, 'rev-parse', 'dev'), journal.results.pin)
      assert.equal(f.git(f.repository, 'merge-base', '--is-ancestor', concurrent, 'dev'), '')
      assert.equal(f.calls.filter(c => c.binary === 'npm' && c.cwd.endsWith('/core') && c.args.join(' ') === gateCommand).length, 2)
      assert.equal(regenerated, conflict === 'index')
    }
  })
}

test('dev release with --no-tests skips owner and Core gates and keeps the release path', async t => {
  assert.equal(parseRunArgs(['--from-dev', '--no-tests']).noTests, true)
  assert.throws(() => parseRunArgs(['--no-tests']), /--from-dev/)
  assert.throws(() => parseRunArgs(['--resume', 'id', '--no-tests']), /journal/)
  const f = fixture(t), journal = createJournal(f.plan, { apps: [], fromDev: true, noTests: true }, f.repository)
  assert.equal(journal.noTests, true)
  await executeJournal(journal, f.directory, concreteAdapter(f))
  const gates = f.calls.filter(c => c.binary === 'npm' && /^run (gate|gate:quick|affected-check)\b/.test(c.args.join(' ')))
  assert.deepEqual(gates, [])
  assert.equal(f.git(f.repository, 'rev-parse', 'dev'), journal.results.pin)
  assert.ok(journal.results.branch)
})

test('--apps core releases Core alone without owner publications', t => {
  assert.throws(() => parseRunArgs(['--apps', 'core,make']), /Core alone/)
  const f = fixture(t, false), journal = createJournal(f.plan, { apps: ['core'], fromDev: true }, f.repository)
  assert.deepEqual(journal.owners, [])
})

const makeName = '@sislexa/make'
const contractsName = '@voicechat/make-contracts'
const vendorUrl = 'https://github.com/sislex/core/releases/download/vendor/'
function seedMake(repository, commit) {
  const packages = [makeName, contractsName].map(name => ({
    name, version: '1.0.0', asset: name.slice(1).replace('/', '-') + '-1.0.0-abcdef123456.tgz',
    commit, repository: 'https://github.com/sislex/make'
  }))
  const dependencies = Object.fromEntries(packages.map(pkg => [pkg.name, vendorUrl + pkg.asset]))
  for (const file of ['package.json', 'apps/server/package.json']) {
    const path = join(repository, file)
    put(path, { ...read(path), dependencies })
  }
  mkdirSync(join(repository, 'packages/shared'), { recursive: true })
  put(join(repository, 'packages/shared/package.json'), { dependencies: { [contractsName]: dependencies[contractsName] } })
  put(join(repository, 'package-lock.json'), { packages: {
    '': { dependencies }, ...Object.fromEntries(packages.map(pkg =>
      [`node_modules/${pkg.name}`, { version: pkg.version, resolved: dependencies[pkg.name] }]))
  } })
  mkdirSync(join(repository, 'vendor'))
  writeFileSync(join(repository, '.gitignore'), 'vendor/*.tgz\n')
  for (const file of ['vendor/owner-artifacts.json', 'dependency-snapshots.json'])
    put(join(repository, file), { packages })
}

test('readiness checks the Release Center and registry before any mutation', async t => {
  const f = fixture(t)
  const journal = createJournal(f.plan, { apps: ['core'], fromDev: true }, f.repository)
  const check = overrides => concreteAdapter({ ...f, ...overrides })('readiness', null, journal)
  await assert.rejects(check({ fetcher: async () => Response.json({ ok: false }) }), /preflight blocked/)
  await assert.rejects(check({ fetcher: async () => Response.json({ ok: true }) }), /branch list/)
  await assert.rejects(check({ run: async (binary, args) => {
    assert.equal(binary, 'docker')
    assert.equal(args[0], 'login')
    throw Error('registry denied')
  } }), /registry denied/)
  assert.deepEqual(await check({}), { version: '1.0.1' })
  assert.ok(f.calls.every(call => call.method === 'GET' || (call.binary === 'docker' && call.args[0] === 'login')))
})

function fixture(t, realGit = true, application = 'identity') {
  const image = `ghcr.io/sislex/${application === 'make' ? 'make-api' : application}`
  const directory = mkdtempSync(join(process.env.DELIVERY_ATTEMPT_ROOT ? join(process.env.DELIVERY_ATTEMPT_ROOT, 'tmp') : tmpdir(), 'train-run-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  if (!realGit) return { directory, repository: directory, plan: { ready: true, core: { count: 1 }, applications: [{
    application: 'identity', repository: 'sislex/identity', proposedVersion: '1.0.1', changes: { ahead: true, dev: 'a'.repeat(40) }, release: {} }] } }
  const git = (cwd, ...args) => execute('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args], cwd)
  const owner = join(directory, 'owner'), repository = join(directory, 'core')
  for (const cwd of [owner, repository]) {
    mkdirSync(cwd); git(cwd, 'init', '-b', 'main')
    mkdirSync(join(cwd, 'apps/server'), { recursive: true })
    put(join(cwd, 'package.json'), { version: '1.0.0', scripts: { gate: 'true' } })
    put(join(cwd, 'apps/server/package.json'), { version: '1.0.0' })
    put(join(cwd, 'package-lock.json'), {})
    git(cwd, 'add', '.'); git(cwd, 'commit', '-m', 'base')
  }
  if (application === 'make') {
    mkdirSync(join(owner, 'packages/make-contracts'), { recursive: true })
    put(join(owner, 'packages/make-contracts/package.json'), { name: contractsName, version: '1.0.0' })
    put(join(owner, 'package.json'), { ...read(join(owner, 'package.json')), workspaces: ['apps/server', 'packages/make-contracts'] })
    put(join(owner, 'apps/server/package.json'), { dependencies: { [contractsName]: '1.0.0' } })
    git(owner, 'add', '.'); git(owner, 'commit', '-m', 'Contracts workspace')
  }
  const old = git(owner, 'rev-parse', 'HEAD')
  git(owner, 'checkout', '-b', 'dev'); writeFileSync(join(owner, 'change'), 'owner'); git(owner, 'add', '.'); git(owner, 'commit', '-m', 'owner change')
  const source = git(owner, 'rev-parse', 'HEAD'); git(owner, 'checkout', '--detach')
  mkdirSync(join(repository, 'deploy')); mkdirSync(join(repository, 'docs/kb'), { recursive: true })
  const pin = { repository: `https://github.com/sislex/${application}`, workspace: 'apps/server', version: '1.0.0', commit: old }
  put(join(repository, 'deploy/tools.lock.json'), { tools: { [application]: pin } })
  writeFileSync(join(repository, 'docker-compose.yml'), `image: ${image}:${old}\n`)
  writeFileSync(join(repository, 'docs/kb/deploy.md'), `Identity ${old}\n`)
  git(repository, 'add', '.'); git(repository, 'commit', '-m', 'Core pins'); git(repository, 'branch', 'dev')
  git(repository, 'remote', 'add', 'origin', 'https://github.com/sislex/core.git')
  const core = { count: 1, dev: git(repository, 'rev-parse', 'HEAD') }
  git(repository, 'checkout', '--detach')
  const plan = { ready: true, core, applications: [{ application, repository: `sislex/${application}`,
    proposedVersion: '1.0.1', pinnedVersion: '1.0.0', pinnedCommit: old, changes: { ahead: true, dev: source }, release: { matchesPinnedCommit: true } }] }
  const calls = [], prs = [], branches = [], releases = []
  const archives = new Map()
  let published, failPublish = false, failPreflight = false
  const env = { GH_TOKEN: randomUUID(), RELEASE_CENTER_TOKEN: randomUUID(), RELEASE_CENTER_URL: 'https://center.test', RELEASE_CENTER_PROJECT_ID: 'core', RELEASE_HEALTH_URL: 'https://health.test' }
  const run = (binary, args, cwd, options = {}) => {
    calls.push({ binary, args, cwd, config: options.env?.DOCKER_CONFIG })
    if (binary === 'git') {
      if (args[0] === 'clone') {
        const remote = args.at(-2), actual = remote.includes(`/${application}.git`) ? owner : repository
        const result = git(cwd, ...args.slice(0, -2), actual, args.at(-1))
        git(args.at(-1), 'config', 'remote.origin.url', actual)
        return result
      }
      if (args[0] === 'remote' && args[1] === 'get-url') return cwd.includes('owner-') || cwd.includes('publish-') ? `https://github.com/sislex/${application}.git` : 'https://github.com/sislex/core.git'
      return git(cwd, ...args)
    }
    if (binary === 'npm') {
      if (args.includes('--package-lock-only')) put(join(cwd, 'package-lock.json'), { version: read(join(cwd, 'package.json')).version })
      return ''
    }
    if (binary === 'docker') {
      assert.ok(existsSync(options.env.DOCKER_CONFIG))
      if (args[0] === 'login') assert.equal(options.input, env.GH_TOKEN + '\n')
      return '{}'
    }
    if (args.includes('scripts/release-composition.mjs')) {
      assert.deepEqual(args.slice(-3, -1), ['apply', '--dir'])
      return applyComposition(cwd, args.at(-1))
    }
    if (args.includes('--source')) {
      if (failPublish) throw Error(`fixture publication failed: ${env.GH_TOKEN}`)
      const sourceDir = args.at(-1)
      assert.equal(git(sourceDir, 'status', '--porcelain'), '')
      published = { repository: `https://github.com/sislex/${application}`, version: read(join(sourceDir, 'package.json')).version,
        commit: git(sourceDir, 'rev-parse', 'HEAD'), images: [{ name: image }] }
      if (application === 'make') {
        const contracts = read(join(sourceDir, 'packages/make-contracts/package.json'))
        assert.equal(read(join(sourceDir, 'apps/server/package.json')).dependencies[contractsName], published.version)
        published.packages = [{ name: makeName, version: published.version, peerDependencies: { [contractsName]: contracts.version } }, contracts].map(pkg => {
          mkdirSync(join(directory, 'package'), { recursive: true })
          put(join(directory, 'package/package.json'), pkg)
          put(join(directory, 'package/release-source.json'), { commit: published.commit })
          const file = pkg.name.split('/')[1] + '.tgz'
          execute('tar', ['-czf', file, 'package'], directory)
          const bytes = readFileSync(join(directory, file))
          const row = releasePackage(bytes, pkg)
          archives.set('/assets/make/' + row.asset, bytes)
          return row
        })
      }
      return ''
    }
    return '' // KB commands are recorded; no external package execution in fixtures.
  }
  const fetcher = async (input, init = {}) => {
    const url = new URL(input), path = url.pathname, method = init.method ?? 'GET', body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ url: input, method, body })
    const reply = data => new Response(JSON.stringify(data))
    if (url.hostname === 'health.test') return reply({ version: '1.0.1' })
    if (url.hostname === 'center.test') {
      assert.equal(init.headers.Authorization, `Bearer ${env.RELEASE_CENTER_TOKEN}`)
      if (path.endsWith('/preflight')) return reply({ ok: !failPreflight })
      if (path.endsWith('/branches')) {
        if (method === 'POST') {
          // Like Release Center: creating a branch also creates its preparation release record.
          branches.push({ id: 'preparation', branch: body.branch, sha: git(repository, 'rev-parse', body.baseBranch), fast: body.fast === true, version: '1.0.1' })
          releases.push({ id: 'preparation', branch: body.branch, status: 'preparing', polls: 0 })
        }
        return reply(method === 'POST' ? branches.at(-1) : branches)
      }
      if (path.endsWith('/deploy')) { releases.push({ id: 'deployment', branch: body.branch, status: 'succeeded' }); return reply(releases.at(-1)) }
      if (path.endsWith('/deployment')) return reply(releases.at(-1))
      if (path.endsWith('/preparation')) {
        const preparation = releases.find(row => row.id === 'preparation')
        if (++preparation.polls > 1) preparation.status = 'ready'
        return reply(preparation)
      }
      return reply(releases)
    }
    assert.equal(init.headers.Authorization, `Bearer ${env.GH_TOKEN}`)
    if (path === '/user') return reply({ login: 'fixture' })
    if (path.endsWith(`/assets/${application}`)) return reply(published)
    if (archives.has(path)) return new Response(archives.get(path))
    if (path.includes('/releases/tags/')) return reply({ draft: false, published_at: 'today', assets: [
      { name: 'sislexa-release.json', url: `https://api.github.com/assets/${application}` },
      ...(published?.packages ?? []).map(pkg => ({ name: pkg.asset, url: 'https://api.github.com/assets/make/' + pkg.asset }))
    ] })
    if (path.includes('/commits/v')) return reply({ sha: published.commit })
    if (path.endsWith('/commits/main')) return reply({ sha: git(repository, 'rev-parse', 'main') })
    const remote = path.includes(`/${application}/`) ? owner : repository
    if (path.endsWith('/pulls')) {
      if (method === 'POST') prs.push({ number: prs.length + 1, remote, head: { sha: git(remote, 'rev-parse', body.head), ref: body.head }, base: { ref: 'main' }, merged: false })
      return reply(method === 'POST' ? prs.at(-1) : prs.filter(pr => pr.remote === remote))
    }
    const number = Number(/\/pulls\/(\d+)/.exec(path)?.[1]), pr = prs.find(row => row.number === number)
    if (path.endsWith('/merge')) {
      assert.equal(body.sha, pr.head.sha)
      git(remote, 'checkout', 'main'); git(remote, 'merge', '--no-ff', pr.head.sha, '-m', 'Merge release')
      pr.merged = true; pr.merge_commit_sha = git(remote, 'rev-parse', 'HEAD'); git(remote, 'checkout', '--detach')
      return reply({ merged: true, sha: pr.merge_commit_sha })
    }
    if (pr) return reply(pr)
    throw Error(`Unexpected fixture request: ${path}`)
  }
  return { directory, repository, plan, env, run, fetcher, calls, git, owner, sleep: async () => {},
    failPublish: value => { failPublish = value }, failPreflight: value => { failPreflight = value } }
}

for (const mode of ['advance', 'rewritten', 'unrelated', 'unchanged', 'full']) {
  test(`failed kb:check prepare resumes with ${mode} dev`, async t => {
    const f = fixture(t), pkg = read(join(f.owner, 'package.json'))
    pkg.scripts['kb:check'] = 'check'; pkg.scripts['gate:quick'] = 'quick'
    put(join(f.owner, 'package.json'), pkg)
    f.git(f.owner, 'add', '.'); f.git(f.owner, 'commit', '-m', 'KB contract')
    const planned = f.git(f.owner, 'rev-parse', 'HEAD')
    f.git(f.owner, 'branch', '-f', 'dev', planned)
    f.plan.applications[0].changes.dev = planned
    const journal = createJournal(f.plan, { apps: [], fromDev: mode !== 'full' }, f.repository)
    const messages = []
    t.mock.method(console, 'log', message => messages.push(message))
    const adapter = concreteAdapter({ ...f, run: (binary, args, cwd, options) => {
      if (binary === 'npm' && args.join(' ') === 'run kb:check' && !existsSync(join(cwd, 'kb-fixed')))
        throw Error('kb:check: architecture.md/tests.md stale')
      return f.run(binary, args, cwd, options)
    } })
    await assert.rejects(executeJournal(journal, f.directory, adapter), /owner-0-prepare.*\n.*kb:check/)
    assert.equal(journal.owners[0].source, planned)
    const cwd = join(f.directory, journal.id, 'owner-0')
    assert.notEqual(f.git(cwd, 'status', '--porcelain'), '')
    writeFileSync(join(cwd, '.git/info/exclude'), 'stale-build\nnode_modules/\n')
    writeFileSync(join(cwd, 'stale-build'), 'ignored partial output')
    mkdirSync(join(cwd, 'node_modules'), { recursive: true })
    writeFileSync(join(cwd, 'node_modules/keep'), 'installed')
    f.git(f.owner, 'checkout', '--detach', mode === 'rewritten' ? f.plan.applications[0].pinnedCommit : planned)
    if (mode === 'unrelated') f.git(f.owner, 'checkout', '--orphan', 'rewritten-dev')
    writeFileSync(join(f.owner, 'kb-fixed'), 'reviewed')
    f.git(f.owner, 'add', '.'); f.git(f.owner, 'commit', '-m', 'Fix knowledge review')
    const fixed = f.git(f.owner, 'rev-parse', 'HEAD')
    if (mode !== 'unchanged') f.git(f.owner, 'branch', '-f', 'dev', fixed)
    const resumed = read(join(f.directory, journal.id + '.json'))
    if (mode !== 'advance') {
      await assert.rejects(executeJournal(resumed, f.directory, adapter),
        ['rewritten', 'unrelated'].includes(mode) ? /dev переписан, нужен новый план/ : /kb:check/)
      assert.equal(resumed.owners[0].source, planned)
      assert.equal(messages.length, 0)
      return
    }
    await executeJournal(resumed, f.directory, async (...args) => {
      const result = await adapter(...args)
      if (args[0] === 'branch') {
        assert.equal(existsSync(join(cwd, 'stale-build')), false)
        assert.equal(existsSync(join(cwd, 'node_modules/keep')), true)
        assert.equal(f.git(cwd, 'merge-base', fixed, resumed.results['owner-0-prepare']), fixed)
      }
      return result
    })
    assert.equal(resumed.status, 'completed')
    assert.equal(existsSync(cwd), false)
    assert.equal(resumed.owners[0].source, fixed)
    assert.deepEqual(resumed.owners[0].sourceAdvances, [{ from: planned, to: fixed }])
    assert.equal(messages[0], `owner sislex/identity: source advanced ${planned} → ${fixed}`)
    assert.match(messages[1], /^Core refresh: dev [a-f0-9]{40}; pin already current; dependencies unchanged; vendor archives removed 0$/)
    assert.equal(read(join(f.directory, journal.id + '.json')).owners[0].source, fixed)
    assert.ok(f.calls.some(c => c.binary === 'npm' && c.cwd === cwd && c.args.join(' ') === `run gate:quick -- --base ${resumed.owners[0].pinnedCommit}`))
    const calls = f.calls.length
    await executeJournal(resumed, f.directory, adapter)
    assert.equal(f.calls.length, calls)
  })
}

test('reusing a published release verifies its exact SHA without prepare, push or publish', async t => {
  const f = fixture(t, false)
  f.plan.applications[0].reuseRelease = { version: '1.0.1', commit: 'b'.repeat(40) }
  f.plan.applications[0].changes.ahead = false
  f.plan.applications[0].release.matchesPinnedCommit = true
  const journal = createJournal(f.plan, { apps: [], fromDev: true }, f.repository)
  const actions = []
  await executeJournal(journal, f.directory, (action, owner, saved) => {
    actions.push(action)
    if (action === 'verify') assert.equal(saved.results['owner-0-publish'], 'b'.repeat(40))
  })
  assert.equal(journal.owners[0].source, 'b'.repeat(40))
  assert.equal(journal.owners[0].bump, false)
  assert.deepEqual(actions, ['verify', 'pin', 'coreGate', 'corePush', 'preflight', 'branch'])
})

test('prepare without a bump commit does not reconcile knowledge topics', async t => {
  const f = fixture(t), pkg = read(join(f.owner, 'package.json'))
  pkg.version = '1.0.1'; pkg.scripts['kb:check'] = 'check'
  put(join(f.owner, 'package.json'), pkg)
  put(join(f.owner, 'apps/server/package.json'), { version: '1.0.1' })
  // Match the runner's manifest serialization and the fixture lock refresh.
  for (const file of ['package.json', 'apps/server/package.json'])
    writeFileSync(join(f.owner, file), JSON.stringify(read(join(f.owner, file)), null, 2) + '\n')
  put(join(f.owner, 'package-lock.json'), { version: '1.0.1' })
  mkdirSync(join(f.owner, 'docs/kb'), { recursive: true })
  writeFileSync(join(f.owner, 'docs/kb/tests.md'), '---\nchecked: aaaaaaa\nareas:\n  - package.json\n---\n')
  f.git(f.owner, 'add', '.'); f.git(f.owner, 'commit', '-m', 'Already bumped')
  f.plan.applications[0].changes.dev = f.git(f.owner, 'rev-parse', 'HEAD')
  const journal = createJournal(f.plan, { apps: [], fromDev: true }, f.repository)
  const result = await concreteAdapter(f)('prepare', journal.owners[0], journal)
  assert.equal(result, journal.owners[0].source)
  assert.ok(!f.calls.some(call => call.args?.includes('touch')))
  assert.ok(!f.calls.some(call => call.binary === 'git' && call.args[0] === 'commit'))
})

for (const phase of ['prepare', 'gate']) test(`owner ${phase} reconciles stale KB in a separate commit`, async t => {
  const f = fixture(t), pkg = read(join(f.owner, 'package.json'))
  pkg.scripts['kb:check'] = 'check'; pkg.scripts['kb:index'] = 'index'
  put(join(f.owner, 'package.json'), pkg)
  mkdirSync(join(f.owner, 'docs/kb'), { recursive: true })
  const topic = `---\nchecked: ${'a'.repeat(40)}\nareas:\n  - src/\n---\n# Source behavior\n`
  writeFileSync(join(f.owner, 'docs/kb/source.md'), topic)
  f.git(f.owner, 'add', '.'); f.git(f.owner, 'commit', '-m', 'Owner fix with stale knowledge')
  f.plan.applications[0].changes.dev = f.git(f.owner, 'rev-parse', 'HEAD')
  const journal = createJournal(f.plan, { apps: [], fromDev: true }, f.repository)
  let enabled = phase === 'prepare', touches = 0
  const adapter = concreteAdapter({ ...f, run: (binary, args, cwd, options) => {
    if (enabled && binary === 'npm' && args.join(' ') === 'run kb:check'
      && readFileSync(join(cwd, 'docs/kb/source.md'), 'utf8').includes('a'.repeat(40)))
      throw Error('KB stale:\n    source.md — 1 commit after checked SHA')
    if (binary === 'npx' && args.includes('touch')) {
      touches++
      assert.equal(args.at(-1), 'source.md')
      writeFileSync(join(cwd, 'docs/kb/source.md'), topic.replace('a'.repeat(40), f.git(cwd, 'rev-parse', '--short', 'HEAD')))
      return ''
    }
    return f.run(binary, args, cwd, options)
  } })
  journal.results['owner-0-prepare'] = await adapter('prepare', journal.owners[0], journal)
  enabled = true
  await adapter('gate', journal.owners[0], journal)
  await adapter('gate', journal.owners[0], journal)
  const cwd = join(f.directory, journal.id, 'owner-0')
  assert.equal(touches, 1)
  const commit = f.git(cwd, 'log', '--format=%H', '--grep=reconcile topics before release', '-1')
  assert.ok(commit)
  assert.equal(f.git(cwd, 'show', '--format=', '--name-only', commit), 'docs/kb/source.md')
  assert.equal(readFileSync(join(cwd, 'docs/kb/source.md'), 'utf8'), topic.replace('a'.repeat(40), f.git(cwd, 'rev-parse', `${commit}^`)))
  assert.equal(journal.results['owner-0-prepare'], f.git(cwd, 'rev-parse', 'HEAD'))
  assert.equal(f.git(cwd, 'status', '--porcelain'), '')
})

test('knowledge topics covering bumped manifests', t => {
  const dir = mkdtempSync(join(tmpdir(), 'kb-topics-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'deploy.md'), '---\ntitle: Deploy\nareas:\n  - package.json\n  - scripts/\n---\n# Deploy\n')
  writeFileSync(join(dir, 'app.md'), '---\ntitle: App\nareas:\n  - apps/make\n---\n# App\n')
  writeFileSync(join(dir, 'ui.md'), '---\ntitle: UI\nareas:\n  - packages/ui/src\n---\n# UI\n')
  writeFileSync(join(dir, 'README.md'), '---\nareas:\n  - package.json\n---\n')
  assert.deepEqual(topicsCoveringFiles(dir, ['package.json', 'apps/make/package.json', 'package-lock.json']), ['app.md', 'deploy.md'])
  assert.deepEqual(topicsCoveringFiles(join(dir, 'missing'), ['package.json']), [])
})

test('release knowledge records full commits without changing topic content', t => {
  const dir = mkdtempSync(join(tmpdir(), 'kb-review-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'release.md'), commit = 'a'.repeat(40)
  for (const checked of ['b'.repeat(7), 'b'.repeat(40)]) {
    const source = `---\ntitle: Release\nchecked: ${checked}\nareas:\n  - package.json\n---\n# Release\nchecked: ccccccc\n`
    writeFileSync(path, source)
    recordFullKnowledgeCommit(path, commit)
    assert.equal(readFileSync(path, 'utf8'), source.replace(`checked: ${checked}`, `checked: ${commit}`))
  }
  for (const source of ['# No metadata\n', '---\nchecked: invalid\n---\n']) {
    writeFileSync(path, source)
    assert.throws(() => recordFullKnowledgeCommit(path, commit), /metadata/)
    assert.equal(readFileSync(path, 'utf8'), source)
  }
  assert.throws(() => recordFullKnowledgeCommit(path, 'a'.repeat(7)), /full commit/)
})

test('owner preparation preserves strict full-SHA knowledge metadata after touch', async t => {
  const f = fixture(t), pkg = read(join(f.owner, 'package.json'))
  pkg.scripts['kb:check'] = 'check'; pkg.scripts['kb:index'] = 'index'
  put(join(f.owner, 'package.json'), pkg)
  mkdirSync(join(f.owner, 'docs/kb'), { recursive: true })
  const topic = `---\ntitle: Release\nchecked: ${'a'.repeat(40)}\nareas:\n  - package.json\n---\n# Release\n`
  writeFileSync(join(f.owner, 'docs/kb/release.md'), topic)
  f.git(f.owner, 'add', '.'); f.git(f.owner, 'commit', '-m', 'Strict knowledge contract')
  f.plan.applications[0].changes.dev = f.git(f.owner, 'rev-parse', 'HEAD')
  const journal = createJournal(f.plan, { apps: [] }, f.repository)
  let touched = false
  const adapter = concreteAdapter({ ...f, run: (binary, args, cwd, options) => {
    if (binary === 'npx' && args.includes('touch')) {
      touched = true
      writeFileSync(join(cwd, 'docs/kb/release.md'), topic.replace('a'.repeat(40), f.git(cwd, 'rev-parse', '--short', 'HEAD')))
      return ''
    }
    if (touched && binary === 'npm' && args.join(' ') === 'run kb:check') {
      assert.match(readFileSync(join(cwd, 'docs/kb/release.md'), 'utf8'), /^checked: [a-f0-9]{40}$/m)
    }
    return f.run(binary, args, cwd, options)
  } })
  await adapter('prepare', journal.owners[0], journal)
  assert.equal(touched, true)
  const cwd = join(f.directory, journal.id, 'owner-0')
  assert.equal(readFileSync(join(cwd, 'docs/kb/release.md'), 'utf8'), topic.replace('a'.repeat(40), f.git(cwd, 'rev-parse', 'HEAD^')))
  assert.equal(f.git(cwd, 'status', '--porcelain'), '')
})

test('selected owners only need their own readiness', () => {
  const row = { application: 'a', repository: 'acme/a', changes: { ahead: true, dev: 'd'.repeat(40), main: 'm'.repeat(40) }, release: { matchesPinnedCommit: true }, proposedVersion: '1.0.1', pinnedVersion: '1.0.0', pinnedCommit: 'a'.repeat(40) }
  const stale = { ...row, application: 'x', repository: 'acme/x', error: 'Published tag does not match pinned commit' }
  const ok = { docker: { ok: true }, token: { ok: true }, worktrees: { ok: true } }
  const plan = { ready: false, prerequisites: ok, core: { count: 1 }, applications: [row, stale] }
  assert.equal(createJournal(plan, { apps: ['a'], deploy: false }, '.').owners.length, 1)
  // The message names the application and the reason: a job log often shows only its last lines.
  assert.throws(() => createJournal(plan, { apps: ['x'] }, '.'), {
    message: 'Release plan blocked: x: Published tag does not match pinned commit; run plan --json for prerequisites'
  })
  assert.throws(() => createJournal(plan, { apps: [] }, '.'), /blocked/)
  assert.throws(() => createJournal({ ...plan, prerequisites: { ...ok, worktrees: { ok: false } } }, { apps: ['a'] }, '.'), /blocked/)
  assert.throws(() => createJournal({ ...plan, core: null }, { apps: ['a'] }, '.'), /blocked/)
})

test('--apps core reports all blockers without leaking plan details or unrelated owner errors', () => {
  const options = { apps: ['core'], fromDev: true }
  const failed = { ok: false, detail: 'GH_TOKEN=secret-token' }
  const plan = {
    ready: false, core: null, errors: ['secret-error'],
    prerequisites: { token: failed, docker: { ok: true }, worktrees: failed, dependencies: failed },
    applications: [{ application: 'x', repository: 'acme/x', error: 'secret-owner-error' }]
  }
  assert.throws(() => createJournal(plan, options, '.'), {
    message: 'Release plan blocked: token, worktrees, dependencies, missing core; run plan --json for prerequisites'
  })
  plan.prerequisites = { docker: { ok: true } }
  assert.throws(() => createJournal(plan, options, '.'), {
    message: 'Release plan blocked: missing core; run plan --json for prerequisites'
  })
  plan.core = { count: 1 }
  assert.deepEqual(createJournal(plan, options, '.').owners, [])
  plan.prerequisites.docker = failed
  assert.throws(() => createJournal(plan, options, '.'), {
    message: 'Release plan blocked: docker; run plan --json for prerequisites'
  })
})

test('run arguments, owner selection, shared aliases and pinned-only publication', () => {
  assert.deepEqual(parseRunArgs(['--apps', 'a,b', '--deploy']), { apps: ['a', 'b'], deploy: true, fromDev: false, noTests: false, resume: undefined })
  for (const args of [['--resume', '../escape'], ['--resume', 'x', '--deploy'], ['--unknown'], ['--apps']]) assert.throws(() => parseRunArgs(args))
  const row = { application: 'a', repository: 'acme/a', changes: { ahead: false }, release: { matchesPinnedCommit: false }, pinnedVersion: '1.0.0', pinnedCommit: 'a'.repeat(40) }
  const plan = { ready: true, core: { count: 0 }, applications: [row, { ...row, application: 'b' }] }
  const journal = createJournal(plan, { apps: ['a'], deploy: false }, '.')
  assert.equal(journal.owners.length, 1); assert.deepEqual(journal.owners[0].applications, ['a', 'b'])
  assert.equal(journal.owners[0].bump, false)
  assert.throws(() => createJournal(plan, { apps: ['missing'] }, '.'))
  assert.throws(() => createJournal({ ...plan, ready: false }, { apps: [] }, '.'))
})

test('concrete adapters execute fixture owner and Core repositories, APIs, pins and deploy', async t => {
  const f = fixture(t), journal = createJournal(f.plan, { apps: [], deploy: true }, f.repository)
  const adapter = concreteAdapter(f)
  await executeJournal(journal, f.directory, async (...args) => {
    const result = await adapter(...args)
    if (args[0] === 'health') {
      const ownerDir = join(f.directory, journal.id, 'owner-0'), coreDir = join(f.directory, journal.id, 'core')
      assert.equal(read(join(ownerDir, 'package.json')).version, '1.0.1')
      assert.equal(read(join(ownerDir, 'apps/server/package.json')).version, '1.0.1')
      assert.equal(f.git(f.owner, 'rev-parse', 'dev'), f.git(f.owner, 'rev-parse', 'main'))
      const pin = read(join(coreDir, 'deploy/tools.lock.json')).tools.identity
      assert.equal(pin.commit, journal.results['owner-0-verify'].commit)
      assert.match(readFileSync(join(coreDir, 'docker-compose.yml'), 'utf8'), new RegExp(pin.commit))
      assert.match(readFileSync(join(coreDir, 'docs/kb/deploy.md'), 'utf8'), /1.0.1/)
    }
    return result
  })
  assert.equal(journal.status, 'completed')
  assert.equal(existsSync(join(f.directory, journal.id)), false)
  assert.ok(f.calls.some(call => call.args?.includes('--package-lock-only')))
  assert.ok(!f.calls.some(call => call.args?.includes('--workspaces')))
  assert.ok(f.calls.some(call => call.args?.join(' ') === 'run gate'))
  const clones = f.calls.filter(call => call.binary === 'git' && call.args[0] === 'clone')
  assert.ok(clones.length && clones.every(call => call.args.includes('--filter=blob:none')))
  for (const call of f.calls.filter(call => call.config)) assert.equal(existsSync(call.config), false)
  assert.ok(!readFileSync(join(f.directory, journal.id + '.json'), 'utf8').includes('secret'))
  const count = f.calls.length
  await executeJournal(journal, f.directory, adapter)
  assert.equal(f.calls.length, count)
})

test('resume persists every successful boundary and retries only the failed step', async t => {
  const f = fixture(t, false), template = createJournal(f.plan, { apps: [], deploy: true }, f.repository)
  const names = ['prepare', 'gate', 'merge', 'sync', 'publish', 'verify', 'pin', 'coreGate', 'coreMerge', 'preflight', 'branch', 'deploy', 'health']
  for (const [index, failure] of names.entries()) {
    const journal = { ...structuredClone(template), id: `resume-${index}` }, calls = []
    await assert.rejects(executeJournal(journal, f.directory, async action => {
      calls.push(action); if (action === failure) throw Error('private error'); return action
    }), new RegExp(`stopped at .*${failure}`))
    const disk = read(join(f.directory, journal.id + '.json'))
    assert.equal(disk.status, 'failed'); assert.equal(Object.keys(disk.results).length, index)
    await executeJournal(disk, f.directory, async action => { calls.push(action); return action })
    assert.deepEqual(calls, [...names.slice(0, index + 1), ...names.slice(index)])
    assert.equal(disk.status, 'completed')
  }
})

test('publication failure removes Docker credentials and resumes concrete execution', async t => {
  const f = fixture(t), journal = createJournal(f.plan, { apps: [], deploy: false }, f.repository)
  f.failPublish(true)
  await assert.rejects(executeJournal(journal, f.directory, concreteAdapter(f)), /owner-0-publish/)
  for (const call of f.calls.filter(call => call.config)) assert.equal(existsSync(call.config), false)
  assert.equal(f.calls.filter(call => call.method === 'PUT').length, 1)
  f.failPublish(false)
  await executeJournal(read(join(f.directory, journal.id + '.json')), f.directory, concreteAdapter(f))
  assert.equal(f.calls.filter(call => call.url?.endsWith('/deploy')).length, 0)
})

for (const scenario of ['index', 'source', 'mixed', 'generator failure']) {
  test(`Core refresh before the resumed gate handles ${scenario} without republishing`, async t => {
    const f = fixture(t), journal = createJournal(f.plan, { apps: [], fromDev: true }, f.repository)
    const core = join(f.directory, journal.id, 'core')
    const index = 'docs/kb/README.md'
    let generations = 0
    const adapter = concreteAdapter({ ...f, run: (binary, args, cwd, options) => {
      if (cwd === core && binary === 'npm' && args.join(' ') === 'run kb:index') {
        generations++
        if (generations > 1 && scenario === 'generator failure') throw Error('index generation failed')
        const topics = ['deploy.md', 'concurrent.md'].map(name => join(cwd, 'docs/kb', name))
        writeFileSync(join(cwd, index), topics.filter(file => existsSync(file)).map(file => readFileSync(file, 'utf8')).join(''))
      }
      return f.run(binary, args, cwd, options)
    } })
    await assert.rejects(executeJournal(journal, f.directory, async (...args) => {
      if (args[0] === 'coreGate') throw Error('pause before gate')
      return adapter(...args)
    }), /pause before gate/)
    const pin = journal.results.pin
    const pinTopic = f.git(core, 'show', pin + ':docs/kb/deploy.md')
    f.git(f.repository, 'checkout', 'dev')
    writeFileSync(join(f.repository, 'docs/kb/concurrent.md'), 'new topic\n')
    if (scenario !== 'source') writeFileSync(join(f.repository, index), 'dev index\n')
    if (scenario === 'source' || scenario === 'mixed') writeFileSync(join(f.repository, 'docker-compose.yml'), 'concurrent image\n')
    f.git(f.repository, 'add', '.')
    f.git(f.repository, 'commit', '-m', 'advance dev before gate')
    const dev = f.git(f.repository, 'rev-parse', 'HEAD')
    f.git(f.repository, 'checkout', '--detach')

    const resumed = read(join(f.directory, journal.id + '.json'))
    const actions = []
    const result = executeJournal(resumed, f.directory, async (...args) => {
      actions.push(args[0])
      return adapter(...args)
    })
    if (scenario === 'index') {
      await result
      assert.equal(f.git(f.repository, 'rev-parse', 'dev^'), dev)
      assert.equal(f.git(f.repository, 'rev-parse', 'dev'), resumed.results.pin)
      assert.equal(f.git(f.repository, 'show', 'dev:' + index), pinTopic + '\nnew topic')
      assert.equal(generations, 2)
      assert.equal(actions.filter(action => action === 'corePush').length, 1)
    } else {
      await assert.rejects(result, scenario === 'generator failure' ? /index generation failed/ : /coreGate/)
      assert.equal(generations, scenario === 'generator failure' ? 2 : 1)
      assert.equal(resumed.results.pin, pin)
      assert.equal(f.git(f.repository, 'rev-parse', 'dev'), dev)
      assert.equal(f.git(core, 'rev-parse', 'HEAD'), pin)
      assert.equal(f.git(core, 'status', '--porcelain'), '')
      assert.equal(existsSync(join(core, '.git/rebase-merge')), false)
      assert.deepEqual(actions, ['coreGate'])
    }
    assert.equal(actions.includes('publish'), false)
    assert.equal(actions.includes('pin'), false)
    assert.equal(f.calls.filter(call => call.args?.includes('--source')).length, 1)
  })
}

test('resume refreshes the Core pin onto current dev and removes unreferenced untracked vendor archives before the gate', async t => {
  const f = fixture(t), journal = createJournal(f.plan, { apps: [], deploy: false, fromDev: true }, f.repository)
  const logs = [], adapter = concreteAdapter({ ...f, log: message => logs.push(message) })
  let interrupted = false
  await assert.rejects(executeJournal(journal, f.directory, async (...args) => {
    if (args[0] === 'coreGate' && !interrupted) { interrupted = true; throw Error('operator interruption') }
    return adapter(...args)
  }), /coreGate/)

  const oldPin = journal.results.pin
  f.git(f.repository, 'checkout', 'dev')
  const pkg = read(join(f.repository, 'package.json'))
  pkg.refreshed = true
  put(join(f.repository, 'package.json'), pkg)
  f.git(f.repository, 'add', 'package.json'); f.git(f.repository, 'commit', '-m', 'concurrent Core UI pin')
  const currentDev = f.git(f.repository, 'rev-parse', 'HEAD')
  f.git(f.repository, 'checkout', '--detach')

  const core = join(f.directory, journal.id, 'core')
  mkdirSync(join(core, 'vendor'), { recursive: true })
  writeFileSync(join(core, 'vendor/obsolete.tgz'), 'old archive')
  const resumed = read(join(f.directory, journal.id + '.json'))
  await executeJournal(resumed, f.directory, async (...args) => {
    const result = await adapter(...args)
    if (args[0] === 'branch') {
      assert.equal(f.git(core, 'merge-base', '--is-ancestor', currentDev, resumed.results.pin), '')
      assert.equal(existsSync(join(core, 'vendor/obsolete.tgz')), false)
    }
    return result
  })

  assert.notEqual(resumed.results.pin, oldPin)
  assert.ok(logs.some(message => message.includes('dependencies reinstall required') && message.includes('vendor archives removed 1')))
  assert.ok(f.calls.some(call => call.binary === 'npm' && call.cwd === core && call.args.join(' ') === 'ci'))
})

for (const fromDev of [false, true]) test(`lost responses reconcile without duplicate side effects (fromDev=${fromDev})`, async t => {
  const f = fixture(t), journal = createJournal(f.plan, { apps: [], deploy: true, fromDev }, f.repository), adapter = concreteAdapter(f)
  for (const failure of ['prepare', 'gate', ...(fromDev ? ['push'] : ['merge', 'sync']), 'publish', 'verify', 'pin', 'coreGate', fromDev ? 'corePush' : 'coreMerge', 'preflight', 'branch', 'deploy', 'health']) {
    await assert.rejects(executeJournal(journal, f.directory, async (...args) => {
      const result = await adapter(...args)
      if (args[0] === failure) throw Error('connection lost after acceptance')
      return result
    }), /stopped/)
  }
  await executeJournal(journal, f.directory, adapter)
  assert.equal(f.calls.filter(call => call.url?.endsWith('/branches') && call.method === 'POST').length, 1)
  assert.equal(f.calls.filter(call => call.url?.endsWith('/deploy') && call.method === 'POST').length, 1)
  // The deployment waited for the preparation record instead of mistaking it for a deployment.
  assert.ok(f.calls.filter(call => call.url?.endsWith('/preparation')).length >= 2)
})

test('preflight retries a timeout and branch listing outage before creating one branch', async t => {
  const f = fixture(t), journal = createJournal(f.plan, { apps: [], fromDev: true }, f.repository)
  const delays = [], logs = []
  let checks = 0, lists = 0
  f.env.RELEASE_CENTER_AGENT_ID = 'agent/1'
  const adapter = concreteAdapter({ ...f, log: line => { if (line.includes('preflight GET')) logs.push(line) },
    sleep: async ms => delays.push(ms),
    fetcher: async (url, init) => {
      if (url.endsWith('/preflight?agentId=agent%2F1') && ++checks === 1)
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      if (url.endsWith('/branches') && init.method === 'GET' && ++lists === 1)
        return Response.json({ message: 'unavailable' }, { status: 503 })
      return f.fetcher(url, init)
    } })
  await executeJournal(journal, f.directory, adapter)
  assert.equal(checks, 3)
  assert.deepEqual(delays, [1000, 1000])
  assert.match(logs[0], /preflight GET \/preflight attempt 1\/3: Release API HTTP unavailable: .*timeout.*Retrying in 1000ms/)
  assert.match(logs[1], /preflight GET \/branches attempt 1\/3: Release API HTTP 503/)
  assert.equal(f.calls.filter(c => c.url?.endsWith('/branches') && c.method === 'POST').length, 1)
})

test('exhausted preflight timeouts preserve checkpoints for --resume without republishing', async t => {
  const f = fixture(t), journal = createJournal(f.plan, { apps: [], fromDev: true }, f.repository)
  const delays = []
  let attempts = 0
  const adapter = concreteAdapter({ ...f, sleep: async ms => delays.push(ms), log: () => {},
    fetcher: async (url, init) => {
      if (url.endsWith('/preflight')) {
        attempts++
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      }
      return f.fetcher(url, init)
    } })
  await assert.rejects(executeJournal(journal, f.directory, adapter), /stopped at preflight.*--resume/)
  assert.equal(attempts, 3)
  assert.deepEqual(delays, [1000, 2000])
  assert.ok(!f.calls.some(c => c.url?.endsWith('/branches')))
  const { resume } = parseRunArgs(['--resume', journal.id])
  const disk = read(join(f.directory, resume + '.json'))
  assert.equal(disk.pending, 'preflight')
  assert.match(disk.error, /preflight GET \/preflight attempt 3\/3: Release API HTTP unavailable: .*timeout/)
  assert.ok(!Object.hasOwn(disk.results, 'preflight'))
  assert.ok(Object.hasOwn(disk.results, 'owner-0-verify'))
  assert.ok(Object.hasOwn(disk.results, 'corePush'))
  const actions = [], resumed = concreteAdapter(f)
  await executeJournal(disk, f.directory, async (...args) => {
    actions.push(args[0])
    return resumed(...args)
  })
  assert.deepEqual(actions, ['preflight', 'branch'])
  assert.equal(disk.status, 'completed')
  assert.equal(f.calls.filter(c => c.args?.includes('--source')).length, 1)
  assert.equal(f.calls.filter(c => c.url?.endsWith('/branches') && c.method === 'POST').length, 1)
})

test('preflight blocks branch creation, and an active journal lock blocks execution', async t => {
  const f = fixture(t), journal = createJournal(f.plan, { apps: [], deploy: false }, f.repository)
  f.failPreflight(true)
  await assert.rejects(executeJournal(journal, f.directory, concreteAdapter(f)), /preflight blocked/)
  assert.equal(f.calls.filter(call => call.url?.endsWith('/preflight')).length, 1)
  assert.equal(f.calls.filter(call => call.url?.endsWith('/branches') && call.method === 'POST').length, 0)
  writeFileSync(join(f.directory, journal.id + '.json.lock'), '')
  await assert.rejects(executeJournal(journal, f.directory, () => assert.fail('locked')), /EEXIST/)
})

test('from-dev arguments and resume retain the mode at every boundary', async t => {
  assert.equal(parseRunArgs(['--from-dev', '--apps', 'identity', '--deploy']).fromDev, true)
  assert.throws(() => parseRunArgs(['--resume', 'id', '--from-dev']), /journal/)
  const f = fixture(t, false), template = createJournal(f.plan, { apps: [], fromDev: true, deploy: true }, f.repository)
  const names = ['prepare', 'gate', 'push', 'publish', 'verify', 'pin', 'coreGate', 'corePush', 'preflight', 'branch', 'deploy', 'health']
  for (const [index, failure] of names.entries()) {
    const journal = { ...structuredClone(template), id: `fast-resume-${index}` }, calls = []
    await assert.rejects(executeJournal(journal, f.directory, action => {
      calls.push(action); if (action === failure) throw Error('interrupted'); return action
    }), /stopped/)
    const disk = read(join(f.directory, journal.id + '.json'))
    assert.equal(disk.fromDev, true)
    await executeJournal(disk, f.directory, action => { calls.push(action); return action })
    assert.deepEqual(calls, [...names.slice(0, index + 1), ...names.slice(index)])
  }
})

for (const gate of ['gate:quick', 'affected-check', 'gate']) {
  test(`from-dev publishes dev without main PRs using owner ${gate}`, async t => {
    const f = fixture(t), pkg = read(join(f.owner, 'package.json'))
    pkg.scripts = { [gate]: 'true' }
    put(join(f.owner, 'package.json'), pkg)
    f.git(f.owner, 'add', '.'); f.git(f.owner, 'commit', '--allow-empty', '-m', 'gate setup')
    f.git(f.owner, 'branch', '-f', 'dev', 'HEAD')
    f.plan.applications[0].changes.dev = f.git(f.owner, 'rev-parse', 'HEAD')
    const main = [f.owner, f.repository].map(dir => f.git(dir, 'rev-parse', 'main'))
    const journal = createJournal(f.plan, { apps: ['identity'], fromDev: true, deploy: true }, f.repository)
    await executeJournal(journal, f.directory, concreteAdapter(f))
    assert.deepEqual([f.owner, f.repository].map(dir => f.git(dir, 'rev-parse', 'main')), main)
    assert.equal(f.calls.some(call => call.url?.includes('/pulls')), false)
    assert.equal(journal.results['owner-0-publish'], f.git(f.owner, 'rev-parse', 'dev'))
    assert.equal(journal.results.pin, f.git(f.repository, 'rev-parse', 'dev'))
    const command = ['run', gate, ...(gate === 'gate:quick' ? ['--', '--base', f.plan.applications[0].pinnedCommit] : [])].join(' ')
    assert.ok(f.calls.some(call => call.cwd?.endsWith('/owner-0') && call.args?.join(' ') === command))
    assert.ok(f.calls.some(call => call.cwd?.endsWith('/core') && call.args?.join(' ') === 'run gate:quick -- --base origin/main'))
    assert.equal(f.calls.some(call => call.args?.includes('gate:release')), false)
    if (gate !== 'gate') assert.equal(f.calls.some(call => call.args?.join(' ') === 'run gate'), false)
    assert.deepEqual(f.calls.find(call => call.url?.endsWith('/branches') && call.method === 'POST').body,
      { branch: 'release/1.0.1', baseBranch: 'dev', fast: true })
  })
}

test('from-dev owner rebase rechecks the new commit and resumes a failed gate', async t => {
  const f = fixture(t), journal = createJournal(f.plan, { apps: [], fromDev: true }, f.repository)
  let moved = false, failGate = true, concurrent, original
  const adapter = concreteAdapter({ ...f, run: (binary, args, cwd, options) => {
    if (moved && failGate && binary === 'npm' && cwd.endsWith('/owner-0') && args.join(' ') === 'run gate') throw Error('owner rebase gate failed')
    if (!moved && binary === 'git' && args[0] === 'push' && cwd.endsWith('/owner-0')) {
      moved = true; original = journal.results['owner-0-prepare']
      f.git(f.owner, 'checkout', 'dev')
      writeFileSync(join(f.owner, 'concurrent'), 'concurrent owner change')
      f.git(f.owner, 'add', '.'); f.git(f.owner, 'commit', '-m', 'concurrent owner')
      concurrent = f.git(f.owner, 'rev-parse', 'HEAD')
      f.git(f.owner, 'checkout', '--detach')
    }
    return f.run(binary, args, cwd, options)
  } })
  await assert.rejects(executeJournal(journal, f.directory, adapter), /owner rebase gate failed/)
  const disk = read(join(f.directory, journal.id + '.json'))
  assert.notEqual(disk.results['owner-0-prepare'], original)
  assert.equal(Object.hasOwn(disk.results, 'owner-0-gate'), false)
  assert.equal(f.git(f.owner, 'rev-parse', 'dev'), concurrent)
  failGate = false
  await executeJournal(disk, f.directory, adapter)
  assert.equal(disk.results['owner-0-publish'], f.git(f.owner, 'rev-parse', 'dev'))
  assert.equal(f.git(f.owner, 'merge-base', '--is-ancestor', concurrent, 'dev'), '')
})

test('operator resume requires a failed branch snapshot and never repeats owner actions', async t => {
  const f = fixture(t), project = 'project'
  const journal = createJournal(f.plan, { apps: [], fromDev: true, deploy: false }, f.repository)
  journal.target = { project }
  const adapter = concreteAdapter(f)
  await assert.rejects(executeJournal(journal, f.directory, async (...args) => {
    if (args[0] === 'branch') throw Error('timeout')
    return adapter(...args)
  }), /stopped at branch/)
  const file = join(f.directory, journal.id + '.json')
  const actions = []
  const resume = (snapshot, id = project) => executeJournal(snapshot, f.directory, async (...args) => {
    actions.push(args[0])
    return adapter(...args)
  }, id)
  await assert.rejects(resume(journal, 'foreign'), /project_mismatch/)
  for (const change of [{ deploy: true }, { status: 'completed' }, { pending: 'pin' }, { fromDev: false }]) {
    const unsafe = { ...journal, ...change }
    put(file, unsafe)
    await assert.rejects(resume(unsafe), /not_resumable/)
  }
  const incomplete = structuredClone(journal)
  delete incomplete.results['owner-0-publish']
  put(file, incomplete)
  await assert.rejects(resume(incomplete), /incomplete_checkpoints/)
  put(file, journal)
  const stale = read(file)
  await resume(journal)
  await assert.rejects(resume(stale), /journal_changed/)
  assert.deepEqual(actions, ['branch'])
  assert.equal(read(file).status, 'completed')
})

for (const outcome of ['created', 'absent', 'delayed', 'wrong SHA', 'wrong fast']) {
  test(`from-dev reconciles a timed-out branch POST: ${outcome}`, async t => {
    const f = fixture(t), journal = createJournal(f.plan, { apps: [], fromDev: true, deploy: true }, f.repository)
    let posts = 0, checks = 0
    const adapter = concreteAdapter({ ...f, fetcher: async (url, init) => {
      if (url.endsWith('/branches')) {
        if (init.method === 'POST' && ++posts === 1) {
          if (outcome !== 'absent') await f.fetcher(url, init)
          throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
        }
        if (posts && init.method === 'GET') {
          checks++
          if (outcome === 'delayed' && checks === 1) return Response.json([])
          const branches = await (await f.fetcher(url, init)).json()
          if (outcome === 'wrong SHA') branches[0].sha = 'different'
          if (outcome === 'wrong fast') branches[0].fast = false
          return Response.json({ branches })
        }
      }
      return f.fetcher(url, init)
    } })
    const run = executeJournal(journal, f.directory, adapter)
    const deployments = () => f.calls.filter(c => c.url?.endsWith('/deploy')).length
    if (outcome === 'created') {
      await run
      assert.equal(journal.results.branch.id, 'preparation')
      assert.equal(journal.results.branch.sha, journal.results.pin)
      assert.equal(deployments(), 1)
    } else {
      const missing = outcome === 'absent' || outcome === 'delayed'
      await assert.rejects(run, missing ? /branch not found.*timeout/ :
        outcome === 'wrong SHA' ? /provenance mismatch/ : /did not confirm fast/)
      const disk = read(join(f.directory, journal.id + '.json'))
      assert.equal(disk.pending, 'branch')
      assert.doesNotMatch(disk.error, /rejected|fastReleaseTestCommand|disabled/)
      assert.equal(deployments(), 0)
      if (missing) {
        assert.equal(posts, 1)
        assert.equal(checks, 1)
        await executeJournal(disk, f.directory, adapter)
        assert.equal(deployments(), 1)
      }
    }
    assert.equal(posts, outcome === 'absent' ? 2 : 1)
    assert.equal(checks, outcome === 'delayed' ? 2 : posts)
    assert.equal(f.calls.filter(c => c.args?.includes('--source')).length, 1)
  })
}

for (const failure of ['disabled', 'unknown', 'ignored', 'moved']) {
  test(`from-dev stops on Release Center ${failure} without deployment or full fallback`, async t => {
    const f = fixture(t), journal = createJournal(f.plan, { apps: [], fromDev: true, deploy: true }, f.repository)
    const adapter = concreteAdapter({ ...f, fetcher: async (url, init) => {
      if (url.endsWith('/branches') && init.method === 'POST') {
        if (failure === 'disabled') return Response.json({ error: 'fast_release_disabled' }, { status: 400 })
        if (failure === 'unknown') return Response.json({ message: 'Unknown field fast' }, { status: 400 })
        if (failure === 'ignored') return Response.json({ branch: 'release/1.0.1' })
      }
      return f.fetcher(url, init)
    } })
    await assert.rejects(executeJournal(journal, f.directory, async (...args) => {
      if (failure === 'moved' && args[0] === 'branch') {
        f.git(f.repository, 'checkout', 'dev')
        writeFileSync(join(f.repository, 'late-change'), 'late')
        f.git(f.repository, 'add', '.'); f.git(f.repository, 'commit', '-m', 'late dev change')
        f.git(f.repository, 'checkout', '--detach')
      }
      return adapter(...args)
    }), failure === 'disabled' ? /rejected: .*fast_release_disabled.*fastReleaseTestCommand/ : failure === 'unknown' ? /rejected: .*Unknown field fast/ : failure === 'ignored' ? /did not confirm fast/ : /dev moved after gate/)
    assert.equal(f.calls.some(call => call.url?.endsWith('/deploy')), false)
    assert.equal(f.calls.some(call => call.url?.includes('/pulls')), false)
  })
}

test('Core release stops before branch creation when Make contracts drift', async t => {
  const f = fixture(t)
  seedMake(f.repository, f.plan.applications[0].pinnedCommit)
  const path = join(f.repository, 'vendor/owner-artifacts.json')
  const inventory = read(path)
  inventory.packages[1].version = '0.9.9'
  put(path, inventory)
  f.git(f.repository, 'add', '.')
  f.git(f.repository, 'commit', '-m', 'Mismatched contracts')
  f.plan.core.dev = f.git(f.repository, 'rev-parse', 'HEAD')
  f.git(f.repository, 'branch', '-f', 'dev', f.plan.core.dev)
  const journal = createJournal(f.plan, { apps: ['core'], fromDev: true, noTests: true }, f.repository)
  await assert.rejects(executeJournal(journal, f.directory, concreteAdapter(f)),
    /@sislexa\/make@1\.0\.0.*@voicechat\/make-contracts@0\.9\.9/)
  assert.ok(!f.calls.some(c => c.method === 'POST' && c.url.endsWith('/branches')))
})

for (const app of ['make', 'identity']) test(`Core frontend pin with --apps ${app}`, async t => {
  const f = fixture(t, true, app)
  seedMake(f.repository, f.plan.applications[0].pinnedCommit)
  f.git(f.repository, 'add', '.')
  f.git(f.repository, 'commit', '-m', 'Existing Make frontend')
  f.plan.core.dev = f.git(f.repository, 'rev-parse', 'HEAD')
  f.git(f.repository, 'branch', '-f', 'dev', f.plan.core.dev)
  const journal = createJournal(f.plan, { apps: [app], fromDev: true }, f.repository)
  const adapter = concreteAdapter(f)
  await executeJournal(journal, f.directory, async (action, ...args) => {
    const result = await adapter(action, ...args)
    if (action === 'branch') checkPins()
    return result
  })

  function checkPins() {
    const core = join(f.directory, journal.id, 'core')
    const apply = f.calls.findIndex(c => c.args?.includes('scripts/release-composition.mjs'))
    const publish = f.calls.findIndex(c => c.args?.join(' ') === 'run vendor:publish')
    const gate = f.calls.findIndex(c => c.cwd === core && c.args.includes('gate:quick'))
    const branch = f.calls.findIndex(c => c.method === 'POST' && c.url.endsWith('/branches'))
    const files = ['package.json', 'apps/server/package.json', 'package-lock.json', 'vendor/owner-artifacts.json', 'dependency-snapshots.json']
    if (app !== 'make') {
      assert.equal(apply, -1)
      assert.equal(publish, -1)
      assert.equal(f.git(core, 'diff', '--name-only', f.plan.core.dev, 'HEAD', '--', ...files), '')
      return
    }
    assert.ok(apply >= 0 && apply < publish && publish < gate && gate < branch)
    const commit = journal.results['owner-0-publish']
    const lock = read(join(core, 'package-lock.json')).packages
    for (const name of [makeName, contractsName]) {
      const bytes = readFileSync(join(f.directory, name.split('/')[1] + '.tgz'))
      const pkg = releasePackage(bytes, { name, version: '1.0.1' })
      const manifests = files.slice(0, 2)
      if (name === contractsName) manifests.push('packages/shared/package.json')
      for (const file of manifests) assert.equal(read(join(core, file)).dependencies[name], vendorUrl + pkg.asset)
      assert.equal(lock[''].dependencies[name], vendorUrl + pkg.asset)
      assert.deepEqual(lock[`node_modules/${name}`], {
        version: pkg.version, resolved: vendorUrl + pkg.asset, integrity: pkg.integrity,
        ...(name === makeName ? { peerDependencies: { [contractsName]: pkg.version } } : {})
      })
      for (const file of files.slice(3)) {
        const row = read(join(core, file)).packages.find(row => row.name === name)
        assert.equal(row.commit, commit)
        assert.equal(row.version, pkg.version)
        assert.equal(row.asset, pkg.asset)
        assert.equal(row.sha256, pkg.sha256)
      }
      assert.deepEqual(readFileSync(join(core, 'vendor', pkg.asset)), bytes)
    }
    assert.equal(f.git(core, 'diff', '--name-only', f.plan.core.dev, 'HEAD', '--', 'packages/shared/package.json'), 'packages/shared/package.json')
    assert.equal(f.git(core, 'ls-files', 'vendor/*.tgz'), '')
  }
})

for (const fail of [false, true]) test(`parallel owner releases combine Core pins${fail ? ' after resume' : ''}`, async t => {
  const f = fixture(t, true, 'core-ui'), other = fixture(t, true, 'make')
  // Share credentials only inside the fixtures, just as the real adapter does.
  other.env.GH_TOKEN = f.env.GH_TOKEN
  const pins = read(join(f.repository, 'deploy/tools.lock.json'))
  Object.assign(pins.tools, read(join(other.repository, 'deploy/tools.lock.json')).tools)
  seedMake(f.repository, pins.tools.make.commit)
  put(join(f.repository, 'deploy/tools.lock.json'), pins)
  writeFileSync(join(f.repository, 'docker-compose.yml'), readFileSync(join(other.repository, 'docker-compose.yml')))
  f.git(f.repository, 'add', '.'); f.git(f.repository, 'commit', '-m', 'Both owners')
  f.plan.core.dev = f.git(f.repository, 'rev-parse', 'HEAD')
  f.git(f.repository, 'branch', '-f', 'dev', f.plan.core.dev)
  f.plan.applications.push(...other.plan.applications)
  let journal = createJournal(f.plan, { apps: ['core-ui', 'make'], fromDev: true }, f.repository)
  let failOnce = fail, arrivals = 0, release
  const barrier = new Promise(resolve => { release = resolve })
  const adapter = concreteAdapter({ ...f,
    run: async (binary, args, cwd, options) => {
      // Neither owner gate can finish before the other has started.
      if (binary === 'npm' && args.join(' ') === 'run gate' && /owner-[01]$/.test(cwd)) {
        if (++arrivals === 2) release()
        await barrier
      }
      const target = /(?:owner|publish)-1$/.test(cwd) || /(?:owner|publish)-1$/.test(args.at(-1)) ? other : f
      return target.run(binary, args, cwd, options)
    },
    fetcher: (url, init) => url.includes('/sislex/make/') || url.includes('/assets/make')
      ? other.fetcher(url, init) : f.fetcher(url, init)
  })
  const calls = []
  const checked = async (action, owner, state, context) => {
    calls.push([action, owner?.repository, context.retry])
    if (action === 'verify' && owner.repository === 'sislex/make' && failOnce) {
      // Allow the other owner to finish verification before the failure.
      while (!state.results['owner-0-verify']) await new Promise(resolve => setTimeout(resolve, 1))
      failOnce = false
      throw Error('make verification unavailable')
    }
    const result = await adapter(action, owner, state, context)
    if (action === 'branch') {
      const core = join(f.directory, journal.id, 'core')
      const updated = read(join(core, 'deploy/tools.lock.json')).tools
      assert.equal(updated['core-ui'].commit, journal.results['owner-0-publish'])
      assert.equal(updated.make.commit, journal.results['owner-1-publish'])
      assert.equal(f.git(core, 'rev-list', '--count', `${f.plan.core.dev}..HEAD`), '1')
    }
    return result
  }
  if (fail) {
    await assert.rejects(executeJournal(journal, f.directory, checked), /make verification unavailable/)
    journal = read(join(f.directory, journal.id + '.json'))
    assert.ok(journal.results['owner-0-verify'])
    assert.equal(journal.ownerPending[1], 'owner-1-verify')
    assert.equal(calls.some(([action]) => action === 'pin'), false)
  }
  await executeJournal(journal, f.directory, checked)
  assert.equal(journal.status, 'completed')
  for (const action of ['pin', 'coreGate', 'corePush', 'branch'])
    assert.equal(calls.filter(([name]) => name === action).length, 1)
  assert.equal(calls.filter(([action, owner]) => action === 'publish' && owner === 'sislex/core-ui').length, 1)
  if (fail) assert.ok(calls.some(([action, owner, retry]) => action === 'verify' && owner === 'sislex/make' && retry))
  assert.equal(f.calls.filter(c => c.binary === 'npm' && c.cwd.endsWith('/core') && c.args.includes('gate:quick')).length, 1)
})

test('owner failure drains in-flight work, retains its checkpoint and resumes legacy pending', async t => {
  const f = fixture(t, false)
  f.plan.applications.push({ ...f.plan.applications[0], application: 'make', repository: 'sislex/make' })
  const journal = createJournal(f.plan, { apps: [] }, f.repository)
  journal.pending = 'owner-0-prepare' // A journal written by the sequential runner.
  let finish, started
  const running = new Promise(resolve => { started = resolve })
  const blocked = new Promise(resolve => { finish = resolve })
  const seen = []
  const result = executeJournal(journal, f.directory, async (action, owner, state, { retry }) => {
    seen.push([action, owner.repository, retry])
    if (owner === state.owners[0]) {
      await running
      throw Error('first owner failed')
    }
    started()
    await blocked
    return 'prepared'
  })
  const failed = assert.rejects(result, /first owner failed/)
  await running
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(journal.status, 'failed')
  assert.ok(existsSync(join(f.directory, journal.id + '.json.lock')))
  const disk = read(join(f.directory, journal.id + '.json'))
  assert.deepEqual(disk.ownerPending, { 0: 'owner-0-prepare', 1: 'owner-1-prepare' })
  finish()
  await failed
  assert.equal(seen.length, 2)
  assert.equal(seen[0][2], true)
  assert.equal(journal.results['owner-1-prepare'], 'prepared')
  assert.equal(existsSync(join(f.directory, journal.id + '.json.lock')), false)
  const resumed = read(join(f.directory, journal.id + '.json'))
  const retries = []
  await executeJournal(resumed, f.directory, async (action, owner, state, { retry }) => {
    if (action === 'prepare') retries.push([owner.repository, retry])
  })
  assert.deepEqual(retries, [['sislex/identity', true]])
  assert.equal(resumed.status, 'completed')
})

test('async command execution overlaps child processes and redacts failures', async t => {
  const f = fixture(t, false)
  const script = `const fs = require('node:fs'); fs.writeFileSync(process.argv[1], 'ready');
    const timer = setInterval(() => { if (fs.existsSync(process.argv[2])) { clearInterval(timer); console.log('done') } }, 10)`
  const a = join(f.directory, 'a'), b = join(f.directory, 'b')
  assert.deepEqual(await Promise.all([
    executeAsync(process.execPath, ['-e', script, a, b], f.directory, { timeout: 5000 }),
    executeAsync(process.execPath, ['-e', script, b, a], f.directory, { timeout: 5000 })
  ]), ['done', 'done'])
  const secret = randomUUID()
  await assert.rejects(executeAsync(process.execPath, ['-e', 'console.error(process.env.GH_TOKEN); process.exit(7)'],
    f.directory, { env: { GH_TOKEN: secret } }), error => /exit code 7/.test(error.message) && !error.message.includes(secret))
})

test('Desktop remains excluded, including resumed journals', async t => {
  const f = fixture(t, false)
  f.plan.applications.push({ ...f.plan.applications[0], application: 'desktop', repository: 'sislex/desktop' })
  assert.throws(() => createJournal(f.plan, { apps: ['desktop'] }, f.repository), /frozen/)
  const journal = createJournal(f.plan, { apps: [] }, f.repository)
  assert.equal(journal.owners.length, 1)
  journal.owners[0].applications.push('desktop')
  await assert.rejects(executeJournal(journal, f.directory, () => assert.fail('must not execute')), /frozen/)
})

test('owners with a set-version script bump their own lockstep versions', () => {
  assert.deepEqual(ownerVersionCommand({ scripts: { 'set-version': 'node scripts/set-version.mjs' } }, '1.8.1'),
    ['npm', ['run', 'set-version', '--', '1.8.1']])
  assert.equal(ownerVersionCommand({ scripts: { test: 'vitest' } }, '1.8.1'), null)
  assert.equal(ownerVersionCommand({}, '1.8.1'), null)
})

test('partial clone checkout retries a promisor failure three times', async t => {
  const f = fixture(t)
  const journal = createJournal(f.plan, { apps: [] }, f.repository)
  const pauses = []
  let calls = 0
  const adapter = concreteAdapter({ ...f, sleep: async ms => { pauses.push(ms) },
    run(binary, args, ...rest) {
      if (binary === 'git' && args[0] === 'checkout' && args[1] === '--detach') {
        calls++
        throw Error('fatal: could not fetch ef4a3183 from promisor remote')
      }
      return f.run(binary, args, ...rest)
    } })
  await assert.rejects(executeJournal(journal, f.directory, adapter), /promisor remote/)
  assert.equal(calls, 4)
  assert.deepEqual(pauses, [20000, 20000, 20000])
})

test('GIT_NETWORK_FAILURE matches transient GitHub failures only', () => {
  for (const message of [
    "fatal: unable to access 'https://github.com/sislex/voiceAIChat/': Recv failure: Operation timed out",
    'fatal: could not fetch ef4a3183 from promisor remote',
    'Failed to connect to github.com port 443 after 130765 ms: Connection timed out',
  ]) assert.match(message, GIT_NETWORK_FAILURE)
  for (const message of ["error: pathspec 'x' did not match any file(s) known to git", 'fatal: Not possible to fast-forward, aborting.'])
    assert.doesNotMatch(message, GIT_NETWORK_FAILURE)
})
