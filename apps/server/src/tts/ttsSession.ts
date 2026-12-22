// TTS per-connection: preserves browser FIFO while synthesis is owned by TTS Runner.
import { splitSpeechLanguages } from './splitSpeechLanguages.js'
import { prepareTtsText, type ServerMessage } from '@voicechat/shared'
import type { TtsClient } from './client/types.js'
import { TtsRunnerUnavailableError } from './client/remoteTtsClient.js'

export interface TtsSessionDeps { client:TtsClient;send:(msg:ServerMessage)=>void;ownerId?:string;
 /** Sentences synthesized ahead of the one being delivered (default 3). */ ahead?:number }
export interface TtsSession { speak(text:string,voice:string):void;cancel():void;dispose():void }

/** A long first sentence delays the first sound; it is cut at the first clause break in this range. */
const FIRST_MIN=24, FIRST_MAX=90, FIRST_SPLIT_FROM=110
export function splitFirstChunk(text:string):string[] {
 if(text.length<FIRST_SPLIT_FROM)return [text]
 const head=text.slice(0,FIRST_MAX)
 let cut=-1
 for(const m of head.matchAll(/[,;:—–](?=\s)|\s[-–—]\s/g)){if(m.index!>=FIRST_MIN)cut=m.index!+m[0].length}
 if(cut<0)return [text]
 const first=text.slice(0,cut).trim(),rest=text.slice(cut).trim()
 return first&&rest?[first,rest]:[text]
}

interface Item { text:string;voice:string;language?:'en';audio?:Promise<ArrayBuffer>;runId?:string }

export function createTtsSession(deps:TtsSessionDeps):TtsSession {
 const ahead=Math.max(1,deps.ahead??3)
 let items:Item[]=[];let generation=0;let delivering=false;let spoken=false
 const start=(item:Item,gen:number)=>{
  item.audio=(async()=>{
   const run=await deps.client.create({version:1,text:item.text,voice:item.voice,...(item.language?{language:item.language}:{}),format:'wav',engine:'auto',...(deps.ownerId?{ownerId:deps.ownerId}:{})})
   if(gen!==generation){void deps.client.cancel(run.runId).catch(()=>undefined);throw new Error('cancelled')}
   item.runId=run.runId
   // Browsers decode AAC like WAV; it is ~7× smaller on the way to the browser and through the speech proxy.
   return deps.client.audio(run.runId,{compressed:true})
  })()
  item.audio.catch(()=>undefined)
 }
 // Synthesis of the next sentences overlaps playback of the current one; delivery stays in order.
 const fill=(gen:number)=>{for(const item of items.slice(0,ahead))if(!item.audio)start(item,gen)}
 async function pump():Promise<void>{
  if(delivering)return;delivering=true;const gen=generation
  while(items.length&&gen===generation){
   fill(gen)
   const item=items[0]!
   try{
    const audio=await item.audio!
    if(gen!==generation)break
    deps.send({t:'tts.audio',audio:Buffer.from(audio).toString('base64')})
   }catch(err){if(gen!==generation)break;deps.send({t:'tts.error',message:err instanceof Error?err.message:String(err),...(err instanceof TtsRunnerUnavailableError?{code:err.code,retryable:err.retryable}:{})})}
   if(gen===generation)items.shift()
  }
  if(gen===generation){delivering=false;spoken=false}
 }
 const cancel=()=>{generation++;for(const item of items)if(item.runId)void deps.client.cancel(item.runId).catch(()=>undefined);items=[];delivering=false;spoken=false}
 return {
  speak(text,voice){
   // Only the very first sentence of an utterance is cut: later ones play while being synthesized.
   const phrases=splitSpeechLanguages(prepareTtsText(text))
   if(!phrases.length)return
   for(const phrase of phrases){
    const letters=phrase.replace(/[^A-Za-zА-Яа-яЁё]/g,'')
    const shortEnglish=phrases.length>1 && /^[a-zA-Z]{1,2}$/.test(letters)
    for(const part of spoken?[phrase]:splitFirstChunk(phrase)){
     items.push({text:part,voice,...(shortEnglish?{language:'en' as const}:{})})
    }
    spoken=true
   }
   fill(generation);void pump()
  },
  cancel,dispose:cancel
 }
}
