import Fastify from 'fastify'
import { beforeEach, expect, it, vi } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { REST, REMOTE_SCREEN_NOTICE, type RemoteScreenResult } from '@voicechat/shared'
import { registerRemoteBashMcp, RemoteFileBroker } from '../mcp/remoteBashMcp.js'
import { setupRestHarness } from './restHarness.js'

const h = setupRestHarness()
let id: string
const image = { mimeType: 'image/png' as const, data: Buffer.from('sample').toString('base64'), width: 3, height: 2 }
const frames: Record<string, unknown>[] = []
const headers = (name: string) => ({ authorization: 'Bearer ' + signToken({ name, role: 'developer' }, h.SECRET) })
const post = (url: string, payload: object, user = 'owner') =>
  h.inj({ method: 'POST', url, payload, headers: user === 'admin' ? {} : headers(user) })
const policy = (remoteScreen: string, user?: string) => post(REST.agentPolicy(id), { policy: { remoteScreen } }, user)
const capture = (user?: string) => post(REST.agentScreen(id, 'capture'), { format: 'png' }, user)

beforeEach(async () => {
  frames.length = 0
  for (const name of ['owner', 'other']) await h.db.identity.createUser(name, '', 'developer')
  id = (await h.db.machines.createAgent('owner', 'Test')).id
  h.agentRegistry.register(id, 'Test', {
    close() {},
    send(data) {
      const frame = JSON.parse(data)
      frames.push(frame)
      if (!frame.requestId) return
      const result: RemoteScreenResult = frame.t === 'screen.capabilities'
        ? { os: 'linux', capture: 'granted', input: 'missing', hints: [] }
        : frame.t === 'browser.open' ? { sessionId: 'session' }
        : ['browser.screenshot', 'screen.capture'].includes(frame.t) ? image : { ok: true }
      void h.agentRegistry.handleMessage(id, { t: 'remoteScreen.result', requestId: frame.requestId, result })
    }
  })
})

it('requires explicit access even for admin and limits policy edits to owner or admin', async () => {
  expect((await h.db.machines.machinePolicy(id))?.policy.remoteScreen).toBe('off')
  expect((await capture('admin')).statusCode).toBe(403)
  expect((await policy('control', 'other')).statusCode).toBe(404)
  expect((await policy('bad')).statusCode).toBe(400)
  expect((await policy('browser')).statusCode).toBe(200)
  expect(frames).toContainEqual(expect.objectContaining({ t: 'agent.policy', remoteScreenNotice: REMOTE_SCREEN_NOTICE }))
  const open = REST.agentBrowser(id, 'open')
  expect((await post(open, {}, 'other')).statusCode).toBe(403)
  expect((await post(open, { headless: true })).statusCode).toBe(400)
  expect((await post(open, { url: 'https://example.org' })).json()).toEqual({ sessionId: 'session' })
  expect((await post(REST.agentBrowser(id, 'click'), { sessionId: 's', x: 1 })).statusCode).toBe(400)
  expect((await capture()).statusCode).toBe(403)
  expect((await policy('view', 'admin')).statusCode).toBe(200)
  expect((await capture('other')).statusCode).toBe(403)
  expect((await h.inj({ method: 'GET', url: REST.agentScreenCapabilities(id) })).json().input).toBe('missing')
  const response = await capture()
  expect(response.headers['content-type']).toBe('image/png')
  expect(response.rawPayload).toEqual(Buffer.from('sample'))
  const input = () => post(REST.agentScreen(id, 'input'), { type: 'text', text: 'private' })
  expect((await input()).statusCode).toBe(403)
  await policy('control')
  expect((await input()).statusCode).toBe(200)
  await policy('off')
  expect((await capture()).statusCode).toBe(403)
  const log = await h.db.machines.listMachineCommands(id)
  expect(log).toContainEqual(expect.objectContaining({ command: 'screen.input', userId: 'owner', exitCode: 0 }))
  expect(log).toContainEqual(expect.objectContaining({ command: 'remoteScreen.view', userId: 'admin' }))
  expect(JSON.stringify(log)).not.toContain('private')
  expect(JSON.stringify(log)).not.toContain(image.data)
})

it('ignores a response from another machine and cancels outstanding requests on revocation', async () => {
  await policy('control')
  const send = vi.fn()
  h.agentRegistry.unregister(id)
  h.agentRegistry.register(id, 'Test', { send, close() {} }, (await h.db.machines.machinePolicy(id))!.policy)
  const pending = h.agentRegistry.remoteScreen(id, { t: 'screen.capture', format: 'png' })
  const { requestId } = JSON.parse(send.mock.calls.at(-1)![0])
  await h.agentRegistry.handleMessage('other', { t: 'remoteScreen.result', requestId, result: image })
  const rejected = expect(pending).rejects.toThrow('screen_forbidden')
  await policy('browser')
  await rejected
})

