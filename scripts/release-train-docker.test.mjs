import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { cleanupDocker, oldImageTags, recordPush, withReleaseDocker, withTrainDaemon } from './release-train-docker.mjs'

for (const scenario of ['off', 'already running', 'start fails', 'build fails', 'container', 'build', 'buildx']) {
  test('release daemon: ' + scenario, async () => {
    const calls = []
    let running = scenario === 'already running'
    const run = (bin, args) => {
      const key = bin + ' ' + args[0]
      calls.push(key)
      if (key === 'docker info') {
        if (!running) throw Error('offline')
        return 'daemon'
      }
      if (key === 'colima list') return '{"name":"default","status":"Stopped"}'
      if (key === 'colima start') {
        if (scenario === 'start fails') throw Error('failed to start')
        running = true
      }
      if (key === 'docker context') return 'unix:///Users/test/.colima/default/docker.sock'
      if (key === 'docker ps' && scenario === 'container') return 'abc'
      if (bin === 'ps' && scenario === 'build') return 'docker buildx build .'
      if (key === 'docker buildx' && scenario === 'buildx') return 'Running'
      return ''
    }
    const events = []
    const job = withTrainDaemon(async () => {
      calls.push('publish')
      if (scenario === 'build fails') throw Error('build failed')
    }, run, event => events.push(event), '')

    if (scenario.endsWith('fails')) await assert.rejects(job, /failed/)
    else await job
    if (scenario === 'start fails') assert.deepEqual(events, ['RELEASE docker starting', 'RELEASE docker failed'])
    assert.equal(calls.includes('publish'), scenario !== 'start fails')
    assert.equal(calls.includes('colima start'), scenario !== 'already running')
    assert.equal(calls.includes('colima stop'), ['off', 'build fails'].includes(scenario))
  })
}

const api = 'ghcr.io/sislex/api', worker = 'ghcr.io/sislex/worker'
const image = (Repository, ID, Tag = ID) => ({ Repository, ID, Tag })

test('keep the newest two distinct images per repository, aliases and running images', () => {
  const images = [
    image(api, '5'), image(worker, '4'), image(api, '5', 'latest'), image(api, '4'),
    image(worker, '3'), image(api, '3'), image(api, '2'), image(worker, '2'),
    image(api, '1', '<none>'), image(api + '-other', '1')
  ]
  const running = new Set(['3'])
  assert.deepEqual(oldImageTags(api, images, running), [api + ':2'])
  assert.deepEqual(oldImageTags(worker, images, running), [worker + ':2'])
  assert.deepEqual(oldImageTags(api, images.slice(0, 4), running), [])
})

test('order by creation time across time zones even with shuffled output', () => {
  const images = ['11:00:00 +0200 EET', '10:00:00 +0000 UTC', '12:00:00 +0000 UTC']
    .map((time, index) => ({ ...image(api, String(index)), CreatedAt: '2026-12-17 ' + time }))
  assert.deepEqual(oldImageTags(api, images, new Set()), [api + ':0'])
})

test('inspect container IDs, remove only unused tags and continue pruning after errors', () => {
  const calls = [], errors = []
  cleanupDocker([api, api], (binary, args) => {
    calls.push([binary, ...args].join(' '))
    if (args.includes('builder')) throw Error('prune failed')
    switch (args[0]) {
      case 'context': return 'unix:///Users/build/.colima/default/docker.sock'
      case 'ps': return 'container'
      case 'container': if (args[1] === 'inspect') return 'running'
        break
      case 'image': if (args[1] === 'ls') return ['4', '3', 'running', '1']
        .map(id => JSON.stringify(image(api, id))).join('\n')
        break
    }
    return ''
  }, 'darwin', error => errors.push(error.message))
  assert.deepEqual(errors, ['prune failed'])
  assert.deepEqual(calls.slice(4), [
    'docker image rm ' + api + ':1',
    'docker --host unix:///Users/build/.colima/default/docker.sock builder prune -f --keep-storage 10GB',
    'docker --host unix:///Users/build/.colima/default/docker.sock container prune -f',
    'docker --host unix:///Users/build/.colima/default/docker.sock image prune -f',
    'colima ssh -- sudo fstrim -a'
  ])
})

for (const endpoint of [
  'unix:///Users/dev/.docker/run/docker.sock',
  'unix:///var/run/docker.sock',
  'unix:///Users/dev/.colima/other/docker.sock',
  'unix:///Users/dev/.colima/default/docker.sock.backup'
]) {
  test('only remove old release tags on ' + endpoint, () => {
    const calls = []
    cleanupDocker([api, 'ghcr.io/other/app'], (binary, args) => {
      calls.push([binary, ...args].join(' '))
      if (args[0] === 'context') return endpoint
      if (args[0] === 'ps') return 'container'
      if (args[0] === 'container') return 'running'
      if (args[1] === 'ls') return [
        image(api, '4'), image(api, '3'), image(api, 'running'), image(worker, '2'), image(api, '1')
      ].map(row => JSON.stringify(row)).join('\n')
      return ''
    }, 'darwin', assert.fail)
    assert.deepEqual(calls, [
      'docker context inspect --format {{.Endpoints.docker.Host}}',
      'docker ps -q --no-trunc',
      'docker container inspect --format {{.Image}} container',
      'docker image ls --no-trunc --format {{json .}} ' + api,
      'docker image rm ' + api + ':1'
    ])
  })
}

test('skip remote Docker and fail closed on missing container inventory', () => {
  for (const endpoint of ['ssh://remote', 'unix:///var/run/docker.sock']) {
    const calls = []
    cleanupDocker([api], (binary, args) => {
      calls.push(args[0])
      if (args[0] === 'ps') throw Error('unavailable')
      return endpoint
    }, 'darwin', () => {})
    assert.deepEqual(calls, endpoint.startsWith('ssh') ? ['context'] : ['context', 'ps'])
  }
})

test('hold a shared lock through cleanup and retain successful pushes on partial failure', async t => {
  const home = mkdtempSync(join(tmpdir(), 'train-lock-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const cleaned = []
  let competing
  await assert.rejects(withReleaseDocker(async file => {
    recordPush(file, api)
    await assert.rejects(withReleaseDocker(assert.fail, home, assert.fail), { code: 'EEXIST' })
    recordPush(file, worker)
    throw Error('later publish failed')
  }, home, repositories => {
    cleaned.push(...repositories)
    competing = withReleaseDocker(assert.fail, home, assert.fail)
  }), /later publish failed/)
  await assert.rejects(competing, { code: 'EEXIST' })
  assert.deepEqual(cleaned, [api, worker])
  await withReleaseDocker(() => {}, home, () => { throw Error('cleanup failed') })
})
