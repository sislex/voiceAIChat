import type { FastifyInstance } from 'fastify'
import type { TariffPlanInput } from '@sislexa/identity/contracts/accountAccess'
import type { VoiceChatDb } from '../db/database.js'

const voice = ['chat.use','voice.stt','voice.tts'] as const
const pro = [...voice,'image-studio.use','web-reader.use'] as const
const plans: (TariffPlanInput & { daily:number })[] = [
  {id:'test-start',name:'Старт',daily:30000,capabilities:['chat.use']},
  {id:'chat-voice',name:'Чат и голос',daily:100000,capabilities:[...voice]},
  {id:'test-pro',name:'Про',daily:250000,capabilities:[...pro]},
  {id:'test-max',name:'Макс',daily:500000,capabilities:[...pro,'playwright-reader.use','make.use']}
]

export function registerTestTariffs(app:FastifyInstance, db:VoiceChatDb, enabled:boolean) {
  if (process.env.SISLEXA_TEST_TARIFFS==='1') console.info('[test-tariffs] enabled:', enabled)
  app.get('/api/me/test-tariff',async (req,reply)=>{
    reply.header('cache-control','no-store')
    return { enabled:enabled && req.user?.account?.tenantKind === 'personal' }
  })
  if (!enabled) return undefined

  app.put<{Body:{name:string}}>('/api/me/test-tariff',{bodyLimit:256},async (req,reply)=>{
    const user=req.user
    if (!user || user.account?.tenantKind !== 'personal') return reply.code(403).send({error:'personal_only'})
    const choice=plans.find(p=>p.name===req.body?.name)
    if (!choice || Object.keys(req.body).length!==1) return reply.code(400).send({error:'invalid_plan'})
    const account=await db.identity.getAccountAccess(user.name)
    if (account?.tenant.id!==user.account.tenantId) return reply.code(403).send({error:'personal_only'})
    const {id,name,capabilities}=choice
    const existing=(await db.identity.listTariffPlans()).find(p=>p.id===id)
    const plan=existing ?? await db.identity.saveTariffPlan({id,name,capabilities})
    if (plan.name!==name || plan.capabilities.length!==capabilities.length ||
        !capabilities.every(c=>plan.capabilities.includes(c))) return reply.code(409).send({error:'plan_conflict'})
    const updated=await db.identity.assignUserTariff(user.name,id)
    return {name:updated.tariff.name}
  })
  return async (login:string,tenantId:string)=>{
    const access=await db.identity.getAccountAccess(login,tenantId)
    if (!access) throw Error('account_not_found')
    if (access.tenant.kind==='personal') return plans.find(p=>p.id===access.tariff.id)?.daily
    return undefined
  }
}
