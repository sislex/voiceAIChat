import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { sislexaRoot } from './sislexa-paths.mjs'

export function protectedTemporaryBase({ env = process.env, home } = {}) {
  return join(env.DELIVERY_ATTEMPT_ROOT || sislexaRoot({ env, home }), 'tmp')
}

/** Private fixtures must have protected ancestors, outside the candidate checkout. */
export function createProtectedTestDirectory(prefix, options = {}) {
  if (!['.delivery-fence-test-', '.ui-delivery-test-'].includes(prefix)) {
    throw new Error('Unknown protected fixture prefix')
  }
  const base = protectedTemporaryBase(options)
  mkdirSync(base, { recursive: true, mode: 0o700 })
  chmodSync(base, 0o700)
  const cutoff = Date.now() - 60 * 60 * 1000
  for (const name of readdirSync(base)) {
    if (!name.startsWith(prefix) || !/^[a-zA-Z0-9]{6}$/.test(name.slice(prefix.length))) continue
    const path = join(base, name)
    try {
      const stat = lstatSync(path)
      if (stat.isDirectory() && stat.mtimeMs < cutoff) rmSync(path, { recursive: true, force: true })
    } catch (error) {
      // Another test process may have cleaned the same stale fixture.
      if (error.code !== 'ENOENT') throw error
    }
  }
  const directory = mkdtempSync(join(base, prefix))
  chmodSync(directory, 0o700)
  return realpathSync(directory)
}
