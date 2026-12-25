import type { Sql } from '@sislexa/identity/storage-sql/types'
import { createHash, randomUUID } from 'node:crypto'

export interface ReviewEvent {
  at:number
  node:number
  attempt:number
  state:'start'|'done'|'error'|'blocked'
  evidence?:{calls:number;results:number;checks:number;ratings:Record<string,string>;matched:string[]}
  elapsedMs:number
  inputTokens?:number
  outputTokens?:number
  costUsd?:number|null
}
export interface ReviewSnapshot {
  level?:'off'|'errors'|'standard'|'detailed'
  events?:ReviewEvent[]
  layout?:{id:string;needs:string[];kind?:'collect'}[]
  comparisons?:Record<string,{sample:'primary'|'holdout';model:string;outcome:string;elapsedMs?:number;image?:boolean}>
  costs?:Record<string,{calls:number; estimate:number|null; actual:number; tokenEstimate?:number; estimatedCalls?:number; incomplete:boolean}>
  reasons?:Record<string,string>
  revisions?:Record<string,string>
  graph?:string
  answers: Record<string,string>
  attempts: Record<string,number>
  active: string[]
  spent: number
  unpriced: boolean
}
export type ReviewState = 'running'|'interrupted'|'done'|'cancelled'|'waiting'
interface Row {state:ReviewState; lease_until:number; snapshot:string; fingerprint:string}
const leaseMs = 90000
const retention = 7 * 86400000

