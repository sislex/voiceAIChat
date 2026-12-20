import type { FastifyInstance } from 'fastify'
import type { VoiceChatDb } from '../db/database.js'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'

type Entry = { text:string; author:string; at:number }
type Guide = { key:string; head:string; versions:Entry[] }
const action=z.object({key:z.string().trim().min(1).max(160),base:z.string().uuid().nullable(),
  change:z.discriminatedUnion('type',[
    z.object({type:z.literal('approve'),text:z.string().trim().min(1).max(4000)}).strict(),
    z.object({type:z.literal('rollback')}).strict()
  ])}).strict()

export function registerSharedGuides(app:FastifyInstance,db:VoiceChatDb){
 const read=()=>db.settings.getAppConfig('studio.sharedGuides.v1')
 const parse=(raw:string|null):Guide[]=>JSON.parse(raw??'[]')
 function view(list:Guide[],admin:boolean){
  return {admin,items:list.map(({key,head,versions})=>({key,head,text:versions.at(-1)?.text??'',depth:versions.length}))}
 }
 app.get('/api/studio/guides',async(req,reply)=>{
  if(!req.user||req.user.mustChangePassword)return reply.code(401).send()
  reply.header('Cache-Control','private, no-store')
  return view(parse(await read()),req.user.role==='admin')
 })
 app.post('/api/studio/guides',{bodyLimit:20000},async(req,reply)=>{
  if(!req.user||req.user.mustChangePassword)return reply.code(401).send()
  if(req.user.role!=='admin')return reply.code(403).send()
  const input=action.safeParse(req.body)
  if(!input.success)return reply.code(400).send()
  const {key,base,change}=input.data
  const raw=await read()
  const list=parse(raw)
  const previous=list.find(x=>x.key===key)
  if((previous?.head??null)!==base)return reply.code(409).send()
  const versions=previous?.versions??[]
  if(change.type==='rollback'){
   if(!versions.length)return reply.code(409).send()
   versions.pop()
  }else versions.push({text:change.text,author:req.user.name,at:Date.now()})
  const next=[...list.filter(x=>x.key!==key),{key,head:randomUUID(),versions:versions.slice(-11)}]
  if(!await db.settings.compareStudioGuides(raw,JSON.stringify(next)))return reply.code(409).send()
  return view(next,true)
 })
}
