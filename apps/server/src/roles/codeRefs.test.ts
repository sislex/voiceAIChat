import { expect, it, vi } from 'vitest'
import { makeLineReader, parseCodeRefs, withSource, openStandWindow } from './codeRefs.js'

it('reads places in the forms models write them', () => {
  expect(parseCodeRefs([
    'Меню строится в двух местах.',
    '- стенд 2, src/a.ts:12-40 — обработчик',
    '1. `стенд 2 · src/b.css:7` — стиль',
    '* Stand #3: docs/c.md:1–9: правило',
    'src/without-stand.ts:4-8 — без стенда'
  ].join('\n'))).toEqual([
    { stand: '2', path: 'src/a.ts', from: 12, to: 40, note: 'обработчик' },
    { stand: '2', path: 'src/b.css', from: 7, to: 7, note: 'стиль' },
    { stand: '3', path: 'docs/c.md', from: 1, to: 9, note: 'правило' }
  ])
  expect(parseCodeRefs('стенд 1, a.ts:5-9000 — всё')[0]).toMatchObject({ from: 5, to: 164 })
})

it('adds the exact source of every place and names the ones that failed', async () => {
  const text = await withSource('стенд 2, a.ts:1-2 — один\nстенд 2, gone.ts:1-2 — два', async ref => {
    if (ref.path === 'gone.ts') throw Error('нет файла')
    return '  const a = 1\n  const b = 2'
  })
  expect(text).toContain('=== стенд 2, a.ts:1-2\n  const a = 1\n  const b = 2')
  expect(text).toContain('[не прочитано: нет файла]')
  expect(await withSource('Ничего не нашёл', async () => '')).toBe('Ничего не нашёл')
  const long = await withSource(Array.from({ length: 5 }, (_, i) => `стенд 2, ${i}.ts:1-9 — x`).join('\n'), async () => 'x'.repeat(9_000))
  expect(long).toContain('[ещё мест: 2')
})

it('asks Make for the lines through its read-only address', async () => {
  const fetchImpl = vi.fn(async (_url: URL, _init: RequestInit) => new Response('event: message\ndata: ' + JSON.stringify({ result: { content: [{ text: JSON.stringify({ content: 'x' }) }] } }) + '\n\n'))
  const read = makeLineReader('http://make.test/mcp/make?k=s&conv=c', fetchImpl as never)
  expect(await read({ stand: '2', path: 'a.ts', from: 3, to: 5, note: '' })).toBe('x')
  const [url, init] = fetchImpl.mock.calls[0]!
  expect(url.searchParams.get('ro')).toBe('1')
  expect(JSON.parse(String(init.body)).params.arguments).toEqual({ stand: 2, action: 'read', path: 'a.ts', offset: 3, limit: 3 })
})

it('opens a stand window for a check and closes only the one it opened', async () => {
  const setup = (live: boolean, opens = true) => {
    const actions: string[] = []
    const fetchImpl = async (_url: URL, init: RequestInit) => {
      const { action } = JSON.parse(String(init.body)).params.arguments as { action: string }
      actions.push(action)
      return new Response(JSON.stringify({ result: { content: [{ text: JSON.stringify({ ready: action === 'status' ? live : action === 'open' && opens }) }] } }))
    }
    return { actions, window: openStandWindow('http://make.test/mcp/make?k=s', 6, fetchImpl as never) }
  }
  const fresh = setup(false)
  await (await fresh.window)!()
  expect(fresh.actions).toEqual(['status', 'open', 'close'])
  const own = setup(true)
  await (await own.window)!()
  expect(own.actions).toEqual(['status'])
  expect(await setup(false, false).window).toBeUndefined()
})
