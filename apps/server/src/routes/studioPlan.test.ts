import { expect, it, vi } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { setupRestHarness, type InjOpts } from './restHarness.js'

const h = setupRestHarness()
const root = '/api/studio/plan'
const path = '/tasks/1.5'
const remarks = path + '/remarks'
const task = {
  number: '1.5', title: 'First wording', status: 'Частично', server: 'Storage', ui: 'Page',
  check: 'Restore', evidence: ''
}
const document = (tasks = [task]) => ({ sections: [{ number: 1, title: 'Navigation', tasks }] })
const request = (method: InjOpts['method'], suffix = '', payload?: object, headers?: InjOpts['headers']) =>
  h.inj({ method, url: root + suffix, payload, headers })
const load = (payload: object = document()) => request('POST', '/import', payload)

it('changes wording at runtime and restores a previous document as a new revision', async () => {
  expect((await request('GET')).json()).toMatchObject({ version: 0, sections: [] })
  expect((await load()).json()).toMatchObject({ version: 1, author: h.U, updatedAt: expect.any(Number) })
  const changed = document([{ ...task, title: 'New wording' }])
  expect((await load({ ...changed, expectedVersion: 1 })).statusCode).toBe(200)
  expect((await request('GET')).json()).toMatchObject(changed)
  expect((await load({ restoreVersion: 1, expectedVersion: 1 })).statusCode).toBe(409)
  expect((await load({ restoreVersion: 1, expectedVersion: 2 })).json()).toMatchObject({ ...document(), version: 3 })
  expect((await request('GET', '/versions')).json()).toMatchObject({
    versions: [{ ...document(), version: 3 }, { ...changed, version: 2 }, { ...document(), version: 1 }]
  })
})

it('allows exactly one competing update and rejects invalid fields and stale edits', async () => {
  await load()
  for (const change of [{ status: 'unknown' }, { title: 'overwrite' }, {}, { author: 'fake' }]) {
    expect((await request('PUT', path, { expectedVersion: 1, ...change })).statusCode).toBe(400)
  }
  const edit = () => request('PUT', path, { expectedVersion: 1, status: 'Готово', evidence: 'Test passed' })
  expect((await Promise.all([edit(), edit()])).map(r => r.statusCode).sort()).toEqual([200, 409])
  expect((await edit()).statusCode).toBe(409)
  expect((await request('GET')).json()).toMatchObject({
    version: 2, ...document([{ ...task, status: 'Готово', evidence: 'Test passed' }])
  })
})

it('keeps task identity and remarks across reorder, deletion and explicit restoration', async () => {
  const other = { ...task, number: '1.6' }
  await load(document([task, other]))
  expect((await request('POST', remarks, { text: ' ' })).statusCode).toBe(400)
  const remark = (await request('POST', remarks, { text: 'Review' })).json()
  expect(remark).toMatchObject({ author: h.U, status: 'open', createdAt: expect.any(Number) })
  const patch = { status: 'resolved', text: 'Reviewed' }
  expect((await request('PATCH', '/tasks/1.6/remarks/' + remark.id, patch)).statusCode).toBe(404)
  expect((await request('PATCH', remarks + '/' + remark.id, patch)).json()).toMatchObject({ ...patch, updatedBy: h.U })
  await load(document([other, task]))
  expect((await request('GET', remarks)).json()).toMatchObject({ remarks: [patch] })
  await load(document([other]))
  expect((await request('GET', remarks)).statusCode).toBe(404)
  for (const tasks of [[task], [other, other], [{ ...task, number: '2.1' }], [{ ...task, number: '1.05' }]]) {
    expect((await load(document(tasks))).statusCode).toBe(400)
  }
  expect((await load({ restoreVersion: 1, expectedVersion: 5 })).statusCode).toBe(200)
  expect((await request('GET', remarks)).json()).toMatchObject({ remarks: [{ ...patch, id: remark.id }] })
})

it('checks permissions before reading any plan data', async () => {
  await load()
  const read = vi.spyOn(h.db.settings, 'studioPlanSnapshots')
  for (const role of ['tester', 'observer', 'developer'] as const) {
    await h.db.identity.createUser(role, 'password', role)
    const headers = { authorization: 'Bearer ' + signToken({ name: role, role }, h.SECRET) }
    expect((await request('POST', '/import', document(), headers)).statusCode).toBe(404)
    expect((await request('PUT', path, {}, headers)).statusCode).toBe(404)
    expect((await request('POST', remarks, {}, headers)).statusCode).toBe(404)
    expect((await request('PATCH', remarks + '/id', {}, headers)).statusCode).toBe(404)
    expect(read).not.toHaveBeenCalled()
    for (const suffix of ['', '/versions', remarks]) {
      expect((await request('GET', suffix, undefined, headers)).statusCode).toBe(role === 'developer' ? 200 : 404)
    }
  }
  expect(read).toHaveBeenCalledTimes(3)
})
