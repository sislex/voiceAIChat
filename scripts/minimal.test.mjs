import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { COMPONENTS, main, workspaceOf } from './minimal.mjs'

test('workspace defaults to ~/sislexa-dev and follows --workspace in both forms', () => {
  assert.equal(workspaceOf([], '/home/u'), join('/home/u', 'sislexa-dev'))
  assert.equal(workspaceOf(['--workspace', '/tmp/ws'], '/home/u'), resolve('/tmp/ws'))
  assert.equal(workspaceOf(['--detach', '--workspace=/tmp/ws2'], '/home/u'), resolve('/tmp/ws2'))
})

test('dev clones every component the public dev build runs from', () => {
  assert.deepEqual(Object.keys(COMPONENTS).sort(), ['billing', 'identity', 'sislexa-core-ui', 'storage'])
  for (const url of Object.values(COMPONENTS)) assert.match(url, /^https:\/\/github\.com\/sislex\/[a-z-]+\.git$/)
})

test('unknown modes print usage instead of running anything', () => {
  assert.equal(main(['deploy']), 2)
  assert.equal(main([]), 2)
})
