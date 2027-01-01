import { describe, expect, it, vi } from 'vitest'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { indexBody, searchDocuments } from './engine.js'
import { registerKbTools } from './mcp.js'
import { ScopedKnowledgeBase } from './scoped.js'
import type { KnowledgeBaseService } from './types.js'
import { whereToEdit } from './where.js'

const view = { userId: 'u', projectIds: ['p'], projectId: 'p' }
function fixture(body: string, areas: string[] = []) {
  const item = indexBody(
    {
      id: 'core:parser.md',
      title: 'Parser',
      scope: 'usage',
      module: 'core',
      sourcePath: 'docs/kb/parser.md',
      areas,
      symbols: ['anotherFunction'],
      kind: 'feature'
    },
    body
  )
  const base = {
    search: vi.fn((request) => searchDocuments([item], request)),
    document: vi.fn(async () => item.document),
    topics: async () => [item.document]
  }
  const kb = new ScopedKnowledgeBase(base as unknown as KnowledgeBaseService, {
    version: async () => '1',
    documents: async () => [],
    projectRepository: async () => null
  })
  return { kb, base }
}

describe('where to edit', () => {
  it('cites the matched chunk, prefers explicit paths, deduplicates and limits', async () => {
    const { kb } = fixture(
      '# Input\nParser handles src/other.ts\n`src/input.ts` → `parseInput()` validates tokens.\n# Hidden\nsrc/unmatched.ts',
      ['src/input.ts']
    )
    const results = await whereToEdit(kb, view, 'parser src/input.ts', 'core', 1)
    expect(results).toMatchObject([
      {
        file: 'src/input.ts',
        functionName: 'parseInput',
        reason: expect.stringContaining('validates tokens'),
        source: { anchor: 'input' }
      }
    ])
  })

  it('does not pair document symbols and areas, combine files or invent paths', async () => {
    const { kb } = fixture('Parser uses a.ts and b.ts → otherFunction()', [
      'src',
      'src/**/*.ts',
      'src/meta.ts'
    ])
    const results = await whereToEdit(kb, view, 'parser src/guess.ts')
    expect(results.map((x) => x.file).sort()).toEqual(['a.ts', 'b.ts', 'src/meta.ts'])
    expect(results.every((x) => x.functionName === null)).toBe(true)
    expect(results.find((x) => x.file === 'src/meta.ts')?.reason).toContain('areas')
  })

  it('rejects navigation and conflicting views before opening documents', async () => {
    const { kb, base } = fixture('Parser src/secret.ts')
    expect(await whereToEdit(kb, view, 'parsez')).toEqual([])
    expect(await whereToEdit(kb, { ...view, projectIds: [] }, 'Parser')).toEqual([])
    expect(await whereToEdit(kb, { ...view, module: 'ui' }, 'Parser', 'core')).toEqual([])
    expect(await whereToEdit(kb, { ...view, scope: 'project' }, 'Parser')).toEqual([])
    expect(base.document).not.toHaveBeenCalled()
  })

  it('distinguishes function locations from call arguments and product names', async () => {
    const { kb } = fixture(
      [
        'Parser on Node.js',
        'readFile(src/config.ts)',
        'parseInput() (src/input.ts:12) parses input',
        'src/output.ts:42 — function emitOutput'
      ].join('\n')
    )
    const hits = await whereToEdit(kb, view, 'parser')
    expect(Object.fromEntries(hits.map((hit) => [hit.file, hit.functionName]))).toEqual({
      'src/input.ts': 'parseInput',
      'src/config.ts': null,
      'src/output.ts': 'emitOutput'
    })
  })

  it('keeps only the active project and the current user, even for a member of both projects', async () => {
    const { base } = fixture('Unrelated')
    const common = {
      title: 'Parser',
      kind: 'feature' as const,
      tags: [],
      areas: [],
      checkedOn: null,
      createdBy: 'u',
      createdAt: 1,
      updatedAt: 1
    }
    const kb = new ScopedKnowledgeBase(base as unknown as KnowledgeBaseService, {
      version: async () => '1',
      projectRepository: async () => null,
      documents: async () => [
        ...['p', 'other'].map((id) => ({
          ...common,
          id,
          scope: 'project' as const,
          projectId: id,
          ownerId: null,
          body: 'Parser src/' + id + '.ts'
        })),
        ...['u', 'foreign'].map((id) => ({
          ...common,
          id,
          scope: 'user' as const,
          projectId: null,
          ownerId: id,
          body: 'Parser src/' + id + '.ts'
        }))
      ]
    })
    const hits = await whereToEdit(kb, { ...view, projectIds: ['p', 'other'] }, 'Parser')
    expect(hits.map((hit) => hit.file).sort()).toEqual(['src/p.ts', 'src/u.ts'])
  })

  it('honors disabled document access and reports missing functions explicitly', async () => {
    const { kb, base } = fixture('Parser in src/input.ts')
    const registerTool = vi.fn()
    const entry = { ...view, conversationId: 'c', turnId: 't', disabledTools: ['document' as const] }
    registerKbTools({ registerTool } as unknown as McpServer, kb, view, entry)
    const call = registerTool.mock.calls.find(([name]) => name === 'search')![2]
    const request = { query: 'Parser', answer: 'where' }
    expect(await call(request)).toMatchObject({ isError: true })
    expect(base.document).not.toHaveBeenCalled()
    entry.disabledTools.pop()
    const text = (await call(request)).content[0].text
    expect(text).toContain('Файл: src/input.ts · Функция: не указана')
    expect(text).toContain('Источник: core:parser.md')
  })

  it('reports absent coordinates and preserves default MCP search', async () => {
    const { kb } = fixture('Parser references ../private.ts https://site/x.ts /abs.ts')
    const registerTool = vi.fn()
    registerKbTools({ registerTool } as unknown as McpServer, kb, view, {
      ...view,
      conversationId: 'c',
      turnId: 't'
    })
    const call = registerTool.mock.calls.find(([name]) => name === 'search')![2]
    expect((await call({ query: 'Parser', answer: 'where' })).content[0].text).toContain(
      'нет подтверждённого файла'
    )
    expect((await call({ query: 'Parser' })).content[0].text).toContain('core:parser.md')
  })
})
