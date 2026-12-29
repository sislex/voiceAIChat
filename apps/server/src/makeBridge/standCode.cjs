// Runs on the machine of a stand through `node -e` (see standCode.ts); plain Node without dependencies.
// Shows a model the code it needs in one or two calls and applies its edits: no model reads files itself.
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib')
const { execFileSync } = require('node:child_process')
const input = JSON.parse(zlib.gunzipSync(Buffer.from(process.env.VC_CODE_INPUT, 'base64')).toString())
const SOURCE = /\.([cm]?[jt]sx?|css|scss|html|vue|svelte|py|go|java|rb|php|sql)$/
const NOISE = /(^|\/)(node_modules|dist|build|vendor|coverage|artifacts|\.git)\/|\.min\.|\.d\.ts$|\.snap$/
const TEST = /\.(test|spec|stories)\.|(^|\/)(tests?|__tests__)\/|fixtures?\./
const MAX_FILE = 600_000, BLOCK = 160
const KEEP_REFS = 'refs/sislexa/turns/', KEEP_TURNS = 60, KEEP_FILE = 2_000_000, KEEP_FILES = 2_000, DIFF_CHARS = 200_000
const TURN = /^[\w-]{8,64}$/
const slash = value => value.split(path.sep).join('/')
const root = fs.realpathSync(process.cwd())
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_|VC_)/.test(key)))
const git = (cwd, ...args) => execFileSync('git', ['--no-optional-locks', '-c', 'core.quotepath=false', ...args], { cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'], env })
const inside = file => file === root || file.startsWith(root + path.sep)
const indent = line => line.match(/^ */)[0].length

function finish(result) { process.stdout.write('\n==VC:code==\n' + zlib.gzipSync(JSON.stringify(result)).toString('base64') + '\n==VC:done==\n') }

function repositories() {
  try { if (inside(fs.realpathSync(git(root, 'rev-parse', '--show-toplevel').trim()))) return [root] } catch { /* The stand folder holds several repositories. */ }
  const found = []
  const walk = (dir, depth) => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (item.name === '.git') found.push(dir)
      else if (item.isDirectory() && depth < 4 && item.name !== 'node_modules' && !item.name.startsWith('.')) walk(path.join(dir, item.name), depth + 1)
    }
  }
  walk(root, 1)
  // A stand of the whole product holds a dozen repositories: a limit of ten silently hid the last ones.
  return found.slice(0, 60)
}

/** Source files of the stand with paths from its folder. A task that names repositories is searched only there. */
function index() {
  const all = repositories()
  const task = String(input.task ?? '').toLowerCase()
  // A bare word such as «make» may be about the product, so only a path or a compound name counts.
  const names = new Set([...task.matchAll(/[\w./-]+/g)].flatMap(([word]) => { word = word.replace(/[./]+$/, ''); return [word, ...(word.includes('-') ? word.split('/') : [])] }))
  const named = all.filter(repo => repo !== root && (names.has(slash(path.relative(root, repo)).toLowerCase()) || (path.basename(repo).includes('-') && names.has(path.basename(repo).toLowerCase()))))
  const files = []
  for (const repo of named.length ? named : all) for (const name of git(repo, 'ls-files', '-z', '-co', '--exclude-standard').split('\0')) {
    if (!SOURCE.test(name) || NOISE.test(name)) continue
    const file = path.join(repo, name)
    try {
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.size > MAX_FILE) continue
    } catch { continue }
    const text = fs.readFileSync(file, 'utf8')
    files.push({ path: slash(path.relative(root, file)), text, lines: text.split('\n'), test: TEST.test(name) })
  }
  return files
}

