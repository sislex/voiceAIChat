import { beforeEach, expect, it, vi } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { builtinOperatorMode, EMPTY_CAPABILITIES, type SharedMode, type StudioItem } from '@voicechat/shared'
import { StudioIndex } from '../db/studioSearch.js'
import { setupRestHarness } from './restHarness.js'

const h = setupRestHarness()
const url = '/api/studio/library'
const items = '/api/studio/items'
const ref = (name: string) => ({ id: 'skill:mode:sample:' + name, version: '1' })
const a = ref('first'), b = ref('second'), free = ref('free')
async function post(payload: object, status = 200) {
  const response = await h.inj({ method: 'POST', url, payload })
  expect(response.statusCode, response.body).toBe(status)
  return response.json()
}
const get = async (path = url) => (await h.inj({ method: 'GET', url: path })).json()
let mode: SharedMode
beforeEach(async () => {
  mode = { ...builtinOperatorMode(100), version: 1, builtin: false, id: 'sample',
    createdBy: h.U, assistantMode: 'workspace', grants: [], capabilities: { ...EMPTY_CAPABILITIES,
      skills: ['first', 'second', 'free'].map(id => ({ id, title: id, text: 'duplicatepayload', when: 'review', tools: [] })),
      scenarios: [{ id: 'test', title: 'Test', when: 'start', inputs: [], steps: ['review'], done: 'ok',
        skills: ['second'], tools: [], models: [] }] } }
  await h.db.settings.saveSharedMode(mode, null)
})

it('20.1 redirects compatible heads only while both remain accessible', async () => {
  const pair = { source: a, target: b }
  expect((await post({ action: 'preview', ...pair })).allowed).toBe(true)
  await post({ action: 'merge', ...pair })
  expect((await get(items + '?q=duplicatepayload')).total).toBe(2)
  expect(await get(items + '/' + a.id)).toMatchObject({ id: b.id, origins: [a] })
  await h.db.identity.createUser('reader', 'password', 'developer')
  const headers = { authorization: 'Bearer ' + signToken({ name: 'reader', role: 'developer' }, h.SECRET) }
  expect((await h.inj({ method: 'GET', url: items + '/' + a.id, headers })).statusCode).toBe(404)
  await h.db.settings.saveSharedMode({ ...mode, version: 2 }, 1)
  expect((await get(items + '/' + a.id)).id).toBe(a.id)
  await post({ action: 'merge', ...pair }, 409)
})

it('20.2 protects critical, pinned and referenced skills', async () => {
  const protect = (id: string, critical: boolean, pinned: boolean) => post({ action: 'protect', id, critical, pinned })
  await protect(a.id, true, false)
  const { archive } = await get()
  expect(archive.filter((r: { eligible: boolean }) => r.eligible)).toMatchObject([free])
  await post({ action: 'archive', item: b }, 409)
  await protect(free.id, false, true)
  await post({ action: 'archive', item: free }, 409)
  await protect(free.id, false, false)
  await post({ action: 'archive', item: free })
  expect((await get(items + '?q=duplicatepayload')).total).toBe(2)
  await post({ action: 'restore', item: free })
  expect((await get(items + '?q=duplicatepayload')).total).toBe(3)
})

it('20.3 explains why the current revision cannot replace a link', async () => {
  const links = async (target: typeof free, type = 'skill') =>
    (await post({ action: 'links', id: a.id, links: [{ type, target: { ...target, version: '0' } }] })).issues[0]
  expect(await links(free, 'scenario')).toMatchObject({ kind: 'incompatible', reason: 'type_mismatch', replacements: [] })
  expect(await links(a)).toMatchObject({ kind: 'incompatible', reason: 'self_reference' })
  const issue = await links(free)
  expect(issue.replacements[0]).toEqual(free)
  expect(issue.replacements.slice(1)).toContainEqual(b)
  const { issues } = await post({ action: 'check', remove: free.id })
  expect(issues[0].reason).toBe('pending_removal')
  expect(issues[0].replacements).not.toContainEqual(free)
})

it('20.3 checks links after updates and before removal', async () => {
  const links = (id: string, ...targets: typeof a[]) => post({ action: 'links', id,
    links: targets.map(target => ({ type: 'skill', target })) })
  await links(a.id, b, ref('missing'), { ...free, version: '0' })
  const { issues } = await links(b.id, a)
  expect(issues).toEqual(expect.arrayContaining(['missing', 'cycle', 'incompatible'].map(kind => expect.objectContaining({ kind }))))
  expect(issues.find((i: { kind: string }) => i.kind === 'missing').replacements).toContainEqual(free)
  await links(b.id)
  await links(a.id, ref('missing'))
  const replace = { action: 'replace', id: a.id, previous: ref('missing').id }
  await post({ ...replace, target: { id: 'scenario:mode:sample:test', version: '1' } }, 409)
  expect((await post({ ...replace, target: free })).issues).toEqual([])
  expect((await post({ action: 'check', remove: free.id })).issues).toMatchObject([{ kind: 'in_use' }])
  await links(a.id)
  expect((await post({ action: 'check', remove: free.id })).issues).toEqual([])
})

it('20.4 keeps serving searches during a rebuild and switches only when caught up', async () => {
  const start = await post({ action: 'start', limit: 1 })
  expect(start.lag).toBeGreaterThan(0)
  expect((await get(items + '?q=duplicatepayload')).total).toBe(3)
  expect(await post({ action: 'step', limit: 5000 })).toMatchObject({ active: start.building, lag: 0 })
})

it('20.4 survives an interrupted 250k build and reconciles both generations', () => {
  const index = new StudioIndex()
  const rows = Array.from({ length: 250000 }, (_, i) => ({ id: String(i), name: 'record' } as StudioItem))
  const body = () => ''
  try {
    expect(index.update(rows, body, 'start', 125000).lag).toBe(125000)
    const revoked = rows.shift()!
    rows.shift()
    rows[0]!.name = 'updated'
    index.update(rows, body, 'status')
    for (const preview of [true, false]) {
      expect(index.search([revoked], '0', preview)).toEqual([])
      expect(index.search([rows[0]!], 'updated', preview)).toHaveLength(1)
    }
    vi.spyOn(index['shadow']!, 'sync').mockImplementationOnce(() => { throw Error('write failed') })
    expect(() => index.update(rows, body, 'step', 500)).toThrow('write failed')
    expect(index.update(rows, body, 'status')).toMatchObject({ active: 1, building: null })
    expect(index.search([rows.at(-1)!], '249999')).toHaveLength(1)
  } finally { index.close() }
}, 60000)

it('20.5 persists a quota checkpoint and deduplicates retries', async () => {
  const request = { action: 'measure', scope: 'personal', cursor: null, quota: 1 }
  const first = await post(request)
  expect(first).toMatchObject({ done: false, chargedUnits: 1 })
  expect(first.bytes).toBeGreaterThan(0)
  expect(await post(request)).toEqual(first)
  const second = await post({ ...request, cursor: first.cursor })
  expect(second.chargedUnits).toBe(2)
  expect((await get()).jobs).toEqual([second])
})
