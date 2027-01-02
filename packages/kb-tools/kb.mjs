#!/usr/bin/env node
// Local navigation, freshness, append-only contributions and integration.
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import { basename, dirname, join, relative } from 'node:path'

import { loadConfig, packageDirectories } from './config.mjs'
const config = loadConfig()
const ROOT = config.root
const KB_DIR = join(ROOT, config.kbDir)
const LOG_DIR = join(ROOT, config.logDir)
const INDEX_FILE = join(ROOT, config.indexPath)
const GENERATED_INDEX_GIT_PATH = config.indexPath
const packages = () => packageDirectories(ROOT, config.packageGlobs)
const indexLink = path => relative(join(INDEX_FILE, '..'), path).split('\\').join('/')

const C = {
  dim: (s) => `[2m${s}[0m`,
  red: (s) => `[31m${s}[0m`,
  yellow: (s) => `[33m${s}[0m`,
  green: (s) => `[32m${s}[0m`,
  bold: (s) => `[1m${s}[0m`
}

/** Сегодняшняя дата в ЛОКАЛЬНОЙ зоне (toISOString даёт UTC — вечером это «вчера»). */
function today() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function git(args) {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

/**
 * Разбор YAML-фронтматтера: поддерживаем ровно то, что используем —
 * скалярные `title`/`updated` и список `areas`. Полный YAML не нужен.
 */
function parseFrontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!m) return { data: {}, body: text }
  const data = {}
  let listKey = null
  for (const raw of m[1].split(/\r?\n/)) {
    const item = /^\s*-\s+(.*)$/.exec(raw)
    if (item && listKey) {
      data[listKey].push(item[1].trim().replace(/^['"]|['"]$/g, ''))
      continue
    }
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(raw)
    if (!kv) continue
    const [, key, value] = kv
    if (value === '') {
      listKey = key
      data[key] = []
    } else {
      listKey = null
      data[key] = value.trim().replace(/^['"]|['"]$/g, '')
    }
  }
  return { data, body: text.slice(m[0].length) }
}

function entries(dir, extension) {
  return existsSync(dir) ? readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isFile() && e.name.endsWith(extension))
    .map(e => join(dir, e.name)).sort() : []
}

function reviewDir(path) {
  return join(dirname(path), 'reviews', basename(path))
}

function persistedReviews(path) {
  return entries(reviewDir(path), '.json').map(p => JSON.parse(readFileSync(p, 'utf8')))
}

function reviewsFor(path, data) {
  const records = persistedReviews(path)
  // During migration the scoped gate supplies a temporary checked SHA through
  // a read overlay. Include it alongside persisted reviews without writing it.
  if (!records.length || typeof data.checked === 'string') records.push(data)
  return records
}

// Render the exact bytes that fold will persist, including the original topic.
export function topicFiles() {
  if (!existsSync(KB_DIR)) return []
  const paths = []
  const pending = new Map()
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.stand' || entry.name === 'reviews') continue
      const path = join(dir, entry.name)
      if (entry.isDirectory() && entry.name === 'fragments') {
        for (const group of readdirSync(path, { withFileTypes: true })) {
          if (!group.isDirectory()) throw Error('Expected a topic directory in ' + path)
          const target = join(dir, group.name)
          const fragments = entries(join(path, group.name), '.md')
          if (fragments.length) pending.set(target, fragments)
        }
      } else if (entry.isDirectory() && path !== LOG_DIR && path !== join(ROOT, config.generatedIndexPath)) walk(path)
      else if (entry.isFile() && entry.name.endsWith('.md') && path !== INDEX_FILE && (config.custom || entry.name !== 'README.md')) paths.push(path)
    }
  }
  walk(KB_DIR)
  for (const target of pending.keys()) {
    if (!paths.includes(target)) throw Error('Unknown fragment topic: ' + target)
  }
  return paths.sort().map((path) => {
    const file = relative(KB_DIR, path).replaceAll('\\', '/')
    const original = readFileSync(path, 'utf8')
    const { data } = parseFrontMatter(original)
    const reviews = reviewsFor(path, data)
    const fragments = []
    let text = original
    for (const fragment of pending.get(path) ?? []) {
      const body = readFileSync(fragment, 'utf8')
      if (!body.trim()) {
        console.warn('Warning: skipping empty fragment: ' + relative(ROOT, fragment))
        continue
      }
      fragments.push(fragment)
      text += (text.endsWith('\n') ? '\n' : '\n\n') + body + (body.endsWith('\n') ? '' : '\n')
    }
    return {
      file, original, text, fragments,
      path,
      title: data.title ?? file.replace(/\.md$/, ''),
      updated: reviews.map(r => r.updated || r.verified || '').sort().at(-1),
      checked: [...new Set(reviews.map(r => r.checked).filter(sha => /^[a-f0-9]{4,64}$/i.test(sha)))],
      areas: Array.isArray(data.areas) ? data.areas : []
    }
  })
}

/** Git pathspec областей без генерируемого индекса: его commit не должен устаревать БЗ сам по себе. */
export function gitHistoryPaths(paths) {
  return [...paths, `:(exclude)${GENERATED_INDEX_GIT_PATH}`]
}

/** Дата последнего коммита, затронувшего указанные пути (YYYY-MM-DD) или ''. */
function lastCommitDate(paths) {
  if (paths.length === 0) return ''
  return git(['log', '-1', '--format=%cs', '--', ...gitHistoryPaths(paths)])
}

// Validate the review history in one process, even with many parallel contributions.
function validCommits(topics) {
  const shas = [...new Set(topics.flatMap(t => t.checked))]
  if (!shas.length || !git(['rev-parse', '--git-dir'])) return new Set()
  const output = execFileSync('git', ['cat-file', '--batch-check=%(objecttype)'], {
    cwd: ROOT, encoding: 'utf8', input: shas.join('\n') + '\n', stdio: ['pipe', 'pipe', 'ignore']
  }).split('\n')
  return new Set(shas.filter((_, i) => output[i] === 'commit'))
}

/** Area commits after checked, excluding commits that also update this topic. */
function commitsSinceChecked(sha, paths, topicPath) {
  if (paths.length === 0) return []
  const range = ['HEAD', ...sha.map(id => '^' + id)]
  const out = git(['log', '--format=%H %h %s', ...range, '--', ...gitHistoryPaths(paths)])
  if (!out) return []
  const topicCommits = new Set(git([
    'log', '--format=%H', ...range, '--', ...[topicPath, reviewDir(topicPath)].map(path => `:(literal)${relative(ROOT, path).replaceAll('\\', '/')}`)
  ]).split('\n'))
  return out.split('\n')
    .filter(line => !topicCommits.has(line.split(' ')[0]))
    .map(line => line.slice(line.indexOf(' ') + 1))
}

/**
 * Свежесть темы. Основной механизм — sha сверки (`checked`): ловит и правки того
 * же дня, что критично, когда несколько агентов коммитят в один день. Дата
 * используется как фолбэк, когда sha нет или он исчез после rebase.
 */
function staleness(topic, valid) {
  if (topic.areas.length === 0) return { stale: false, why: '' }
  const checked = topic.checked.filter(sha => valid.has(sha))
  if (checked.length) {
    const commits = commitsSinceChecked(checked, topic.areas, topic.path)
    if (commits.length === 0) return { stale: false, why: '' }
    return {
      stale: true,
      why: `${commits.length} коммит(ов) в areas после проверенного SHA: ${commits[0]}${commits.length > 1 ? ' …' : ''}`
    }
  }
  const code = lastCommitDate(topic.areas)
  if (!topic.updated) return { stale: true, why: 'no review recorded' }
  if (code && code > topic.updated) {
    return { stale: true, why: `код изменён ${code}, сверка ${topic.updated} (по датам: правки того же дня не видны — run touch)` }
  }
  return { stale: false, why: '' }
}

/** Пакеты, у которых нет AGENTS.md. */
function packagesWithoutAgentsMd() {
  const missing = []
  for (const dir of packages()) {
    const pkg = join(ROOT, dir)
    if (existsSync(join(pkg, 'package.json')) && !existsSync(join(pkg, 'AGENTS.md'))) missing.push(dir)
  }
  return missing
}

/** Битые относительные ссылки в markdown-файле. */
function brokenLinks(file, text) {
  const dir = join(ROOT, file, '..')
  const broken = []
  for (const m of text.matchAll(/\[[^\]]*\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g)) {
    const target = m[1]
    if (/^([a-z]+:)?\/\//.test(target) || target.startsWith('mailto:')) continue
    if (!existsSync(join(dir, target))) broken.push(target)
  }
  return broken
}

/** Все markdown-файлы KB и точек входа — для проверки ссылок. */
function docFiles(topics) {
  const files = ['AGENTS.md', 'CLAUDE.md']
  for (const dir of packages()) files.push(`${dir}/AGENTS.md`)
  return [
    ...files.filter(file => existsSync(join(ROOT, file))).map(file => ({ file, text: readFileSync(join(ROOT, file), 'utf8') })),
    ...topics.map(t => ({ file: relative(ROOT, t.path), text: t.text }))
  ]
}

function journalEntries() {
  if (!existsSync(LOG_DIR)) return []
  return readdirSync(LOG_DIR)
    .filter((f) => f.endsWith('.md') && f !== 'README.md')
    .sort()
    .reverse()
    .map((f) => {
      const { data } = parseFrontMatter(readFileSync(join(LOG_DIR, f), 'utf8'))
      return { file: f, title: data.title ?? f.replace(/\.md$/, ''), date: data.date ?? '' }
    })
}

function cmdCheck(strict) {
  const topics = evaluatedTopics()
  cmdIndex(topics)
  const stale = []
  for (const t of topics) {
    const s = t.status
    if (s.stale) stale.push({ ...t, why: s.why })
  }

  console.log(C.bold(`База знаний ${config.kbDir}`))
  if (stale.length === 0) {
    console.log(C.green('  ✓ все темы свежие относительно своих areas'))
  } else {
    console.log(C.yellow(`  ⚠ требуют сверки с кодом (${stale.length}):`))
    for (const s of stale) console.log(`    ${s.file} — ${s.why}`)
    console.log(
      C.dim('    после сверки: node scripts/kb.mjs touch <файл>  (или /kb-update в Claude Code)')
    )
  }

  const missing = packagesWithoutAgentsMd()
  if (missing.length) {
    console.log(C.yellow(`  ⚠ пакеты без AGENTS.md: ${missing.join(', ')}`))
  }

  let brokenTotal = 0
  for (const { file, text } of docFiles(topics)) {
    const broken = brokenLinks(file, text)
    if (broken.length) {
      brokenTotal += broken.length
      console.log(C.red(`  ✗ битые ссылки в ${file}: ${broken.join(', ')}`))
    }
  }

  const problems = stale.length + missing.length + brokenTotal
  if (brokenTotal === 0 && problems === 0) console.log(C.green('  ✓ ссылки и покрытие пакетов в порядке'))
  if (strict && problems > 0) process.exitCode = 1
}

function evaluatedTopics() {
  const topics = topicFiles()
  const valid = validCommits(topics)
  return topics.map(t => ({ ...t, status: staleness(t, valid) }))
}

function cmdIndex(topics = evaluatedTopics()) {
  const entries = journalEntries()
  const lines = []
  lines.push('<!-- Файл генерируется: npm run kb:index. Руками не правь, при конфликте перегенерируй. -->')
  lines.push('')
  lines.push(`# ${config.indexTitle}`)
  lines.push('')
  if (existsSync(join(ROOT, 'AGENTS.md'))) lines.push(`Точка входа для агента — корневой [AGENTS.md](${indexLink(join(ROOT, 'AGENTS.md'))}).`)
  if (existsSync(join(KB_DIR, 'kb-workflow.md'))) lines.push(`Правила ведения этой базы — [kb-workflow.md](${indexLink(join(KB_DIR, 'kb-workflow.md'))}).`)
  lines.push('')
  lines.push('## Темы')
  lines.push('')
  lines.push('| Файл | Тема | Сверено | Статус |')
  lines.push('|---|---|---|---|')
  for (const t of topics) {
    const s = t.status
    const status = s.stale ? `⚠ ${s.why}` : '✓'
    lines.push(`| [${t.file}](${indexLink(t.path)}) | ${t.title} | ${t.updated || '—'} | ${status} |`)
  }
  lines.push('')
  lines.push('## Инструкции по пакетам')
  lines.push('')
  for (const dir of packages()) {
    const path = join(ROOT, dir, 'AGENTS.md')
    if (existsSync(path)) lines.push(`- [${dir}](${indexLink(path)})`)
  }
  lines.push('')
  lines.push('## Журнал сессий')
  lines.push('')
  if (entries.length === 0) {
    lines.push('_пусто_ — новая запись: `npm run kb:log -- <slug>`')
  } else {
    lines.push(`Всего записей: ${entries.length}. Последние:`)
    lines.push('')
    for (const e of entries.slice(0, 10)) {
      lines.push(`- [${e.file}](${indexLink(join(LOG_DIR, e.file))})${e.title ? ` — ${e.title}` : ''}`)
    }
  }
  lines.push('')
  if (!config.custom) {
  lines.push('## Исторические планы')
  lines.push('')
  lines.push('`docs/plans/` — планы фич с чек-листами. Это намерения, а не состояние кода.')
  lines.push('')
  }
  // Gate subprocesses may still write indexes in their own fixture repositories.
  const gateRoot = process.env.GATE_REPOSITORY_ROOT
  const preview = existsSync(INDEX_FILE) && gateRoot && realpathSync(gateRoot) === realpathSync(ROOT)
  const content = lines.join('\n')
  if (!preview) {
    mkdirSync(join(INDEX_FILE, '..'), { recursive: true })
    writeFileSync(INDEX_FILE, content)
  }
  const action = preview ? 'сформирован без записи' : 'перегенерирован'
  console.log(C.green(`✓ ${relative(ROOT, INDEX_FILE)} ${action} (тем: ${topics.length}, записей журнала: ${entries.length})`))
}

/** Короткое имя машины — попадает в имя файла журнала, чтобы записи не конфликтовали. */
function machineSlug() {
  if (process.env.VC_KB_MACHINE) return process.env.VC_KB_MACHINE
  const host = hostname()
    .replace(/\.local$|\.lan$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  return host || 'unknown'
}

function slugify(s) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9Ѐ-ӿ]+/gi, '-')
    .replace(/^-|-$/g, '')
}

