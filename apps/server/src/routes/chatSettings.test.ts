import { parseChatSettingsPatch, InvalidChatSettings } from '../chatSettingsValidation.js'
import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { VoiceChatDb } from '../db/database.js'
import { registerChatSettingsRoutes } from './chatSettings.js'

describe('chat settings HTTP adapter', () => {
  it('returns snapshots and 409 conflicts, rejects device and cross-owner writes', async () => {
    const db = new VoiceChatDb(':memory:')
    const app = Fastify()
    app.decorateRequest('user', null)
    app.addHook('preHandler', async req => { req.user = { name: 'alice', role: 'developer' } as NonNullable<typeof req.user> })
    registerChatSettingsRoutes(app, db)
    try {
      const c = await db.chat.createConversation('alice', 'A')
      const foreign = await db.chat.createConversation('bob', 'Private')
      const url = `/api/conversations/${c.id}/settings`
      const initial = (await app.inject({ method: 'GET', url })).json()
      expect(initial.conversation.threadReset).toBe('hint')
      const payload = { version: 1, expectedRevision: initial.revision, owner: 'conversation', values: { title: 'Changed', threadReset: 'auto' } }
      expect((await app.inject({ method: 'PATCH', url, payload })).statusCode).toBe(200)
      const conflict = await app.inject({ method: 'PUT', url, payload })
      expect(conflict.statusCode).toBe(409)
      expect(conflict.json()).toMatchObject({ code: 'settings_revision_conflict', current: { conversation: { title: 'Changed', threadReset: 'auto' }, device: {} } })
      expect((await app.inject({ method: 'PATCH', url: '/api/chat/settings', payload })).statusCode).toBe(400)
      expect((await app.inject({ method: 'PATCH', url, payload: { ...payload, owner: 'device', values: { micDeviceId: 'x' } } })).statusCode).toBe(400)
      expect((await app.inject({ method: 'GET', url: `/api/conversations/${foreign.id}/settings` })).statusCode).toBe(404)
      expect((await app.inject({ method: 'PATCH', url: `/api/conversations/${foreign.id}/settings`, payload })).statusCode).toBe(404)
    } finally { await app.close(); await db.close() }
  })
})

it('scopes review progress and results to the owner, conversation and project',async()=>{
  const db=new VoiceChatDb(':memory:')
  const app=Fastify()
  app.decorateRequest('user',null)
  app.addHook('preHandler',async req=>{req.user={name:'alice',role:'developer'} as NonNullable<typeof req.user>})
  registerChatSettingsRoutes(app,db)
  try {
    const chat=await db.chat.createConversation('alice','Review')
    const foreign=await db.chat.createConversation('bob','Private')
    const runs=db.reviewRuns('alice',chat.id)
    const lease=await runs.claim('run','hash',false,JSON.stringify({nodes:[{id:'one',task:'secret task',needs:[],files:['view.ts']}]}))
    lease!.data.answers.one='private answer'
    lease!.data.level='standard'
    lease!.data.events=[{node:1,at:Date.now(),state:'done',attempt:1,elapsedMs:15,
      evidence:{calls:1,checks:1,results:1,ratings:{'mcp-make':'useful'},matched:['mcp-make']}}]
    lease!.data.attempts.one=1
    await lease!.save('done')
    const url='/api/conversations/'+chat.id+'/review-runs'
    const list=await app.inject({method:'GET',url})
    expect(list.statusCode).toBe(200)
    expect(list.json().runs[0].nodes[0].events[0].evidence.checks).toBe(1)
    expect(JSON.stringify(await runs.journal('run'))).not.toContain('mcp-make')
    expect(list.headers['cache-control']).toContain('no-store')
    expect(list.body).not.toMatch(/secret task|private answer/)
    expect(list.json().runs[0].nodes[0]).toMatchObject({done:true,attempts:1,files:['view.ts'],answerRevision:expect.stringMatching(/^[0-9a-f]{64}$/)})
    expect((await app.inject({method:'GET',url:url+'/run/one'})).json()).toEqual({answer:'private answer'})
    expect((await app.inject({method:'GET',url:url+'/run/constructor'})).statusCode).toBe(404)
    expect((await app.inject({method:'GET',url,headers:{'x-sislexa-delegation':'test'}})).statusCode).toBe(404)
    expect((await app.inject({method:'GET',url:url.replace(chat.id,foreign.id)})).statusCode).toBe(404)
    expect(await db.reviewRuns('alice',chat.id,'elsewhere').recent()).toEqual([])
  } finally {await app.close();await db.close()}
})

it('accepts versioned mode tags and rejects invalid, ambiguous and unversioned triggers',()=>{
  const preset = {id:'a',name:'A',version:1,disabled:[],autoTag:'#ревью'}
  const parse = (...contextPresets:unknown[]) => parseChatSettingsPatch({
    version:1,expectedRevision:0,owner:'account',values:{contextPresets}
  })
  expect(parse(preset).values).toEqual({contextPresets:[preset]})
  expect(()=>parse(preset,{...preset,id:'b',autoTag:'#РЕВЬЮ'})).toThrow(InvalidChatSettings)
  expect(()=>parse({...preset,version:undefined})).toThrow(InvalidChatSettings)
  expect(()=>parse({...preset,autoTag:'#a b'})).toThrow(InvalidChatSettings)
})
