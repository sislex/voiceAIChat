import { registerStudioUsage } from './studioUsage.js'
import {registerWorkspace} from './studioWorkspace.js'
import {registerSharedGuides} from './studioPublications.js'
import {hasProductCapability} from '@sislexa/identity/contracts/accountAccess'
import { executeChecks,plan,invalidArguments } from './studioChecks.js'
import type { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { VoiceChatDb } from '../db/database.js'
import { studioHistoryReceipt, historyTurnBroker, HISTORY_MCP_PATH } from '../mcp/historyMcp.js'

export function registerStudioRuns(app:FastifyInstance, db:VoiceChatDb, secret:string, modelTools:()=> 'ready'|'text_only'|'transit_unavailable',services:()=>{make:boolean;kanban:boolean}){
 registerStudioUsage(app, db)
 registerSharedGuides(app,db)
 registerWorkspace(app,db,()=>services().kanban&&modelTools()==='ready')
 app.get('/api/studio/status',async(req,reply)=>{
  if(!req.user||req.user.mustChangePassword)return reply.code(401).send()
  return {checks:1,workspace:1,historyProbe:true,historyReceipt:true,seriesBudget:1,modelTools:modelTools(),
   services:services(), permissions:{
    make:hasProductCapability(req.user.account,'make.use'),
    projects:hasProductCapability(req.user.account,'projects.use')
   }}
 })
 app.post('/api/studio/budget',{bodyLimit:2048},async(req,reply)=>{
  if(!req.user||req.user.mustChangePassword)return reply.code(401).send()
  const parsed=z.object({id:z.string().uuid(),marker:z.string().regex(/^studio[a-f0-9]{32}$/),
   limit:z.number().int().min(1).max(1000000000).optional(),ids:z.array(z.string().uuid()).min(2).max(9).optional()}).strict().safeParse(req.body)
  if(!parsed.success)return reply.code(400).send({error:'invalid_budget'})
  const {id,marker,limit,ids}=parsed.data
  const user=req.user.name
  const chat=await db.chat.getConversation(user,id)
  if(!chat||chat.title!==marker||chat.projectId||(chat.tenantId&&chat.tenantId!==req.user.account?.tenantId))return reply.code(403).send()
  if(limit!==undefined||ids){
   if(!limit||!ids||!await db.chat.bindStudioBudget(user,id,limit,ids))return reply.code(409).send({error:'budget_not_bound'})
  }
  const b=await db.chat.studioBudget(user,id)
  if(!b)return reply.code(404).send()
  return {limit:Number(b.limit_micros),spent:Number(b.spent_micros),reason:b.reason,dispatched:Number(b.dispatched)}
 })
 app.post('/api/studio/execute',{bodyLimit:32768},async(req,reply)=>{
  if(!req.user||req.user.mustChangePassword)return reply.code(401).send()
  const parsed=plan.safeParse(req.body)
  if(!parsed.success)return reply.code(400).send({error:'invalid_plan'})
  const {id,marker,steps}=parsed.data
  const user=req.user.name
  const chat=await db.chat.getConversation(user,id)
  if(!chat||chat.title!==marker||chat.projectId||(chat.tenantId&&chat.tenantId!==req.user.account?.tenantId))return reply.code(403).send()
  const rows=await db.chat.listMessages(user,id)
  const answer=rows.at(-1)
  if(answer?.role!=='ai'||rows.filter(m=>m.role==='ai').length!==1)return reply.code(409).send({error:'missing_answer'})
  const activity=answer.meta?.activity
  if(!activity?.length&&steps.some(s=>s.kind==='ordered'||s.kind==='forbidden'))return reply.code(422).send({error:'no_activity'})
  const calls=(activity??[]).filter(a=>a.kind==='tool_use').map(a=>a.tool||'')
  return {...executeChecks(steps,answer.text,calls),messageId:answer.id,model:answer.meta?.resolvedModel||answer.meta?.model,tools:calls}
 })
 // Only the two read-only History tools are reachable, and only for a fresh owned fixture.
 app.post('/api/studio/probe',{bodyLimit:1024},async(req,reply)=>{
  if(!req.user||req.user.mustChangePassword)return reply.code(401).send()
  const parsed=z.object({id:z.string().uuid(),marker:z.string().regex(/^studio[a-f0-9]{32}$/),messageId:z.string().uuid(),receipt:z.enum(['arm','read']).optional()}).strict().safeParse(req.body)
  if(!parsed.success)return reply.code(400).send()
  const {id,marker,messageId}=parsed.data
  const userId=req.user.name
  const chat=await db.chat.getConversation(userId,id)
  if(!chat||chat.title!==marker||chat.tenantId&&chat.tenantId!==req.user.account?.tenantId)return reply.code(403).send()
  const rows=await db.chat.listMessages(userId,id)
  if(parsed.data.receipt==='read'&&!chat.projectId){
   const calls=studioHistoryReceipt({userId,conversationId:id},marker,messageId,false)
   return calls?{calls}:reply.code(409).send({error:'missing_receipt'})
  }
  if(chat.projectId||rows.length!==1||rows[0]?.id!==messageId||rows[0].role!=='u0'||rows[0].text!==marker)
   return reply.code(409).send({error:'invalid_history_fixture'})
  if(parsed.data.receipt==='arm'){
   const calls=studioHistoryReceipt({userId,conversationId:id},marker,messageId,true)
   return calls?{calls}:reply.code(409).send({error:'receipt_unavailable'})
  }
  const token=randomUUID()
  const rpc=async(method:string,params:object,turn=token,negative=false)=>{
   const response=await app.inject({method:'POST',url:HISTORY_MCP_PATH+'?'+new URLSearchParams({k:secret,turn}),
    headers:{accept:'application/json, text/event-stream','content-type':'application/json'},
    payload:{jsonrpc:'2.0',id:1,method,params}})
   if(response.statusCode!==200)throw Error('MCP HTTP '+response.statusCode)
   const body=response.json()
   if(negative&&body.error?.code===-32602)return {isError:true}
   const result=body.result
   if(!result)throw Error('MCP response')
   return result
  }
  historyTurnBroker.register(token,{userId,conversationId:id,studioProbe:true})
  try{
   const init=await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'studio',version:'1'}})
   const list=await rpc('tools/list',{})
   const tools=list.tools.map((x:{name:string})=>x.name)
   if(tools.length!==2||!['history_search','history_get'].every(name=>tools.includes(name)))
    return reply.code(409).send({error:'unexpected_history_tools'})
   const search={name:'history_search',arguments:{query:marker,limit:1}}
   const found=await rpc('tools/call',search)
   const hits=found.isError?[]:JSON.parse(found.content[0].text)
   if(!Array.isArray(hits)||hits.length!==1||hits[0]?.messageId!==messageId||hits[0].snippet!==marker)
    return reply.code(409).send({error:'unexpected_search_result'})
   const read=await rpc('tools/call',{name:'history_get',arguments:{messageId:hits[0].messageId,around:0}})
   let rejected=0
   for(const method of [search,{name:'history_get',arguments:{messageId,around:0}}]){
    const tool=list.tools.find((t:{name:string})=>t.name===method.name)
    const cases=invalidArguments(tool?.inputSchema,method.arguments)
    if(!cases.length)return reply.code(409).send({error:'missing_tool_schema'})
    for(const args of cases){
     const result=await rpc('tools/call',{name:method.name,arguments:args},token,true)
     if(result.isError!==true)return reply.code(409).send({error:'accepted_invalid_arguments'})
     rejected++
    }
   }
   const denied=await rpc('tools/call',search,randomUUID())
   const matches=(value:{isError?:boolean;content:{text:string}[]},field:string)=>{
    if(value.isError||value.content?.length!==1)return false
    const entries=JSON.parse(value.content[0].text)
    return Array.isArray(entries)&&entries.length===1&&entries[0]?.messageId===messageId&&entries[0]?.[field]===marker
   }
   return {rejected,connected:init.serverInfo?.name==='history',search:tools.includes('history_search')&&matches(found,'snippet'),
    read:tools.includes('history_get')&&matches(read,'text'),isolated:denied.isError===true}
  }finally{historyTurnBroker.unregister(token)}
 })
}
