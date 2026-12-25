import Database from 'better-sqlite3'
import type { StudioItem } from '@voicechat/shared'

// Only letters and digits reach MATCH. Operators come from these fixed expansions.
function expression(word: string) {
  if (/^(cart|carts|basket|baskets|корзин[а-я]*)$/u.test(word)) return '(cart OR basket OR корзин*)'
  if (/^(add|adding|added|добав[а-я]*|полож[а-я]*|класть)$/u.test(word)) return '(add OR добав* OR полож* OR класть)'
  if (/^(product|products|товар[а-я]*)$/u.test(word)) return '(product OR товар*)'
  return '"' + word + '"*'
}

// Keep the index local to one authorized projection, even on Postgres deployments.
export function searchItems(rows: StudioItem[], query: string, body: (id: string) => string | null | undefined) {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  const match = [...new Set(words.map(expression))].join(' AND ')
  if (!match) return []
  const db = new Database(':memory:')
  try {
    db.exec("CREATE VIRTUAL TABLE items USING fts5(content, tokenize='porter unicode61')")
    const insert = db.prepare('INSERT INTO items(rowid, content) VALUES (?, ?)')
    db.transaction(() => {
      rows.forEach((row, i) => {
        const fields = [row.id, row.name, row.description, body(row.id), ...(row.tags ?? []), ...(row.synonyms ?? [])]
        for (const example of row.examples ?? []) fields.push(...Object.values(example).flat())
        insert.run(i + 1, fields.join('\n').replace(/[\x00-\x02]/g, ' '))
      })
    })()
    const hits = db.prepare('SELECT rowid, highlight(items, 0, char(1), char(2)) AS marked FROM items WHERE items MATCH ?')
    return (hits.all(match) as { rowid: number; marked: string }[]).map(hit => {
      const matchedTerms = [...new Set(Array.from(hit.marked.matchAll(/\x01([^\x02]+)\x02/g), m => m[1]!))]
      return { ...rows[hit.rowid - 1]!, matchedTerms }
    })
  } finally {
    db.close()
  }
}
