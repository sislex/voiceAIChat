import { expect, it, vi } from 'vitest'
import { catalogSize } from './catalogSize.js'

const tool = {name:'find', description:'Поиск', inputSchema:{type:'object'}}
const payload = JSON.stringify({id:1,result:{tools:[tool]}})
it('counts JSON and SSE once per endpoint without retaining private data', async()=>{
  const send = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(payload))
    .mockResolvedValueOnce(new Response('data: '+payload+'\n\n',{headers:{'content-type':'text/event-stream'}}))
  const bytes = Buffer.byteLength(JSON.stringify(tool))
  expect(await catalogSize(['a','a','b'],send)).toMatchObject({
    count: 2, chars: 2 * JSON.stringify(tool).length, complete: true, bytes: 2 * bytes,
    bytesByEndpoint: [{ index: 0, bytes }, { index: 2, bytes }]
  })
  expect(send).toHaveBeenCalledTimes(2)
  for(const [,init] of send.mock.calls){
    expect(init?.redirect).toBe('error')
    expect(JSON.parse(String(init?.body)).method).toBe('tools/list')
  }
})
it('distinguishes partial, absent and empty catalogs', async()=>{
  const empty = async()=>new Response('{"id":1,"result":{"tools":[]}}')
  expect(await catalogSize(['a'],empty)).toMatchObject({count:0,chars:0,complete:true})
  expect(await catalogSize(['a'],async()=>new Response('bad'))).toBeUndefined()
  expect(await catalogSize(['a','b'],async u=>u==='a'?empty():Promise.reject())).toMatchObject({complete:false})
  expect(await catalogSize(['a'],async()=>new Response('{"id":1,"result":{"tools":[],"nextCursor":"more"}}'))).toMatchObject({complete:false})
})

it('tracks method and output revisions independently of list order',async()=>{
  const read=(tools:unknown[])=>catalogSize(['a'],async()=>new Response(JSON.stringify({id:1,result:{tools}})))
  const second = {...tool,name:'other',outputSchema:{type:'string'}}
  const first = await read([tool,second])
  expect(first?.methods).toMatch(/^[a-f0-9]{64}$/)
  expect(await read([second,tool])).toEqual(first)
  const output = await read([tool,{...second,outputSchema:{type:'number'}}])
  expect(output?.methods).toBe(first?.methods)
  expect(output?.outputs).not.toBe(first?.outputs)
  expect((await read([{...tool,description:'changed'},second]))?.methods).not.toBe(first?.methods)
  expect(JSON.stringify(first)).not.toContain('Поиск')
})