it('binds MCP tools to the selected machine and live turn, returning image content', async () => {
  const app = Fastify()
  const broker = new RemoteFileBroker()
  const bind = (userId: string) => broker.register('token', [], { userId, conversationId: 'chat', screenAgentId: id })
  bind('owner')
  registerRemoteBashMcp(app, h.agentRegistry, 'secret', undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, { db: h.db, scope: token => broker.scope(token) })
  async function rpc(method: string, params = {}, extra = '') {
    const response = await app.inject({
      method: 'POST', url: '/mcp/remote-bash?k=secret&files=token&conv=chat&agent=' + id + extra,
      headers: { accept: 'application/json, text/event-stream' },
      payload: { jsonrpc: '2.0', id: 1, method, params }
    })
    return response.json().result
  }
  const names = async (extra = '') => (await rpc('tools/list', {}, extra)).tools
    .map((tool: { name: string }) => tool.name).filter((name: string) => name.startsWith('machine_'))
  try {
    expect(await names()).toEqual([])
    await policy('control')
    expect(await names()).toHaveLength(8)
    expect(await names('&ro=1')).toEqual(['machine_browser_screenshot', 'machine_browser_axtree', 'machine_screen_capture'])
    const result = await rpc('tools/call', { name: 'machine_screen_capture', arguments: { format: 'png' } })
    expect(result.content).toEqual([{ type: 'image', data: image.data, mimeType: image.mimeType }])
    expect((await h.db.machines.listMachineCommands(id))[0]).toMatchObject({ source: 'chat', conversationId: 'chat' })
    await policy('view')
    expect(await names()).not.toContain('machine_screen_input')
    bind('other')
    expect(await names()).toEqual([])
    broker.unregister('token')
    expect(await names()).toEqual([])
  } finally { await app.close() }
})

it('returns HTTP 200 for Agent 0.31 browser commands and screen input', async () => {
  await policy('control')
  const session = { sessionId: 's1' }
  const tree = {
    nodes: [{ nodeId: '1', role: 'document', childIds: ['2'] }, { nodeId: '2', name: 'Example' }],
    truncated: false
  }
  const results = {
    'browser.open': session, 'browser.navigate': {}, 'browser.click': {}, 'browser.type': {},
    'browser.key': {}, 'browser.screenshot': image, 'browser.axtree': tree, 'browser.close': {}
  }
  h.agentRegistry.unregister(id)
  h.agentRegistry.register(id, 'Test', {
    close() {},
    send(data) {
      const { t, requestId } = JSON.parse(data)
      if (!requestId) return
      void h.agentRegistry.handleMessage(id, t === 'screen.input'
        ? { t: 'screen.result', requestId, ok: true, result: { done: true } }
        : { t: 'browser.result', requestId, result: results[t as keyof typeof results] })
    }
  }, (await h.db.machines.machinePolicy(id))!.policy)

  const browser = async (action: Parameters<typeof REST.agentBrowser>[1], payload = {}) => {
    const response = await post(REST.agentBrowser(id, action), action === 'open' ? payload : { ...session, ...payload })
    expect(response.statusCode, action).toBe(200)
    return response
  }
  expect((await browser('open')).json()).toEqual(session)
  expect((await browser('navigate', { url: 'https://example.com' })).json()).toEqual({ ok: true })
  expect((await browser('click', { x: 1, y: 2 })).json()).toEqual({ ok: true })
  expect((await browser('type', { text: 'Example' })).json()).toEqual({ ok: true })
  expect((await browser('key', { key: 'Enter' })).json()).toEqual({ ok: true })
  expect((await browser('axtree')).json()).toEqual(tree)
  expect((await browser('screenshot', { format: 'png' })).rawPayload).toEqual(Buffer.from('sample'))
  expect((await browser('close')).json()).toEqual({ ok: true })
  const input = await post(REST.agentScreen(id, 'input'), { type: 'click', x: 1, y: 2 })
  expect(input.statusCode).toBe(200)
  expect(input.json()).toEqual({ ok: true })
})

it('rejects invalid acknowledgements instead of treating arbitrary objects as success', async () => {
  await policy('control')
  const reply = vi.spyOn(h.agentRegistry, 'remoteScreen')
  reply.mockResolvedValueOnce({ sessionId: 'unexpected' })
  expect((await post(REST.agentBrowser(id, 'close'), { sessionId: 's1' })).statusCode).toBe(502)
  reply.mockResolvedValueOnce({} as RemoteScreenResult)
  expect((await post(REST.agentScreen(id, 'input'), { type: 'key', key: 'Enter' })).statusCode).toBe(502)
  reply.mockRestore()
})

it('accepts agent 0.31 browser.* and screen.result responses', async () => {
  await policy('control')
  const send = vi.fn()
  h.agentRegistry.unregister(id)
  h.agentRegistry.register(id, 'Test', { send, close() {} }, (await h.db.machines.machinePolicy(id))!.policy)
  const last = () => JSON.parse(send.mock.calls.at(-1)![0]).requestId as string
  const open = h.agentRegistry.remoteScreen(id, { t: 'browser.open' })
  await h.agentRegistry.handleMessage(id, { t: 'browser.result', requestId: last(), result: { sessionId: 's1' } } as never)
  await expect(open).resolves.toEqual({ sessionId: 's1' })
  const nav = h.agentRegistry.remoteScreen(id, { t: 'browser.navigate', sessionId: 's1', url: 'https://example.com' })
  await h.agentRegistry.handleMessage(id, { t: 'browser.error', requestId: last(), message: 'navigation failed' } as never)
  await expect(nav).rejects.toThrow('navigation failed')
  const shot = h.agentRegistry.remoteScreen(id, { t: 'screen.capture', format: 'png' })
  await h.agentRegistry.handleMessage(id, { t: 'screen.result', requestId: last(), ok: true, result: image } as never)
  await expect(shot).resolves.toEqual(image)
  const input = h.agentRegistry.remoteScreen(id, { t: 'screen.input', type: 'click', x: 1, y: 1 })
  await h.agentRegistry.handleMessage(id, { t: 'screen.result', requestId: last(), ok: false, error: 'Accessibility missing' } as never)
  await expect(input).rejects.toThrow('Accessibility missing')
})