/** Blocks at indent 0 and 2 with their extent: enough to point at a function or a hook inside a large component. */
function outline(file) {
  if (/\.s?css$/.test(file.path)) return file.lines.flatMap((line, i) => /\{/.test(line) ? [{ from: i + 1, to: i + 1, name: line.trim().slice(0, 90) }] : [])
  const start = /^( {0,2})(?:export )?(?:default )?(?:(?:async|public|private|static|readonly) )*(?:function|const|class|interface|type|let|enum|def|func|useEffect|useLayoutEffect|return|describe|it|test|[\w#]+\([^)]*\)[^;]*\{$)\b/
  return file.lines.flatMap((line, i) => {
    if (!start.test(line) && !/^ {0,2}(?:async |private |public )*[\w#]+\(.*\{$/.test(line)) return []
    const own = indent(line)
    let end = i
    for (let j = i + 1; j < file.lines.length; j++) {
      const next = file.lines[j]
      if (!next.trim()) continue
      if (indent(next) < own || (indent(next) === own && !/^[)\]}]/.test(next.trim()))) break
      end = j
    }
    return [{ from: i + 1, to: end + 1, name: line.trim().slice(0, 100) }]
  })
}

/** The smallest block around a line that is worth showing: an element, a handler or a hook, judged by indentation. */
function around(file, line, min = 4, max = 90) {
  const { lines } = file
  let best = null, at = line - 1
  while (at >= 0 && at < lines.length) {
    const base = indent(lines[at])
    let end = at
    for (let j = at + 1; j < lines.length; j++) {
      if (!lines[j].trim()) continue
      const own = indent(lines[j])
      if (own < base || (own === base && !/^([)\]}]|<\/|\/>|>)/.test(lines[j].trim()))) break
      end = j
    }
    const size = end - at + 1
    if (size > max) break
    best = [at + 1, end + 1]
    if (size >= Math.max(min, 12) && end >= line - 1) break
    let up = at - 1
    while (up >= 0 && (!lines[up].trim() || indent(lines[up]) >= base)) up--
    at = up
  }
  return best ?? [Math.max(1, line - 5), Math.min(lines.length, line + 5)]
}

const stem = word => { word = word.toLowerCase(); return /[а-яё]/.test(word) ? word.slice(0, word.length > 5 ? Math.max(4, word.length - 3) : 4) : word }
const STOP = new Set('нужно сделай стенд репозиторий который которая которые когда этого чтобы также сначала сразу всегда виден видно если только более можно должен должна'.split(' ').map(stem))
function terms(task, files) {
  const names = new Set(files.map(file => file.path.split('/').slice(0, 2)).flat().map(name => name.toLowerCase()))
  const words = (task.match(/[\p{L}][\p{L}\d]{3,}/gu) ?? []).filter(word => !names.has(word.toLowerCase())).map(stem).filter(word => !STOP.has(word))
  return [...new Set([...codeNames(task), ...words])].slice(0, 60)
}
/** Names written as in code (`capability_load`, `turnStages`) point at the place much better than the words of a sentence. */
const codeNames = task => (task.match(/(?<![\w./-])[A-Za-z][\w-]*(?![\w/-]|\.\w)/g) ?? []).filter(word => /_|-|[a-z][A-Z]/.test(word)).map(word => word.toLowerCase())

/** Lines of the interface and comments that share rare words with the task. A line of prompt text or data matches by its length, so it counts less. */
function hits(files, words, limit = 60, perFile = 6) {
  const exact = new Set(codeNames(String(input.task ?? '')))
  const code = files.filter(file => !file.test).map(file => ({ file, lower: file.lines.map(line => line.toLowerCase()) }))
  const weight = new Map(words.map(word => [word, Math.log(1 + code.length / (1 + code.filter(({ file }) => (file.lowerText ??= file.text.toLowerCase()).includes(word)).length)) * (exact.has(word) ? 3 : 1)]))
  const rows = []
  for (const { file, lower } of code) lower.forEach((line, i) => {
    let score = 0, count = 0
    for (const word of words) if (line.includes(word)) { score += weight.get(word); count++ }
    if (count) rows.push({ path: file.path, line: i + 1, score: score * (1 + .5 * (count - 1)) / Math.max(1, line.length / 400), text: file.lines[i].trim().slice(0, 170) })
  })
  rows.sort((a, b) => b.score - a.score)
  const seen = new Map(), out = []
  for (const row of rows) {
    const count = (seen.get(row.path) ?? 0) + 1
    seen.set(row.path, count)
    if (count <= perFile) out.push(row)
    if (out.length === limit) break
  }
  return out
}

