import Fastify from 'fastify'
import { expect,it,vi } from 'vitest'
import type { VoiceChatDb } from '../db/database.js'
import { registerTestTariffs } from './testTariffs.js'

it('only assigns the authenticated personal account on the test stand',async ()=>{
  const app=Fastify()
  const identity={
    getAccountAccess:async()=>({tenant:{kind:'personal',id:'mine'},tariff:{id:'test-max'}}),
    listTariffPlans:async()=>[],
    saveTariffPlan:vi.fn(async input=>input),
    assignUserTariff:vi.fn(async()=>({tariff:{name:'Макс'}}))
  }
  app.addHook('preHandler',async req=>{
    Object.assign(req,{user:{name:'alice',account:{tenantKind:req.headers.team?'team':'personal',tenantId:'mine'}}})
  })
  const limit=registerTestTariffs(app,{identity} as unknown as VoiceChatDb,true)
  const put=(payload:Record<string,string>,headers:Record<string,string>={})=>
    app.inject({method:'PUT',url:'/api/me/test-tariff',payload,headers})
  try {
    expect((await put({name:'Макс',user:'bob'})).statusCode).toBe(400)
    expect((await put({name:'standard'})).statusCode).toBe(400)
    expect((await put({name:'Макс'},{team:'yes'})).statusCode).toBe(403)
    expect(identity.assignUserTariff).not.toHaveBeenCalled()
    expect((await put({name:'Макс'})).statusCode).toBe(200)
    expect(identity.assignUserTariff).toHaveBeenCalledWith('alice','test-max')
    expect(await limit?.('alice','mine')).toBe(500000)
  } finally {await app.close()}
})

it('does not expose a tariff writer outside the test stand',async ()=>{
  const app=Fastify()
  try {
    expect(registerTestTariffs(app,{} as VoiceChatDb,false)).toBeUndefined()
    expect((await app.inject({method:'PUT',url:'/api/me/test-tariff',payload:{name:'Про'}})).statusCode).toBe(404)
  } finally {await app.close()}
})