function cmdLog(args) {
  const slug = slugify(args.join(' '))
  if (!slug) {
    console.error('Укажи короткий slug: npm run kb:log -- добавлен-pty-релей')
    process.exitCode = 1
    return
  }
  mkdirSync(LOG_DIR, { recursive: true })
  const name = `${today()}-${slugify(machineSlug())}-${slug}-${randomUUID()}.md`
  const path = join(LOG_DIR, name)
  if (existsSync(path)) {
    console.log(C.yellow(`уже существует: ${relative(ROOT, path)}`))
    return
  }
  const author = git(['config', 'user.name']) || 'unknown'
  const body = `---
title: ${args.join(' ')}
date: ${today()}
machine: ${machineSlug()}
author: ${author}
---

# ${args.join(' ')}

## Что сделано

-

## Что выяснили (факты, которых не было в KB)

-

## Куда занесено

- ${config.kbDir}/…

## Открытые вопросы / что осталось

-
`
  writeFileSync(path, body)
  console.log(C.green(`✓ создана запись ${relative(ROOT, path)}`))
}

function selectTopics(args) {
  if (!args.length) throw Error('Specify a KB topic')
  const topics = topicFiles()
  return args.map(arg => {
    const topic = topics.find(t => t.file === arg || t.file === arg + '.md' || t.path === join(ROOT, arg))
    if (!topic) throw Error('Unknown KB topic: ' + arg)
    return topic
  })
}

