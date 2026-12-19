import { z } from 'zod'

const term=z.string().trim().min(1).max(256)
export const plan=z.object({
 id:z.string().min(1).max(64), marker:z.string().regex(/^studio[a-f0-9]{32}$/),
 steps:z.array(z.discriminatedUnion('kind',[
  z.object({kind:z.literal('contains'),values:z.array(term).min(1).max(40)}),
  z.object({kind:z.literal('ordered'),values:z.array(term).min(1).max(40)}),
  z.object({kind:z.literal('forbidden'),values:z.array(term).min(1).max(40)}),
  z.object({kind:z.literal('json'),fields:z.record(z.string(),z.union([z.number(),z.string(),z.boolean()])).refine(fields=>Object.keys(fields).length>0)}),
  z.object({kind:z.literal('files'),names:z.array(term).min(1).max(8)})
 ])).min(1).max(12)
}).strict()

export function executeChecks(steps:z.infer<typeof plan>['steps'],answer:string,tools:string[]){
 const clean=(s:string)=>s.toLowerCase().replace(/ё/g,'е').replace(/\s/g,'')
 const normalized=clean(answer)
 const results:{kind:string;passed:boolean;detail:string}[]=[]
 for(const step of steps){
  let missing:string[]=[]
  if(step.kind==='contains')missing=step.values.filter(v=>!normalized.includes(clean(v)))
  if(step.kind==='ordered'){
   let offset=0
   for(const name of step.values){
    const at=tools.indexOf(name,offset)
    if(at<0){missing.push(name);break}
    offset=at+1
   }
  }
  if(step.kind==='forbidden')missing=step.values.filter(v=>tools.includes(v))
  if(step.kind==='json'||step.kind==='files'){
   try{
    const obj=JSON.parse(step.kind==='files'?answer.trim().replace(/^```(?:json)?/i,'').replace(/```$/,''):answer)
    if(!obj||typeof obj!=='object'||Array.isArray(obj))throw Error()
    missing=step.kind==='files'?step.names.filter(k=>typeof obj[k]!=='string'||obj[k].length>30000||(!obj[k].trim()&&k!=='js')):
     Object.entries(step.fields).filter(([k,v])=>obj[k]!==v).map(([k])=>k)
   }catch{missing=['JSON']}
  }
  results.push({kind:step.kind,passed:!missing.length,detail:missing.join(', ').slice(0,320)})
  if(missing.length)break
 }
 return {passed:steps.length>0&&results.length===steps.length&&results.every(r=>r.passed),results}
}


/** Generate invalid arguments only. Dispatch is owned by the probe's read-only allowlist. */
export function invalidArguments(schema:unknown,valid:Record<string,string|number>){
 const shape=z.object({
  type:z.literal('object'),
  required:z.array(z.string()).optional(),
  properties:z.record(z.string(),z.object({
   type:z.string(),minimum:z.number().optional(),maximum:z.number().optional(),minLength:z.number().optional()
  }))
 }).safeParse(schema)
 if(!shape.success)return []
 const cases:Record<string,unknown>[]=[]
 for(const key of Object.keys(valid)){
  const rule=shape.data.properties[key]
  if(!rule)continue
  if(shape.data.required?.includes(key)){
   const absent:Record<string,unknown>={...valid}
   delete absent[key]
   cases.push(absent)
  }
  cases.push({...valid,[key]:null})
  if(rule.type==='string'&&rule.minLength)cases.push({...valid,[key]:''})
  if(rule.type==='integer'||rule.type==='number'){
   if(rule.minimum!=null)cases.push({...valid,[key]:rule.minimum-1})
   if(rule.maximum!=null)cases.push({...valid,[key]:rule.maximum+1})
  }
 }
 return cases.slice(0,8)
}
