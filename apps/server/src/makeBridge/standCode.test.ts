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
