import {SCHEMA_SQL,MESSAGES_FTS_SQL} from './schema.js'
// Гейт владения таблицами: см. ownership.ts. Тест читает исходники репозиториев как текст —
// нам нужны не типы, а сам SQL: кто во что пишет и что читает.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CROSS_READ_BUDGET, SNAPSHOT_EXCLUDED_TABLES, SNAPSHOT_SENSITIVE_TABLES, TABLE_OWNER, type RepoDomain } from './ownership.js'

const dbDir = __dirname
const reposDir = join(dbDir, 'repos')
const domains = Object.keys(TABLE_OWNER) as RepoDomain[]
const localDomains = domains.filter(domain => domain !== 'identity')
const ownerOf = new Map<string, RepoDomain>()
for (const d of domains) for (const t of TABLE_OWNER[d]) ownerOf.set(t, d)
const tableAlt = [...ownerOf.keys()].join('|')
const writeRe = new RegExp(`\\b(?:INSERT(?:\\s+OR\\s+\\w+)?\\s+INTO|UPDATE|DELETE\\s+FROM|REPLACE\\s+INTO)\\s+(${tableAlt})\\b`, 'gi')
const readRe = new RegExp(`\\b(?:FROM|JOIN)\\s+(${tableAlt})\\b`, 'gi')
const repoSource = (d: RepoDomain) => readFileSync(d === 'storage' ? join(dbDir, '../fileStorage/metadata.ts') : join(reposDir, `${d}.ts`), 'utf8')

function tablesFromSchema(): Set<string> {
  const sql = SCHEMA_SQL + MESSAGES_FTS_SQL + readFileSync(join(dbDir, 'database.ts'), 'utf8')
  return new Set([...sql.matchAll(/CREATE (?:VIRTUAL )?TABLE IF NOT EXISTS ([a-z_]+)/g)].map((m) => m[1]))
}

describe('владение таблицами (db/ownership.ts)', () => {
  it('snapshot exclude file is generated from the sensitive classification', () => {
    const classified = [...new Set(Object.values(SNAPSHOT_SENSITIVE_TABLES).flat())].sort()
    expect(SNAPSHOT_EXCLUDED_TABLES).toEqual(classified)
    const file = readFileSync(join(dbDir, '../../../../scripts/prod/snapshot-exclude.txt'), 'utf8')
      .split(/\r?\n/).filter(Boolean).sort()
    expect(file).toEqual(classified)
    expect(SNAPSHOT_EXCLUDED_TABLES).toContain('identity_sign_in_tickets')
    expect(ownerOf.get('identity_sign_in_tickets')).toBe('identity')
    for (const table of classified) expect(ownerOf.has(table), table).toBe(true)
  })
  it('preserves built-in text configuration and revisions in environment snapshots', () => {
    expect(ownerOf.get('builtin_revisions')).toBe('chat')
    expect(tablesFromSchema().has('builtin_revisions')).toBe(true)
    expect(SNAPSHOT_EXCLUDED_TABLES).not.toContain('builtin_revisions')
  })
  it('у каждой таблицы схемы ровно один владелец, и в манифесте нет мёртвых таблиц', () => {
    const schema = tablesFromSchema()
    const seen = new Map<string, RepoDomain[]>()
    for (const d of domains) for (const t of TABLE_OWNER[d]) seen.set(t, [...(seen.get(t) ?? []), d])
    expect([...seen].filter(([, ds]) => ds.length > 1)).toEqual([])
    expect([...schema].filter((t) => !seen.has(t)).sort()).toEqual([])
    expect([...seen.keys()].filter((t) => !schema.has(t)).sort()).toEqual([])
  })

  it('у каждого домена есть файл репозитория, и репозитории не импортируют друг друга', () => {
    const files = readdirSync(reposDir).filter((f) => f.endsWith('.ts'))
    for (const d of localDomains.filter(d => d !== 'storage')) expect(files, `нет repos/${d}.ts`).toContain(`${d}.ts`)
    // base.ts — единственное место, которому положено знать все репозитории (тип Repos).
    for (const f of files.filter((f) => f !== 'base.ts')) {
      const src = readFileSync(join(reposDir, f), 'utf8')
      const imports = [...src.matchAll(/from '\.\/([a-z]+)\.js'/g)].map((m) => m[1])
      const own = f.replace(/\.ts$/, '')
      // Соседи достижимы только через this.repos: так кросс-доменная связь видна в коде и в этом тесте.
      const foreign = imports.filter((i) => domains.includes(i as RepoDomain) && i !== own)
      expect(foreign, `${f} импортирует соседний репозиторий`).toEqual([])
    }
  })

  it('в чужие таблицы не пишет никто — только через метод владельца', () => {
    for (const d of localDomains) {
      const actual = new Set<string>()
      for (const m of repoSource(d).matchAll(writeRe)) {
        const t = m[1].toLowerCase()
        if (ownerOf.get(t) !== d) actual.add(t)
      }
      expect([...actual].sort(), `repos/${d}.ts пишет в чужие таблицы — добавь метод у владельца`).toEqual([])
    }
  })

  it('чужие таблицы читает не шире бюджета CROSS_READ_BUDGET', () => {
    for (const d of localDomains) {
      const actual = new Set<string>()
      for (const m of repoSource(d).matchAll(readRe)) {
        const t = m[1].toLowerCase()
        if (ownerOf.get(t) !== d) actual.add(t)
      }
      expect(actual.size, `repos/${d}.ts читает чужие таблицы: ${[...actual].sort().join(', ')}`).toBeLessThanOrEqual(CROSS_READ_BUDGET[d])
    }
  })

  it('better-sqlite3 подключается только внутри src/db', () => {
    const srcDir = join(dbDir, '..')
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name)
        if (entry.isDirectory()) { if (entry.name !== 'db') walk(p); continue }
        if (!entry.name.endsWith('.ts')) continue
        if (/from 'better-sqlite3'/.test(readFileSync(p, 'utf8'))) offenders.push(p.slice(srcDir.length + 1))
      }
    }
    walk(srcDir)
    expect(offenders).toEqual([])
  })
})