/** Patterns come from a model: only alternatives and simple wildcards work, so a pattern cannot hang the search. */
function matcher(pattern) {
  const parts = String(pattern).replace(/^\(\?i\)/, '').slice(0, 200).split('|').map(part => part
    .replace(/\\[bB]|\(\?[:=!]|[\^$()]/g, '').replace(/\\s[*+]?|\\W[*+]?/g, ' ').replace(/\\(.)/g, '$1').toLowerCase()
    .split(/\.[*+]\??|\[[^\]]*\][*+?]?/).filter(Boolean)).filter(part => part.join('').trim().length > 1)
  return line => {
    const lower = line.toLowerCase()
    return parts.some(part => { let at = 0; return part.every(text => { const found = lower.indexOf(text, at); at = found + text.length; return found >= 0 }) })
  }
}
function grep(files, pattern, { tests = false, limit = 14 } = {}) {
  const match = matcher(pattern), out = []
  for (const file of files) if (file.test === tests) file.lines.forEach((line, i) => { if (match(line)) out.push({ path: file.path, line: i + 1, text: line.trim().slice(0, 170) }) })
  return { rows: out.slice(0, limit), total: out.length }
}
const show = rows => rows.map(row => `${row.path}:${row.line} ${row.text}`).join('\n')

/** File names by folder. Of a large stand only the folders that share words with the task are listed in full. */
function tree(files, found, limit = 60_000) {
  const dirs = new Map()
  for (const file of files) if (!file.test) {
    const at = file.path.lastIndexOf('/'), dir = file.path.slice(0, Math.max(0, at)) || '.'
    if (!dirs.has(dir)) dirs.set(dir, [])
    dirs.get(dir).push(file.path.slice(at + 1) + (file.lines.length > 400 ? `(${file.lines.length})` : ''))
  }
  const near = new Map()
  for (const row of found) { const dir = row.path.slice(0, row.path.lastIndexOf('/')); near.set(dir, (near.get(dir) ?? 0) + row.score) }
  const rows = [...dirs].map(([dir, names]) => ({ dir, text: dir + '/: ' + names.join(' '), score: near.get(dir) ?? 0 }))
  let size = 0
  const kept = new Set([...rows].sort((a, b) => b.score - a.score).filter(row => (size += row.text.length) <= limit).map(row => row.dir))
  const rest = rows.filter(row => !kept.has(row.dir)).map(row => row.dir)
  return rows.filter(row => kept.has(row.dir)).map(row => row.text).join('\n') + (rest.length ? '\nДругие папки: ' + rest.join(' ').slice(0, 6000) : '')
}

const find = (files, by, name) => by.get(name) ?? files.find(item => item.path.endsWith('/' + name))

function look(files, by) {
  const picked = [...new Set(input.files.map(name => find(files, by, name)).filter(Boolean))].slice(0, 8), patterns = input.patterns.slice(0, 12)
  const match = patterns.map(matcher)
  const found = patterns.map(pattern => { const { rows, total } = grep(files, pattern); return `## ${pattern} — всего ${total}\n${show(rows)}` })
  const maps = picked.map(file => file.text.length < 7000
    ? `## ${file.path} целиком\n${file.lines.map((line, i) => `${i + 1} ${line}`).join('\n')}`
    : `## ${file.path}, ${file.lines.length} строк, блоки\n${outline(file).filter(block => file.lines.length < 1200 || block.to - block.from > 2 || match.some(test => test(block.name))).map(block => `${block.from}-${block.to} ${block.name}`).join('\n').slice(0, 22_000)}`)
  // Inside a component of hundreds of lines a list of functions says nothing about the markup: show the blocks around the matches.
  for (const file of picked) {
    if (file.text.length < 7000) continue
    const blocks = outline(file), nested = new Map()
    for (const pattern of patterns) for (const row of grep([file], pattern, { tests: file.test, limit: 60 }).rows) {
      if (blocks.some(block => block.from <= row.line && block.to >= row.line && block.to - block.from < 90)) continue
      const [from, to] = around(file, row.line)
      if (!nested.has(from)) nested.set(from, `${from}-${to} ${file.lines[from - 1].trim().slice(0, 90)}${row.line !== from ? ' … ' + row.text.slice(0, 90) : ''}`)
    }
    if (nested.size) maps.push(`## ${file.path}, разметка и вложенные блоки\n${[...nested.values()].slice(0, 70).join('\n')}`)
  }
  return { text: `Найденные строки:\n${found.join('\n')}\n\nФайлы:\n${maps.join('\n\n')}`.slice(0, 120_000), files: picked.map(file => file.path) }
}

