import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve, posix, win32 } from 'node:path'
import { indexPath } from './search.mjs'
import { tmpdir } from 'node:os'
import { loadConfig, packageDirectories } from './config.mjs'
test('index paths use forward slashes on Windows and POSIX', () => {
  for (const [paths, root] of [[win32, 'C:/repo'], [posix, '/repo']]) {
    const kb = paths.join(root, 'docs', 'kb')
    const file = paths.join(kb, 'nested', 'widget.md')
    assert.equal(indexPath(kb, file, paths), 'nested/widget.md')
    assert.equal(indexPath(root, file, paths), 'docs/kb/nested/widget.md')
  }
})

const core = resolve(import.meta.dirname, '../..')
const cli = join(import.meta.dirname, 'cli.mjs')
function run(cwd, command, args, status = 0) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', env: { ...process.env, VC_KB_MACHINE: 'test' } })
  assert.equal(result.status, status, `${command} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`)
  return result.stdout
}
function temp(t) {
  const root = mkdtempSync(join(process.env.DELIVERY_ATTEMPT_ROOT ? join(process.env.DELIVERY_ATTEMPT_ROOT, 'tmp') : tmpdir(), 'kb-tools-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
function write(root, path, body) {
  mkdirSync(resolve(root, path, '..'), { recursive: true })
  writeFileSync(join(root, path), body)
}
const topic = '---\ntitle: Widget\nupdated: 2000-01-01\nareas:\n  - source.txt\n---\n# Widget\nWidget frobnication instructions.\n'
test('gate renders the KB index without dirtying the checkout or replacing manual edits', t => {
  const root = temp(t)
  const index = 'docs/kb/README.md'
  write(root, index, 'previous index\n')
  write(root, 'docs/kb/widget.md', topic)
  const git = (...args) => run(root, 'git', args)
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture')
  const gate = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: root, encoding: 'utf8', env: { ...process.env, GATE_REPOSITORY_ROOT: root }
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /README\.md.*тем: 1/)
  }
  gate('index')
  assert.equal(git('status', '--porcelain'), '')
  const origin = temp(t)
  git('init', '--bare', '-q', origin)
  git('push', origin, 'HEAD:refs/heads/task')
  assert.equal(git('--git-dir', origin, 'rev-parse', 'refs/heads/task'), git('rev-parse', 'HEAD'))
  write(root, index, 'staged\n')
  git('add', index)
  write(root, index, 'manual\n')
  write(root, 'source.txt', 'user work')
  gate()
  assert.equal(git('show', ':' + index), 'staged\n')
  assert.equal(readFileSync(join(root, index), 'utf8'), 'manual\n')
  assert.equal(readFileSync(join(root, 'source.txt'), 'utf8'), 'user work')
})

test('migrate resumes after writing a review and preserves earlier baselines', t => {
  const root = temp(t)
  const path = 'docs/kb/widget.md'
  const dir = join(root, 'docs/kb/reviews/widget.md')
  const baseline = join(dir, 'baseline.json')
  const migrate = () => run(root, process.execPath, [cli, 'migrate'])
  const legacy = topic.replace('areas:', 'checked: \nareas:')
  write(root, path, legacy)
  migrate()
  const original = readFileSync(baseline, 'utf8')
  // Simulate interruption between saving the baseline and cleaning the header.
  write(root, path, legacy)
  migrate()
  assert.deepEqual(readdirSync(dir), ['baseline.json'])
  assert.equal(readFileSync(join(root, path), 'utf8'), topic.replace('updated: 2000-01-01\n', ''))

  const later = topic.replace('areas:', 'checked: abc1234\nareas:')
  write(root, path, later)
  migrate()
  const files = readdirSync(dir)
  assert.equal(files.length, 2)
  const extra = files.find(name => name !== 'baseline.json')
  assert.deepEqual(JSON.parse(readFileSync(join(dir, extra), 'utf8')), { updated: '2000-01-01', checked: 'abc1234' })
  write(root, path, later)
  migrate()
  migrate()
  assert.deepEqual(readdirSync(dir), files)
  assert.equal(readFileSync(baseline, 'utf8'), original)
  assert.equal(readFileSync(join(root, path), 'utf8'), topic.replace('updated: 2000-01-01\n', ''))
})

test('check creates the ignored Core index in a clean repository', t => {
  const root = temp(t)
  write(root, '.gitignore', '/docs/kb/README.md\n')
  write(root, 'docs/kb/widget.md', topic)
  run(root, 'git', ['init', '-q'])
  run(root, 'git', ['add', '.'])
  run(root, process.execPath, [cli, 'check'])
  assert.match(readFileSync(join(root, 'docs/kb/README.md'), 'utf8'), /Widget/)
  assert.equal(run(root, 'git', ['ls-files', '--others', '--exclude-standard']), '')
})

for (const defaults of [false, true]) test(`every subcommand: ${defaults ? 'Core without config' : 'configured module'}`, t => {
  const root = temp(t)
  if (defaults) {
    cpSync(join(core, 'docs/kb'), join(root, 'docs/kb'), { recursive: true })
    cpSync(join(core, 'AGENTS.md'), join(root, 'AGENTS.md'))
  } else write(root, 'kb.config.json', JSON.stringify({ kbDir: 'knowledge', packageGlobs: [], indexTitle: 'Module KB', logDir: 'journal', indexPath: 'navigation/INDEX.md', generatedIndexPath: 'output/search' }))
  const kb = defaults ? 'docs/kb' : 'knowledge'
  const index = defaults ? 'docs/kb/README.md' : 'navigation/INDEX.md'
  const out = defaults ? 'generated/kb' : 'output/search'
  write(root, `${kb}/widget.md`, topic.replace('areas:', 'checked: \nareas:'))
  write(root, 'source.txt', 'hello')
  run(root, 'git', ['init', '-q'])
  run(root, 'git', ['add', '.'])
  run(root, 'git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture'])
  const kbRun = (...args) => run(root, process.execPath, [cli, ...args])
  kbRun('migrate')
  const receipt = kbRun('touch', 'widget').trim()
  assert.match(JSON.parse(readFileSync(join(root, receipt), 'utf8')).checked, /^[a-f0-9]{40}$/)
  assert.doesNotMatch(readFileSync(join(root, kb, 'widget.md'), 'utf8'), /^(updated|checked|verified):/m)
  assert.match(readFileSync(join(root, kb, 'widget.md'), 'utf8'), /\nareas:\n  - source.txt/ )
  kbRun('log', 'session')
  kbRun('index')
  assert.match(readFileSync(join(root, index), 'utf8'), defaults ? /База знаний voiceAIChat/ : /Module KB/)
  kbRun('check')
  if (!defaults) kbRun('check', '--strict')
  kbRun()
  kbRun('prepare')
  kbRun('verify')
  const documents = JSON.parse(readFileSync(join(root, out, 'documents.json'), 'utf8'))
  assert.ok(documents.some(d => d.title === 'Widget'))
  assert.ok(!documents.some(d => d.sourcePath === index || d.title === 'session'))
  for (const command of ['search', 'context']) {
    const hits = JSON.parse(kbRun(command, 'frobnication', '--json'))
    assert.equal(hits[0].documentId, 'widget')
    assert.deepEqual(JSON.parse(kbRun(command, 'zzzznomatchzzzz', '--json')), [])
  }
  write(root, 'source.txt', 'changed')
  assert.match(kbRun('impact'), /widget.md —/)
  run(root, process.execPath, [cli, 'unknown'], 1)
  if (!defaults) {
    write(root, `${kb}/broken.md`, '---\nupdated: 2026-01-01\n---\n[bad](missing.md)')
    run(root, process.execPath, [cli, 'check', '--strict'], 1)
    run(root, process.execPath, [cli, 'verify'], 1)
  }
})
for (const kb of ['docs/kb', 'knowledge/nested topics']) {
  for (const scenario of ['same-commit update', 'later code-only commit', 'touch-only commit']) {
    test(`freshness: ${scenario} (${kb})`, t => {
      const root = temp(t)
      if (kb !== 'docs/kb') write(root, 'kb.config.json', JSON.stringify({ kbDir: kb, packageGlobs: [] }))
      write(root, `${kb}/widget.md`, topic)
      write(root, 'source.txt', 'initial')
      run(root, 'git', ['init', '-q'])
      const commit = message => {
        run(root, 'git', ['add', '.'])
        run(root, 'git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', message])
      }
      const kbRun = (...args) => run(root, process.execPath, [cli, ...args])
      commit('fixture')
      kbRun('touch', 'widget')
      commit('initial check')
      if (scenario !== 'touch-only commit') write(root, 'source.txt', 'updated with topic')
      kbRun('touch', 'widget')
      commit(scenario)
      if (scenario === 'later code-only commit') {
        write(root, 'source.txt', 'later code change')
        // Updating another topic must not hide changes to this topic's areas.
        write(root, `${kb}/other.md`, '---\ntitle: Other\nupdated: 2000-01-01\n---\n# Other\n')
        commit('later source change')
        const output = run(root, process.execPath, [cli, 'check', '--strict'], 1)
        assert.match(output, /1 коммит\(ов\) в areas после проверенного SHA:/)
        assert.match(output, /later source change/)
      } else {
        kbRun('check', '--strict')
      }
    })
  }
}
test('package globs, empty list, validation and nested invocation', t => {
  const root = temp(t)
  write(root, 'kb.config.json', JSON.stringify({ packageGlobs: ['modules/**'] }))
  write(root, 'modules/group/a/package.json', '{}')
  assert.ok(packageDirectories(root, ['modules/**']).includes('modules/group/a'))
  assert.deepEqual(packageDirectories(root, []), [])
  assert.equal(loadConfig(join(root, 'modules/group/a')).root, root)
  assert.match(run(root, process.execPath, [cli, 'check', '--strict'], 1), /modules\/group\/a/)
  write(root, 'kb.config.json', '{"kbDir":"knowledge","packageGlobs":[]}')
  const minimal = loadConfig(root)
  assert.equal(minimal.logDir, 'knowledge/log')
  assert.equal(minimal.indexPath, 'knowledge/README.md')
  run(root, process.execPath, [cli, 'check', '--strict'])
  for (const generatedIndexPath of ['.', 'knowledge']) {
    write(root, 'kb.config.json', JSON.stringify({ kbDir: 'knowledge', generatedIndexPath }))
    run(root, process.execPath, [cli, 'prepare'], 1)
  }
  write(root, 'kb.config.json', '{"kbDir":"../outside"}')
  run(root, process.execPath, [cli, 'check'], 1)
})