function saveReview(topic, record, name = randomUUID().toString()) {
  const dir = reviewDir(topic.path)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, name + '.json')
  writeFileSync(path, JSON.stringify(record) + '\n', { flag: 'wx' })
  console.log(relative(ROOT, path))
}

function cmdTouch(args) {
  const checked = git(['rev-parse', '--verify', 'HEAD'])
  for (const topic of selectTopics(args)) saveReview(topic, { updated: today(), checked })
}

// One-time import for repositories using the old front matter format.
function migrate() {
  for (const topic of topicFiles()) {
    const { data, body } = parseFrontMatter(topic.original)
    const { updated, checked, verified } = data
    if (!updated && !checked && !verified) continue
    // A previous import may have written the baseline before the header was cleaned.
    const review = { updated, checked, verified }
    const imported = persistedReviews(topic.path).some(({ updated, checked, verified }) =>
      isDeepStrictEqual({ updated, checked, verified }, review))
    if (!imported) {
      const hasBaseline = existsSync(join(reviewDir(topic.path), 'baseline.json'))
      saveReview(topic, review, hasBaseline ? undefined : 'baseline')
    }
    const header = topic.original.slice(0, topic.original.length - body.length)
    writeFileSync(topic.path, header.replace(/^(updated|checked|verified):.*\r?\n/gm, '') + body)
  }
}

