import { describe, expect, it } from 'vitest'
import { indexBody, loadDocument, markdownHeadings, searchDocuments } from './engine.js'
import type { KbFiles } from './ports.js'

const meta = {
  id: 'doc',
  title: 'Документ',
  kind: 'feature' as const,
  scope: 'usage' as const,
  sourcePath: 'docs/kb/doc.md'
}

describe('Markdown index', () => {
  it('игнорирует заголовки в fenced code и делает повторные anchors уникальными', () => {
    const body = [
      '# Документ',
      '',
      '```md',
      '## Не раздел',
      '```',
      '',
      '## Повтор',
      'Первый.',
      '',
      '## Повтор',
      'Второй.'
    ].join('\n')
    expect(markdownHeadings(body).map(({ title, anchor }) => ({ title, anchor }))).toEqual([
      { title: 'Документ', anchor: 'документ' },
      { title: 'Повтор', anchor: 'повтор' },
      { title: 'Повтор', anchor: 'повтор-2' }
    ])
    expect(indexBody(meta, body).chunks.map((chunk) => chunk.id)).toEqual([
      'doc#документ',
      'doc#повтор',
      'doc#повтор-2'
    ])
  })

  it('treats a line starting with inline code as prose, not as an unclosed fence', () => {
    const body = [
      '# Document',
      '',
      '```` ```questions ```` block is rendered by the column.',
      '',
      '## After inline code',
      'Text.',
      '',
      '````md',
      '```',
      '## Not a section',
      '````',
      '',
      '## After nested fence',
      'Text.'
    ].join('\n')
    expect(markdownHeadings(body).map(({ title }) => title)).toEqual([
      'Document',
      'After inline code',
      'After nested fence'
    ])
  })

  it('назначает точное metadata-совпадение одному наиболее релевантному разделу', async () => {
    const indexed = indexBody(
      { ...meta, symbols: ['UniqueSymbol'] },
      '# Документ\n\nВведение.\n\n## Первый\n\nАльфа.\n\n## Второй\n\nБета.'
    )
    const results = await searchDocuments([indexed], { query: 'UniqueSymbol', limit: 10 })
    expect(results).toHaveLength(1)
    expect(results[0].matchTypes).toContain('symbol')
  })

  it('matches word forms and the parts of an identifier, and shows the matching place', async () => {
    const indexed = indexBody(meta, '# Документ\n\nВведение.\n\n## Цены\n\n' + 'Вводный текст. '.repeat(60) + 'Лимиты бесплатного тарифа задаёт siteTariffs.')
    for (const query of ['лимитов', 'тарифы', 'site tariff', 'siteTariffs']) {
      const [first] = await searchDocuments([indexed], { query })
      expect(first?.heading, query).toBe('Цены')
      expect(first!.excerpt, query).toContain('siteTariffs')
    }
  })

  it('не объявляет файловую статью свежей только из-за updated во frontmatter', () => {
    const path = '/repo/docs/kb/topic.md'
    const files: KbFiles = {
      exists: () => true,
      listMarkdown: () => [path],
      read: () => '---\nupdated: 2026-11-01\n---\n# Topic\n\nBody'
    }
    expect(loadDocument('/repo/docs/kb', path, 'core', 'docs/kb', files).document.freshness).toBe('unknown')
  })
})

describe('order of sections', () => {
  it.each([
    ['POST /api/chats/:id/turns', 'POST /api/chats/:id/turns', 'POST /api/chats/:id/turns/cancel'],
    ['camera_busy', 'camera_busy', 'camera busy'],
    ['claude.send', 'claude.send', 'claude send'],
    ['messageId', 'messageId', 'message id'],
    ['turns.ts', 'src/turns.ts', 'turns ts'],
    ['orchestration/runManager.ts', 'apps/server/src/orchestration/runManager.ts', 'orchestration run manager ts']
  ])('puts every literal %s ahead of repeated parts and metadata', async (query, literal, words) => {
    const noise = indexBody({ ...meta, id: 'noise', aliases: [query] }, words.repeat(40))
    const target = indexBody(meta, '## First\n' + 'intro '.repeat(400) + literal + '.\n## Second\n' + literal)
    const hits = await searchDocuments([noise, target], { query })
    expect(hits.map(hit => hit.documentId)).toEqual(['doc', 'doc', 'noise'])
    expect(hits[1].score).toBeGreaterThan(hits[2].score)
  })

  it('finds the Kanban plan owner by its relative path', async () => {
    const module = 'kanban'
    const docs = ['releases', 'board-and-tasks', 'settings'].map(name =>
      indexBody({ ...meta, module, id: module + ':' + name + '.md' }, 'orchestration run manager ci/runManager.ts'))
    docs.push(indexBody({ ...meta, module, id: 'kanban:ci-qa-merge.md' },
      '## Assistant and plan boundary\norchestration/runManager.ts owns plan execution;'))
    const hits = await searchDocuments(docs, { query: 'orchestration/runManager.ts', module, limit: 3 })
    expect(hits[0].documentId).toBe('kanban:ci-qa-merge.md')
  })

  it('falls back to ordinary words when there is no literal match', async () => {
    const doc = indexBody(meta, '## Limits\nBilling limit')
    const hits = await searchDocuments([doc], { query: 'billing_limit' })
    expect(hits[0]).toMatchObject({ heading: 'Limits', matchTypes: ['lexical'] })
  })

  it('shows other documents before further sections of the same one', async () => {
    const long = indexBody({ ...meta, id: 'long.md', title: 'Long' }, ['# Long', ...['One', 'Two', 'Three'].map(name => `## ${name}\nbilling limit billing limit`)].join('\n'))
    const short = indexBody({ ...meta, id: 'short.md', title: 'Short' }, '# Short\n## Part\nbilling limit and several other words about quite different things')
    const ids = (await searchDocuments([long, short], { query: 'billing limit', limit: 3 })).map(item => item.documentId)
    expect(ids).toEqual(['long.md', 'short.md', 'long.md'])
  })
})