test('strict stale-topic list preserves the workflow parser footer delimiter', t => {
  const root = temp(t)
  write(root, 'kb.config.json', JSON.stringify({ packageGlobs: [] }))
  for (const name of ['alpha', 'nested/beta', 'zeta'])
    write(root, 'docs/kb/' + name + '.md', topic)
  write(root, 'source.txt', 'before')
  run(root, 'git', ['init', '-q'])
  run(root, 'git', ['add', '.'])
  run(root, 'git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'baseline'])
  for (const name of ['alpha', 'nested/beta', 'zeta'])
    run(root, process.execPath, [cli, 'touch', name])
  // Commit the reconciliation separately: a topic touched in the same commit as the code is fresh.
  run(root, 'git', ['add', '.'])
  run(root, 'git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'reconcile'])
  write(root, 'source.txt', 'after')
  run(root, 'git', ['add', '.'])
  run(root, 'git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'source change'])
  const output = run(root, process.execPath, [cli, 'check', '--strict'], 1)
  // Keep the parser used by owner/merge workflows unchanged in this regression.
  const plain = output.replace(/\x1b\[[0-9;]*m/g, '')
  const section = plain.split(/требуют сверки с кодом \(\d+\):/)[1] ?? ''
  const topics = [...new Set(section.split(/после сверки:/)[0].split(/\r?\n/).flatMap(line =>
    line.match(/^\s+(\S.*?\.md) — /)?.[1] ?? []))]
  assert.deepEqual(topics, ['alpha.md', 'nested/beta.md', 'zeta.md'])
  assert.match(plain, /source change/)
})

test('scoped gate can overlay one migrated topic without masking other stale topics', t => {
  const root = temp(t)
  const git = (...args) => run(root, 'git', args)
  const check = [cli, 'check', '--strict']
  git('init', '-q')
  const commit = message => {
    git('add', '.')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', message)
  }
  write(root, 'source.txt', 'before')
  commit('base')
  const reviewed = git('rev-parse', 'HEAD').trim()
  for (const name of ['widget', 'other'])
    write(root, 'docs/kb/' + name + '.md', topic.replace('areas:', 'checked: ' + reviewed + '\nareas:'))
  run(root, process.execPath, [cli, 'migrate'])
  commit('migrate')
  write(root, 'source.txt', 'after')
  commit('source change')
  const path = join(root, 'docs/kb/widget.md')
  const original = readFileSync(path, 'utf8')
  assert.doesNotMatch(original, /^checked:/m)
  assert.match(run(root, process.execPath, check, 1), /widget\.md —/)
  const masked = original.replace(/^---\n/, '---\nchecked: ' + git('rev-parse', 'HEAD').trim() + '\n')
  write(root, 'overlay.cjs', `
    const fs = require('node:fs')
    const read = fs.readFileSync
    fs.readFileSync = (file, ...args) => file === fs.realpathSync(${JSON.stringify(path)})
      ? ${JSON.stringify(masked)} : read(file, ...args)
    require('node:module').syncBuiltinESMExports()
  `)
  const output = run(root, process.execPath, ['--require', './overlay.cjs', ...check], 1)
  assert.match(output, /other\.md —/)
  assert.doesNotMatch(output, /widget\.md —/)
  assert.equal(readFileSync(path, 'utf8'), original)
  assert.match(run(root, process.execPath, check, 1), /widget\.md —/)
})

test('owner archive runs outside Core with no runtime dependencies', t => {
  const output = temp(t)
  run(core, process.execPath, ['scripts/kb-tools-release.mjs', output])
  const integrity = JSON.parse(readFileSync(join(output, 'integrity.json'), 'utf8'))
  const row = integrity.packages[0]
  assert.equal(row.name, '@sislexa/kb-tools')
  run(output, 'tar', ['-xzf', row.filename])
  const manifest = JSON.parse(readFileSync(join(output, 'package/package.json'), 'utf8'))
  assert.equal(manifest.dependencies, undefined)
  assert.ok(existsSync(join(output, 'package', manifest.bin['sislexa-kb'])))
  const repo = join(output, 'module')
  write(repo, 'kb.config.json', '{"packageGlobs":[]}')
  run(repo, join(output, 'package/cli.mjs'), ['check', '--strict'])
})

test('parallel reviews and contributions merge cleanly and fold into one nested topic', t => {
  const root = temp(t)
  const git = (...args) => run(root, 'git', args)
  const kb = (...args) => run(root, process.execPath, [cli, ...args])
  const file = 'docs/kb/nested/widget.md'
  const original = topic.replace('updated: 2000-01-01\n', '').replace('source.txt', 'src/')
  write(root, file, original)
  write(root, 'AGENTS.md', '[Index](docs/kb/README.md)')
  write(root, '.gitignore', '/docs/kb/README.md\n/generated/\n')
  git('init', '-q', '-b', 'base')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.invalid')
  const commit = message => { git('add', '.'); git('commit', '-qm', message) }
  commit('base')
  const fragments = []
  for (const branch of ['alpha', 'beta']) {
    git('switch', '-qc', branch, 'base')
    write(root, 'src/' + branch, branch)
    fragments.push(kb('fragment', 'nested/widget', '## ' + branch + '\n' + branch + 'fact').trim())
    kb('touch', file)
    kb('log', 'same-slug')
    kb('check', '--strict')
    assert.ok(existsSync(join(root, 'docs/kb/README.md')))
    commit(branch)
    assert.equal(readFileSync(join(root, file), 'utf8'), original)
  }
  git('merge', '--no-edit', 'alpha')
  assert.equal(git('ls-files', 'docs/kb/README.md'), '')
  assert.equal(git('ls-files', 'docs/kb/log').trim().split('\n').length, 2)
  kb('check', '--strict')
  kb('prepare')
  const [document] = JSON.parse(readFileSync(join(root, 'generated/kb/documents.json'), 'utf8'))
  assert.equal(document.id, 'nested/widget')
  assert.equal(document.sourcePath, file)
  for (const cmd of ['context', 'search']) {
    for (const query of ['alphafact', 'betafact']) {
      const [hit] = JSON.parse(kb(cmd, query, '--json'))
      assert.equal(hit.documentId, 'nested/widget')
    }
  }
  kb('fold')
  kb('check', '--strict')
  kb('verify')
  const folded = readFileSync(join(root, file), 'utf8')
  assert.ok(folded.startsWith(original))
  for (const path of fragments) assert.ok(!existsSync(join(root, path)))
  for (const fact of ['alphafact', 'betafact']) assert.equal(folded.split(fact).length, 2)
  assert.equal(kb('fold'), '')
  commit('fold')
  kb('check', '--strict')
})

test('install index warns about each empty fragment and still renders the topic', t => {
  const root = temp(t)
  write(root, 'docs/kb/widget.md', topic)
  const dir = join('docs/kb/fragments/widget.md')
  write(root, join(dir, 'empty.md'), '')
  write(root, join(dir, 'spaces.md'), ' \t\r\n')
  const result = spawnSync(process.execPath, [cli, 'index'], { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  for (const name of ['empty.md', 'spaces.md']) {
    assert.ok(result.stderr.includes(join(dir, name)), result.stderr)
  }
  assert.match(readFileSync(join(root, 'docs/kb/README.md'), 'utf8'), /Widget/)
})

test('fold leaves skipped fragments in place and applies later content', t => {
  const root = temp(t)
  write(root, 'docs/kb/widget.md', topic)
  const dir = 'docs/kb/fragments/widget.md'
  write(root, join(dir, 'a.md'), ' \n')
  write(root, join(dir, 'b.md'), '## Details\nMore information.\n')
  run(root, process.execPath, [cli, 'fold'])
  assert.equal(readFileSync(join(root, 'docs/kb/widget.md'), 'utf8'), topic + '\n## Details\nMore information.\n')
  assert.equal(readFileSync(join(root, dir, 'a.md'), 'utf8'), ' \n')
  assert.ok(!existsSync(join(root, dir, 'b.md')))
})

test('fold validates all targets before writing and links resolve from the topic', t => {
  const root = temp(t)
  const file = 'docs/kb/widget.md'
  write(root, file, '# Widget\n')
  write(root, 'docs/kb/other.md', '# Other\n')
  const kb = (...args) => run(root, process.execPath, [cli, ...args])
  kb('fragment', 'widget', '[Other](other.md)')
  kb('check', '--strict')
  write(root, 'docs/kb/fragments/missing.md/invalid.md', 'Orphan')
  run(root, process.execPath, [cli, 'fold'], 1)
  assert.equal(readFileSync(join(root, file), 'utf8'), '# Widget\n')
})
