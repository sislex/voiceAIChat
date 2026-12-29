import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'

const PROGRAM = fileURLToPath(new URL('./standCheck.cjs', import.meta.url))
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

it.skipIf(process.platform === 'win32')('leaves no test processes behind when the check itself is killed', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'stand-check-'))), pids = join(root, 'pids')
  try {
    mkdirSync(join(root, 'node_modules/vitest'), { recursive: true })
    writeFileSync(join(root, 'package.json'), '{"name":"a"}')
    writeFileSync(join(root, 'a.ts'), 'export const a = 1\n')
    // Like the real runner: a main process with a worker that never ends.
    writeFileSync(join(root, 'node_modules/vitest/vitest.mjs'), `import { fork } from 'node:child_process'
import { appendFileSync } from 'node:fs'
appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n')
if (process.argv[2] !== 'worker') fork(process.argv[1], ['worker'])
setInterval(() => {}, 1000)
`)
    execFileSync('git', ['init', '-q'], { cwd: root })
    const check = spawn(process.execPath, [PROGRAM], { cwd: root, stdio: 'ignore', env: { ...process.env, VC_CHECK_INPUT: JSON.stringify({ files: ['a.ts'], checks: ['tests'], limitMs: 60_000 }) } })
    const started = () => existsSync(pids) ? readFileSync(pids, 'utf8').trim().split('\n').map(Number) : []
    await vi.waitFor(() => expect(started()).toHaveLength(2), { timeout: 10_000 })
    expect(started().every(alive)).toBe(true)
    check.kill('SIGKILL')
    await vi.waitFor(() => expect(started().filter(alive)).toEqual([]), { timeout: 10_000 })
  } finally { rmSync(root, { recursive: true, force: true }) }
}, 30_000)
