import { drawingMode } from './localCore.js'
import { describe, expect, it, vi } from 'vitest'
import { llmImageStudioGenerator } from './generator.js'
import { imageBlock } from '@voicechat/shared'
import type { LlmClient, LlmRequest, LlmStreamHandlers } from '../claude/types.js'

function fakeClient(onSend: (req: LlmRequest) => string): LlmClient {
  return {
    send: (req: LlmRequest, handlers: LlmStreamHandlers) => {
      queueMicrotask(() => handlers.onDone(onSend(req)))
      return { cancel: () => {} }
    }
  } as unknown as LlmClient
}

describe('llmImageStudioGenerator', () => {
  it('асинхронный отказ исполнителя завершает запрос ошибкой', async () => {
    const generate = llmImageStudioGenerator({
      client: { send: async () => { throw new Error('runner unavailable') } } as unknown as LlmClient,
      userId: 'u1', model: 'gpt-5', readGenerated: async () => null
    })
    await expect(generate({ prompt: 'кот' })).rejects.toThrow('runner unavailable')
  })

  it('отмена во время соединения не оставляет запущенный позднее LLM', async () => {
    let connected: (handle: { cancel(): void }) => void = () => {}
    let cancel = () => {}
    const cancelled = vi.fn()
    const send = vi.fn(() => new Promise<{ cancel(): void }>((resolve) => { connected = resolve }))
    const generate = llmImageStudioGenerator({
      client: { send } as unknown as LlmClient, userId: 'u1', model: 'gpt-5', readGenerated: async () => null
    })
    const result = generate({ prompt: 'кот', onCancel: (fn) => { cancel = fn } })
    const rejected = expect(result).rejects.toThrow('Генерация отменена')
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    cancel()
    await rejected
    connected({ cancel: cancelled })
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce())
  })

  it('разрешает инструменты (acceptEdits + cwd) и читает файл из image-блока', async () => {
    let seen: LlmRequest | undefined
    const generate = llmImageStudioGenerator({
      client: fakeClient((req) => {
        seen = req
        return `Готово.\n${imageBlock({ path: '/home/u/арт.png' })}`
      }),
      userId: 'u1',
      model: 'gpt-5',
      cwd: '/home/u',
      readGenerated: async (path) => path === '/home/u/арт.png' ? { dataBase64: Buffer.from('png-данные').toString('base64') } : null
    })
    const result = await generate({ prompt: 'нарисуй кота' })
    expect(result.toString()).toBe('png-данные')
    // Без права исполнения CLI-модель не может создать PNG — режим и cwd обязаны дойти до запроса.
    expect(seen?.permissionMode).toBe('acceptEdits')
    expect(seen?.cwd).toBe('/home/u')
    expect(seen?.executionDisabled).toBeUndefined()
    // Формат fenced-блока модель сама не знает — подсказка обязана быть в промпте.
    expect(seen?.prompt).toContain('```image')
  })

  it('правка прикладывает исходник, а ответ без image-блока — понятная ошибка', async () => {
    const source = Buffer.from('исходник')
    let seen: LlmRequest | undefined
    const generate = llmImageStudioGenerator({
      client: fakeClient((req) => {
        seen = req
        return 'Не смог нарисовать.'
      }),
      userId: 'u1',
      model: 'gpt-5',
      readGenerated: async () => null
    })
    await expect(generate({ prompt: 'перекрась', source, sourceName: 'кот.png' })).rejects.toThrow('AI не вернул файл изображения')
    expect(seen?.attachments?.[0]?.runnerName).toBe('кот.png')
    expect(seen?.attachments?.[0]?.dataBase64).toBe(source.toString('base64'))
    expect(seen?.prompt).toContain('/studio/кот.png')
  })

  it('называет в промпте серверные пути всех вложений для подмены исполнителем', async () => {
    let seen: LlmRequest | undefined
    const generate = llmImageStudioGenerator({
      client: fakeClient((req) => {
        seen = req
        return imageBlock({ path: '/home/u/ретушь.png' })
      }),
      userId: 'u1',
      model: 'gpt-5',
      readGenerated: async () => ({ dataBase64: Buffer.from('retouched').toString('base64') })
    })
    await generate({
      prompt: 'выровняй тон',
      source: Buffer.from('crop'),
      sourceName: 'selection.png',
      mask: Buffer.from('mask'),
      targetSize: { width: 120, height: 80 },
      references: [{ name: 'образец.png', data: Buffer.from('reference') }]
    })
    expect(seen?.prompt).toContain('/studio/selection.png')
    expect(seen?.prompt).toContain('/studio/mask.png')
    expect(seen?.prompt).toContain('/studio/reference-1-образец.png')
    expect(seen?.attachments?.map((item) => item.serverPath)).toEqual([
      '/studio/selection.png',
      '/studio/mask.png',
      '/studio/reference-1-образец.png'
    ])
  })
})

