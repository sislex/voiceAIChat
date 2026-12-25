import { expect, it } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { setupRestHarness } from './restHarness.js'

const harness = setupRestHarness()

it('previews saved mode rules only for the owner without exposing input values', async () => {
  const { db, inj, app, SECRET } = harness
  const created = await inj({ method: 'POST', url: '/api/shared-modes', payload: {
    name: 'Reports', assistantMode: 'chat', capabilities: {
      dispatcher: { enabled: true, fastRouting: true },
      skills: [{ id: 'read', title: 'Read', when: 'lookup', text: 'Read', tools: ['read'] }],
      scenarios: ['report', 'other'].map(id => ({
        id, title: id, when: 'prepare report', steps: ['collect'], done: 'ready',
        inputs: [{ name: 'date', required: true }], skills: ['read'], tools: ['export', 'read']
      }))
    }
  } })
  expect(created.statusCode).toBe(201)
  const { mode } = created.json()
  expect(mode.capabilities.dispatcher.fastRouting).toBe(true)
  const url = '/api/shared-modes/' + mode.id + '/routing'
  const payload = { text: 'prepare report date=PRIVATE' }
  const preview = await inj({ method: 'POST', url, payload })
  expect(preview.json().routing).toMatchObject({ mode: { id: mode.id, name: 'Reports' },
    scenario: { id: 'report' }, skills: [{ id: 'read' }], tools: ['export', 'read'], next: 'scenario' })
  expect(preview.body).not.toContain('PRIVATE')
  expect((await inj({ method: 'POST', url, payload: { text: ' ' } })).statusCode).toBe(422)
  await db.identity.createUser('outsider', 'password', 'developer')
  const token = signToken({ name: 'outsider', role: 'developer' }, SECRET)
  const denied = await app.inject({ method: 'POST', url, payload, headers: { authorization: 'Bearer ' + token } })
  expect(denied.statusCode).toBe(404)
})
