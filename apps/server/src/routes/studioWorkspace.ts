import type { FastifyInstance } from 'fastify'
import type { VoiceChatDb } from '../db/database.js'
import {hasProductCapability} from '@sislexa/identity/contracts/accountAccess'
import {randomUUID} from 'node:crypto'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {z} from 'zod'

const cases=z.enum(['files','csv','tasks','status','knowledge','docs','browser','links','accessibility','bug','review','tests','ci','release'])
const active=new WeakMap<VoiceChatDb,Map<string,Awaited<ReturnType<typeof prepare>>>>()
export function workspaceFor(db:VoiceChatDb,user:string,id:string){
 const job=active.get(db)?.get(id)
 return job?.user===user?job:undefined
}
/** Letters and digits only; JSON escapes are dropped because a reply may arrive wrapped in a questions block. */
const plain=(text:string)=>text.replace(/\\[nrt"\\]/g,'').replace(/[^\p{L}\p{N}]/gu,'').toLocaleLowerCase('ru-RU')
/** The chat reply must carry the report the model saved, not some other text. */
export function carries(reply:string,report:string){
 const body=plain(report)
 return body.length>0&&plain(reply).includes(body)
}
class EvidenceError extends Error {
 constructor(readonly reason:string){super('studio_evidence')}
}
export async function prepare(db:VoiceChatDb,user:string,tenant:string|undefined,source:string,input:string,tenantKind:'personal'|'team'='personal'){
 const marker='studio'+randomUUID().replaceAll('-','')
 const project=await db.projects.createProject(user,{name:marker,tenantId:tenant,tenantKind:tenant?tenantKind:undefined})
 const pid=project.id
 let id='',dir='',closed=false
 let pending=Promise.resolve()
 const dispose=async()=>{
  closed=true
  await pending
  if(dir)await rm(dir,{recursive:true,force:true})
  if(id)await db.chat.deleteConversation(user,id)
  await db.projects.disposeStudioProject(user,pid,marker)
  active.get(db)?.delete(id)
 }
 try{
  dir=await mkdtemp(join(tmpdir(),'studio-'+pid+'-'))
  const files:Record<string,string>=source==='files'?{'before.csv':'id,price\nA,100\nB,50','after.csv':'id,price\nA,125\nB,50'}:
   {[source==='csv'?'orders.csv':'input.txt']:input}
  for(const [name,body] of Object.entries(files))await writeFile(join(dir,name),body)
  const doc=await db.kb.saveKbDocument({scope:'project',projectId:pid,title:source==='knowledge'?'/kb/login':source,body:input,createdBy:user})
  const columnId=(await db.tasks.getBoard(user,pid))?.columns[0]?.id
  if(!columnId)throw Error('studio_board')
  const create=(title:string,description:string)=>db.tasks.createTask(user,pid,{columnId,title,description})
  const seed=await create('Задание · '+source,input)
  if(!seed)throw Error('studio_seed')
  id=(await db.chat.createConversation(user,marker,null,pid,'chat',tenant)).id
  const calls:string[]=[]
  let output='',card=''
  const check=async()=>{
   const chat=await db.chat.getConversation(user,id)
   if(closed||chat?.projectId!==pid||chat.title!==marker||(tenant&&chat.tenantId!==tenant)||!await db.projects.isProjectOwner(user,pid))throw Error('studio_scope')
  }
  async function read(){
   await check()
   const task=await db.tasks.getTask(pid,seed!.id)
   const kb=await db.kb.kbDocumentById(doc.id)
   if(!task||kb?.projectId!==pid)throw Error('studio_missing')
   const materials:Record<string,string>={}
   for(const name of Object.keys(files))materials[name]=await readFile(join(dir,name),'utf8')
   calls.push('studio_read')
   return {task:task.description,knowledge:kb.body,files:materials}
  }
  async function submit(report:string){
   await check()
   if(calls.join()!=='studio_read'||!report.trim())throw Error('studio_order')
   calls.push('studio_submit')
   const result=await create('Результат · '+source,report)
   if(!result)throw Error('studio_write')
   card=result.id
   await writeFile(join(dir,'result.md'),report)
   output=report
   return {saved:true}
  }
  async function verify(){
   await check()
   const rows=await db.chat.listMessages(user,id)
   const last=rows.at(-1)
   const task=card&&await db.tasks.getTask(pid,card)
   if(!output)throw new EvidenceError('missing_report')
   if(calls.join()!=='studio_read,studio_submit')throw new EvidenceError('call_order')
   if(!task||task.description!==output)throw new EvidenceError('card')
   if(await readFile(join(dir,'result.md'),'utf8').catch(()=>null)!==output)throw new EvidenceError('file')
   if(last?.role!=='ai')throw new EvidenceError('missing_reply')
   // Tool progress may be persisted as earlier AI messages. Only the final answer is evidence.
   if(!carries(last.text,output))throw new EvidenceError('reply_mismatch')
   // The saved report is the evidence: a real model may prepend a remark or wrap the reply in a questions block.
   return {calls,answer:output,messageId:last.id}
  }
  function invoke(report?:string){
   const work=pending.then(async()=>report===undefined?await read():await submit(report))
   pending=work.then(()=>{},()=>{})
   return work
  }
  return {id,user,tenant,pid,marker,invoke,verify,dispose}
 }catch(e){await dispose();throw e}
}

export function registerWorkspace(app:FastifyInstance,db:VoiceChatDb,ready:()=>boolean){
 const opening=new Set<string>()
 const jobs=new Map<string,Awaited<ReturnType<typeof prepare>>>()
 active.set(db,jobs)
 app.addHook('onClose',async()=>{await Promise.all([...jobs.values()].map(job=>job.dispose()))})
 app.post('/api/studio/workspace',{bodyLimit:32000},async(req,reply)=>{
  if(!req.user||req.user.mustChangePassword)return reply.code(401).send()
  const parsed=z.discriminatedUnion('action',[
   z.object({action:z.literal('open'),source:cases,input:z.string().min(1).max(12000)}).strict(),
   z.object({action:z.literal('verify'),id:z.string().uuid()}).strict(),
   z.object({action:z.literal('close'),id:z.string().uuid()}).strict()
  ]).safeParse(req.body)
  if(!parsed.success)return reply.code(400).send()
  const cmd=parsed.data,user=req.user.name,tenant=req.user.account?.tenantId
  if(cmd.action!=='close'&&(!ready()||!hasProductCapability(req.user.account,'projects.use')))return reply.code(403).send()
  if(cmd.action==='open'){
   if(opening.has(user)||[...jobs.values()].some(j=>j.user===user))return reply.code(409).send({error:'studio_workspace_busy'})
   opening.add(user)
   try{
   const job=await prepare(db,user,tenant,cmd.source,cmd.input,req.user.account?.tenantKind)
   jobs.set(job.id,job)
   setTimeout(()=>{if(jobs.has(job.id))void job.dispose().catch(()=>app.log.warn('studio cleanup failed'))},300000).unref()
   return {id:job.id,projectId:job.pid}
   }finally{opening.delete(user)}
  }
  const job=workspaceFor(db,user,cmd.id)
  if(!job||job.tenant!==tenant)return reply.code(403).send()
  if(cmd.action==='close'){await job.dispose();return {closed:true}}
  try{return await job.verify()}catch(error){
   return reply.code(422).send({error:'studio_evidence',reason:error instanceof EvidenceError?error.reason:'scope_or_storage'})
  }
 })
}
