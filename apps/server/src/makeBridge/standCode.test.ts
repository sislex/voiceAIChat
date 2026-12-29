import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseStandCode, standCodeScript, type StandCodeInput } from './standCode.js'

let root: string
const put = (name: string, text: string) => { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text) }
const run = (input: StandCodeInput) => {
  const { script, env } = standCodeScript(input)
  return parseStandCode(execFileSync('/bin/sh', ['-c', script], { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8' }))!
}
const task = 'В src/web-ui покажи подробности лимита'

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'stand-code-')))
  put('src/web-ui/src/Quota.tsx', "import { a } from './a'\nexport function Quota() {\n  return <p className=\"quota-line\">Остаток лимита</p>\n}\n")
  put('src/web-ui/src/quota.css', '.quota-line { color: red; }\n')
  put('src/web-ui/src/Quota.test.tsx', "import { it } from 'vitest'\nit('shows', () => {\n  screen('Остаток лимита')\n})\n")
  put('src/web-ui/src/crlf.ts', 'const one = 1\r\nconst two = 2\r\n')
  put('src/api/src/quota.ts', '// лимита\nexport const quota = 1\n')
  for (const repo of ['web-ui', 'api']) execFileSync('git', ['init', '-q'], { cwd: join(root, 'src', repo) })
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('code of a stand', () => {
  it('maps only the repository the task names', () => {
    const named = run({ op: 'map', task })
    expect(named.hits).toContain('src/web-ui/src/Quota.tsx:3')
    expect(named.tree).not.toContain('src/api')
    expect(run({ op: 'map', task: 'Покажи подробности лимита' }).tree).toContain('src/api/src/: quota.ts')
  })

  it('sees every repository of a large stand and puts names from code first', () => {
    const extra = Array.from({ length: 12 }, (_, i) => `r${String(i).padStart(2, '0')}-extra`)
    try {
      for (const name of [...extra, 'zcore']) {
        put(`src/${name}/a.ts`, name === 'zcore' ? "register('quota_load', run)\n" : `// подробности лимита одного повтора ${'и текста '.repeat(200)}\n`)
        execFileSync('git', ['init', '-q'], { cwd: join(root, 'src', name) })
      }
      const { hits, tree } = run({ op: 'map', task: 'Инструмент quota_load повторяет подробности лимита одного текста' })
      expect(hits!.split('\n')[0]).toContain('src/zcore/a.ts:1')
      expect(tree).toContain('src/zcore/: a.ts')
    } finally { for (const name of [...extra, 'zcore']) rmSync(join(root, 'src', name), { recursive: true, force: true }) }
  })

  it('shows the chosen files and the matches of patterns', () => {
    const { text, files } = run({ op: 'look', task, files: ['src/web-ui/src/Quota.tsx', '../../etc/passwd'], patterns: ['quota-line|nothing', '(a+)+$'] })
    expect(files).toEqual(['src/web-ui/src/Quota.tsx'])
    expect(text).toContain('src/web-ui/src/quota.css:1 .quota-line')
  })

  it('adds styles and the nearest test to the named places', () => {
    const { files, text } = run({ op: 'cut', task, places: [{ path: 'src/web-ui/src/Quota.tsx', from: 3, to: 3 }], texts: ['Остаток лимита'], missing: [] })
    expect(files).toEqual(['src/web-ui/src/Quota.tsx', 'src/web-ui/src/quota.css', 'src/web-ui/src/Quota.test.tsx'])
    expect(text).toContain("screen('Остаток лимита')")
  })

  it('returns the places an editor asks for', () => {
    expect(run({ op: 'look', task, files: ['Quota.tsx'], patterns: [] }).files).toEqual(['src/web-ui/src/Quota.tsx'])
    expect(run({ op: 'fetch', task, asks: ['Quota.tsx:2-3 — разметка'] }).text).toBe('=== src/web-ui/src/Quota.tsx:2-3\nexport function Quota() {\n  return <p className="quota-line">Остаток лимита</p>')
  })

  it('names the tests that mention the replaced code', () => {
    expect(run({ op: 'tests', task, files: ['src/web-ui/src/Quota.tsx'], code: 'function screen() {}' }).files).toEqual([])
    put('src/web-ui/src/other.test.ts', "it('other', () => {})\n")
    put('src/api/src/quota.test.ts', "screen('Остаток')\n")
    try {
      expect(run({ op: 'tests', task: 'лимит', files: ['src/web-ui/src/Quota.tsx'], code: 'function screen() {}' }).files).toEqual(['src/web-ui/src/Quota.test.tsx'])
    } finally { for (const name of ['web-ui/src/other.test.ts', 'api/src/quota.test.ts']) rmSync(join(root, 'src', name)) }
  })

  it('remembers the files before a turn without touching the index or the files', () => {
    const repo = join(root, 'src/kept-repo')
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.t', ...args], { cwd: repo, encoding: 'utf8' })
    put('src/kept-repo/a.ts', 'one\n'); put('src/kept-repo/gone.ts', 'x\n'); put('src/kept-repo/.gitignore', 'secret.txt\n')
    try {
      git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'first')
      const head = git('rev-parse', 'HEAD')
      put('src/kept-repo/a.ts', 'two\n'); put('src/kept-repo/new file.ts', 'new\n'); put('src/kept-repo/secret.txt', 'key'); put('src/kept-repo/big.bin', 'x'.repeat(2_000_001))
      rmSync(join(repo, 'gone.ts'))
      const status = git('status', '--porcelain')
      const { done, bad } = run({ op: 'keep', turn: 'turn-0001' })
      expect(done).toContain('src/kept-repo')
      // A repository without a commit has nothing to return to.
      expect(bad!.map(item => item.path)).toContain('src/api')
      expect(git('ls-tree', '-r', '--name-only', 'refs/sislexa/turns/turn-0001').trim().split('\n')).toEqual(['.gitignore', 'a.ts', 'new file.ts'])
      expect(git('show', 'refs/sislexa/turns/turn-0001:a.ts')).toBe('two\n')
      expect(git('status', '--porcelain')).toBe(status)
      expect(git('rev-parse', 'HEAD')).toBe(head)
      expect(run({ op: 'keep', turn: '../../heads/main' }).error).toBe('invalid_turn')
    } finally { rmSync(repo, { recursive: true, force: true }) }
  })

  it('repeats a turn in a separate copy and tells what each side changed', () => {
    const repo = join(root, 'src/copy-repo'), id = '11111111-2222-4333-8444-555555555555'
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.t', ...args], { cwd, encoding: 'utf8' })
    put('src/copy-repo/a.ts', 'one\n'); put('src/copy-repo/.gitignore', 'node_modules\n'); put('src/copy-repo/packages/lib/index.js', 'lib\n')
    put('src/copy-repo/node_modules/dep/index.js', 'dep\n'); mkdirSync(join(repo, 'node_modules/@own')); symlinkSync('../../packages/lib', join(repo, 'node_modules/@own/lib'))
    const home = process.env.HOME
    process.env.HOME = join(root, 'home'); mkdirSync(process.env.HOME, { recursive: true })
    try {
      git(repo, 'init', '-q'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'first')
      put('src/copy-repo/a.ts', 'dirty\n')
      run({ op: 'keep', turn: 'turn-0002' })
      put('src/copy-repo/a.ts', 'answer\n'); put('src/copy-repo/b.ts', 'b\n')
      run({ op: 'keep', turn: 'turn-0002-after' })
      put('src/copy-repo/a.ts', 'later\n')
      const { folder, error } = run({ op: 'copy', turn: 'turn-0002', id })
      expect(error).toBeUndefined()
      const copy = join(folder!, 'src/copy-repo')
      expect(readFileSync(join(copy, 'a.ts'), 'utf8')).toBe('dirty\n')
      expect(git(copy, 'status', '--porcelain')).toBe(' M a.ts\n')
      expect(existsSync(join(copy, 'b.ts'))).toBe(false)
      expect(readFileSync(join(copy, 'node_modules/dep/index.js'), 'utf8')).toBe('dep\n')
      expect(realpathSync(join(copy, 'node_modules/@own/lib'))).toBe(join(copy, 'packages/lib'))
      writeFileSync(join(copy, 'a.ts'), 'attempt\n')
      const inCopy = (input: StandCodeInput) => { const { script, env } = standCodeScript(input); return parseStandCode(execFileSync('/bin/sh', ['-c', script], { cwd: folder, env: { ...process.env, ...env }, encoding: 'utf8' }))! }
      const attempt = inCopy({ op: 'changes', turn: 'turn-0002' })
      expect(attempt.changes).toEqual([{ path: 'src/copy-repo/a.ts', status: 'M', added: 1, removed: 1 }])
      expect(attempt.text).toContain('-dirty\n+attempt')
      // Later edits of the user are not taken for the work of the answer.
      const answer = run({ op: 'changes', turn: 'turn-0002', until: 'turn-0002-after' })
      expect(answer.changes!.map(item => [item.path, item.status])).toEqual([['src/copy-repo/a.ts', 'M'], ['src/copy-repo/b.ts', 'A']])
      expect(answer.text).toContain('+answer')
      expect(run({ op: 'changes', turn: 'turn-9999' }).error).toBe('no_files')
      expect(run({ op: 'copy', turn: 'turn-9999', id: id.replace('1', '2') }).error).toBe('no_files')
      expect(run({ op: 'drop', id: '../../..' }).error).toBe('invalid_copy')
      expect(run({ op: 'drop', id }).error).toBeUndefined()
      expect(existsSync(folder!)).toBe(false)
      expect(existsSync(join(repo, 'node_modules/dep/index.js'))).toBe(true)
      expect(readFileSync(join(repo, 'a.ts'), 'utf8')).toBe('later\n')
    } finally { process.env.HOME = home; rmSync(repo, { recursive: true, force: true }); rmSync(join(root, 'home'), { recursive: true, force: true }) }
  })

  it('shows what changed in the files of a change after it', () => {
    const name = 'src/web-ui/src/kept.ts'
    put(name, 'const one = 1\n')
    try {
      expect(run({ op: 'since', key: 'c1' }).error).toBe('no_mark')
      expect(run({ op: 'mark', key: 'c1', files: [name, 'src/web-ui/src/Quota.tsx', '../../etc/passwd'] }).error).toBeUndefined()
      expect(run({ op: 'since', key: 'c1' })).toEqual({ files: [], text: '' })
      put(name, 'const one = 2\n')
      const { files, text } = run({ op: 'since', key: 'c1' })
      expect(files).toEqual([name])
      expect(text).toMatch(/=== src\/web-ui\/src\/kept\.ts\n@@[^]*-const one = 1\n\+const one = 2/)
      expect(run({ op: 'since', key: 'c2' }).error).toBe('no_mark')
    } finally { rmSync(join(root, name)) }
  })

  it('finds the names inside a phrase', () => {
    expect(run({ op: 'fetch', task, asks: ["разметка с классом 'quota-line' в клиенте"] }).text).toContain('src/web-ui/src/Quota.tsx')
  })

  it('replaces every occurrence only when the block asks for it', () => {
    put('src/web-ui/src/names.ts', 'old\nkeep\nold\n')
    expect(run({ op: 'apply', edits: [{ path: 'src/web-ui/src/names.ts', find: 'old\n', put: '$&new\n' }] }).bad?.[0]?.why).toBe('найдено раз: 2')
    expect(run({ op: 'apply', edits: [{ path: 'src/web-ui/src/names.ts', find: 'old\n', put: '$&new\n', all: true }, { path: 'src/web-ui/src/names.ts', find: 'absent', put: '', all: true }] })).toMatchObject({
      done: ['src/web-ui/src/names.ts'], bad: [{ why: 'найдено раз: 0' }] })
    expect(readFileSync(join(root, 'src/web-ui/src/names.ts'), 'utf8')).toBe('$&new\nkeep\n$&new\n')
    rmSync(join(root, 'src/web-ui/src/names.ts'))
  })

  it('applies exact blocks and reports the rest', () => {
    symlinkSync(tmpdir(), join(root, 'out'))
    const result = run({ op: 'apply', edits: [
      { path: 'src/web-ui/src/crlf.ts', find: 'const two = 2\n', put: 'const two = $&\n' },
      { path: 'src/web-ui/src/new.ts', find: '', put: 'export {}\n' },
      { path: 'src/web-ui/src/crlf.ts', find: 'const', put: 'let' },
      { path: '../escape.ts', find: '', put: 'x' },
      { path: 'out/escape.ts', find: '', put: 'x' },
      { path: 'src/web-ui/.git/hooks/pre-commit', find: '', put: 'x' }
    ] })
    expect(result.done).toEqual(['src/web-ui/src/crlf.ts', 'src/web-ui/src/new.ts'])
    expect(result.bad?.map(item => item.why)).toEqual(['найдено раз: 2', 'путь вне стенда', 'путь вне стенда', 'путь вне стенда'])
    expect(readFileSync(join(root, 'src/web-ui/src/crlf.ts'), 'utf8')).toBe('const one = 1\r\nconst two = $&\r\n')
    expect(existsSync(join(root, 'src/web-ui/.git/hooks/pre-commit'))).toBe(false)
  })
})
