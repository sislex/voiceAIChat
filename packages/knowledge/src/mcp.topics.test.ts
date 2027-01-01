import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { KbDocumentSummary } from '@voicechat/shared'
import { registerKbTools } from './mcp.js'
import type { KnowledgeBaseService } from './types.js'

function topic(id: string, module?: string): KbDocumentSummary {
  return {
    ...(module ? { module } : {}),
    id, title: `Документ ${id}`, kind: 'feature', scope: 'usage', tags: [], packages: [],
    freshness: 'current', sourcePath: `docs/kb/${id}.md`
  }
}

function fixture(documents: KbDocumentSummary[]) {
  const view = { userId: 'u', projectIds: ['p'], projectId: 'p' }
  const topics = vi.fn(async () => documents)
  const registerTool = vi.fn()
  registerKbTools(
    { registerTool } as unknown as McpServer,
    { topics } as unknown as KnowledgeBaseService,
    view,
    { userId: 'u', conversationId: 'c', projectId: 'p', turnId: 't' } as Parameters<typeof registerKbTools>[3]
  )
  const registration = registerTool.mock.calls.find(([name]) => name === 'topics')!
  const schema = z.object(registration[1].inputSchema)
  const call = (args: { module?: string; offset?: number } = {}) =>
    registration[2](schema.parse(args)) as Promise<{ content: Array<{ text: string }>; isError?: boolean }>
  return { call, topics, view }
}

it('binds a missing project from the conversation without changing the user query', async () => {
  const search = vi.fn(async () => [])
  const registerTool = vi.fn()
  registerKbTools({ registerTool } as unknown as McpServer, { search } as unknown as KnowledgeBaseService,
    { userId: 'u', projectIds: ['p'] }, { userId: 'u', conversationId: 'c', projectId: 'p', turnId: 't' })
  const registration = registerTool.mock.calls.find(([name]) => name === 'search')!
  await registration[2]({ query: 'Widget' })
  expect(search).toHaveBeenCalledWith(expect.objectContaining({ query: 'Widget' }),
    { userId: 'u', projectIds: ['p'], projectId: 'p' })
})

describe('MCP topics', () => {
  const documents = [
    topic('other:one', 'other'),
    ...Array.from({ length: 205 }, (_, i) => topic(`core:${i}`, 'core'))
  ]

  it('без модуля показывает только счётчики видимых документов и пример вызова', async () => {
    const { call, topics, view } = fixture(documents)
    const result = await call()
    expect(topics).toHaveBeenCalledWith(view)
    const text = result.content[0].text
    expect(text).toContain('core: 205')
    expect(text).toContain('other: 1')
    expect(text).toContain('topics с {"module":"other"}')
    expect(text).not.toContain('Документ')
    expect(text).not.toContain('docs/kb/')
  })

  it('выдаёт только документы выбранного модуля страницами без пропусков и повторов', async () => {
    const { call } = fixture(documents)
    const first = (await call({ module: 'core' })).content[0].text
    const second = (await call({ module: 'core', offset: 100 })).content[0].text
    const last = (await call({ module: 'core', offset: 200 })).content[0].text
    const ids = (text: string) => text.split('\n').filter(line => line.startsWith('- ')).map(line => line.split(' ')[1])
    expect(ids(first)).toHaveLength(100)
    expect(first.split('\n')).toHaveLength(100)
    expect(second.split('\n')).toHaveLength(100)
    expect(first).toContain('Осталось документов: 105')
    expect(first).toContain('{"module":"core","offset":100}')
    expect(ids(second)).toHaveLength(100)
    expect(second).toContain('Осталось документов: 5')
    expect(second).toContain('{"module":"core","offset":200}')
    expect(ids(last)).toHaveLength(5)
    expect(last).not.toContain('offset')
    expect([...ids(first), ...ids(second), ...ids(last)]).toEqual(documents.slice(1).map(item => item.id))
  })

  it('не предлагает продолжение на границе страницы и сообщает о конце списка', async () => {
    const { call } = fixture(documents.slice(1, 101))
    const page = await call({ module: 'core' })
    expect(page.content[0].text.split('\n')).toHaveLength(100)
    expect(page.content[0].text).not.toContain('offset')
    const end = await call({ module: 'core', offset: 100 })
    expect(end.content[0].text).toContain('больше нет документов')
    expect(() => call({ module: 'core', offset: -1 })).toThrow()
    expect(() => call({ module: 'core', offset: 1.5 })).toThrow()
  })

  it('для неизвестного модуля перечисляет доступные модули без документов', async () => {
    const { call } = fixture(documents)
    const result = await call({ module: 'missing' })
    expect(result.isError).toBe(true)
    const text = result.content[0].text
    expect(text).toContain('Модуль «missing» не найден')
    expect(text).toContain('core: 205')
    expect(text).toContain('other: 1')
    expect(text).not.toContain('docs/kb/')
  })

  it('сохраняет одну строку на документ с многострочным заголовком', async () => {
    const { call } = fixture([{ ...topic('core:one', 'core'), title: 'Первая\nвторая' }])
    const result = await call({ module: 'core' })
    expect(result.content[0].text).toBe('- core:one · Первая вторая (feature) — docs/kb/core:one.md')
  })

  it('сообщает об неизвестном модуле и при пустой базе', async () => {
    const result = await fixture([]).call({ module: 'missing' })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain('Модуль «missing» не найден')
    expect(result.content[0].text).toContain('Доступных модулей нет')
  })

  it('сохраняет доступ к статьям без модуля и обрабатывает пустую базу', async () => {
    const { call } = fixture([topic('personal'), topic('core:one', 'core')])
    expect((await call()).content[0].text).toContain('без модуля: 1')
    const page = (await call({ module: 'без модуля' })).content[0].text
    expect(page).toContain('Документ personal')
    expect(page).not.toContain('core:one')
    expect((await fixture([]).call()).content[0].text).toBe('База знаний пуста.')
  })
})
