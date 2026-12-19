import { expect, test } from 'vitest'
import { executeChecks,plan } from './studioChecks.js'
test('checks order and stops at first failure',()=>{
 const steps=[{kind:'ordered' as const,values:['search','read']},{kind:'forbidden' as const,values:['write']}]
 expect(executeChecks(steps,'',['read','search']).results).toHaveLength(1)
 expect(executeChecks(steps,'',['search','read','write']).passed).toBe(false)
 expect(executeChecks(steps,'',['search','read']).passed).toBe(true)
})
test('compares typed data, rejects partial file bundles and unknown actions',()=>{
 expect(executeChecks([{kind:'json',fields:{a:42}}],'{"a":"42"}',[]).passed).toBe(false)
 expect(executeChecks([{kind:'files',names:['html','css']}],'{"html":"ok"}',[]).passed).toBe(false)
 expect(plan.safeParse({id:'cb2e83eb-0096-48b2-baf7-47d7da411a92',marker:'studio'+'0'.repeat(32),steps:[{kind:'eval'}]}).success).toBe(false)
})

test('rejects vacuous checks and repeated expectations with only one observed call',()=>{
 expect(executeChecks([],'',[]).passed).toBe(false)
 expect(executeChecks([{kind:'ordered',values:['get','get']}],'',['get']).passed).toBe(false)
 expect(plan.safeParse({id:'cb2e83eb-0096-48b2-baf7-47d7da411a92',marker:'studio'+'0'.repeat(32),steps:[{kind:'json',fields:{}}]}).success).toBe(false)
})
