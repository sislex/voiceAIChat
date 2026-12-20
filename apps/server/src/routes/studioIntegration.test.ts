import Fastify from 'fastify'
import {registerSharedGuides} from './studioPublications.js'
import {registerHistoryMcp,historyTurnBroker,HISTORY_MCP_PATH} from '../mcp/historyMcp.js'
import {registerWorkspace} from './studioWorkspace.js'
import {it,expect} from 'vitest'
import {randomUUID} from 'node:crypto'
import {setupRestHarness} from './restHarness.js'
import {prepare,carries} from './studioWorkspace.js'

const h=setupRestHarness({newId:randomUUID})
it('publishes, rejects a stale head and restores the previous text',async()=>{
 const url='/api/studio/guides'
 const post=(base:string|null,text?:string)=>h.inj({url,method:'POST',payload:{base,key:'sum',change:text?{type:'approve',text}:{type:'rollback'}}})
 const first=(await post(null,'first')).json().items[0]
 expect((await post(null,'old')).statusCode).toBe(409)
 const second=(await post(first.head,'second')).json().items[0]
 expect(second.text).toBe('second')
 expect((await post(second.head)).json().items[0].text).toBe('first')
 expect((await h.app.inject({method:'GET',url})).statusCode).toBe(401)
})
it('blocks live workspace without kanban',async()=>{
 expect((await h.inj({method:'POST',url:'/api/studio/workspace',payload:{action:'open',source:'csv',input:'orders'}})).statusCode).toBe(403)
})
it.each('files csv tasks status knowledge docs browser links accessibility bug review tests ci release'.split(' '))('checks project ownership, tools, evidence and cleanup for %s',async source=>{
 const job=await prepare(h.db,h.U,undefined,source,'example')
 try{
  await expect(job.invoke('fake')).rejects.toThrow('studio_order')
  await expect(job.verify()).rejects.toThrow('studio_evidence')
  expect(await job.invoke()).toMatchObject({knowledge:'example',task:'example'})
  await job.invoke('answer')
  await h.db.chat.addMessage(h.U,job.id,'ai','answer','10:00')
  expect((await job.verify()).calls).toEqual(['studio_read','studio_submit'])
  await expect(h.db.projects.disposeStudioProject('other',job.pid,job.marker)).rejects.toThrow()
 }finally{await job.dispose()}
 expect(await h.db.projects.getProject(h.U,job.pid)).toBeNull()
 expect(await h.db.chat.getConversation(h.U,job.id)).toBeNull()
})

it('allows a second reader to observe approval and rollback but denies their writes',async()=>{
 const app=Fastify()
 let admin=true
 app.addHook('onRequest',async req=>{Object.assign(req,{user:admin?{name:'admin',role:'admin'}:{name:'user',role:'developer'}})})
 registerSharedGuides(app,h.db)
 const url='/api/studio/guides'
 const post=(base:string|null,text?:string)=>app.inject({method:'POST',url,payload:{key:'test',base,change:text?{type:'approve',text}:{type:'rollback'}}})
 const read=async()=> (await app.inject({method:'GET',url})).json().items[0].text
 try{
  const a=(await post(null,'A')).json().items[0]
  const b=(await post(a.head,'B')).json().items[0]
  admin=false
  expect(await read()).toBe('B')
  expect((await post(b.head)).statusCode).toBe(403)
  admin=true
  expect((await post(b.head)).statusCode).toBe(200)
  admin=false
  expect(await read()).toBe('A')
 }finally{await app.close()}
})
it('uses actual MCP transport for both project operations and verifies cleanup',async()=>{
 const app=Fastify()
 const secret=randomUUID(),turn=randomUUID()
 app.addHook('onRequest',async req=>{Object.assign(req,{user:{name:h.U,role:'admin',account:{capabilities:['projects.use']}}})})
 registerWorkspace(app,h.db,()=>true)
 registerHistoryMcp(app,{db:h.db,secret})
 const post=(payload:object)=>app.inject({method:'POST',url:'/api/studio/workspace',payload})
 try{
  const open=await post({action:'open',source:'csv',input:'invoice'})
  expect(open.statusCode).toBe(200)
  const busy=await post({action:'open',source:'csv',input:'another series'})
  expect(busy.statusCode).toBe(409)
  expect(busy.json()).toEqual({error:'studio_workspace_busy'})
  const {id,projectId}=open.json()
  historyTurnBroker.register(turn,{userId:h.U,conversationId:id})
  const call=async(name:string,args:object)=>(await app.inject({method:'POST',url:HISTORY_MCP_PATH+'?'+new URLSearchParams({k:secret,turn}),
    headers:{accept:'application/json, text/event-stream','content-type':'application/json'},
    payload:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}})).json().result
  expect((await call('studio_read',{})).content[0].text).toContain('invoice')
  expect((await call('studio_submit',{report:'result'})).content[0].text).toContain('saved')
  await h.db.chat.addMessage(h.U,id,'ai','checking','09:59')
  expect((await post({action:'verify',id})).json()).toMatchObject({reason:'reply_mismatch'})
  await h.db.chat.addMessage(h.U,id,'ai','result','10:00')
  expect((await post({action:'verify',id})).json().calls).toEqual(['studio_read','studio_submit'])
  expect((await post({action:'close',id})).statusCode).toBe(200)
  expect(await h.db.projects.getProject(h.U,projectId)).toBeNull()
 }finally{historyTurnBroker.unregister(turn);await app.close()}
})

it('accepts a reply that carries the saved report with a remark or a questions wrapper, and rejects another text',()=>{
 const report='В файле `orders.csv` найдены повторяющийся номер заказа и пропуск суммы.\n\n- **Строки 2 и 3** — заказ Z9 указан дважды.'
 expect(carries(report,report)).toBe(true)
 expect(carries('Проверю CSV в Студии.'+report,report)).toBe(true)
 expect(carries('Готово.```questions\n[{"q":'+JSON.stringify(report)+',"options":["a","b"]}]\n```',report)).toBe(true)
 expect(carries('Отчёт сохранён.',report)).toBe(false)
 expect(carries(report,'')).toBe(false)
 expect(carries('a'.repeat(90)+'wrong','a'.repeat(90)+'right')).toBe(false)
})
