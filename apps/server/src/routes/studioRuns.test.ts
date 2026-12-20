import {historySearch,historyGet} from '../mcp/historyMcp.js'
import {join} from 'node:path'
import {VoiceChatDb} from '../db/database.js'
import {invalidArguments} from './studioChecks.js'
import {it,expect} from 'vitest'
import {randomUUID} from 'node:crypto'
import {setupRestHarness} from './restHarness.js'

const h=setupRestHarness({newId:randomUUID})
const marker=()=> 'studio'+randomUUID().replaceAll('-','')
it('checks the persisted assistant turn and rejects mismatched scope and missing activity',async()=>{
 const title=marker()
 const chat=await h.db.chat.createConversation(h.U,title)
 const execute=(name:string,kind:string)=>h.inj({method:'POST',url:'/api/studio/execute',payload:{id:chat.id,marker:name,steps:[{kind,values:['confirmed']}]}})
 expect((await execute(marker(),'contains')).statusCode).toBe(403)
 expect((await execute(title,'contains')).statusCode).toBe(409)
 const answer=await h.db.chat.addMessage(h.U,chat.id,'ai','confirmed','10:00')
 expect((await execute(title,'contains')).json()).toMatchObject({passed:true,messageId:answer.id})
 expect((await execute(title,'forbidden')).statusCode).toBe(422)
 expect((await execute(title,'unsupported')).statusCode).toBe(400)
})
it('uses a fresh chat for history MCP and rejects a different marker',async()=>{
 const title=marker()
 const chat=await h.db.chat.createConversation(h.U,title)
 const msg=await h.db.chat.addMessage(h.U,chat.id,'u0',title,'10:00')
 const probe=(name:string)=>h.inj({method:'POST',url:'/api/studio/probe',payload:{id:chat.id,marker:name,messageId:msg.id}})
 expect((await probe(marker())).statusCode).toBe(403)
 expect((await probe(title)).json()).toMatchObject({connected:true,search:true,read:true,isolated:true})
})

it('rejects caller-supplied MCP methods and unrelated messages',async()=>{
 const title=marker()
 const chat=await h.db.chat.createConversation(h.U,title)
 const msg=await h.db.chat.addMessage(h.U,chat.id,'u0',title,'10:00')
 const body={id:chat.id,marker:title,messageId:msg.id}
 const call=(payload:typeof body&{method?:string})=>h.inj({method:'POST',url:'/api/studio/probe',payload})
 expect((await call({...body,method:'other'})).statusCode).toBe(400)
 expect((await call({...body,messageId:randomUUID()})).statusCode).toBe(409)
 await h.db.chat.addMessage(h.U,chat.id,'u0','another','10:01')
 expect((await call(body)).statusCode).toBe(409)
})

it('generates missing, wrong-type, empty and out-of-bounds inputs without mutating the fixture',()=>{
 const valid={query:'marker',limit:1}
 const cases=invalidArguments({type:'object',required:['query'],properties:{
  query:{type:'string',minLength:1},limit:{type:'integer',minimum:1,maximum:20}
 }},valid)
 expect(cases).toEqual([{limit:1},{query:null,limit:1},{query:'',limit:1},
  {query:'marker',limit:null},{query:'marker',limit:0},{query:'marker',limit:21}])
 expect(valid).toEqual({query:'marker',limit:1})
 expect(invalidArguments(null,valid)).toEqual([])
})

it('binds one immutable series threshold and stops even explicitly approved next turns',async()=>{
 const title=marker()
 const chat=await h.db.chat.createConversation(h.U,title)
 const ids=[randomUUID(),randomUUID()]
 const bind=(limit:number)=>h.inj({method:'POST',url:'/api/studio/budget',payload:{id:chat.id,marker:title,ids,limit}})
 expect((await bind(0)).statusCode).toBe(400)
 expect((await bind(1000)).statusCode).toBe(200)
 expect((await bind(2000)).statusCode).toBe(409)
 for(const id of ids){
  await h.db.chat.addMessage(h.U,chat.id,'u0','sample','12:00',undefined,undefined,'none',undefined,id)
  await h.db.chat.enqueueTurn(h.U,chat.id,id,{segments:[{speakerId:0,text:'sample'}],execTarget:'none'},true,true)
 }
 expect((await h.db.chat.takeQueuedTurn(h.U,chat.id))?.messageId).toBe(ids[0])
 await h.db.chat.addMessage(h.U,chat.id,'ai','reply','12:01',undefined,{costUsd:0.001})
 const [pending]=await h.db.chat.listQueuedTurns(h.U,chat.id)
 expect(await h.db.chat.takeQueuedTurn(h.U,chat.id,pending.id)).toBeNull()
 expect((await h.db.chat.studioBudget(h.U,chat.id))?.reason).toBe('limit')
 expect(await h.db.chat.listQueuedTurns(h.U,chat.id)).toHaveLength(1)
})

