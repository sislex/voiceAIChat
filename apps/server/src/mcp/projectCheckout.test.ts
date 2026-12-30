import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MachinesService } from '../machines/service.js'
import { inProjectCheckout, repositoryAccount } from './projectCheckout.js'

describe('repositoryAccount', () => {
  it.each([
    ['https://github.com/sislex/voiceAIChat.git', 'github.com/sislex'],
    ['https://user@github.com/Sislex/core', 'github.com/sislex'],
    ['git@github.com:sislex/core.git', 'github.com/sislex'],
    ['ssh://git@github.com:22/sislex/core.git', 'github.com/sislex'],
    ['/srv/git/core.git', null], ['https://github.com/sislex', null], ['', null], [null, null]
  ])('%s → %s', (url, account) => expect(repositoryAccount(url)).toBe(account))
})

describe('inProjectCheckout', () => {
  let dir: string
  const commands: string[] = []
  // The command runs in a real shell: the rule is about what the machine answers.
  const machine = {
    exec: (_id: string, command: string) => {
      commands.push(command)
      return new Promise(done => execFile('sh', ['-c', command], (error, stdout) =>
        done({ exitCode: error ? 1 : 0, output: stdout, timedOut: false })))
    }
  } as unknown as MachinesService
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, stdio: 'pipe' })
  const repo = (name: string, origin: string) => {
    const path = join(dir, name)
    mkdirSync(join(path, 'src'), { recursive: true })
    writeFileSync(join(path, 'src', 'a.ts'), 'OLD')
    git(path, 'init', '-q')
    git(path, 'remote', 'add', 'origin', origin)
    git(path, 'add', '.')
    git(path, 'commit', '-qm', 'a')
    return path
  }
  const allowed = (path: string) => inProjectCheckout(machine, 'a1', path, 'github.com/sislex')

  beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'checkout-'))); commands.length = 0 })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('accepts clones and worktrees of the project account, including a file that does not exist yet', async () => {
    const core = repo("core's", 'https://github.com/sislex/core.git')
    git(core, 'worktree', 'add', '-q', join(dir, 'copy'))
    for (const path of [core, join(core, 'src/a.ts'), join(dir, 'copy/src/a.ts'), join(dir, 'copy/new/deep/b.ts')])
      expect(await allowed(path), path).toBe(true)
  })

  it('refuses foreign repositories, ordinary folders, links and Git data', async () => {
    const core = repo('core', 'https://github.com/sislex/core.git')
    const foreign = repo('foreign', 'https://github.com/other/core.git')
    writeFileSync(join(dir, 'secret'), 'x')
    symlinkSync(join(dir, 'secret'), join(core, 'link'))
    symlinkSync(foreign, join(core, 'out'))
    for (const path of [join(foreign, 'src/a.ts'), join(dir, 'secret'), join(core, 'link'), join(core, 'out/src/a.ts'), join(core, '.git/config')])
      expect(await allowed(path), path).toBe(false)
  })

  it('refuses unsafe paths without asking the machine', async () => {
    for (const path of ['src/a.ts', '/repo/../etc/a', '/repo/.GIT/hooks/a', 'C:\\repo\\.git\\config', '/repo/a\nb'])
      expect(await allowed(path)).toBe(false)
    expect(commands).toEqual([])
  })
})