/** A phrase such as «handler of 'preview.action'» is not in the code, the names inside it are. */
function asked(files, ask) {
  const { rows } = grep(files, ask, { limit: 4 })
  if (rows.length) return rows
  const names = [...ask.matchAll(/['"`«]([^'"`»]{3,60})['"`»]/g)].map(match => match[1])
  return [...new Set([...names, ...codeNames(ask), ...(ask.match(/\b[A-Za-z]\w*(?:\.\w+)+\b/g) ?? [])])].slice(0, 4).flatMap(name => grep(files, name, { limit: 3 }).rows)
}

/** What an editor asked for: `path:from-to`, a path, or words to search for. */
function fetchCode(files, by, asks, limit = 40_000) {
  const out = []
  let size = 0
  const add = (file, from, to) => {
    const text = `=== ${file.path}:${from}-${to}\n${file.lines.slice(from - 1, to).join('\n')}`
    if (out.some(part => part.path === file.path && part.from <= from && part.to >= to) || size + text.length > limit) return
    size += text.length
    out.push({ path: file.path, from, to, text })
  }
  for (const ask of asks) {
    // Models add a remark after the path; without a file of that name the whole text is searched.
    const place = /([\w./@-]+\.\w+)(?::(\d+)(?:-(\d+))?)?/.exec(ask)
    const file = place && find(files, by, place[1])
    if (file) {
      const from = Math.min(file.lines.length, Math.max(1, Number(place[2] ?? 1))), to = Number(place[3] ?? (place[2] ? from + 60 : 260))
      add(file, from, Math.max(from, Math.min(file.lines.length, to, from + 260)))
    } else for (const row of asked(files, ask)) add(by.get(row.path), ...around(by.get(row.path), row.line, 8, 110))
  }
  return out
}

/** The named ranges widened to whole blocks and merged; styles, imports and the nearest tests are added here. */
function cut(files, by, budget = 90_000, testCount = 3) {
  const want = new Map(), places = input.places.filter(place => by.has(place.path)).slice(0, 40), texts = [...new Set([...(input.texts ?? []), ...(String(input.task ?? '').match(/\b[A-Za-z]+_\w+\b/g) ?? [])])].filter(text => text.length > 3).slice(0, 20)
  const add = (name, from, to) => { if (!want.has(name)) want.set(name, []); want.get(name).push([from, to]) }
  for (const place of places) {
    const file = by.get(place.path)
    let from = Math.max(1, Math.min(place.from, file.lines.length)), to = Math.max(from, Math.min(place.to, file.lines.length, from + BLOCK + 99))
    if (file.text.length < 6000) { from = 1; to = file.lines.length } else {
      const block = outline(file).filter(item => item.from <= from && item.to >= to && item.to - item.from < 220).sort((a, b) => (a.to - a.from) - (b.to - b.from))[0]
      if (block) ({ from, to } = block)
    }
    add(place.path, from, to)
  }
  const code = [...want].flatMap(([name, ranges]) => ranges.map(([from, to]) => by.get(name).lines.slice(from - 1, to).join('\n'))).join('\n')
  const classes = [...new Set([...code.matchAll(/class(?:Name)?=(?:"([^"]+)"|\{`([^`]+)`)/g)].flatMap(match => (match[1] ?? match[2]).split(/[\s${}?:'"]+/)).filter(name => /^[a-z][\w-]{4,}$/.test(name)))]
  for (const file of files.filter(file => /\.s?css$/.test(file.path) && !want.has(file.path) && file.text.length < 5000 && classes.some(name => file.text.includes('.' + name))).slice(0, 3)) add(file.path, 1, file.lines.length)
  const base = name => name.split('/').at(-1), touched = [...want.keys()].map(name => base(name).replace(/\.\w+$/, ''))
  const rare = new Map(texts.map(text => [text, 1 / Math.sqrt(1 + files.filter(file => file.test && file.text.includes(text)).length)]))
  // One test from each file: a helper and the tool above it are usually tested in different places.
  const tests = files.filter(file => /\.(test|spec)\./.test(file.path)).flatMap(file => outline(file).filter(block => /^(it|test)\b/.test(block.name)).flatMap(block => {
    const body = file.lines.slice(block.from - 1, block.to).join('\n'), score = texts.reduce((sum, text) => sum + (body.includes(text) ? rare.get(text) : 0), 0)
    return score ? [{ ...block, file, score: score + (touched.some(name => base(file.path).startsWith(name + '.')) ? .3 : 0) }] : []
  })).sort((a, b) => b.score - a.score).filter((item, i, all) => all.findIndex(other => other.file === item.file) === i).slice(0, testCount)
  for (const { file, from, to } of tests) {
    if (!want.has(file.path)) add(file.path, 1, Math.max(1, file.lines.findIndex(line => /^(describe|it|test)\b/.test(line))))
    add(file.path, from, to)
  }
  for (const name of touched) {
    const file = files.find(file => base(file.path).startsWith(name + '.') && /\.(test|spec)\./.test(file.path) && file.text.length < 6000)
    if (file) want.set(file.path, [[1, file.lines.length]])
  }
  for (const name of new Set(places.map(place => place.path))) {
    const last = by.get(name).lines.findLastIndex((line, i) => i < 200 && /from ['"][^'"]+['"]|^import /.test(line))
    if (last >= 0) add(name, 1, last < 45 ? last + 1 : 20)
  }
  let size = 0
  const parts = [], dropped = []
  for (const [name, ranges] of want) {
    const file = by.get(name), merged = []
    for (const [from, to] of ranges.sort((a, b) => a[0] - b[0])) {
      const last = merged.at(-1)
      if (last && from <= last[1] + 8) last[1] = Math.max(last[1], to); else merged.push([from, to])
    }
    for (const [from, to] of merged) {
      const text = `=== ${name}:${from}-${to} из ${file.lines.length}\n${file.lines.slice(from - 1, to).join('\n')}`
      if (size + text.length > budget) { dropped.push(`${name}:${from}-${to}`); continue }
      size += text.length
      parts.push({ path: name, from, to, text })
    }
  }
  const more = fetchCode(files, by, (input.missing ?? []).slice(0, 6), 16_000).filter(item => !parts.some(part => part.path === item.path && part.from <= item.from && part.to >= item.to))
  return { text: [...parts, ...more].map(part => part.text).join('\n\n'), files: [...want.keys()], dropped }
}

/** Tests that mention what the edit replaced, rare names first: they run when all related tests do not fit the limit. */
function nearTests(files, limit = 6) {
  const names = [...new Set((input.code + ' ' + input.files.map(name => path.posix.basename(name).replace(/\.\w+$/, '')).join(' ')).match(/[A-Za-z_][\w-]{3,}/g) ?? [])].slice(0, 400)
  const repos = new Set(input.files.map(name => repositoryOf(name)))
  const tests = files.filter(file => /\.(test|spec)\./.test(file.path) && !/e2e|system-tests/.test(file.path) && !input.files.includes(file.path) && repos.has(repositoryOf(file.path)))
    .map(file => ({ path: file.path, words: new Set(file.text.match(/[A-Za-z_][\w-]{3,}/g) ?? []), score: 0 }))
  for (const name of names) {
    const own = tests.filter(file => file.words.has(name))
    for (const file of own) file.score += Math.log(tests.length / own.length)
  }
  // A huge file mentions everything and runs for minutes.
  return tests.filter(file => file.score > 0).sort((a, b) => b.score / b.words.size ** .25 - a.score / a.words.size ** .25).slice(0, limit).map(file => file.path)
}
let repos
const repositoryOf = name => (repos ??= repositories().map(repo => slash(path.relative(root, repo)))).filter(repo => !repo || name.startsWith(repo + '/')).sort((a, b) => b.length - a.length)[0]

/** Every block must match once; what does not is returned to the model and nothing is guessed. */
function apply() {
  const bad = [], done = new Set(), created = new Set()
  for (const { path: name, find, put, all } of input.edits) {
    const fail = why => bad.push({ path: name, find, put, why })
    const file = path.resolve(root, name)
    let parent = path.dirname(file)
    while (!fs.existsSync(parent) && parent !== path.dirname(parent)) parent = path.dirname(parent)
    if (!inside(file) || file === root || !inside(fs.realpathSync(parent)) || /(^|\/)(\.git|node_modules)(\/|$)/i.test(slash(path.relative(root, file)))) { fail('путь вне стенда'); continue }
    const exists = fs.existsSync(file)
    if (exists && !fs.lstatSync(file).isFile()) { fail('это не файл'); continue }
    if (!find.trim()) {
      if (exists) { fail('файл уже есть'); continue }
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, put, { flag: 'wx' })
      created.add(name)
    } else {
      if (!exists) { fail('файла нет'); continue }
      const raw = fs.readFileSync(file, 'utf8'), crlf = raw.includes('\r\n'), text = crlf ? raw.replaceAll('\r\n', '\n') : raw
      const count = text.split(find).length - 1
      if (all ? !count : count !== 1) { fail('найдено раз: ' + count); continue }
      const next = text.split(find).join(put)
      fs.writeFileSync(file, crlf ? next.replaceAll('\n', '\r\n') : next)
    }
    done.add(name)
  }
  return { done: [...done], created: [...created], bad }
}

/** Runs `use` with git over a temporary index that holds the present files; the own index of the repository stays as it is. */
function present(repo, use) {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sislexa-keep-'))
  try {
    const index = path.join(dir, 'index'), own = path.resolve(repo, git(repo, 'rev-parse', '--git-path', 'index').trim())
    if (fs.existsSync(own)) fs.copyFileSync(own, index)
    const run = (stdin, ...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgSign=false', '-c', 'gc.auto=0', '-c', 'core.quotepath=false',
      '-c', 'user.name=Sislexa', '-c', 'user.email=turn@sislexa.invalid', ...args],
    { cwd: repo, encoding: 'utf8', input: stdin, maxBuffer: 1 << 28, stdio: ['pipe', 'pipe', 'ignore'], env: { ...env, GIT_INDEX_FILE: index } })
    run('', 'add', '-u', '--', '.')
    // A forgotten recording or database must not end up in the history of the repository.
    const added = git(repo, 'ls-files', '-z', '-o', '--exclude-standard').split('\0').filter(file => {
      if (!file || /(^|\/)node_modules(\/|$)/.test(file)) return false
      try { return fs.lstatSync(path.join(repo, file)).size <= KEEP_FILE } catch { return false }
    }).slice(0, KEEP_FILES)
    if (added.length) run(added.join('\0'), 'add', '--pathspec-from-file=-', '--pathspec-file-nul')
    return use(run)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}
const reason = error => String(error && error.message || error).slice(0, 200)
const refOf = (repo, turn) => { try { return git(repo, 'rev-parse', '--verify', '--quiet', KEEP_REFS + turn + '^{commit}').trim() } catch { return '' } }
const repoName = repo => slash(path.relative(root, repo)) || '.'

/**
 * Commits the present files of every repository under a hidden ref. The index, HEAD and the files stay as they are:
 * the tree is written through a temporary index. Pushes and branch lists do not include such refs.
 */
function keep() {
  if (!TURN.test(input.turn)) return { error: 'invalid_turn' }
  const done = [], bad = []
  for (const repo of repositories()) {
    try {
      const head = git(repo, 'rev-parse', '--verify', 'HEAD').trim()
      const commit = present(repo, run => run('', 'commit-tree', run('', 'write-tree').trim(), '-p', head, '-m', 'Files of turn ' + input.turn).trim())
      git(repo, 'update-ref', KEEP_REFS + input.turn, commit)
      for (const old of git(repo, 'for-each-ref', '--sort=-committerdate', '--format=%(refname)', KEEP_REFS).split('\n').filter(Boolean).slice(KEEP_TURNS)) git(repo, 'update-ref', '-d', old)
      done.push(repoName(repo))
    } catch (error) { bad.push({ path: repoName(repo), find: '', put: '', why: reason(error) }) }
  }
  return { done, bad }
}

const copyRoot = id => {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) throw Error('invalid_copy')
  return path.join(fs.realpathSync(require('node:os').homedir()), '.sislexa', 'stands', 'attempts', id)
}
/**
 * Packages are linked one by one: links between the packages of the repository must lead to the copy,
 * so they are repeated as they are, and only installed packages point to the original.
 */
function linkModules(from, to) {
  fs.mkdirSync(to, { recursive: true })
  for (const item of fs.readdirSync(from, { withFileTypes: true })) {
    if (item.name.startsWith('.') && item.name !== '.bin') continue
    const source = path.join(from, item.name), target = path.join(to, item.name)
    if (item.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(source), target)
    else if (item.isDirectory() && (item.name === '.bin' || item.name.startsWith('@'))) linkModules(source, target)
    else fs.symlinkSync(source, target)
  }
}
function modulesOf(repo) {
  const found = []
  const walk = (dir, depth) => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!item.isDirectory() || item.name === '.git') continue
      if (item.name === 'node_modules') found.push(path.join(dir, item.name))
      else if (depth < 3) walk(path.join(dir, item.name), depth + 1)
    }
  }
  walk(repo, 0)
  return found
}
/** The files of a turn in a separate folder with its own Git history and no address to push to. */
function copy() {
  if (!TURN.test(input.turn)) return { error: 'invalid_turn' }
  const repos = repositories().filter(repo => refOf(repo, input.turn))
  if (!repos.length) return { error: 'no_files' }
  const folder = copyRoot(input.id)
  if (fs.existsSync(folder)) return { error: 'copy_exists' }
  // A server that was restarted in the middle of an attempt leaves its copy behind.
  try { for (const name of fs.readdirSync(path.dirname(folder))) { const old = copyRoot(name); if (Date.now() - fs.statSync(old).mtimeMs > 86_400_000) fs.rmSync(old, { recursive: true, force: true }) } } catch { /* The first copy, or a foreign folder. */ }
  try {
    for (const repo of repos) {
      const target = path.join(folder, path.relative(root, repo)), commit = refOf(repo, input.turn)
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
      git(root, 'clone', '-q', '--shared', '--no-checkout', '--no-tags', '-c', 'core.hooksPath=/dev/null', repo, target)
      git(target, 'remote', 'set-url', 'origin', 'file:///dev/null')
      git(target, 'checkout', '-q', '--detach', commit)
      git(target, 'update-ref', KEEP_REFS + input.turn, commit)
      // As before the turn: changes that were not committed are again not committed.
      git(target, 'reset', '-q', '--mixed', commit + '^')
      for (const modules of modulesOf(repo)) {
        const place = path.join(target, path.relative(repo, modules))
        if (fs.existsSync(path.dirname(place)) && !fs.existsSync(place)) linkModules(modules, place)
      }
    }
  } catch (error) { fs.rmSync(folder, { recursive: true, force: true }); throw error }
  return { folder, done: repos.map(repoName) }
}
/** What changed since the files of a turn: up to the files of another one, or up to now. */
function changes() {
  if (!TURN.test(input.turn) || input.until !== undefined && !TURN.test(input.until)) return { error: 'invalid_turn' }
  const found = [], diffs = []
  let known = false
  for (const repo of repositories()) {
    const from = refOf(repo, input.turn), until = input.until === undefined ? '' : refOf(repo, input.until)
    if (!from || input.until !== undefined && !until) continue
    known = true
    const name = repoName(repo), prefix = name === '.' ? '' : name + '/'
    const compare = run => {
      const range = until ? [from, until] : ['--cached', from]
      const status = run('', 'diff', '--no-ext-diff', '--no-renames', '--name-status', '-z', ...range).split('\0')
      const counts = new Map(run('', 'diff', '--no-ext-diff', '--no-renames', '--numstat', '-z', ...range).split('\0').filter(Boolean).map(line => { const [added, removed, ...file] = line.split('\t'); return [file.join('\t'), [added, removed]] }))
      for (let i = 0; i + 1 < status.length; i += 2) {
        const [added, removed] = counts.get(status[i + 1]) ?? ['0', '0']
        found.push({ path: prefix + status[i + 1], status: status[i], added: Number(added) || 0, removed: Number(removed) || 0 })
      }
      if (status.length > 1) diffs.push(run('', 'diff', '--no-ext-diff', '--no-renames', '--no-color', '--src-prefix=a/' + prefix, '--dst-prefix=b/' + prefix, ...range))
    }
    if (until) compare((_stdin, ...args) => git(repo, ...args)); else present(repo, compare)
  }
  if (!known) return { error: 'no_files' }
  const text = diffs.join('')
  return { changes: found.slice(0, 300), text: text.slice(0, DIFF_CHARS), cut: text.length > DIFF_CHARS || found.length > 300 }
}
function drop() {
  const folder = copyRoot(input.id)
  // Links to installed packages are removed as links; the packages stay.
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
  return { done: [] }
}

