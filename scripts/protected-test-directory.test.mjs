import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { createProtectedTestDirectory, protectedTemporaryBase } from './protected-test-directory.mjs'

test('protected fixtures use the sislexa home or the delivery attempt tmp', () => {
  assert.equal(protectedTemporaryBase({ env: {}, home: '/home/test' }), '/home/test/.sislexa/tmp')
  assert.equal(protectedTemporaryBase({ env: { SISLEXA_HOME: '/custom' } }), '/custom/tmp')
  assert.equal(protectedTemporaryBase({ env: { SISLEXA_HOME: '/custom', DELIVERY_ATTEMPT_ROOT: '/attempt' } }), '/attempt/tmp')
})

for (const prefix of ['.delivery-fence-test-', '.ui-delivery-test-']) {
  test(prefix + ' cleans old interrupted fixtures but preserves fresh and unrelated entries', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'protected-fixture-test-')))
    const env = { SISLEXA_HOME: join(root, 'sislexa') }
    const options = { env }
    try {
      // Kill the creator before it can clean up, as with an interrupted tooling run.
      const source = `
        import { createProtectedTestDirectory } from ${JSON.stringify(new URL('./protected-test-directory.mjs', import.meta.url).href)}
        import { writeFileSync } from 'node:fs'
        const directory = createProtectedTestDirectory(${JSON.stringify(prefix)}, ${JSON.stringify(options)})
        writeFileSync(directory + '/fence.json', '{}')
        process.stdout.write(directory, () => process.kill(process.pid, 'SIGKILL'))
      `
      const child = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8' })
      assert.equal(child.signal, 'SIGKILL', child.stderr)
      const abandoned = child.stdout
      const base = join(env.SISLEXA_HOME, 'tmp')
      assert.equal(dirname(abandoned), base)
      assert.equal(lstatSync(abandoned).mode & 0o777, 0o700)
      assert.equal(lstatSync(base).mode & 0o777, 0o700)
      const fresh = createProtectedTestDirectory(prefix, options)
      assert.ok(existsSync(abandoned), 'recent interrupted fixture is retained for an hour')
      const old = new Date(Date.now() - 3_600_000 - 10_000)
      utimesSync(abandoned, old, old)
      const unrelated = join(base, 'other-test-ABC123')
      mkdirSync(unrelated)
      utimesSync(unrelated, old, old)
      const file = join(base, prefix + 'FILE12')
      writeFileSync(file, 'keep')
      utimesSync(file, old, old)
      const link = join(base, prefix + 'LINK12')
      symlinkSync(unrelated, link)
      const next = createProtectedTestDirectory(prefix, options)
      assert.equal(existsSync(abandoned), false)
      for (const path of [fresh, unrelated, file, link, next]) assert.ok(existsSync(path), path)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
}
