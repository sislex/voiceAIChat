import { fork } from 'node:child_process'
import { once } from 'node:events'
import { VoiceChatDb } from './db/database.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { instructionContextId, type LlmClient, type LlmRequest, type LlmStreamHandlers } from '@voicechat/shared'
import { leanOmissions, makeFlow, makeFlowClient } from './makeFlow.js'

function start(input: string, patch: Partial<LlmRequest> = {}, plan = false, extra:Parameters<typeof makeFlowClient>[4]={}) {
  const calls: { request: LlmRequest; handlers: LlmStreamHandlers; cancel: () => void }[] = []
  const client: LlmClient = {
    send(request, handlers) {
      const cancel = vi.fn()
      calls.push({ request, handlers, cancel })
      return { cancel }
    }
  }
  const activity = vi.fn()
  const done = vi.fn()
  const error = vi.fn()
  const handle = makeFlowClient(client, makeFlow(input, false)!, 'QA rules', plan, { browser: 'browser instructions', required:new Set(['instruction-base']), sources:[{itemIds:['source','instruction-base','instruction-old'],title:'sample',text:'private',chars:7,approxTokens:2}],...extra }).send({
    prompt: 'Required', model: 'test', sessionId: 'original',
    makeMcpUrl: 'https://test.invalid/make?turn=1', previewMcpUrl: 'https://test.invalid/browser', ...patch
  }, { onActivity:activity, onSession: vi.fn(), onDelta: vi.fn(), onDone: done, onError: error })
  return { activity, calls, done, error, handle }
}