function fragment(args) {
  const [arg, ...words] = args
  const [topic] = selectTopics(arg ? [arg] : [])
  const dir = join(dirname(topic.path), 'fragments', basename(topic.path))
  mkdirSync(dir, { recursive: true })
  const path = join(dir, today() + '-' + randomUUID() + '.md')
  writeFileSync(path, words.length ? words.join(' ') + '\n' : '', { flag: 'wx' })
  console.log(relative(ROOT, path))
}

function fold() {
  for (const topic of topicFiles()) {
    if (!topic.fragments.length) continue
    writeFileSync(topic.path, topic.text)
    for (const path of topic.fragments) unlinkSync(path)
    console.log('Folded ' + topic.fragments.length + ' into ' + topic.file)
  }
}

export function main(args = process.argv.slice(2)) {
  const [cmd, ...rest] = args
  switch (cmd) {
    case undefined:
      cmdCheck(false)
      break
    case 'check':
      cmdCheck(rest.includes('--strict'))
      break
    case 'index':
      cmdIndex()
      break
    case 'log':
      cmdLog(rest)
      break
    case 'fragment':
      fragment(rest)
      break
    case 'migrate':
      migrate()
      break
    case 'fold':
      fold()
      break
    case 'touch':
      cmdTouch(rest)
      break
    default:
      console.error(`Неизвестная команда: ${cmd}. Доступно: check, index, log, touch, fragment, fold, migrate.`)
      process.exitCode = 1
  }
}