it.each([true,false])('checks confirmed cost before continuing a series (known=%s)',async known=>{
 const title=marker()
 const chat=await h.db.chat.createConversation(h.U,title)
 const ids=[randomUUID(),randomUUID()]
 const bind=(limit:number)=>h.inj({method:'POST',url:'/api/studio/budget',payload:{id:chat.id,marker:title,ids,limit}})
 expect((await bind(0)).statusCode).toBe(400)
 expect((await bind(1000)).statusCode).toBe(200)
 expect((await bind(2000)).statusCode).toBe(409)
 for(const id of ids){
  await h.db.chat.addMessage(h.U,chat.id,'u0','sample','12:00',undefined,undefined,'none',undefined,id)
  await h.db.chat.enqueueTurn(h.U,chat.id,id,{segments:[{speakerId:0,text:'sample'}],execTarget:'none'},true,true)
 }
 expect((await h.db.chat.takeQueuedTurn(h.U,chat.id))?.messageId).toBe(ids[0])
 await h.db.chat.addMessage(h.U,chat.id,'ai','reply','12:01',undefined,known?{costUsd:0.0007}:undefined)
 const [pending]=await h.db.chat.listQueuedTurns(h.U,chat.id)
 const next=await h.db.chat.takeQueuedTurn(h.U,chat.id,pending.id)
 if(known){
  expect(next?.messageId).toBe(ids[1])
  expect((await h.db.chat.studioBudget(h.U,chat.id))?.spent_micros).toBe(700)
  return
 }
 expect(next).toBeNull()
 expect((await h.db.chat.studioBudget(h.U,chat.id))?.reason).toBe('unknown_cost')
 expect(await h.db.chat.listQueuedTurns(h.U,chat.id)).toHaveLength(1)
})

it('persists budget and queue across SQLite reopen and grants a turn to only one claimant',async()=>{
 const file=join(h.dataDir,'studio-recovery.sqlite')
 const ids=[randomUUID(),randomUUID()]
 let db=new VoiceChatDb(file)
 try{
  await db.ready
  const {id}=await db.chat.createConversation(h.U,marker())
  expect(await db.chat.bindStudioBudget(h.U,id,1000,ids)).toBe(true)
  for(const message of ids){
   await db.chat.addMessage(h.U,id,'u0','sample','12:00',undefined,undefined,'none',undefined,message)
   await db.chat.enqueueTurn(h.U,id,message,{segments:[{speakerId:0,text:'sample'}],execTarget:'none'},true,true)
  }
  const [first]=await db.chat.listQueuedTurns(h.U,id)
  const claims=await Promise.all([0,1].map(()=>db.chat.takeQueuedTurn(h.U,id,first.id)))
  expect(claims.filter(Boolean).map(turn=>turn?.messageId)).toEqual([ids[0]])
  await db.chat.addMessage(h.U,id,'ai','reply','12:01',undefined,{costUsd:0.001})
  await db.close()
  db=new VoiceChatDb(file)
  await db.ready
  expect(await db.chat.takeQueuedTurn(h.U,id)).toBeNull()
  expect(await db.chat.studioBudget(h.U,id)).toMatchObject({reason:'limit',dispatched:1,spent_micros:1000})
  expect((await db.chat.listQueuedTurns(h.U,id)).map(row=>row.messageId)).toEqual([ids[1]])
 }finally{await db.close()}
})

it('reports direct history and model transport independently',async()=>{
 const status=await h.inj({method:'GET',url:'/api/studio/status'})
 expect(status.statusCode).toBe(200)
 expect(status.json()).toMatchObject({historyProbe:true,modelTools:'ready',seriesBudget:1})
})

it('isolates a single-use History receipt from the direct transport check',async()=>{
 const title=marker()
 const chat=await h.db.chat.createConversation(h.U,title)
 const msg=await h.db.chat.addMessage(h.U,chat.id,'u0',title,'10:00')
 const probe=(receipt?:string)=>h.inj({method:'POST',url:'/api/studio/probe',payload:{id:chat.id,marker:title,messageId:msg.id,receipt}})
 expect((await probe('arm')).statusCode).toBe(200)
 expect((await probe('arm')).statusCode).toBe(409)
 expect((await probe()).statusCode).toBe(200)
 const entry={userId:h.U,conversationId:chat.id}
 await historySearch(h.db,entry,title,1)
 await historyGet(h.db,entry,msg.id,0)
 expect((await probe('read')).json()).toEqual({calls:['history_search','history_get']})
 expect((await probe('read')).statusCode).toBe(409)
})