export class ReviewRuns {
  constructor(private sql:Sql, private user:string, private chat:string, private project:string, private now=Date.now) {}
  private scope(id:string) { return [id,this.user,this.chat,this.project] }
  private async row(id:string) {
    return this.sql.get<Row>('SELECT state,lease_until,snapshot,fingerprint FROM review_runs WHERE run_id=? AND user_id=? AND conversation_id=? AND project_key=? AND updated_at>?',[...this.scope(id),this.now()-retention])
  }
  async recent(runId?:string) {
    const now=this.now()
    const rows=await this.sql.all<Row & {run_id:string;updated_at:number}>(
      `SELECT run_id,state,lease_until,updated_at,snapshot FROM review_runs
       WHERE user_id=? AND conversation_id=? AND project_key=? AND updated_at>?
       ${runId === undefined ? '' : 'AND run_id=?'}
       ORDER BY updated_at DESC,run_id DESC LIMIT 20`,[this.user,this.chat,this.project,now-retention,...(runId === undefined ? [] : [runId])])
    return rows.map(row=>{
      const data:ReviewSnapshot=JSON.parse(row.snapshot)
      const state=row.state==='running' && Number(row.lease_until)<=now?'interrupted':row.state
      const graph=data.graph?JSON.parse(data.graph):undefined
      const unpriced=data.unpriced || (state!=='running' && data.active.length>0)
      const budgetStop=graph?.budgetUsd!=null && state!=='running' && state!=='done'
        ? unpriced?'Нет полной суммы расходов. Проверьте стоимость перед новым запуском.'
          : data.spent>=graph.budgetUsd?'Порог расходов достигнут. Для продолжения создайте новый запуск.':undefined
        : undefined
      const layout:{id:string;needs?:string[];kind?:'collect'}[]=data.layout ?? graph?.nodes
        ?? Object.keys(data.attempts).map(id=>({id,needs:[]}))
      const nodes=layout.map(({id,needs=[],kind},index)=>{
        const done=Object.hasOwn(data.answers,id)
        const active=data.active.includes(id)
        const blocked=needs.some(key=>!Object.hasOwn(data.answers,key))
        const reason=Object.hasOwn(data.reasons ?? {},id)?data.reasons?.[id]:undefined
        return {id,needs,kind,done,blocked,active:active && state==='running',
          attempts:Object.hasOwn(data.attempts,id)?data.attempts[id]:0,
          reason:done?undefined:active && state!=='running'?(state==='cancelled'?'Запуск отменён':'Исполнитель отключился'):reason,
          answerRevision:done?createHash('sha256').update(data.answers[id]!).digest('hex'):undefined,
          files:done?(graph?.nodes as {id:string;files?:string[]}[]|undefined)?.find(n=>n.id===id)?.files:undefined,
          revision:kind!=='collect' && Object.hasOwn(data.revisions ?? {},id)?data.revisions?.[id]:undefined,
          comparison:Object.hasOwn(data.comparisons ?? {},id)?data.comparisons?.[id]:undefined,
          cost:Object.hasOwn(data.costs ?? {},id)?data.costs?.[id]:undefined,
          events:(data.events ?? []).filter(e=>e.node===index+1 && e.at>now-retention)}
      })
      return {id:row.run_id,state,updatedAt:Number(row.updated_at),nodes,budgetStop,canResume:!budgetStop && !!data.graph && state!=='running' && state!=='done',
        spent:data.spent,unpriced}
    })
  }
  async result(id:string,node:string) {
    const row=await this.row(id)
    if (!row) return
    const data:ReviewSnapshot=JSON.parse(row.snapshot)
    if (Object.hasOwn(data.answers,node)) return {answer:data.answers[node]}
  }
  async scenario(id:string) {
    const row=await this.row(id)
    if (!row) return
    const data:ReviewSnapshot=JSON.parse(row.snapshot)
    return data.graph
  }
  async journal(id:string) {
    const row=await this.row(id)
    if (!row) return
    const data:ReviewSnapshot=JSON.parse(row.snapshot)
    if (!data.level || data.level==='off') return {level:'off',events:[]}
    return {level:data.level,events:(data.events ?? []).filter(e=>e.at>this.now()-retention).map(({evidence:_,...event})=>event)}
  }
  async status(id:string) {
    const row=await this.row(id)
    if (!row) return
    const data:ReviewSnapshot=JSON.parse(row.snapshot)
    const state=row.state==='running' && Number(row.lease_until)<=this.now() ? 'interrupted' : row.state
    return {state,done:Object.keys(data.answers),attempts:data.attempts,active:data.active,spent:data.spent,unpriced:data.unpriced}
  }
  async claim(id:string, fingerprint:string, resume:boolean, graph?:string) {
    const now=this.now(), token=randomUUID()
    await this.sql.run('DELETE FROM review_runs WHERE updated_at<=? AND lease_until<=?',[now-retention,now])
    let data:ReviewSnapshot={graph,answers:{},attempts:{},active:[],spent:0,unpriced:false}
    if (resume) {
      const row=await this.row(id)
      if (!row || row.fingerprint!==fingerprint || row.state==='done' || Number(row.lease_until)>now) return
      const result=await this.sql.run(`UPDATE review_runs SET owner_token=?,lease_until=?,updated_at=?,state='running'
        WHERE run_id=? AND user_id=? AND conversation_id=? AND project_key=? AND fingerprint=? AND lease_until<=? AND state<>'done' AND snapshot=?`,
        [token,now+leaseMs,now,...this.scope(id),fingerprint,now,row.snapshot])
      if (result.changes!==1) return
      data=JSON.parse(row.snapshot)
      if (data.active.length) data.unpriced=true
      data.active=[]
    } else {
      const result=await this.sql.run(`INSERT INTO review_runs(run_id,user_id,conversation_id,project_key,fingerprint,owner_token,lease_until,updated_at,state,snapshot)
        VALUES(?,?,?,?,?,?,?,?,'running',?) ON CONFLICT(run_id) DO NOTHING`,[...this.scope(id),fingerprint,token,now+leaseMs,now,JSON.stringify(data)])
      if (result.changes!==1) return
    }
    const save=async (state:ReviewState='running')=>{
      const at=this.now()
      const result=await this.sql.run(`UPDATE review_runs SET snapshot=?,state=?,updated_at=?,lease_until=?
        WHERE run_id=? AND owner_token=? AND state='running' AND lease_until>?`,
        [JSON.stringify(data),state,at,state==='running'?at+leaseMs:0,id,token,at])
      if (result.changes!==1) throw Error('Срок аренды запуска истёк.')
    }
    return {data,save}
  }
}
