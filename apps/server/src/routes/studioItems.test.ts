import { beforeEach, expect, it, vi } from 'vitest'
import Fastify from 'fastify'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { registerAuth } from '@sislexa/identity/server/users/auth'
import { builtinOperatorMode, EMPTY_CAPABILITIES, type SharedMode, type StudioItemsPage } from '@voicechat/shared'
import { addMember } from '../test/seed.js'
import { registerStudioItems } from './studioItems.js'
import { setupRestHarness } from './restHarness.js'
import { itemId } from '../studio/items.js'

const h = setupRestHarness()
const root = '/api/studio/items'
const headers = () => ({ authorization: 'Bearer ' + signToken({ name: 'reader', role: 'developer' }, h.SECRET) })
const get = (suffix = '', admin = false) => h.inj({ method: 'GET', url: root + suffix, headers: admin ? {} : headers() })
const list = async (suffix = '', admin = false) => {
  const result = await get(suffix, admin)
  expect(result.statusCode).toBe(200)
  return result.json() as StudioItemsPage
}
function mode(id: string, grants: SharedMode['grants'] = []): SharedMode {
  return { ...builtinOperatorMode(100), builtin: false, id, createdBy: h.U, assistantMode: 'workspace',
    name: 'Plan ' + id, description: 'Mode ' + id, grants, capabilities: { ...EMPTY_CAPABILITIES,
      skills: [{ id: 'check', title: 'Review', text: 'Needle ' + id, when: 'Inspect changes', tools: ['search'] }] } }
}
const direct: SharedMode['grants'] = [{ kind: 'user', userId: 'reader' }]
beforeEach(async () => {
  await h.db.identity.createUser('reader', 'password', 'developer')
})

it('searches accessible titles, descriptions and full texts before pagination', async () => {
  for (const id of ['one', 'two', 'hidden']) await h.db.settings.saveSharedMode(mode(id, id === 'hidden' ? [] : direct), null)
  for (const q of ['review', 'INSPECT', 'needle']) {
    const page = await list('?type=skill&q=' + q)
    expect(page.total).toBe(2)
    expect(page.items.map(row => row.id)).toEqual(['skill:mode:one:check', 'skill:mode:two:check'])
  }
  expect((await list('?type=skill&source=shared&owner=' + h.U + '&scope=shared&editable=false')).total).toBe(2)
  expect((await list('?q=hidden&type=skill')).total).toBe(0)
  expect((await get('?editable=no')).statusCode).toBe(400)
})

it('returns exactly the missing response after revocation, including dependent links', async () => {
  const m = mode('revoked', direct)
  await h.db.settings.saveSharedMode(m, null)
  const path = '/skill:mode:revoked:check'
  expect((await get(path)).json().usedBy).toContainEqual(expect.objectContaining({ id: 'mode:shared:revoked' }))
  await h.db.settings.saveSharedMode({ ...m, version: 2, grants: [] }, 1)
  const result = await get(path)
  expect(result.statusCode).toBe(404)
  expect(result.body).toBe((await get('/absent')).body)
  expect((await list('?q=revoked')).total).toBe(0)
  expect((await get('/tool:kb:search')).body).not.toContain('revoked')
})

it('includes a project grant only for its members', async () => {
  const p = await h.db.projects.createProject(h.U, { name: 'Items' })
  await h.db.settings.saveSharedMode(mode('team', [{ kind: 'project', projectId: p.id }]), null)
  expect((await get('/mode:shared:team')).statusCode).toBe(404)
  await addMember(h.db, h.U, p.id, 'reader')
  expect((await list('?type=skill&source=project')).items.map(x => x.name)).toContain('Review')
})

it('keeps operator and admin operations out of ordinary and chat requests', async () => {
  expect((await get('/tool:kb:prod_status?mode=operator', true)).statusCode).toBe(200)
  expect((await get('/tool:kb:prod_status')).statusCode).toBe(404)
  expect((await get('/tool:kb:deploy_prod')).statusCode).toBe(404)
  expect((await get('/tool:kb:search?mode=chat', true)).statusCode).toBe(404)
  expect((await get('/tool:kb:search?mode=workspace')).json().tool.inputSchema.properties.query.type).toBe('string')
  expect((await list('?type=builtinText')).total).toBe(0)
})

it('combines pages without gaps and sorts ties by stable ID', async () => {
  const page = (n: number) => list('?type=contextBlock&sort=type&pageSize=6&page=' + n)
  const first = await page(1), second = await page(2)
  expect(first.total).toBe(11)
  expect(second.total).toBe(first.total)
  expect([...first.items, ...second.items]).toEqual((await list('?type=contextBlock&sort=type')).items)
  expect((await page(3)).items).toEqual([])
})

it('recreates identical IDs in a new server and excludes CLI configuration from both responses', async () => {
  const marker = 'SECRET_MARKER'
  const server = { name: 'inspect', status: 'Disconnected', connected: false,
    detail: 'https://user:' + marker + '@example.org', headers: { authorization: marker }, env: { KEY: marker } }
  const restart = async () => {
    const app = Fastify()
    try {
      await registerAuth(app, h.db, h.SECRET)
      registerStudioItems(app, h.db, { runnerFs: { listMcpServers: async () => [server] } })
      const request = (suffix: string) => app.inject({ method: 'GET', url: root + suffix, headers: headers() })
      const response = await request('?type=mcpServer')
      expect(response.body).not.toContain(marker)
      const id = itemId('mcpServer', 'cli', 'reader', 'inspect')
      const detail = await request('/' + encodeURIComponent(id))
      expect(detail.body).not.toContain(marker)
      expect(detail.json().mcpServer).toMatchObject({ status: 'disconnected', available: false })
      expect((await request('?q=' + marker)).json().total).toBe(0)
      return (response.json() as StudioItemsPage).items.map(x => x.id)
    } finally { await app.close() }
  }
  expect(await restart()).toEqual(await restart())
})

it('requests work counters for the viewer and the preceding thirty days only', async () => {
  const spy = vi.spyOn(h.db.chat, 'studioUsageReport')
  try {
    expect((await get('/contextBlock:history')).statusCode).toBe(200)
    const [user, filters, now] = spy.mock.calls[0]!
    expect(user).toBe('reader')
    expect(filters).toMatchObject({ itemId: 'conversation-history', scope: 'work', from: now - 30 * 86400000, to: now })
  } finally { spy.mockRestore() }
})
