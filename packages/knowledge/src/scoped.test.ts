import { describe, expect, it, vi } from 'vitest'
import type { KbSearchRequest, KbSearchResult } from '@voicechat/shared'
import { ScopedKnowledgeBase } from './scoped.js'
import type { KbScopedStore, KbStoredDocument } from './ports.js'
import type { KnowledgeBaseService } from './types.js'

const usageHit: KbSearchResult = {
  documentId: 'usage',
  chunkId: 'a-usage',
  title: 'Usage',
  heading: 'Usage',
  excerpt: 'needle',
  score: .01,
  matchTypes: ['semantic'],
  explanation: 'подтверждено',
  freshness: 'unknown',
  sourcePath: 'docs/kb/usage.md',
  anchor: 'usage',
  symbols: [],
  relatedFiles: [],
  scope: 'usage',
  projectId: null
}

const stored: KbStoredDocument = {
  id: 'z-personal',
  scope: 'user',
  ownerId: 'u',
  projectId: null,
  title: 'Personal',
  kind: 'feature',
  tags: [],
  areas: [],
  body: '# Personal\n\nneedle needle needle',
  checkedOn: null,
  createdBy: 'u',
  createdAt: 1,
  updatedAt: 1
}

describe('ScopedKnowledgeBase search', () => {
  it('keeps literal matches first across sources and suppresses unrelated suggestions', async () => {
    const base = {
      search: async ({ query }: KbSearchRequest) => query === 'camera_busy' ? [usageHit] : [],
      topics: async () => []
    } as unknown as KnowledgeBaseService
    const service = new ScopedKnowledgeBase(base, {
      version: async () => '1',
      documents: async () => [{ ...stored, title: 'Media', body: 'media camera_busy' }],
      projectRepository: async () => null
    })
    const view = { userId: 'u', projectIds: [] }
    expect((await service.search({ query: 'camera_busy', limit: 1 }, view))[0].documentId).toBe(stored.id)
    expect(await service.search({ query: 'asko_media ackostroy.by' }, view)).toEqual([])
  })

  it('объединяет разные корпуса по рангу, а не по несопоставимому BM25 score', async () => {
    const base: KnowledgeBaseService = {
      status: async () => ({ available: true, mode: 'source', searchMode: 'lexical', version: 'v', createdAt: 'now', documents: 1, chunks: 1, staleDocuments: 0 }),
      topics: async () => [],
      document: async () => null,
      search: async () => [usageHit],
      context: async () => ({ query: '', confidence: 'low', autoInjectAllowed: false, sections: [], relatedFiles: [], relatedDocuments: [], staleWarnings: [], estimatedTokens: 0 })
    }
    const store: KbScopedStore = {
      version: async () => '1',
      documents: async () => [stored],
      projectRepository: async () => null
    }
    const service = new ScopedKnowledgeBase(base, store)
    const results = await service.search(
      { query: 'needle', limit: 2 },
      { userId: 'u', projectIds: [] }
    )
    expect(results).toHaveLength(2)
    expect(results[0].chunkId).toBe('a-usage')
    expect(results[1].score).toBeGreaterThan(results[0].score)
  })
})

function repositoryFixture() {
  const view = { userId: 'u', projectIds: ['p', 'second'], projectId: 'p' }
  const repo = 'https://github.com/sislex/voiceAIChat.git'
  const child = 'https://github.com/sislex/make.git'
  const map = [
    '| Module | Repository | Knowledge base | Owner responsibility |',
    '|---|---|---|---|',
    '| `core` | `sislex/voiceAIChat` | `core:README.md` (`docs/kb`) | Contracts |',
    '| `make` | `sislex/make` | `make:README.md` (`docs/kb`) | Preview |'
  ].join('\n')
  const modules = [
    { id: 'core', repository: null }, { id: 'make', repository: 'https://github.com/example/unrelated' },
    { id: 'stable', repository: child }, { id: 'preview', repository: child, ref: 'dev' }
  ].map(item => ({ status: 'ready', ref: 'main', ...item }))
  const search = vi.fn(async ({ query, module }: KbSearchRequest) => {
    if (query !== 'needle' && !(query === 'childOnly' && module === 'preview')) return []
    return [{ ...usageHit, module, documentId: module + ':topic.md', chunkId: module + ':topic.md#usage',
      excerpt: module + ' private excerpt', symbols: ['internal'], relatedFiles: ['implementation.ts'] }]
  })
  const document = vi.fn(async (id: string) => id === 'core:modules.md' ? { body: map } : null)
  const base = {
    modules: async () => modules, search, document,
    topics: async () => modules.map(({ id }) => ({
      ...usageHit, id: id + ':topic.md', module: id, title: 'Deployment', kind: 'feature', tags: ['release']
    }))
  } as unknown as KnowledgeBaseService
  const projectRepository = vi.fn(async () => repo)
  const kb = new ScopedKnowledgeBase(base, {
    version: async () => '1', projectRepository,
    documents: async () => [
      { ...stored, id: 'hidden', ownerId: 'other', title: 'Unpublished' },
      { ...stored, id: 'second', scope: 'project', projectId: 'second', title: 'Unpublished' },
      { ...stored, id: 'local', scope: 'project', projectId: 'p', title: 'Deployment' }
    ]
  })
  return { kb, view, projectRepository, search, document }
}