describe('drawingMode',()=>{
  const preset = { id:'draw',name:'QA Draw',assistantMode:'chat' as const,disabled:[],model:'codex:gpt-6-luna' }
  const settings = { contextPresets:[preset], requiredContextItems:[] }
  it('resolves a Chat model and strips only its command',()=>{
    expect(drawingMode('/mode "QA Draw" sailboat',settings,[])).toEqual({model:'gpt-6-luna',prompt:'sailboat'})
  })
  it('rejects inaccessible and ambiguous choices without falling back',()=>{
    expect(()=>drawingMode('/mode draw boat',settings,[],[{provider:'codex',model:'gpt-6.2-sol'}])).toThrow()
    expect(()=>drawingMode('/mode "QA Draw" boat',{contextPresets:[preset,{...preset,id:'second'}]},[])).toThrow()
    expect(()=>drawingMode('/mode draw /mode draw boat',settings,[])).toThrow()
    expect(()=>drawingMode('/mode draw boat',{contextPresets:[{...preset,assistantMode:'workspace'}]},[])).toThrow()
  })
  it('renders a text-only SVG as PNG without a shell or filesystem',async()=>{
    const generate=llmImageStudioGenerator({userId:'a', model:'gpt-6-luna',chatSize:{width:64,height:64},
      client:fakeClient(request=>{
        expect(request).toMatchObject({model:'gpt-6-luna',executionDisabled:true,textOnly:true,sessionId:null})
        return '<svg width="64" height="64"><circle cx="32" cy="32" r="20" fill="orange"/></svg>'
      })})
    const data=await generate({prompt:'sun'})
    expect(data.subarray(1,4).toString()).toBe('PNG')
    expect(data.readUInt32BE(16)).toBe(64)
  })
  it('asks once more when the first answer is not a supported drawing',async()=>{
    const prompts:string[]=[]
    const generate=llmImageStudioGenerator({userId:'a', model:'gpt-6-luna',chatSize:{width:64,height:64},
      client:fakeClient(request=>{
        prompts.push(request.prompt)
        return prompts.length===1 ? 'I cannot see the attached image.' : '<svg width="64" height="64"><rect width="64" height="64" fill="blue"/></svg>'
      })})
    const data=await generate({prompt:'blue square'})
    expect(data.subarray(1,4).toString()).toBe('PNG')
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('previous answer was rejected')
  })
  it('gives the model the picture as a visual input and keeps the original pixels',async()=>{
    const sharp=(await import('sharp')).default
    const source=await sharp({create:{width:40,height:20,channels:3,background:{r:255,g:0,b:0}}}).png().toBuffer()
    const preview={serverPath:'storage:c/a.png',runnerName:'input-0.jpg',dataBase64:'/9j/AA==',preserveServerPath:true}
    const generate=llmImageStudioGenerator({userId:'a', model:'gpt-6-luna',chatSize:{width:40,height:20},
      client:fakeClient(request=>{
        expect(request).toMatchObject({executionDisabled:true,textOnly:true,attachments:[preview]})
        expect(request.prompt).toContain('<image href="source" x="0" y="0" width="40" height="20"/>')
        return 'Here it is: <svg width="40" height="20" viewBox="0 0 40 20"><image href="source" x="0" y="0" width="40" height="20"/><rect x="0" y="0" width="10" height="10" fill="blue"/></svg>'
      })})
    const data=await (generate as (input:Record<string,unknown>)=>Promise<Buffer>)({prompt:'add a blue square',source,chatPreview:preview})
    const {data:pixels,info}=await sharp(data).raw().toBuffer({resolveWithObject:true})
    expect([info.width,info.height]).toEqual([40,20])
    const at=(x:number,y:number)=>[...pixels.subarray((y*info.width+x)*info.channels,(y*info.width+x)*info.channels+3)]
    expect(at(30,15)).toEqual([255,0,0])
    expect(at(3,3)).toEqual([0,0,255])
  })
  it('rejects a drawing that references anything but the source placeholder',async()=>{
    const sharp=(await import('sharp')).default
    const source=await sharp({create:{width:8,height:8,channels:3,background:'white'}}).png().toBuffer()
    for (const answer of [
      '<svg width="8" height="8"><image href="https://example.com/a.png" width="8" height="8"/></svg>',
      '<svg width="8" height="8"><image href="source" width="8" height="8"/><image href="source" width="8" height="8"/></svg>',
      '<svg width="8" height="8"><image href="source" onload="x" width="8" height="8"/></svg>'
    ]) {
      const generate=llmImageStudioGenerator({userId:'a', model:'m',chatSize:{width:8,height:8},client:fakeClient(()=>answer)})
      await expect((generate as (input:Record<string,unknown>)=>Promise<Buffer>)({prompt:'x',source})).rejects.toThrow('Модель не вернула поддерживаемый рисунок.')
    }
  })
  it('fails after the second unsupported answer',async()=>{
    const generate=llmImageStudioGenerator({userId:'a', model:'gpt-6-luna',chatSize:{width:64,height:64},client:fakeClient(()=> 'no drawing')})
    await expect(generate({prompt:'x'})).rejects.toThrow('Модель не вернула поддерживаемый рисунок.')
  })
})
