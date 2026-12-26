import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { STUDIO_VARIABLES as root, builtinOperatorMode } from '@voicechat/shared'
import { addMember } from '../test/seed.js'
import { decryptStudioSecret, StudioVariables } from '../studio/variables.js'
import { setupRestHarness, type InjOpts } from './restHarness.js'

const h = setupRestHarness()
const secret = 'unique-sensitive-test-token'
const personal = { name: 'HOST', scope: 'personal', kind: 'variable', value: 'local', expectedVersion: 0 }
const token = { ...personal, kind: 'secret', value: secret }
beforeEach(async () => {
  vi.stubEnv('VC_STUDIO_SECRET_KEY', 'aa'.repeat(32))
  for (const name of ['member', 'other']) await h.db.identity.createUser(name, 'password', 'developer')
})
afterEach(() => vi.unstubAllEnvs())

async function request(method: InjOpts['method'], suffix = '', payload?: object, name?: string) {
  const headers = name ? { authorization: 'Bearer ' + signToken({ name, role: 'developer' }, h.SECRET) } : undefined
  const result = await h.inj({ method, url: root + suffix, headers, payload })
  expect(result.body).not.toContain(secret)
  expect(result.body).not.toContain('ciphertext')
  return result
}

it('toggles the prompt catalog without exposing the secret in the context inspector', async () => {
  await request('POST', '', token)
  const { id } = await h.db.chat.createConversation(h.U, 'Toggle')
  const url = '/api/conversations/' + id
  const snapshot = await h.inj({ method: 'GET', url: url + '/context-snapshot' })
  expect(snapshot.body).not.toContain(secret)
  expect(snapshot.json().promptPreview.text).toContain('Переменные и секреты')
  expect(snapshot.json().promptPreview.text).toContain('HOST')
  const disabled = await h.inj({ method: 'POST', url: url + '/context/studio-variables', payload: { enabled: false } })
  expect(disabled.json().promptPreview.text).not.toContain('Переменные и секреты')
  expect((await h.db.chat.getConversation(h.U, id))?.disabledContext).toContain('studio-variables')
})

it('keeps secrets private, authenticates the binding and journals only successful changes', async () => {
  const created = await request('POST', '', token)
  expect(created.statusCode).toBe(200)
  const { id } = created.json()
  expect(created.json()).toMatchObject({ version: 1, hasValue: true, kind: 'secret' })
  expect(created.json()).not.toHaveProperty('value')
  expect((await request('GET', '?scope=personal')).json().items).toEqual([created.json()])
  expect((await request('GET', '?scope=personal', undefined, 'member')).json().items).toEqual([])
  const path = '/' + id
  const patch = { expectedVersion: 1, value: secret + '2' }
  expect((await request('PUT', path, patch, 'member')).statusCode).toBe(403)
  expect((await request('DELETE', path, undefined, 'member')).statusCode).toBe(403)
  expect((await request('POST', '', token)).statusCode).toBe(409)
  expect((await request('PUT', path, { ...patch, kind: 'variable' })).statusCode).toBe(400)
  const updated = await request('PUT', path, patch)
  expect(updated.json().version).toBe(2)
  expect(updated.json()).not.toHaveProperty('value')
  expect((await request('PUT', path, patch)).statusCode).toBe(409)
  expect((await request('DELETE', path, { expectedVersion: 1 })).statusCode).toBe(409)
  const resolved = (await new StudioVariables(h.db).resolveStudioVariables(h.U, {})).get('HOST')
  if (resolved?.kind !== 'secret') throw Error('missing secret')
  expect(resolved.ciphertext).not.toContain(secret)
  const binding = { scope: 'personal' as const, owner: h.U, name: 'HOST' }
  expect(decryptStudioSecret(binding, resolved.ciphertext)).toBe(secret + '2')
  expect(() => decryptStudioSecret({ ...binding, name: 'OTHER' }, resolved.ciphertext)).toThrow()
  expect((await request('DELETE', path)).statusCode).toBe(204)
  const raw = (h.db as unknown as { db: import('better-sqlite3').Database }).db
  const audit = raw.prepare('SELECT * FROM studio_variable_audit ORDER BY version').all()
  expect(audit).toEqual(['create', 'update', 'delete'].map((action, i) => ({
    variable_id: id, actor: h.U, action, version: i + 1, changed_at: expect.any(Number)
  })))
})

it('enforces scope permissions and resolves only available overrides', async () => {
  const { id: projectId } = await h.db.projects.createProject(h.U, { name: 'Demo' })
  await addMember(h.db, h.U, projectId, 'member')
  const modeId = 'private-mode'
  await h.db.settings.saveSharedMode({ ...builtinOperatorMode(Date.now()), id: modeId,
    builtin: false, createdBy: 'member', grants: [{ kind: 'user', userId: 'other' }] }, null)
  const system = { ...personal, scope: 'system', value: 'system' }
  const project = { ...personal, scope: 'project', projectId, value: 'project' }
  const mode = { ...personal, scope: 'mode', modeId, value: 'mode' }
  const service = new StudioVariables(h.db)
  const resolve = async (user = 'member') =>
    (await service.resolveStudioVariables(user, { projectId, sharedModeId: modeId })).get('HOST')?.scope
  expect((await request('POST', '', system, 'member')).statusCode).toBe(403)
  expect((await request('POST', '', system)).statusCode).toBe(200)
  expect((await request('GET', '?scope=system', undefined, 'member')).json().items[0].value).toBe('system')
  expect(await resolve()).toBe('system')
  await request('POST', '', personal, 'member')
  expect(await resolve()).toBe('personal')
  expect((await request('POST', '', project, 'member')).statusCode).toBe(403)
  await request('POST', '', project)
  const query = '?scope=project&projectId=' + projectId
  expect((await request('GET', query, undefined, 'other')).statusCode).toBe(403)
  expect((await request('GET', query, undefined, 'member')).json().items[0].value).toBe('project')
  expect(await resolve()).toBe('project')
  expect(await resolve('other')).toBe('system')
  expect((await request('POST', '', mode, 'other')).statusCode).toBe(403)
  const created = await request('POST', '', mode, 'member')
  expect(created.statusCode).toBe(200)
  expect(await resolve()).toBe('mode')
  expect(await resolve('other')).toBe('mode')
  expect(await resolve(h.U)).toBe('project')
  const modes = '?scope=mode&modeId=' + modeId
  expect((await request('GET', modes, undefined, 'other')).statusCode).toBe(200)
  expect((await request('GET', modes)).statusCode).toBe(403)
  expect((await request('PUT', '/' + created.json().id, { expectedVersion: 1, description: 'new' })).statusCode).toBe(204)
})

it('fails closed without a valid key and rejects invalid input without reflecting values', async () => {
  for (const key of [undefined, 'bad']) {
    vi.stubEnv('VC_STUDIO_SECRET_KEY', key)
    expect((await request('POST', '', token)).statusCode).toBe(503)
  }
  for (const invalid of [{ name: 'x' }, { value: 'a'.repeat(4001) }, { description: 'a'.repeat(241) },
    { modeId: 'wrong-scope' }, { unknown: secret }]) {
    expect((await request('POST', '', { ...token, ...invalid })).statusCode).toBe(400)
  }
  const bad = await h.inj({ method: 'POST', url: root, headers: { 'content-type': 'application/json' }, payload: secret })
  expect(bad.statusCode).toBe(400)
  expect(bad.body).not.toContain(secret)
  expect((await request('POST', '', personal)).json().value).toBe('local')
})