describe('temporary Make modes', () => {
  it('keeps Make commands out of the CLI command position', () => {
    for (const prompt of ['/make-ui build', '/lean /parallel review || preview', '/ui check', '/lean build']) {
      const { calls } = start(prompt, { prompt })
      expect(calls.length).toBeGreaterThan(0)
      for (const { request } of calls) {
        expect(request.prompt.trimStart()).not.toMatch(/^\//)
        expect(request.prompt).not.toContain(prompt)
      }
    }
  })
  it('only activates a temporary profile for the current request', () => {
    expect(makeFlow('объясни код', false)).toBeUndefined()
    expect(makeFlow('Добавь кнопку и протестируй', false)?.kind).toBe('sequence')
    expect(makeFlow('/make-ui измени файл', true)?.kind).toBe('ui')
    expect(makeFlow('Параллельно проверь код и UI', false)?.kind).toBe('parallel')
  })
  it('preserves required and relevant items during opt-in pruning', () => {
    const flow = makeFlow('Сократи контекст: /ui проверь скриншот', false)!
    const item = { title: '', description: '', enabled: true }
    const ids = leanOmissions(flow, [
      { ...item, id: 'keep', kind: 'console' }, { ...item, id: 'skip', kind: 'git' },
      { ...item, id: 'shot', kind: 'image' }, { ...item, id: 'custom' }
    ], new Set(['mcp-history', instructionContextId('keep')]))
    expect([...ids]).toEqual(['mcp-make-design', instructionContextId('skip')])
  })
  it('starts both readers before either finishes and combines usage once', async () => {
    const { calls, done } = start('/lean /parallel review || preview')
    expect(calls).toHaveLength(2)
    const [review, ui] = calls
    for (const { request } of calls) {
      expect(request.makeMcpUrl).toContain('&ro=1')
      expect(request.sessionId).toBeNull()
      expect(request.prompt).toContain('Required')
      expect(request.remote).toBeUndefined()
    }
    expect(review.request.previewMcpUrl).toBeUndefined()
    expect(review.request.prompt).not.toContain('browser instructions')
    expect(ui.request.previewMcpUrl).toBeTruthy()
    expect(ui.request.prompt).toContain('QA rules')
    ui.handlers.onDone('ui result', { inputTokens: 7 })
    review.handlers.onDone('code result', { inputTokens: 5 })
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    expect(done.mock.calls[0][0]).toMatch(/code result[\s\S]*ui result/)
    expect(done.mock.calls[0][1].inputTokens).toBe(12)
  })
  it('passes development results to UI without write access', async () => {
    const onDispatch = vi.fn()
    const { calls } = start('/make-ui измените форму', {prompt:'Required private'}, false, {onDispatch})
    expect(calls).toHaveLength(1)
    expect(calls[0].request.makeMcpUrl).not.toContain('ro=1')
    calls[0].handlers.onDone('implemented')
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    expect(onDispatch).toHaveBeenCalledTimes(2)
    const [dev,ui] = onDispatch.mock.calls.map(([stage])=>stage)
    expect(dev.manifest).toHaveLength(1)
    expect(ui.manifest).toHaveLength(2)
    expect(ui.manifest[1].itemIds).toEqual([instructionContextId('make-ui-qa')])
    expect(ui.chars).toBe(calls[1].request.prompt.length)
    expect(JSON.stringify(ui)).not.toContain('QA rules')
    expect(calls[1].request.prompt).toContain('implemented')
    expect(calls[1].request.makeMcpUrl).toContain('&ro=1')
    calls[1].handlers.onDone('tested')
  })
  it('keeps plan read-only and skips follow-up testing', async () => {
    const { calls, done } = start('/make-ui edit', {}, true)
    expect(calls[0].request.makeMcpUrl).toContain('ro=1')
    calls[0].handlers.onDone('plan')
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    expect(calls).toHaveLength(1)
  })
  it('keeps the successful review if the browser is unavailable', async () => {
    const { calls, done } = start('/parallel test', { previewMcpUrl: undefined })
    expect(calls).toHaveLength(1)
    calls[0].handlers.onDone('reviewed')
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    expect(done.mock.calls[0][0]).toContain('Браузер недоступен')
    expect(done.mock.calls[0][0]).toContain('reviewed')
  })
  it('cancels both and ignores late replies', async () => {
    const { calls, done, handle } = start('/parallel test')
    handle.cancel()
    expect(calls).toHaveLength(2)
    for (const call of calls) {
      expect(call.cancel).toHaveBeenCalledTimes(1)
      call.handlers.onDone('late')
    }
    await Promise.resolve()
    expect(done).not.toHaveBeenCalled()
  })
})

describe('flow safety', () => {
  it('only retries a disconnected review, preserving the completed sibling',async()=>{
    vi.useFakeTimers()
    try {
      const {calls,done}=start('/parallel review || test')
      calls[1].handlers.onDone('passed')
      calls[0].handlers.onError('ECONNRESET')
      await vi.advanceTimersByTimeAsync(1499)
      expect(calls).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(calls).toHaveLength(3)
      calls[2].handlers.onError('ECONNRESET')
      await vi.advanceTimersByTimeAsync(2000)
      expect(calls).toHaveLength(3)
      expect(done.mock.calls[0][0]).toContain('passed')
    } finally {vi.useRealTimers()}
  })
  it('cancels a pending retry',async()=>{
    vi.useFakeTimers()
    try {
      const {calls,handle}=start('/parallel review')
      calls[0].handlers.onError('ECONNRESET')
      handle.cancel()
      await vi.advanceTimersByTimeAsync(2000)
      expect(calls).toHaveLength(2)
    } finally {vi.useRealTimers()}
  })
  it('stops an uncertain write without replay or follow-up',async()=>{
    vi.useFakeTimers()
    try {
      const {calls,done,error}=start('/make-ui edit')
      await vi.advanceTimersByTimeAsync(3600000)
      expect(calls[0].cancel).toHaveBeenCalledOnce()
      expect(done.mock.calls[0][0]).toContain('Сверьте изменения')
      expect(error).not.toHaveBeenCalled()
      expect(calls).toHaveLength(1)
    } finally {vi.useRealTimers()}
  })
  it('filters tool data and accounts for usage when diagnostics are off',async()=>{
    for(const flag of ['--no-log','--log=errors','--log=detailed']){
      const {activity,calls,done}=start('/ui '+flag+' test')
      calls[0].handlers.onActivity?.({kind:'system',summary:'secret',raw:'secret'})
      calls[0].handlers.onDone('ok',{costUsd:0.1})
      await vi.waitFor(()=>expect(done).toHaveBeenCalledOnce())
      expect(done.mock.calls[0][1].costUsd).toBe(0.1)
      expect(JSON.stringify(activity.mock.calls)).not.toContain('secret')
      expect(activity.mock.calls.length>0).toBe(flag==='--log=detailed')
    }
  })
})

describe('bounded review graphs',()=>{
  const graph=(nodes:unknown[],extra={})=>start('/parallel --graph '+JSON.stringify({nodes,...extra}))
  const sources=['a','b','c'].map(id=>({id,task:'review '+id}))
  it('joins three independent read-only results once, even in reverse order',async()=>{
    const {calls,done}=graph([{id:'join',task:'combine',needs:['a','b','c']},...sources])
    expect(calls).toHaveLength(3)
    calls[2].handlers.onDone('third')
    calls[0].handlers.onDone('first')
    await new Promise(resolve=>setTimeout(resolve,5))
    expect(calls).toHaveLength(3)
    calls[1].handlers.onDone('second')
    await vi.waitFor(()=>expect(calls).toHaveLength(4))
    expect(calls.every(c=>c.request.makeMcpUrl?.includes('ro=1')&&!c.request.remote&&!c.request.previewMcpUrl)).toBe(true)
    expect(calls[3].request.prompt).toMatch(/first.*second.*third/)
    expect(calls[3].request.prompt).toContain('"revision"')
    calls[3].handlers.onDone('joined')
    await vi.waitFor(()=>expect(done.mock.calls[0][0]).toContain('joined'))
  })
  it('rejects invalid graphs before sending',()=>{
    for(const node of [{needs:['a']},{needs:['x']},{permissions:'write'},{needs:['b','b']}])
      expect(graph([{...sources[0],...node},sources[1]]).calls).toHaveLength(0)
    expect(graph(sources,{concurrency:4}).calls).toHaveLength(0)
    expect(graph([...sources,sources[0]]).calls).toHaveLength(0)
  })
  it('only blocks dependent nodes',async()=>{
    const {calls,done}=graph([...sources,{id:'join',task:'combine',needs:['a']}],{concurrency:2})
    expect(calls).toHaveLength(2)
    calls[0].handlers.onError('bad input')
    calls[1].handlers.onDone('ok')
    await vi.waitFor(()=>expect(calls).toHaveLength(3))
    calls[2].handlers.onDone('survived')
    await vi.waitFor(()=>expect(done.mock.calls[0][0]).toContain('survived'))
    expect(done.mock.calls[0][0]).toContain('Не готов обязательный результат')
  })
  it('stops admission on exhausted or unknown cost',async()=>{
    for(const costUsd of [1,undefined]){
      const {calls,done}=graph(sources,{budgetUsd:1,concurrency:1})
      calls[0].handlers.onDone('ok',{costUsd})
      await vi.waitFor(()=>expect(done).toHaveBeenCalledOnce())
      expect(calls).toHaveLength(1)
      expect(done.mock.calls[0][0]).toContain(costUsd?'порог расходов':'Неизвестна стоимость')
    }
  })
})

it('limits opt-in feedback to known IDs and enumerated ratings',async()=>{
  for (const quiet of [true,false]){
    const {calls,activity,done}=start('/parallel '+(quiet?'--no-log ':'')+'--graph '+JSON.stringify({
      feedback:true,nodes:[{id:'one',task:'audit'},{id:'two',task:'join',needs:['one']}]
    }),{kbMcpUrl:'https://test.invalid/kb',historyMcpUrl:'https://test.invalid/history'})
    expect(calls[0].request.kbMcpUrl).toBeUndefined()
    expect(calls[0].request.historyMcpUrl).toBeUndefined()
    expect(calls[0].request.prompt).toContain('CONTEXT_FEEDBACK')
    calls[0].handlers.onDone('report\nCONTEXT_FEEDBACK {"source":"useful","other":"private"}')
    await vi.waitFor(()=>expect(calls).toHaveLength(2))
    expect(calls[1].request.prompt).not.toContain('private')
    calls[1].handlers.onDone('ok\nCONTEXT_FEEDBACK {"source":"private"}')
    await vi.waitFor(()=>expect(done).toHaveBeenCalledOnce())
    expect(done.mock.calls[0][0]).not.toContain('CONTEXT_FEEDBACK')
    expect(JSON.stringify(activity.mock.calls)).not.toContain('private')
    expect(JSON.stringify(activity.mock.calls).includes('useful')).toBe(!quiet)
  }
})

it('recovers one furniture research branch and recommends only optional sources',async()=>{
  vi.useFakeTimers()
  try {
    const {calls,done,activity}=start('/parallel --graph '+JSON.stringify({
      feedback:true,nodes:[...['a','b','c'].map(id=>({id,task:'review furniture catalog '+id})),
        {id:'catalog',task:'merge SKUs',needs:['a','b','c']}]
    }))
    const ratings='\nCONTEXT_FEEDBACK {"instruction-base":"unused","instruction-old":"duplicate"}'
    calls[0].handlers.onDone('chair'+ratings,{costUsd:0.1})
    calls[1].handlers.onError('ECONNRESET')
    calls[2].handlers.onDone('desk'+ratings,{costUsd:0.1})
    await vi.advanceTimersByTimeAsync(1500)
    expect(calls).toHaveLength(4)
    calls[3].handlers.onDone('sofa',{costUsd:0.1})
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toHaveLength(5)
    expect(calls[4].request.prompt).toMatch(/chair.*sofa.*desk/)
    calls[4].handlers.onDone('3 SKUs',{costUsd:0.2})
    await vi.advanceTimersByTimeAsync(1)
    expect(done.mock.calls[0][1].costUsd).toBeCloseTo(0.5)
    const hints=activity.mock.calls.map(([e])=>JSON.parse(e.raw||'{}')).filter(e=>e.type==='make.recommendation')
    expect(hints).toEqual([expect.objectContaining({id:'instruction-old',applied:false})])
  } finally {vi.useRealTimers()}
})

describe('durable review graphs',()=>{
  const id='12345678-0000-4000-8000-000000000001'
  const nodes=[{id:'one',task:'audit'},{id:'two',task:'merge',needs:['one']}]
  const command=(resume?:string)=>'/parallel --graph '+JSON.stringify({nodes,resume})
  it('reopens a file database and restores only completed dependencies',async()=>{
    const root=mkdtempSync(join(tmpdir(),'review-db-'))
    const path=join(root,'state.sqlite')
    let db=new VoiceChatDb(path)
    try {
      await db.ready
      const chat=(await db.chat.createConversation('alice','Review')).id
      const reviews=db.reviewRuns('alice',chat,'project')
      const first=start(command(),{},false,{reviews,runId:id})
      await vi.waitFor(()=>expect(first.calls).toHaveLength(1))
      first.calls[0].handlers.onDone('checkpoint',{costUsd:0.25})
      await vi.waitFor(()=>expect(first.calls).toHaveLength(2))
      first.calls[1].handlers.onError('bad input')
      await vi.waitFor(()=>expect(first.done).toHaveBeenCalledOnce())
      await db.close()
      db=new VoiceChatDb(path)
      await db.ready
      const reopened=db.reviewRuns('alice',chat,'project')
      expect(await db.reviewRuns('bob',chat,'project').status(id)).toBeUndefined()
      expect(await db.reviewRuns('alice',chat,'other').status(id)).toBeUndefined()
      expect(await db.reviewRuns('alice','other','project').status(id)).toBeUndefined()
      const foreign=start('/parallel --resume '+id,{},false,{reviews:db.reviewRuns('bob',chat,'project')})
      await vi.waitFor(()=>expect(foreign.done).toHaveBeenCalledOnce())
      expect(foreign.calls).toHaveLength(0)
      const report=start('/parallel --status '+id,{},false,{reviews:reopened})
      await vi.waitFor(()=>expect(report.done.mock.calls[0][0]).toContain('Прерван'))
      expect(report.calls).toHaveLength(0)
      const changed=start(command(id).replace('audit','different'),{},false,{reviews:reopened})
      await vi.waitFor(()=>expect(changed.done).toHaveBeenCalledOnce())
      expect(changed.calls).toHaveLength(0)
      const second=start('/parallel --resume '+id,{},false,{reviews:reopened})
      await vi.waitFor(()=>expect(second.calls).toHaveLength(1))
      expect(second.calls[0].request.prompt).toContain('checkpoint')
      second.calls[0].handlers.onDone('combined',{costUsd:0.1})
      await vi.waitFor(()=>expect(second.done).toHaveBeenCalledOnce())
      expect(second.done.mock.calls[0][1].costUsd).toBe(0.1)
      expect(await reopened.status(id)).toMatchObject({state:'done',done:['one','two'],attempts:{one:1,two:2}})
    } finally {await db.close();rmSync(root,{recursive:true,force:true})}
  })
  it('fences expired owners and admits only one competing recovery',async()=>{
    const db=new VoiceChatDb(':memory:')
    try {
      await db.ready
      const chat=(await db.chat.createConversation('alice','Lease')).id
      const time=vi.spyOn(Date,'now')
      const store=db.reviewRuns('alice',chat)
      try {
        const now=Date.now()
        const initial=await store.claim(id,'same',false)
        expect(initial).toBeDefined()
        initial!.data.answers.one='retained'
        initial!.data.active=['two']
        await initial!.save()
        time.mockReturnValue(now+60000)
        await initial!.save()
        time.mockReturnValue(now+100000)
        expect((await store.status(id))?.state).toBe('running')
        expect(await store.claim(id,'same',true)).toBeUndefined()
        time.mockReturnValue(now+155000)
        expect((await store.status(id))?.state).toBe('interrupted')
        const owners=await Promise.all([store.claim(id,'same',true),store.claim(id,'same',true)])
        expect(owners.filter(Boolean)).toHaveLength(1)
        await expect(initial!.save()).rejects.toThrow()
        expect(owners.find(Boolean)!.data).toMatchObject({answers:{one:'retained'},unpriced:true,active:[]})
        await owners.find(Boolean)!.save('waiting')
        time.mockReturnValue(now+200000)
        expect((await store.status(id))?.state).toBe('waiting')
        time.mockReturnValue(now+8*86400000)
        expect(await store.status(id)).toBeUndefined()
        expect(await store.claim(id,'same',true)).toBeUndefined()
      } finally {time.mockRestore()}
    } finally {await db.close()}
  })
})

describe('scoped review contracts',()=>{
  const id='12345678-1000-4000-8000-000000000001'
  const nodes=[{id:'a',task:'audit A',files:['a.ts']},{id:'b',task:'audit B',files:['b.ts']},
    {id:'join',task:'integrate',files:[],needs:['a','b']}]
  const command='/parallel --graph '+JSON.stringify({nodes})
  const report=(files:string[],summary='ok',verdict='pass')=>JSON.stringify({files,summary,verdict})
  const sources={'a.ts':'alpha','b.ts':'bravo'}
  const fileCall=vi.fn(async(name:string,args:Record<string,unknown>)=>({
    isError:false,text:name==='make_list_files'?'a.ts (5 байт)\nb.ts (5 байт)':sources[args.path as keyof typeof sources]
  }))
  it('blocks mixed access, hidden paths and absent files before admission',async()=>{
    for(const path of ['../b.ts','x/../b.ts','/root.ts','credentials.json','.env','missing.ts']){
      const turn=start(command.replace('a.ts',path),{},false,{fileCall})
      await vi.waitFor(()=>expect(turn.done).toHaveBeenCalledOnce())
      expect(turn.calls).toHaveLength(0)
    }
    expect(makeFlow(command.replace(',"files":["b.ts"]',''),false)?.graph).toBeNull()
  })
  it('restricts inputs and blocks downstream admission on failed evidence',async()=>{
    const onDispatch = vi.fn()
    const turn=start(command,{prompt:'sibling prompt',systemPrompt:'sibling system',cwd:'/tmp',historyMcpUrl:'private'},false,{fileCall,onDispatch,required:new Set()})
    await vi.waitFor(()=>expect(turn.calls).toHaveLength(2))
    expect(onDispatch.mock.calls.map(([info])=>info.manifest)).toEqual([[],[]])
    expect(onDispatch.mock.calls[0][0].resultRevision).toMatch(/^[a-f0-9]{64}$/)
    const [a,b]=turn.calls
    expect(a.request.prompt).toContain('alpha')
    expect(a.request.prompt).not.toContain('bravo')
    expect(JSON.stringify(a.request)).not.toContain('sibling')
    expect(a.request).toMatchObject({textOnly:true,executionDisabled:true,sessionId:null})
    for(const key of ['makeMcpUrl','historyMcpUrl','previewMcpUrl','cwd','remote','makeSources']) expect(a.request).not.toHaveProperty(key)
    a.handlers.onDone(report(['b.ts']))
    b.handlers.onDone(report(['b.ts'],'invalid field','fail'))
    await vi.waitFor(()=>expect(turn.done).toHaveBeenCalledOnce())
    expect(turn.calls).toHaveLength(2)
    expect(turn.done.mock.calls[0][0]).toContain('не соответствует контракту')
    expect(turn.done.mock.calls[0][0]).toContain('invalid field')
    expect(turn.done.mock.calls[0][0]).toContain('Не готов обязательный результат')
  })
  it('recomputes changed files and their descendants, reusing unaffected results',async()=>{
    const db=new VoiceChatDb(':memory:')
    try {
      await db.ready
      const chat=(await db.chat.createConversation('alice','Review')).id
      const reviews=db.reviewRuns('alice',chat)
      const first=start(command,{},false,{fileCall,reviews,runId:id})
      await vi.waitFor(()=>expect(first.calls).toHaveLength(2))
      first.calls[0].handlers.onDone(report(['a.ts'],'obsolete'))
      first.calls[1].handlers.onDone(report(['b.ts'],'preserved'))
      await vi.waitFor(()=>expect(first.calls).toHaveLength(3))
      first.calls[2].handlers.onDone('wrong format')
      await vi.waitFor(()=>expect(first.done).toHaveBeenCalledOnce())
      sources['a.ts']='delta'
      const next=start('/parallel --resume '+id,{},false,{fileCall,reviews})
      await vi.waitFor(()=>expect(next.calls).toHaveLength(1))
      expect(next.calls[0].request.prompt).toContain('delta')
      next.calls[0].handlers.onDone(report(['a.ts'],'corrected'))
      await vi.waitFor(()=>expect(next.calls).toHaveLength(2))
      expect(next.calls[1].request.prompt).toContain('preserved')
      expect(next.calls[1].request.prompt).not.toContain('obsolete')
      next.calls[1].handlers.onDone(report([]))
      await vi.waitFor(()=>expect(next.done).toHaveBeenCalledOnce())
      expect(await reviews.status(id)).toMatchObject({state:'done',attempts:{a:2,b:1,join:2}})
    } finally {sources['a.ts']='alpha';await db.close()}
  })
})

describe('blind evaluation',()=>{
  const graph='/parallel --graph '+JSON.stringify({nodes:['baseline','candidate'].map(id=>({
    id,task:'inspect',model:'claude:'+id,expected:'fail',files:['app.ts']
  }))})
  const fileCall=vi.fn(async(name:string)=>({isError:false,text:name==='make_list_files'?'app.ts (4 байт)':'code'}))
  it('isolates opt-in comparison images and refuses unpriced capped runs',async()=>{
    const comparisonImage={serverPath:'input-0.jpg',runnerName:'input-0.jpg',dataBase64:'YWJj'}
    const visual=graph.replace('{"nodes"', '{"image":true,"nodes"')
    const selectModel=(id:string)=>id.split(':')[1]
    for(const cmd of [visual,visual.replace('"image":true','"image":true,"concurrency":1,"budgetUsd":1')]){
      const t=start(cmd,{},false,{fileCall,selectModel,...(cmd===visual?{}:{comparisonImage})})
      await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
      expect(t.calls).toHaveLength(0)
    }
    for(const cmd of [visual,graph]){
      const t=start(cmd,{},false,{fileCall,selectModel,comparisonImage})
      await vi.waitFor(()=>expect(t.calls).toHaveLength(2))
      for(const call of t.calls){
        expect(call.request.attachments).toEqual(cmd===visual?[comparisonImage]:undefined)
        expect(call.request.prompt).not.toContain('YWJj')
        call.handlers.onDone(JSON.stringify({verdict:'fail',summary:'issue',files:['app.ts']}))
      }
      await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
    }
    fileCall.mockClear()
  })
  it('rejects inaccessible candidates before reading files or calling either model',async()=>{
    const turn=start(graph,{},false,{fileCall,selectModel:key=>key==='claude:baseline'?'ok':undefined})
    await vi.waitFor(()=>expect(turn.done).toHaveBeenCalledOnce())
    expect(turn.calls).toHaveLength(0)
    expect(fileCall).not.toHaveBeenCalled()
  })
  it('sends identical inputs, hides the expected verdict and distinguishes missing prices',async()=>{
    const turn=start(graph,{prompt:graph},false,{fileCall,selectModel:key=>key.split(':')[1]})
    await vi.waitFor(()=>expect(turn.calls).toHaveLength(2))
    const [a,b]=turn.calls
    expect(a.request.prompt).toBe(b.request.prompt)
    expect(a.request.prompt).not.toContain('expected')
    expect(a.request.model).toBe('baseline')
    expect(b.request.model).toBe('candidate')
    a.handlers.onDone(JSON.stringify({verdict:'pass',summary:'ok',files:['app.ts']}),{costUsd:0.02})
    b.handlers.onDone(JSON.stringify({verdict:'fail',summary:'bug',files:['app.ts']}))
    await vi.waitFor(()=>expect(turn.done).toHaveBeenCalledOnce())
    const text=turn.done.mock.calls[0][0]
    expect(text).toContain('baseline · расхождение')
    expect(text).toContain('candidate · совпадает')
    expect(text).toContain('цена неизвестна')
    expect(text).toContain('0.02 USD')
  })
})

it('repairs malformed evidence once without hiding actual defects or exceeding admission limits',async()=>{
  for (const reason of ['format','defect','budget','unknown','question','tool','attempt-limit']) {
    const cmd='/parallel --graph '+JSON.stringify({concurrency:1,budgetUsd:1,repair:true,nodes:[{id:'one',task:'audit',files:['app.ts']}]})
    const t=start(cmd,{},false,{retryMs:2,canRetry:()=>reason!=='attempt-limit',
      fileCall:async name=>({isError:false,text:name==='make_list_files'?'app.ts (4 байт)':'code'})})
    await vi.waitFor(()=>expect(t.calls).toHaveLength(1))
    if (reason==='tool') t.calls[0].handlers.onActivity?.({kind:'tool_use',tool:'write',summary:'',raw:'{}'})
    t.calls[0].handlers.onDone(reason==='defect'?JSON.stringify({verdict:'fail',summary:'bug',files:['app.ts']}):
      reason==='question'?'\x60\x60\x60questions\n[{"q":"Какой?","options":["A","B"]}]\n\x60\x60\x60':'bad evidence',
      {costUsd:reason==='budget'?1:reason==='unknown'?undefined:0.1})
    if (reason==='format') {
      await vi.waitFor(()=>expect(t.calls).toHaveLength(2))
      expect(t.calls[1].request.prompt).toContain('Повтори проверку')
      t.calls[1].handlers.onDone('still malformed',{costUsd:0.2})
    }
    await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
    expect(t.calls).toHaveLength(reason==='format'?2:1)
    if (reason==='format') expect(t.done.mock.calls[0][1].costUsd).toBeCloseTo(0.3)
  }
})

it('exports only bounded numeric diagnostics and keeps recovery separate when logging is disabled',async()=>{
  const db=new VoiceChatDb(':memory:')
  try {
    await db.ready
    const chat=(await db.chat.createConversation('alice','Audit')).id
    const reviews=db.reviewRuns('alice',chat)
    for (const [i,level] of ['off','errors','standard','detailed'].entries()) {
      const id='12345678-1000-4000-8000-00000000000'+i
      const flag=level==='off'?'--no-log':'--log='+level
      const a=start('/parallel '+flag+' --graph {"nodes":[{"id":"sensitive","task":"secret"}]}',{},false,{reviews,runId:id})
      await vi.waitFor(()=>expect(a.calls).toHaveLength(1))
      a.calls[0].handlers.onDone('private response',{costUsd:0.22,inputTokens:234})
      await vi.waitFor(()=>expect(a.done).toHaveBeenCalledOnce())
      const b=start('/parallel --journal '+id,{},false,{reviews})
      await vi.waitFor(()=>expect(b.done).toHaveBeenCalledOnce())
      expect(b.calls).toHaveLength(0)
      const report=b.done.mock.calls[0][0]
      expect(report).not.toMatch(/sensitive|secret|private response/)
      expect(report.includes('"inputTokens": 234')).toBe(level==='detailed')
      const journal=await reviews.journal(id)
      expect(journal?.events.length).toBe(['off','errors'].includes(level)?0:2)
      expect(journal?.events.at(-1)?.inputTokens).toBe(level==='detailed'?234:undefined)
      expect((await reviews.status(id))?.spent).toBe(0.22)
    }
  } finally {await db.close()}
})

it('recovers the committed checkpoint after abrupt worker loss and reopening Core storage',async()=>{
  const root=mkdtempSync(join(tmpdir(),'review-worker-'))
  const file=join(root,'isolated.sqlite')
  const id='12345678-1000-4000-8000-000000000022'
  const db=new VoiceChatDb(file)
  let child:ReturnType<typeof fork>|undefined
  try {
    await db.ready
    const chat=(await db.chat.createConversation('alice','Worker')).id
    await db.close()
    child=fork(join(__dirname,'db/reviewCrash.fixture.ts'),[],{execArgv:['--import','tsx'],stdio:['ignore','ignore','inherit','ipc']})
    const exited=once(child,'exit')
    const ready=once(child,'message')
    child.send({file,chat,id})
    expect((await Promise.race([ready,exited]))[0]).toBe('ready')
    child.kill('SIGKILL')
    await exited
    const reopened=new VoiceChatDb(file)
    try {
      await reopened.ready
      const now=Date.now()
      const time=vi.spyOn(Date,'now').mockReturnValue(now)
      try {
        const reviews=reopened.reviewRuns('alice',chat,'project')
        expect(await reviews.claim(id,'crash-case',true)).toBeUndefined()
        time.mockReturnValue(now+95000)
        expect(await reviews.status(id)).toMatchObject({state:'interrupted',done:['one'],active:['two']})
        const restored=await reviews.claim(id,'crash-case',true)
        expect(restored?.data.answers.one).toBe('completed before crash')
        expect(restored?.data.unpriced).toBe(true)
      } finally {time.mockRestore()}
    } finally {await reopened.close()}
  } finally {
    if (child && child.exitCode===null && child.signalCode===null) child.kill()
    rmSync(root,{recursive:true,force:true})
  }
},15000)

it('ranks eligible scoped models and checks the estimate before dispatch',async()=>{
  for (const budgetUsd of [0.000001,1]){
    const cmd='/parallel --graph '+JSON.stringify({economy:true,concurrency:1,budgetUsd,nodes:[{id:'one',task:'audit',files:['app.ts']}]})
    const t=start(cmd,{},false,{catalog:['claude:opus','claude:haiku','claude:no-price','codex:other'],
      selectModel:key=>key.startsWith('claude:')?key.slice(7):undefined,
      fileCall:async name=>({isError:false,text:name==='make_list_files'?'app.ts (4 байт)':'code'})})
    if (budgetUsd===1) {
      await vi.waitFor(()=>expect(t.calls).toHaveLength(1))
      expect(t.calls[0].request.model).toBe('haiku')
      t.calls[0].handlers.onDone(JSON.stringify({files:['app.ts'],summary:'ok',verdict:'pass'}),{costUsd:0.01})
    }
    await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
    expect(t.done.mock.calls[0][0]).toContain('прогноз')
    if (budgetUsd<1) {
      expect(t.calls).toHaveLength(0)
      expect(t.done.mock.calls[0][0]).toContain('Прогноз превышает')
    }
  }
})

it('resumes exactly the selected node and keeps unfinished siblings paused',async()=>{
  const db=new VoiceChatDb(':memory:')
  try {
    const id='12345678-1000-4000-8000-000000000033'
    const chat=await db.chat.createConversation('alice','Review')
    const reviews=db.reviewRuns('alice',chat.id)
    const initial=start('/parallel --graph '+JSON.stringify({nodes:[{id:'a',task:'A'},{id:'b',task:'B'},{id:'join',task:'join',needs:['a','b']}]}),{},false,{reviews,runId:id})
    await vi.waitFor(()=>expect(initial.calls).toHaveLength(2))
    for (const call of initial.calls) call.handlers.onError('bad input')
    await vi.waitFor(()=>expect(initial.done).toHaveBeenCalledOnce())
    expect((await reviews.recent())[0].nodes[2].blocked).toBe(true)
    for (const key of ['join','absent']) {
      const bad=start('/parallel --resume '+id+' '+key,{},false,{reviews})
      await vi.waitFor(()=>expect(bad.done).toHaveBeenCalledOnce())
      expect(bad.calls).toHaveLength(0)
    }
    const turn=start('/parallel --resume '+id+' a',{},false,{reviews})
    await vi.waitFor(()=>expect(turn.calls).toHaveLength(1))
    turn.calls[0].handlers.onDone('fixed',{costUsd:0.1})
    await vi.waitFor(()=>expect(turn.done).toHaveBeenCalledOnce())
    expect(turn.calls).toHaveLength(1)
    expect(await reviews.status(id)).toMatchObject({done:['a'],state:'interrupted',attempts:{a:2,b:1}})
    expect((await reviews.recent())[0].nodes[1].reason).toBeTruthy()
  } finally {await db.close()}
})

it('compares dispatch estimates to known spending and keeps unpriced retries visible',async()=>{
  const db=new VoiceChatDb(':memory:')
  try {
    const chat=await db.chat.createConversation('alice','Costs')
    const reviews=db.reviewRuns('alice',chat.id)
    for (const capped of [false,true]) {
      const runId=capped?'12345678-1000-4000-8000-000000000034':'12345678-1000-4000-8000-000000000035'
      const turn=start('/parallel --graph '+JSON.stringify({concurrency:1,budgetUsd:capped?1:undefined,nodes:[{id:'one',task:'audit'}]}),{model:'haiku'},false,{reviews,runId,retryMs:1})
      await vi.waitFor(()=>expect(turn.calls).toHaveLength(1))
      turn.calls[0].handlers.onError('ECONNRESET')
      if (!capped) {
        await vi.waitFor(()=>expect(turn.calls).toHaveLength(2))
        turn.calls[1].handlers.onDone('ok',{costUsd:0.03})
      }
      await vi.waitFor(()=>expect(turn.done).toHaveBeenCalledOnce())
      const run=(await reviews.recent()).find(row=>row.id===runId)!
      expect(run.unpriced).toBe(true)
      expect(run.nodes[0].cost).toMatchObject({calls:capped?1:2,actual:capped?0:0.03,incomplete:true})
      expect(run.nodes[0].cost?.estimate).toBeGreaterThan(0)
      if (capped) {
        expect(run.nodes[0].reason).toBe('Сетевой сбой')
        expect(run.canResume).toBe(false)
        expect(run.budgetStop).toContain('Нет полной суммы')
      }
    }
  } finally {await db.close()}
})

it('isolates holdout content, rejects duplicate files and records false positives and misses',async()=>{
  const db=new VoiceChatDb(':memory:')
  try {
    const chat=await db.chat.createConversation('alice','Blind')
    const reviews=db.reviewRuns('alice',chat.id)
    const nodes=[{id:'one',task:'audit',expected:'fail',files:['a.ts']},
      {id:'two',task:'audit',expected:'pass',files:['b.ts'],holdout:true}]
    const command='/parallel --graph '+JSON.stringify({nodes})
    for (const duplicate of [true,false]) {
      const t=start(command,{},false,{reviews,runId:'12345678-1000-4000-8000-000000000044',
        fileCall:async(name,args)=>({isError:false,text:name==='make_list_files'?'a.ts (5 байт)\nb.ts (5 байт)':duplicate||args.path==='a.ts'?'AAAAA':'BBBBB'})})
      if (!duplicate) {
        await vi.waitFor(()=>expect(t.calls).toHaveLength(2))
        t.calls.forEach(({request,handlers},i)=>{
          expect(request.prompt).not.toContain(i?'AAAAA':'BBBBB')
          expect(request.prompt).not.toMatch(/holdout|expected/)
          handlers.onDone(JSON.stringify({summary:'checked',files:nodes[i].files,verdict:i?'fail':'pass'}))
        })
      }
      await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
      if (duplicate) expect(t.calls).toHaveLength(0)
    }
    const result=(await reviews.recent())[0].nodes
    expect(result[0].reason).toBe('Пропущен дефект')
    expect(result[1].reason).toBe('Ложная тревога')
    expect(result[1].comparison?.sample).toBe('holdout')
    expect(result[1].comparison?.elapsedMs).toBeGreaterThanOrEqual(0)
  } finally {await db.close()}
})

it('counts structured tool evidence without trusting free text or duplicate results',async()=>{
  const t=start('/parallel --graph '+JSON.stringify({feedback:true,nodes:[{id:'a',task:'review'}]}),{},false,
    {sources:[{itemIds:['mcp-make','mcp-other'],title:'sample',text:'',chars:0,approxTokens:0}]})
  const h=t.calls[0].handlers
  for (const kind of ['tool_use','tool_use','tool_result','tool_result'] as const)
    h.onActivity?.({kind,tool:'mcp__make__make_check',toolUseId:'xyz',summary:'secret payload',raw:'secret payload'})
  h.onActivity?.({kind:'system',summary:'other:check',raw:''})
  h.onDone('ok\nCONTEXT_FEEDBACK {"mcp-make":"useful","mcp-other":"unused"}')
  await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
  const entry=t.activity.mock.calls.find(([e])=>e.raw.includes('make.feedback'))!
  expect(JSON.parse(entry[0].raw)).toMatchObject({calls:1,checks:1,results:1,matched:['mcp-make']})
  expect(JSON.stringify(t.activity.mock.calls)).not.toContain('secret payload')
})

it('toggles only a standalone optional source in a matched comparison',async()=>{
  for (const source of ['instruction-extra','instruction-base','instruction-missing','instruction-group']) {
    const node={task:'audit',expected:'pass',files:['app.ts']}
    const t=start('/parallel --graph '+JSON.stringify({nodes:[{...node,id:'with',withInstruction:source},{...node,id:'without'}]}),{},false,{
      sources:[['instruction-base'],['instruction-extra'],['instruction-group','instruction-more']].map(itemIds=>({
        itemIds,title:'rule',text:itemIds.join(' '),chars:10,approxTokens:2
      })),
      fileCall:async name=>({isError:false,text:name==='make_list_files'?'app.ts (4 байт)':'code'})
    })
    if (source==='instruction-extra') {
      await vi.waitFor(()=>expect(t.calls).toHaveLength(2))
      expect(t.calls[0].request.prompt).toContain(source)
      expect(t.calls[1].request.prompt).not.toContain(source)
      for (const c of t.calls) {
        expect(c.request.prompt).toContain('instruction-base')
        c.handlers.onDone(JSON.stringify({summary:'checked',files:['app.ts'],verdict:'pass'}))
      }
    }
    await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
    if (source!=='instruction-extra') expect(t.calls).toHaveLength(0)
  }
})

it('reports token estimates separately and keeps the budget closed without confirmed charges',async()=>{
  const db=new VoiceChatDb(':memory:')
  try {
    const chat=await db.chat.createConversation('alice','Luna')
    const reviews=db.reviewRuns('alice',chat.id)
    const t=start('/parallel --graph '+JSON.stringify({concurrency:1,budgetUsd:0.15,
      nodes:['cart','next'].map(id=>({id,task:'review',files:['index.html'],expected:'fail'}))}),
      {model:'gpt-6-luna'},false,{reviews,runId:'12345678-1000-4000-8000-000000000057',
        fileCall:async name=>({isError:false,text:name==='make_list_files'?'index.html (4 байт)':'test'})})
    await vi.waitFor(()=>expect(t.calls).toHaveLength(1))
    t.calls[0].handlers.onDone(JSON.stringify({summary:'missing',verdict:'fail',files:['index.html']}),
      {inputTokens:4900,outputTokens:40})
    await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
    expect(t.calls).toHaveLength(1)
    expect(t.done.mock.calls[0][0]).toContain('по токенам ≈ 0.000510 USD')
    const run=(await reviews.recent())[0]
    expect(run).toMatchObject({spent:0,unpriced:true,canResume:false})
    expect(run.nodes[0].cost).toMatchObject({actual:0,incomplete:true,estimatedCalls:1,tokenEstimate:0.00051})
  } finally {await db.close()}
})

it('previews scoped prices without dispatch, file disclosure or persistence and rejects over-budget runs',async()=>{
  const graph={instruction:'Check totals carefully',concurrency:1,budgetUsd:0.000001,
    nodes:[{id:'one',task:'audit',files:['app.ts']},{id:'join',task:'combine',files:[],needs:['one']}]}
  const fileCall=vi.fn(async(name:string)=>({isError:false,text:name==='make_list_files'?'app.ts (4 байт)':'code'}))
  const db=new VoiceChatDb(':memory:')
  try {
    const chat=await db.chat.createConversation('alice','Estimate')
    const reviews=db.reviewRuns('alice',chat.id)
    for (const op of ['estimate','graph']) {
      const t=start('/parallel --'+op+' '+JSON.stringify(graph),{model:'gpt-6-luna'},false,
        {fileCall,reviews,runId:'12345678-1000-4000-8000-000000000075'})
      await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
      expect(t.calls).toHaveLength(0)
      expect(await reviews.recent()).toEqual([])
      const answer=t.done.mock.calls[0][0]
      expect(answer).toContain('Прогноз превышает')
      expect(answer).toContain('join · gpt-6-luna')
      expect(answer).not.toContain('Check totals carefully')
      expect(answer).not.toContain('code')
    }
    const t=start('/parallel --graph '+JSON.stringify({...graph,budgetUsd:1,nodes:graph.nodes.slice(0,1)}),{model:'gpt-6-luna'},false,{fileCall})
    await vi.waitFor(()=>expect(t.calls).toHaveLength(1))
    expect(t.calls[0].request.prompt).toContain('Check totals carefully')
    expect(t.calls[0].request.makeMcpUrl).toBeUndefined()
    t.calls[0].handlers.onDone(JSON.stringify({summary:'ok',files:['app.ts'],verdict:'pass'}),{costUsd:0.01})
    await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
  } finally {await db.close()}
})
it('rejects unscoped estimates and temporary instructions outside scoped reviews',()=>{
  const nodes=[{id:'one',task:'audit'}]
  expect(makeFlow('/parallel --estimate '+JSON.stringify({nodes}),false)?.graph).toBeNull()
  expect(makeFlow('/parallel --graph '+JSON.stringify({nodes,instruction:'rule'}),false)?.graph).toBeNull()
})

it('recovers a silent scoped reader only after cancellation and ignores late replies',async()=>{
  vi.useFakeTimers()
  try {
    for (const mode of ['silent','partial','budget','cancel-failed','deadline','disabled']) {
      const t=start('/parallel --graph '+JSON.stringify({recover:mode!=='disabled',concurrency:1,budgetUsd:mode==='budget'?1:undefined,
        nodes:[{id:'one',task:'audit',files:['app.ts']}]}),{},false,
        {idleMs:50,retryMs:10,deadlineMs:mode==='deadline'?55:5000,fileCall:async name=>({isError:false,text:name==='make_list_files'?'app.ts (4 байт)':'code'})})
      await vi.advanceTimersByTimeAsync(0)
      expect(t.calls).toHaveLength(1)
      if (mode==='partial') t.calls[0].handlers.onDelta('partial')
      if (mode==='cancel-failed') vi.mocked(t.calls[0].cancel).mockImplementation(()=>{throw Error('offline')})
      await vi.advanceTimersByTimeAsync(50)
      expect(t.calls[0].cancel).toHaveBeenCalledOnce()
      t.calls[0].handlers.onDone('late')
      await vi.advanceTimersByTimeAsync(10)
      if (mode==='silent') {
        expect(t.calls).toHaveLength(2)
        t.calls[1].handlers.onDone(JSON.stringify({summary:'recovered',verdict:'pass',files:['app.ts']}))
        await vi.advanceTimersByTimeAsync(0)
        expect(t.done.mock.calls[0][0]).toContain('recovered')
      } else expect(t.calls).toHaveLength(1)
      expect(t.done).toHaveBeenCalledOnce()
      expect(t.done.mock.calls[0][0]).not.toContain('late')
    }
  } finally {vi.useRealTimers()}
})

it('never sends an estimate request to the UI model when QA mode overrides parallel',async()=>{
  for (const qa of [false,true]) {
    const t=start('/parallel --estimate '+JSON.stringify({nodes:[{id:'one',task:'audit'}]}),{},qa)
    await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
    expect(t.calls).toHaveLength(0)
    expect(t.done.mock.calls[0][0]).toContain('Смета недоступна')
  }
})

describe('nested review groups',()=>{
  const leaf=(id:string)=>({id,task:'inspect '+id,files:['app.ts']})
  const group={id:'catalog',task:'reports',children:[leaf('chair'),leaf('desk'),leaf('sofa')]}
  const final={id:'final',task:'analyse',files:[],needs:['catalog']}
  const fileCall=async(name:string)=>({isError:false,text:name==='make_list_files'?'app.ts (4 байт)':'code'})
  const result=(summary:string,files=['app.ts'])=>JSON.stringify({summary,files,verdict:'pass'})
  it('shares concurrency, blocks the parent and resumes only the missing branch before analysis',async()=>{
    const db=new VoiceChatDb(':memory:')
    try {
      const chat=await db.chat.createConversation('alice','Furniture')
      const reviews=db.reviewRuns('alice',chat.id)
      const runId='12345678-1000-4000-8000-000000000091'
      const t=start('/parallel --graph '+JSON.stringify({nodes:[group,final],concurrency:2}),{},false,{fileCall,reviews,runId})
      await vi.waitFor(()=>expect(t.calls).toHaveLength(2))
      t.calls[0].handlers.onDone(result('chair ok'),{costUsd:0.01})
      await vi.waitFor(()=>expect(t.calls).toHaveLength(3))
      t.calls[1].handlers.onError('bad input')
      t.calls[2].handlers.onDone(result('sofa ok'),{costUsd:0.01})
      await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
      expect(t.done.mock.calls[0][0]).toContain('Не готов обязательный результат · desk')
      expect(t.calls).toHaveLength(3)
      const r=start('/parallel --resume '+runId,{},false,{reviews,fileCall})
      await vi.waitFor(()=>expect(r.calls).toHaveLength(1))
      expect(r.calls[0].request.prompt).toContain('inspect desk')
      r.calls[0].handlers.onDone(result('desk ok'),{costUsd:0.01})
      await vi.waitFor(()=>expect(r.calls).toHaveLength(2))
      for (const id of ['chair','desk','sofa']) expect(r.calls[1].request.prompt).toContain(id+' ok')
      r.calls[1].handlers.onDone(result('all ok',[]),{costUsd:0.01})
      await vi.waitFor(()=>expect(r.done).toHaveBeenCalledOnce())
      const run=(await reviews.recent())[0]
      expect(run.state).toBe('done')
      expect(run.nodes.find(n=>n.id==='catalog')).toMatchObject({kind:'collect',done:true,attempts:1})
      expect(run.spent).toBeCloseTo(0.04)
    } finally {await db.close()}
  })
  it('rejects duplicate IDs, scope escapes, extra privileges and oversized trees',()=>{
    for (const nodes of [[group,leaf('desk')],[group,{...final,needs:['desk']}],[{...group,concurrency:9}],
      [{...group,children:[{...leaf('one'),needs:['other']}]},leaf('other')],
      [{...group,children:[] }],[group,...Array.from({length:9},(_,i)=>leaf('x'+i))],
      [{...leaf('one'),kind:'collect'}]]) {
      expect(makeFlow('/parallel --graph '+JSON.stringify({nodes}),false)?.graph).toBeNull()
    }
  })
  it('prices only model calls even for two nested levels',async()=>{
    const nodes=[{id:'root',task:'merge',children:[group,leaf('table')]}]
    const t=start('/parallel --estimate '+JSON.stringify({nodes}),{model:'gpt-6-luna'},false,{fileCall})
    await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
    expect(t.calls).toHaveLength(0)
    expect(t.done.mock.calls[0][0].match(/локальный сбор отчётов · 0 USD/g)).toHaveLength(2)
  })
})

describe('scoped Make writes',()=>{
  const nodes=['a','b'].map(id=>({id,task:'edit '+id,files:[id+'.ts'],write:id+'.ts'}))
  const cmd='/parallel --apply '+JSON.stringify({nodes})
  const reply=(id:string,path=id+'.ts')=>JSON.stringify({verdict:'pass',summary:'ready',files:[id+'.ts'],change:{path,content:'new-'+id}})
  function project(){
    const data:Record<string,string>={'a.ts':'alpha','b.ts':'bravo'}
    const apply=vi.fn(async(_args:Record<string,unknown>)=>({text:'Записано файлов: 2. Файлов в проекте: 2.',isError:false}))
    const fileCall=vi.fn(async(name:string,args:Record<string,unknown>)=>{
      if(name==='make_apply_changes') return apply(args)
      return {text:name==='make_list_files'?'a.ts (5 байт)\nb.ts (5 байт)':data[String(args.path)]!,isError:false}
    })
    return {data,apply,fileCall}
  }
  const acceptance='/parallel --apply '+JSON.stringify({nodes,acceptance:true})
  const runtime=(spec:unknown={text:'Корзина',api:'api/products'})=>'/parallel --apply '+JSON.stringify({nodes,acceptance:true,runtime:spec})
  it('rejects arbitrary URLs and stops before billing if the preview is unavailable',async()=>{
    for (const spec of [{text:' '},{text:'ok',api:'https://example.com'},{text:'ok',api:'api/../x'},{text:'ok',url:'x'}])
      expect(makeFlow(runtime(spec),false)?.graph).toBeNull()
    const {fileCall}=project()
    const browserCall=vi.fn(async()=>({isError:false,text:'{"engines":[]}'}))
    const preview=start(runtime().replace('--apply','--estimate'),{},false,{fileCall,browserCall})
    await vi.waitFor(()=>expect(preview.done).toHaveBeenCalledOnce())
    expect(browserCall).not.toHaveBeenCalled()
    const t=start(runtime(),{},false,{fileCall,browserCall})
    await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
    expect(t.calls).toHaveLength(0)
    expect(t.done.mock.calls[0]![0]).toContain('Откройте превью')
  })
  it.each(['ok','wrong-project','foreign-http','api-error','missing','manual','invalid'])('rechecks the embedded catalog without model calls or writes (%s)',async mode=>{
    const conversationId='12345678-1000-4000-8000-000000000033'
    const url='http://127.0.0.1:46273/api/preview/make/'+(mode==='wrong-project'?'other':conversationId)+'/index.html'
    const page={url}
    const json=(value:unknown)=>({isError:false,text:JSON.stringify(value)})
    const fileCall=vi.fn(async()=>json({}))
    const browserCall=vi.fn(async(name:string,args:Record<string,unknown>)=>{
      if(name==='browser_capabilities') return json({engines:[{engine:'web_reader_panel',available:true,actions:['status','open','check','wait','network','errors']}]})
      if(name==='status') return json({page,connected:true,manual:mode==='manual'})
      if(name==='open') return json({ok:args.url===url})
      if(name==='check') return json({page,pass:mode!=='missing' && args.text==='Кресло Лён'})
      if(name==='network') return json({page,requests:[{method:'GET',status:mode==='api-error'?500:200,
        url:mode==='foreign-http'?'http://example.org/api/products':new URL('api/products',url).href}]})
      return json({page,errors:[]})
    })
    const cmd='/parallel --verify '+JSON.stringify({text:'Кресло Лён',api:mode==='invalid'?'api/../private':'api/products'})
    const t=start(cmd,{},false,{conversationId,fileCall,browserCall})
    await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
    expect(t.calls).toHaveLength(0)
    expect(fileCall).not.toHaveBeenCalled()
    if(['wrong-project','manual','invalid'].includes(mode)) expect(browserCall.mock.calls.some(([name])=>name==='open')).toBe(false)
    expect(t.done.mock.calls[0]![0].includes('GET api/products вернул 2xx')).toBe(mode==='ok')
  })
  it('recovers only the interrupted furniture writer and accepts a single batch',async()=>{
    const paths=['index.html','styles.css','app.js']
    const data:Record<string,string>=Object.fromEntries(paths.map(path=>[path,'old']))
    const nodes=paths.map((write,i)=>({id:['layout','style','cart'][i],files:[write],write,task:'create '+write}))
    const url='https://app.internal/p/pv.project.signature/index.html'
    const page={url}
    const json=(value:unknown)=>({isError:false,text:JSON.stringify(value)})
    const fileCall=vi.fn(async(name:string,args:Record<string,unknown>)=>{
      if(name==='make_preview_link') return json({url})
      if(name==='make_check') return {isError:false,text:'Проверка пройдена: ok'}
      if(name==='make_apply_changes'){
        for(const file of args.files as {path:string,content:string}[]) data[file.path]=file.content
        return {isError:false,text:'Записано файлов: 3. Файлов в проекте: 3.'}
      }
      return {isError:false,text:name==='make_list_files'
        ?paths.map(p=>p+' ('+Buffer.byteLength(data[p]!)+' байт)').join('\n'):data[String(args.path)]!}
    })
    const browserCall=async(name:string,args:Record<string,unknown>)=>{
      if(name==='browser_capabilities') return json({engines:[{engine:'web_reader_panel',available:true,actions:['status','open','check','wait','network','errors']}]})
      if(name==='wait' && ('timeoutMs' in args || 'state' in args)) throw Error('Unsupported panel wait')
      if(name==='check') return json({page,pass:args.text==='Кресло Лён' && data['index.html']==='new index.html'})
      if(name==='network') return json({page,requests:[{method:'GET',status:200,url:new URL('api/products',url).href}]})
      return json({page,errors:[],connected:true,manual:false})
    }
    const graph={nodes,concurrency:3,recover:true,acceptance:true,runtime:{text:'Кресло Лён',api:'api/products'}}
    const t=start('/parallel --apply '+JSON.stringify(graph),{},false,{fileCall,browserCall,retryMs:2})
    const proposal=(path:string)=>JSON.stringify({verdict:'pass',summary:'ok',files:[path],change:{path,content:'new '+path}})
    await vi.waitFor(()=>expect(t.calls).toHaveLength(3))
    t.calls[0]!.handlers.onDone(proposal('index.html'))
    t.calls[1]!.handlers.onError('ECONNRESET')
    t.calls[2]!.handlers.onDone(proposal('app.js'))
    await vi.waitFor(()=>expect(t.calls).toHaveLength(4))
    expect(t.calls[3]!.request.prompt).toContain('create styles.css')
    t.calls[3]!.handlers.onDone(proposal('styles.css'))
    await vi.waitFor(()=>expect(t.calls).toHaveLength(7))
    const batches=()=>fileCall.mock.calls.filter(([name])=>name==='make_apply_changes')
    expect(batches()).toHaveLength(0)
    for(const c of t.calls.slice(4)) c.handlers.onDone(JSON.stringify({files:paths,summary:'ok',verdict:'pass'}))
    await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
    expect(batches()).toHaveLength(1)
    expect(batches()[0]![1].files).toHaveLength(3)
    expect(t.done.mock.calls[0]![0]).toContain('GET api/products вернул 2xx')
  })
  it.each(['ok','wrong-page','missing','http','exception','bad-api','foreign','bad-link','manual'])('verifies runtime evidence for the signed project only (%s)',async mode=>{
    const {fileCall,apply,data}=project()
    const url='https://app.internal/p/pv.project.signature/index.html'
    const json=(value:unknown)=>({isError:false,text:JSON.stringify(value)})
    const call=async(name:string,args:Record<string,unknown>)=>{
      if(name==='make_preview_link') return json({url:mode==='bad-link'?'https://example.org':url})
      if(name==='make_check') return {isError:false,text:'Проверка пройдена: ok'}
      if(name==='make_apply_changes'){data['a.ts']='new-a'; data['b.ts']='new-b'}
      return fileCall(name,args)
    }
    const browserCall=vi.fn(async(name:string,args:Record<string,unknown>)=>{
      if(name==='browser_capabilities') return json({engines:[{available:true,actions:['status','open','check','wait','network','errors']}]})
      const page={url:url+'#/cart'}
      if(name==='status') return json({page,connected:true,manual:mode==='manual'})
      if(name==='errors') return json({page,errors:mode==='exception'?['private']:[]})
      if(name==='check') return json({page:mode==='wrong-page'?{url:'https://example.org'}:page,pass:!!args.text && mode!=='missing'})
      if(name==='network') return json({page,requests:[{method:'GET',status:mode==='bad-api'?503:200,
        url:mode==='http'?'http://example.org':mode==='foreign'?'https://example.org/api/products':new URL('api/products?q=1',url).href}]})
      return json({})
    })
    const t=start(runtime(),{},false,{fileCall:call,browserCall})
    if(mode==='manual'){
      await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
      expect(t.calls).toHaveLength(0)
      return
    }
    await vi.waitFor(()=>expect(t.calls).toHaveLength(2))
    t.calls[0]!.handlers.onDone(reply('a'))
    t.calls[1]!.handlers.onDone(reply('b'))
    await vi.waitFor(()=>expect(t.calls).toHaveLength(5))
    for(const c of t.calls.slice(2)) c.handlers.onDone(JSON.stringify({files:['a.ts','b.ts'],summary:'ok',verdict:'pass'}))
    await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
    expect(apply).toHaveBeenCalledOnce()
    const answer=t.done.mock.calls[0]![0]
    expect(answer).not.toContain('pv.project')
    expect(answer).toContain(mode==='ok'?'GET api/products вернул 2xx':'приёмка не подтверждена')
    if(mode==='bad-link') expect(browserCall).not.toHaveBeenCalledWith('open',expect.anything())
    else expect(browserCall).toHaveBeenCalledWith('open',{url})
  })
  it('admits only bounded acceptance graphs and includes checks in estimates',()=>{
    const parse=(rows:unknown[])=>makeFlow('/parallel --apply '+JSON.stringify({nodes:rows,acceptance:true}),false)?.graph
    expect(parse([...nodes,{id:'accept-api',files:['b.ts'],task:'override'}])).toBeNull()
    expect(parse(Array.from({length:7},(_,i)=>({id:'s'+i,task:'edit',files:[i+'.ts'],write:i+'.ts'})))).toBeNull()
    expect(parse(Array.from({length:5},(_,i)=>({id:'s'+i,task:'edit',files:[i+'.ts'],write:i+'.ts',needs:i?['s'+(i-1)]:[]})))).toBeNull()
    expect(makeFlow(acceptance.replace('--apply','--estimate'),false)?.graph?.nodes).toHaveLength(5)
  })
  it('overlays only assigned files from declared ancestors, including through a group',async()=>{
    const {fileCall}=project()
    const rows=[nodes[0],{id:'group',kind:'collect',files:[],needs:['a'],task:'collect'},
      {id:'audit',task:'audit',files:['a.ts'],needs:['group']},
      {id:'independent',task:'check',files:['a.ts']}]
    const t=start('/parallel --apply '+JSON.stringify({nodes:rows,concurrency:1}),{},false,{fileCall})
    await vi.waitFor(()=>expect(t.calls).toHaveLength(1))
    t.calls[0]!.handlers.onDone(reply('a'))
    await vi.waitFor(()=>expect(t.calls).toHaveLength(2))
    expect(t.calls[1]!.request.prompt).toContain('new-a')
    t.calls[1]!.handlers.onDone(JSON.stringify({files:['a.ts'],summary:'ok',verdict:'pass'}))
    await vi.waitFor(()=>expect(t.calls).toHaveLength(3))
    expect(t.calls[2]!.request.prompt).toContain('alpha')
    expect(t.calls[2]!.request.prompt).not.toContain('new-a')
    t.calls[2]!.handlers.onDone('invalid')
    await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
  })
  it.each(['ok','defect','invalid','check-error','changed'])('checks the integrated batch before and after submission (%s)',async mode=>{
    const {fileCall,apply,data}=project()
    const call=vi.fn(async(name:string,args:Record<string,unknown>)=>{
      if(name==='make_check') return {isError:mode==='check-error',text:'Проверка пройдена: ok'}
      if(name==='make_apply_changes'){
        data['a.ts']=mode==='changed'?'other':'new-a'
        data['b.ts']='new-b'
      }
      return fileCall(name,args)
    })
    const t=start(acceptance,{},false,{fileCall:call})
    await vi.waitFor(()=>expect(t.calls).toHaveLength(2))
    t.calls[1]!.handlers.onDone(reply('b'))
    t.calls[0]!.handlers.onDone(reply('a'))
    await vi.waitFor(()=>expect(t.calls).toHaveLength(5))
    expect(apply).not.toHaveBeenCalled()
    for(const [i,c] of t.calls.slice(2).entries()){
      expect(c.request.prompt).toContain(['интерфейс','контракты API','безопасность'][i])
      expect(c.request.prompt).toContain('new-a')
      expect(c.request.prompt).toContain('new-b')
      expect(c.request.prompt).not.toContain('alpha')
      expect(c.request).toMatchObject({textOnly:true,executionDisabled:true})
      c.handlers.onDone(i===1 && mode==='invalid'?'{}':JSON.stringify({
        files:['a.ts','b.ts'],summary:'reviewed',verdict:i===1 && mode==='defect'?'fail':'pass'}))
    }
    await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
    const answer=t.done.mock.calls[0]![0]
    if (mode==='invalid'||mode==='defect') {
      expect(apply).not.toHaveBeenCalled()
      expect(answer).toContain('Не завершено')
    } else {
      expect(apply).toHaveBeenCalledOnce()
      expect(call).toHaveBeenCalledWith('make_check',{})
      expect(answer).toContain(mode==='ok'?'Приёмка пройдена':'приёмка не подтверждена')
      if(mode==='changed') expect(answer).toContain('отличается содержимое файла a.ts')
      if(mode==='check-error') expect(answer).toContain('Статическая проверка Make')
    }
  })
  it('requires explicit authorization, unique owners and assigned paths',async()=>{
    expect(makeFlow(cmd,true)?.graph).toBeNull()
    for(const input of [cmd.replace('--apply','--graph'),cmd.replace('"write":"a.ts"','"write":"b.ts"'),
      cmd.replaceAll('b.ts','a.ts'),cmd.replaceAll('b.ts','A.ts'),cmd.replaceAll('a.ts','../a.ts')])
      expect(makeFlow(input,false)?.graph).toBeNull()
    for(const plan of [true,false]){
      const {fileCall}=project()
      const t=start(cmd,plan?{}:{makeMcpUrl:'https://test.invalid/make?ro=1'},plan,{fileCall})
      await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
      expect(fileCall).not.toHaveBeenCalled()
      expect(t.calls).toHaveLength(0)
    }
  })
  it('does not apply an estimate or a cancelled batch',async()=>{
    const {fileCall,apply}=project()
    const preview=start(cmd.replace('--apply','--estimate'),{},false,{fileCall})
    await vi.waitFor(()=>expect(preview.done).toHaveBeenCalledOnce())
    expect(preview.calls).toHaveLength(0)
    expect(apply).not.toHaveBeenCalled()
    const t=start(cmd,{},false,{fileCall})
    await vi.waitFor(()=>expect(t.calls).toHaveLength(2))
    t.calls[0]!.handlers.onDone(reply('a'))
    t.handle.cancel()
    t.calls[1]!.handlers.onDone(reply('b'))
    await new Promise(resolve=>setTimeout(resolve,10))
    expect(apply).not.toHaveBeenCalled()
  })
  it.each(['success','foreign','stale','rollback','busy'])('validates the entire batch before submission (%s)',async mode=>{
    const {fileCall,apply,data}=project()
    if(mode==='rollback') apply.mockResolvedValueOnce({isError:true,text:'rollback'})
    const t=start(cmd,{},false,{fileCall})
    await vi.waitFor(()=>expect(t.calls).toHaveLength(2))
    expect(t.calls[0]!.request.prompt).not.toContain('bravo')
    expect(t.calls[0]!.request).not.toHaveProperty('makeMcpUrl')
    if(mode==='stale') data['b.ts']='other'
    const second=mode==='busy'?start(cmd,{},false,{fileCall}):undefined
    if(second) await vi.waitFor(()=>expect(second.calls).toHaveLength(2))
    for(const turn of second?[t,second]:[t]){
      turn.calls[0]!.handlers.onDone(reply('a',mode==='foreign'?'b.ts':'a.ts'))
      turn.calls[1]!.handlers.onDone(reply('b'))
    }
    await vi.waitFor(()=>expect(t.done).toHaveBeenCalledOnce())
    if(second) await vi.waitFor(()=>expect(second.done).toHaveBeenCalledOnce())
    const result=t.done.mock.calls[0]![0]
    expect(result).not.toContain('new-a')
    if(mode==='foreign'||mode==='stale') expect(apply).not.toHaveBeenCalled()
    else {
      expect(apply).toHaveBeenCalledOnce()
      expect(apply).toHaveBeenCalledWith({files:[{path:'a.ts',content:'new-a'},{path:'b.ts',content:'new-b'}]})
    }
    if(mode==='success') expect(result).toContain('Сохранены файлы')
    if(mode==='rollback') expect(result).toContain('Запись не подтверждена')
    if(mode==='stale') expect(result).toContain('Конфликт записи')
    if(second) expect(second.done.mock.calls[0]![0]).toContain('Конфликт записи')
  })
})

it('does not start a second server tool or a model once the turn stops', async () => {
  const cmd = '/parallel --graph ' + JSON.stringify({
    concurrency: 1, nodes: [{ id: 'one', task: 'audit', files: ['app.ts'] }]
  })
  const fileCall = vi.fn(async () => ({ isError: false, text: 'app.ts (4 байт)' }))
  const turn = start(cmd, {}, false, { beforeTool: () => !fileCall.mock.calls.length, fileCall })
  await vi.waitFor(() => expect(turn.done).toHaveBeenCalledOnce())
  expect(fileCall).toHaveBeenCalledTimes(1)
  expect(turn.calls).toHaveLength(0)
})