describe('Repository routing', () => {
  it('resolves Core, follows only the registered owner repository and returns a reference', async () => {
    const { kb, view, search, document } = repositoryFixture()
    const hits = await kb.search({ query: 'needle' }, view)
    expect(search.mock.calls.map(([r]) => r.module)).toEqual(['core', 'preview'])
    expect(hits.map(hit => hit.documentId)).toEqual(['core:topic.md', 'local', 'preview:topic.md'])
    expect(hits[2]).toMatchObject({ excerpt: '', symbols: [], relatedFiles: [], score: 0 })
    expect((await kb.context('childOnly', 3500, view)).sections).toEqual([])
    expect(document.mock.calls.flat()).not.toContain('preview:topic.md')
  })

  it('keeps explicit modules strict and honors authorized repository overrides', async () => {
    const { kb, view, search, projectRepository } = repositoryFixture()
    expect(await kb.search({ query: 'needle', module: 'core' }, view)).toHaveLength(1)
    expect(await kb.search({ query: 'needle', scope: 'usage' },
      { ...view, repository: 'git@github.com:sislex/make.git' })).toMatchObject([{ module: 'preview' }])
    expect(await kb.search({ query: 'needle', scope: 'usage' },
      { ...view, repository: 'https://github.com/org/missing' })).toEqual([])
    expect(projectRepository).not.toHaveBeenCalled()
    expect(search).toHaveBeenCalledTimes(2)
  })

  it('does not infer a project from membership and keeps global public search available', async () => {
    const { kb, projectRepository, search } = repositoryFixture()
    await kb.search({ query: 'needle' }, { userId: 'u', projectIds: ['p'] })
    const anonymous = await kb.search({ query: 'needle' }, { userId: null, projectIds: ['p'] })
    expect(anonymous).toHaveLength(1)
    expect(search.mock.calls.map(([r]) => r.module)).toEqual([undefined, undefined])
    expect(projectRepository).not.toHaveBeenCalled()
  })

  it('suggests visible metadata only and never injects suggestions', async () => {
    const { kb, view } = repositoryFixture()
    const query = 'Deploymnt'
    const hits = await kb.search({ query }, view)
    expect(hits.map(hit => hit.documentId).sort()).toEqual(['core:topic.md', 'local'])
    expect(hits.every(hit => !hit.excerpt && !hit.score && !hit.matchTypes.length)).toBe(true)
    expect((await kb.context(query, 3500, view)).sections).toEqual([])
    expect(await kb.search({ query, tags: ['unknown'] }, view)).toEqual([])
    expect(await kb.search({ query, module: 'preview', limit: 1 }, view)).toMatchObject([{ module: 'preview' }])
    expect(await kb.search({ query: 'Unpublshed', scope: 'user' }, view)).toEqual([])
    expect(await kb.search({ query: '   ' }, view)).toEqual([])
    expect(await kb.search({ query: 'dxy' }, view)).toEqual([])
  })

  it('rejects attempts to widen conversation, tab and module restrictions before lookup', async () => {
    const { kb, view, search, projectRepository } = repositoryFixture()
    const query = 'needle'
    for (const projectId of ['second', 'foreign', '']) {
      expect(await kb.search({ query, projectId }, view)).toEqual([])
    }
    expect(await kb.search({ query }, { ...view, projectIds: [] })).toEqual([])
    expect(await kb.search({ query, scope: 'usage' }, { ...view, scope: 'user' })).toEqual([])
    expect(await kb.search({ query, module: 'core' }, { ...view, module: 'preview' })).toEqual([])
    expect(projectRepository).not.toHaveBeenCalled()
    expect(search).not.toHaveBeenCalled()
  })
})
