import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { keepBundledAssets } from './keptAssets.js'
import { registerBrowserUi } from './routes.js'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'kept-assets-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))
const bundle = (name: string, chunk: string) => {
  const directory = join(root, name)
  mkdirSync(join(directory, 'assets'), { recursive: true })
  writeFileSync(join(directory, 'index.html'), name)
  writeFileSync(join(directory, 'assets', chunk), name)
  return directory
}

it('serves lazy chunks of the previous release to a tab opened before the update', async () => {
  const data = join(root, 'data')
  const first = Fastify()
  await registerBrowserUi(first, bundle('old', 'TurnStages-old.js'), data)
  await vi.waitFor(() => expect(existsSync(join(data, 'bundled-assets', 'TurnStages-old.js'))).toBe(true))
  await first.close()
  const app = Fastify()
  await registerBrowserUi(app, bundle('new', 'TurnStages-new.js'), data)
  const old = await app.inject('/assets/TurnStages-old.js')
  expect([old.statusCode, old.body, old.headers['content-type']]).toEqual([200, 'old', expect.stringContaining('javascript')])
  expect((await app.inject('/assets/TurnStages-new.js')).body).toBe('new')
  expect((await app.inject('/assets/missing.js')).statusCode).toBe(404)
  expect((await app.inject('/assets/..%2Factive.json')).statusCode).toBe(404)
  await app.close()
})
it('drops a chunk two weeks after its last release', async () => {
  const kept = join(root, 'kept'), day = 86_400_000
  await keepBundledAssets(bundle('old', 'a.js'), kept, 0)
  await keepBundledAssets(bundle('new', 'b.js'), kept, 13 * day)
  expect(readFileSync(join(kept, 'a.js'), 'utf8')).toBe('old')
  await keepBundledAssets(join(root, 'new'), kept, 15 * day)
  expect(existsSync(join(kept, 'a.js'))).toBe(false)
  expect(existsSync(join(kept, 'b.js'))).toBe(true)
})
