import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { withVitestLimit } from './taskVitest.js'

const print = 'echo "$VITEST_MAX_THREADS $VITEST_MIN_THREADS $VITEST_MAX_FORKS $VITEST_MIN_FORKS"'

for (const shell of ['/bin/bash', '/bin/zsh', '/bin/sh', '/bin/dash']) {
  it.skipIf(!existsSync(shell))(`runs task commands with Vitest limits in ${shell}`, () => {
    const cwd = mkdtempSync(join(tmpdir(), 'task-vitest-'))
    function run(command = print, env = {}, status = 0) {
      const result = spawnSync(shell, ['-ec', withVitestLimit(command, 4)], {
        cwd, encoding: 'utf8', env: { PATH: process.env.PATH, ...env }
      })
      expect(result.stderr).toBe('')
      expect(result.status).toBe(status)
      return result.stdout
    }
    try {
      expect(run('true')).toBe('')
      expect(run()).toBe('4 1 4 1\n')
      expect(run(print, { VITEST_MAX_FORKS: '2' })).toBe('2 1 2 1\n')
      writeFileSync(join(cwd, 'vitest.config.ts'), 'export default { test: { maxWorkers: integration ? 1 : 4 } }')
      expect(run()).toBe('4 1 4 1\n')
      expect(run('printf executed')).toBe('executed')
      expect(run('true --maxWorkers=2 && ' + print)).toBe('2 1 2 1\n')
      const workspace = join(cwd, 'apps', 'example')
      mkdirSync(workspace, { recursive: true })
      writeFileSync(join(workspace, 'vitest.config.ts'), 'export default { test: { maxWorkers: 3 } }')
      expect(run()).toBe('3 1 3 1\n')
      const failingScan = 'echo "executed:$VITEST_MAX_THREADS:$VITEST_MIN_THREADS:$VITEST_MAX_FORKS:$VITEST_MIN_FORKS"; exit 7'
      expect(run(failingScan, { PATH: cwd }, 7)).toBe('executed::::\n')
      writeFileSync(join(cwd, 'awk'), '#!/bin/sh\necho 1\nexit 1\n', { mode: 0o755 })
      expect(run(failingScan, { PATH: cwd + ':' + process.env.PATH }, 7)).toBe('executed::::\n')
    } finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })
}

it('leaves the command untouched without a known budget', () => {
  expect(withVitestLimit(print, undefined)).toBe(print)
})
