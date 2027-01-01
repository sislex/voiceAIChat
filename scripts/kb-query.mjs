// Core shares the runtime ranker. The standalone kb-tools package stays dependency-free.
import { join } from 'node:path'
import { loadConfig } from '../packages/kb-tools/config.mjs'
import { topicFiles } from '../packages/kb-tools/kb.mjs'
import { loadFileDocuments } from '../packages/knowledge/src/service.ts'
import { searchDocuments, tokenize } from '../packages/knowledge/src/engine.ts'

const [command, ...args] = process.argv.slice(2)
const query = args.filter(arg => !arg.startsWith('--')).join(' ')
if (!query) throw new Error('Укажите поисковый запрос')
const context = command === 'context'
const { root, kbDir } = loadConfig()
const topics = new Map(topicFiles().map(topic => [topic.path, topic.text]))
const documents = loadFileDocuments(join(root, kbDir), 'core', kbDir, {
  exists: path => topics.has(path),
  listMarkdown: () => [...topics.keys()],
  read: path => topics.get(path)
})
const results = await searchDocuments(documents, { query, limit: context ? 5 : 10 })
const byId = new Map(documents.map(item => [item.document.id, item]))
const hits = results.map(({ documentId, chunkId, title, heading, score }) => {
  const item = byId.get(documentId)
  const { text } = item.chunks.find(chunk => chunk.id === chunkId)
  // Preserve the local CLI's unqualified document and section IDs.
  const id = item.aliases[0]
  return { id: id + chunkId.slice(documentId.length), documentId: id, title, heading, text,
    tokens: tokenize(`${title} ${heading} ${text}`), score }
})
if (args.includes('--json')) console.log(JSON.stringify(hits, null, 2))
else if (!hits.length) console.log('Ничего не найдено')
else for (const hit of hits) {
  console.log(`\n## ${hit.title} / ${hit.heading}\n${hit.text.replace(/\s+/g, ' ').slice(0, context ? 700 : 280)}\nИсточник: ${hit.id} · score ${hit.score.toFixed(2)}`)
}
