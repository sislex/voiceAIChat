import { expect, it } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { loadConfig } from '../config.js'
import { VoiceChatDb } from '../db/database.js'
import { buildServer } from '../server.js'

it.each([[false, false], [true, false], [true, true]])('gates role processing (%s) and execution (%s)', async (enabled, execute) => {
  const db = new VoiceChatDb(':memory:')
  const config = loadConfig({ PORT: '0', ...(execute ? { VC_ROLES_EXECUTE: '1' } : {}), ...(enabled ? { VC_ROLES_MODE: '1' } : {}) })
  const sessionSecret = 'roles-test-secret'
  const headers = { authorization: 'Bearer ' + signToken({ name: 'alice', role: 'developer' }, sessionSecret) }
  try {
    await db.identity.createUser('alice', '', 'developer')
    const conversation = await db.chat.createConversation('alice', 'Original')
    expect(conversation.processing).toBe('normal')
    const app = await buildServer({ config, db, sessionSecret, claude: { send: () => ({ cancel() {} }) } })
    try {
      const caps = await app.inject({ url: '/api/system/capabilities', headers })
      expect(caps.statusCode).toBe(200)
      expect(caps.json().rolesMode).toBe(enabled ? true : undefined)
      expect(caps.json().planExecution).toBe(execute ? true : undefined)
      const url = '/api/conversations/' + conversation.id
      const patch = (processing: string) => app.inject({ method: 'PATCH', url, headers, payload: { processing, title: 'Updated' } })
      expect((await patch('invalid')).statusCode).toBe(400)
      const result = await patch('roles')
      expect(result.statusCode).toBe(enabled ? 200 : 403)
      if (!enabled) expect(result.json().error).toBe('roles_mode_disabled')
      else expect(result.json().processing).toBe('roles')
      expect((await app.inject({ url, headers })).json().conversation).toMatchObject({
        processing: enabled ? 'roles' : 'normal', title: enabled ? 'Updated' : 'Original'
      })
      expect((await patch('normal')).json().processing).toBe('normal')
    } finally { await app.close() }
  } finally { await db.close() }
})
