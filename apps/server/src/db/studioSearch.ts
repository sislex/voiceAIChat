import Database from 'better-sqlite3'
import type { StudioItem } from '@voicechat/shared'

// Only letters and digits reach MATCH. Operators come from these fixed expansions.
function expression(word: string) {
  if (/^(cart|carts|basket|baskets|корзин[а-я]*)$/u.test(word)) return '(cart OR basket OR корзин*)'
  if (/^(add|adding|added|добав[а-я]*|полож[а-я]*|класть)$/u.test(word)) return '(add OR добав* OR полож* OR класть)'
  if (/^(product|products|товар[а-я]*)$/u.test(word)) return '(product OR товар*)'
  return '"' + word + '"*'
}

type Body = (id: string) => string | null | undefined

function documents(rows: Iterable<StudioItem>, body: Body) {
  const docs = new Map<string, string>()
  for (const row of rows) {
    const fields = [row.id, row.name, row.description, body(row.id), ...(row.tags ?? []), ...(row.synonyms ?? [])]
    for (const example of row.examples ?? []) fields.push(...Object.values(example).flat())
    docs.set(row.id, fields.join('\n').replace(/[\x00-\x02]/g, ' '))
  }
  return docs
}

class Projection {
  db = new Database(':memory:')
  entries = new Map<string, { key: number; content: string }>()
  constructor(readonly generation: number) {
    this.db.exec("CREATE VIRTUAL TABLE items USING fts5(id UNINDEXED, content, tokenize='porter unicode61')")
  }

  sync(docs: Map<string, string>, limit: number) {
    const insert = this.db.prepare('INSERT INTO items(id, content) VALUES (?, ?)')
    const remove = this.db.prepare('DELETE FROM items WHERE rowid = ?')
    // Publish the in-memory mapping only after SQLite commits the batch.
    const changes = new Map<string, { key: number; content: string } | null>()
    this.db.transaction(() => {
      for (const [id, entry] of this.entries) {
        if (!docs.has(id)) {
          remove.run(entry.key)
          changes.set(id, null)
        }
      }
      for (const [id, content] of docs) {
        const previous = this.entries.get(id)
        if (previous?.content === content) continue
        if (previous) remove.run(previous.key)
        else if (limit-- <= 0) continue
        changes.set(id, { key: Number(insert.run(id, content).lastInsertRowid), content })
      }
    })()
    for (const [id, value] of changes) {
      if (value) this.entries.set(id, value)
      else this.entries.delete(id)
    }
  }

  search(rows: StudioItem[], query: string) {
    const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
    const match = [...new Set(words.map(expression))].join(' AND ')
    if (!match) return []
    const allowed = new Map(rows.map(row => [row.id, row]))
    const hits = this.db.prepare('SELECT id, highlight(items, 1, char(1), char(2)) AS marked FROM items WHERE items MATCH ?')
    return (hits.all(match) as { id: string; marked: string }[]).flatMap(hit => {
      const row = allowed.get(hit.id)
      if (!row) return []
      const matchedTerms = [...new Set(Array.from(hit.marked.matchAll(/\x01([^\x02]+)\x02/g), m => m[1]!))]
      return [{ ...row, matchedTerms }]
    })
  }
}

// A generation belongs to exactly one authorized catalog. Reconcile against
// current sources on every read and batch, including removals and ACL changes.
export class StudioIndex {
  private active = new Projection(1)
  private shadow?: Projection
  private generation = 1

  update(rows: Iterable<StudioItem>, body: Body, action: 'start' | 'step' | 'cancel' | 'status', limit = 0) {
    const docs = documents(rows, body)
    this.active.sync(docs, Infinity)
    if (action === 'start' || action === 'cancel') {
      this.shadow?.db.close()
      this.shadow = action === 'start' ? new Projection(++this.generation) : undefined
    }
    try {
      this.shadow?.sync(docs, limit)
    } catch (error) {
      // A broken candidate must never take down reads of the active generation.
      this.shadow?.db.close()
      this.shadow = undefined
      if (action !== 'status') throw error
    }
    if (action === 'step' && this.shadow && this.shadow.entries.size === docs.size) {
      const previous = this.active
      this.active = this.shadow
      this.shadow = undefined
      previous.db.close()
    }
    const copied = this.shadow?.entries.size ?? docs.size
    return { active: this.active.generation, total: docs.size, building: this.shadow?.generation ?? null,
      copied, lag: docs.size - copied }
  }

  search(rows: StudioItem[], query: string, preview = false) {
    return (preview ? this.shadow : this.active)?.search(rows, query) ?? []
  }

  close() {
    this.active.db.close()
    this.shadow?.db.close()
  }
}

export function searchItems(rows: StudioItem[], query: string, body: Body) {
  const index = new StudioIndex()
  try {
    index.update(rows, body, 'status')
    return index.search(rows, query)
  } finally {
    index.close()
  }
}
