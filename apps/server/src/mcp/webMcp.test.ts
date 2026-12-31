import { createHmac } from 'node:crypto'
import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import { loadConfig } from '../config.js'
import { VoiceChatDb } from '../db/database.js'
import { registerWebMcp } from './webMcp.js'

it('requires both Web settings', () => {
  expect(loadConfig({ VC_WEB_URL: 'https://web' }).webService).toBeUndefined()
  expect(loadConfig({ VC_WEB_TURN_SECRET: 'secret' }).webService).toBeUndefined()
})

it('signs W1 requests, limits calls, restricts search and revokes grants', async () => {
  const app = Fastify()
  const db = new VoiceChatDb(':memory:')
  await db.ready
  const config = loadConfig({ VC_WEB_URL: 'https://web', VC_WEB_TURN_SECRET: 'secret', VC_WEB_PER_TURN: '1', VC_WEB_PER_DAY: '2' }).webService!
  const cost = vi.fn()
  const issue = registerWebMcp(app, '/mcp/web?k=x', config, (user, limit) => db.llm.reserveWebCall(user, limit), async (url, init) => {
    expect(url).toBe('https://web/mcp')
    const [version, payload, signature] = new Headers(init?.headers).get('authorization')!.split('.')
    expect(version).toBe('Bearer v1')
    expect(signature).toBe(createHmac('sha256', 'secret').update('v1.' + payload).digest('base64url'))
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
    expect(claims).toMatchObject({ sub: 'alice', cid: 'chat' })
    expect(claims.exp).toBeGreaterThan(Date.now() / 1000)
    return Response.json({ result: { tools: [{ name: 'web_fetch' }, { name: 'web_open' }, { name: 'web_search' }] } })
  })
  const open = (model: string) => issue({ model, userId: 'alice', conversationId: 'chat', onCost: cost,
    client: { send(req, h) {
      expect(req).toMatchObject({ userId: 'alice', nativeWebSearch: true, toolOnly: true })
      h.onDone('summary', { costUsd: 0.01 })
      return { cancel() {} }
    } }
  })
  const call = (url: string, name?: string) => app.inject({ method: 'POST', url,
    payload: { jsonrpc: '2.0', id: 1, method: name ? 'tools/call' : 'tools/list', params: { name, arguments: { query: 'weather' } } } })
  try {
    for (const model of ['sonnet', 'gpt-5']) {
      const grant = open(model)
      expect((await call(grant.webMcpUrl)).json().result.tools).toEqual([{ name: 'web_fetch' }, { name: 'web_open' }])
      expect((await call(grant.webMcpUrl, 'web_search')).json().result.isError).toBe(true)
      grant.close()
      expect((await call(grant.webMcpUrl)).statusCode).toBe(403)
    }
    for (const model of ['qwen-4-35b-a3b-direct', 'inkling-2-mini-direct']) {
      const grant = open(model)
      expect(grant.nativeWebSearch).toBe(false)
      expect((await call(grant.webMcpUrl)).json().result.tools.map((t: { name: string }) => t.name)).toContain('web_search')
      grant.close()
    }
    const gemma = open('gemma-4-31b-direct')
    expect((await call(gemma.webMcpUrl)).json().result.tools.map((t: { name: string }) => t.name)).toEqual(['web_fetch', 'web_open', 'web_search'])
    expect((await call(gemma.webMcpUrl, 'web_search')).body).toContain('summary')
    expect(cost).toHaveBeenCalledWith(0.01)
    expect((await call(gemma.webMcpUrl, 'web_fetch')).body).toContain('за ход')
    const fetches = await Promise.all(['a', 'b'].map(m => call(open(m).webMcpUrl, 'web_fetch')))
    expect(fetches.filter(r => r.body.includes('суточный лимит'))).toHaveLength(1)
    expect(await db.llm.reserveWebCall('bob', 2)).toBe(true)
    expect(await db.llm.reserveWebCall('alice', 2, Date.now() + 86400000)).toBe(true)
  } finally { await app.close(); await db.close() }
})