const markFile = () => path.join(require('node:os').tmpdir(), 'sislexa-stand-code', require('node:crypto').createHash('sha256').update(root + '\0' + input.key).digest('hex').slice(0, 24))
const textOf = name => {
  const file = path.resolve(root, name)
  try { return inside(fs.realpathSync(file)) && fs.statSync(file).size <= MAX_FILE ? fs.readFileSync(file, 'utf8') : null } catch { return null }
}
function mark() {
  const saved = Object.fromEntries(input.files.slice(0, 60).map(name => [name, textOf(name)]))
  fs.mkdirSync(path.dirname(markFile()), { recursive: true, mode: 0o700 })
  fs.writeFileSync(markFile(), zlib.gzipSync(JSON.stringify(saved)), { mode: 0o600 })
  return { files: Object.keys(saved) }
}
function since() {
  let saved
  try { saved = JSON.parse(zlib.gunzipSync(fs.readFileSync(markFile())).toString()) } catch { return { error: 'no_mark' } }
  const changed = Object.keys(saved).filter(name => textOf(name) !== saved[name]), dir = fs.mkdtempSync(markFile() + '-')
  try {
    const text = changed.map(name => {
      fs.writeFileSync(path.join(dir, 'before'), saved[name] ?? ''); fs.writeFileSync(path.join(dir, 'after'), textOf(name) ?? '')
      let diff = ''
      try { git(dir, 'diff', '--no-index', '--no-color', '-U4', 'before', 'after') } catch (error) { diff = String(error.stdout ?? '') }
      return `=== ${name}${textOf(name) === null ? ' удалён' : ''}\n${diff.slice(Math.max(0, diff.indexOf('@@')))}`
    }).join('\n')
    return { files: changed, text }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

function errorCode(by) {
  const shown = new Map()
  for (const { path: name, line } of input.errors) {
    const file = by.get(name)
    if (!file || !line) continue
    const block = outline(file).filter(item => item.from <= line && item.to >= line && item.to - item.from < 120 && item.to > item.from + 1).sort((a, b) => (a.to - a.from) - (b.to - b.from))[0]
    const from = block?.from ?? Math.max(1, line - 15), to = block?.to ?? Math.min(file.lines.length, line + 15)
    shown.set(name + from, `=== ${name}:${from}-${to}\n${file.lines.slice(from - 1, to).join('\n')}`)
  }
  return { text: [...shown.values()].join('\n\n').slice(0, 45_000) }
}

try {
  if (input.op === 'apply') finish(apply())
  else if (input.op === 'keep') finish(keep())
  else if (input.op === 'copy') finish(copy())
  else if (input.op === 'changes') finish(changes())
  else if (input.op === 'drop') finish(drop())
  else if (input.op === 'mark') finish(mark())
  else if (input.op === 'since') finish(since())
  else {
    const files = index(), by = new Map(files.map(file => [file.path, file]))
    if (!files.length) finish({ error: 'no_code' })
    else if (input.op === 'map') { const found = hits(files, terms(input.task, files)); finish({ hits: show(found), tree: tree(files, found) }) }
    else if (input.op === 'look') finish(look(files, by))
    else if (input.op === 'cut') finish(cut(files, by))
    else if (input.op === 'tests') finish({ files: nearTests(files) })
    else if (input.op === 'fetch') finish({ text: fetchCode(files, by, input.asks.slice(0, 16)).map(part => part.text).join('\n\n') })
    else finish(errorCode(by))
  }
} catch (error) { finish({ error: String(error && error.message || error).slice(0, 400) }) }
