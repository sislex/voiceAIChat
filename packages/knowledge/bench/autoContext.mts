import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { kbFiles } from '../../../apps/server/src/kb/files.js'
import { FileKnowledgeBaseService, loadFileDocuments } from '../src/service.js'
import { ScopedKnowledgeBase } from '../src/scoped.js'
import * as autoContext from '../src/autoContext.js'

const [metrics, core, ui] = process.argv.slice(2)
const projectId = 'e3dea006-b6f7-45ea-8fa3-97502501456d'
const view = { userId: 'benchmark', projectIds: [projectId], projectId }
const lines = (name: string) => readFileSync(metrics + '/' + name + '.jsonl', 'utf8')
  .trim().split('\n').map(line => JSON.parse(line.replaceAll('\\\\', '\\')))
type Row = { q: string; open: string[] }
const rows: Row[] = JSON.parse(readFileSync(metrics + '/cmpq.json', 'utf8'))
const searches = lines('usage31').filter(r => r.s === 'tool_search')
const pool = rows.filter(({ q }) => {
  const matches = searches.filter(r => r.q === q)
  return matches.length && matches.every(r => r.p === projectId)
})
assert.equal(pool.length, 487)
const sample = Array.from({ length: 239 }, (_, i) => pool[Math.floor(i * pool.length / 239)])
const digest = createHash('sha256').update(JSON.stringify(sample)).digest('hex')
assert.equal(digest, '83ed548bb5eb86a97a534a263bb8bb0c9a12dcc0da40bcbe31aec1511ff2ce7b')
class Corpus extends FileKnowledgeBaseService {
  constructor() {
    super(core, kbFiles)
    const child = loadFileDocuments(ui, 'core-ui', 'docs/kb', kbFiles)
    assert.equal(child.length, 29)
    for (const item of child) {
      this.documents.push(item)
      this.byId.set(item.document.id, item)
    }
  }
}
const articles = lines('kbdocs').map(row => ({
  ...row, scope: 'project', projectId: row.project_id,
  tags: JSON.parse(row.tags), areas: JSON.parse(row.areas)
}))
const kb = new ScopedKnowledgeBase(new Corpus(), {
  version: async () => 'frozen',
  documents: async () => articles,
  projectRepository: async () => 'https://github.com/sislex/voiceAIChat.git'
})
for (const build of [autoContext.buildKbAutoContext, autoContext.evaluateKbAutoContext].filter(Boolean)) {
  let empty = 0, hits = 0, chars = 0, tokens = 0
  for (const { q, open } of sample) {
    const auto = await build(kb, q, view)
    if (!auto.text) {
      empty++
      assert.equal(auto.sections.length, 0)
      assert.equal(auto.bundle.estimatedTokens, 0)
      continue
    }
    if (open.includes(auto.sections[0].documentId)) hits++
    assert.equal(auto.bundle.estimatedTokens, Math.ceil(auto.text.length / 4))
    chars += auto.text.length
    tokens += auto.bundle.estimatedTokens
  }
  console.log({ digest, build: build.name, empty, hits, chars, tokens })
}
